"use strict";
// Wealth Master — P0 shell: connected data file, store wiring, guarded import, exports.

var deviceId = WM.getDeviceId();
var state = WM.load().state;

// The connected data file (ADR 001). null until connected or restored.
var fileHandle = null;
var filePermission = "prompt";
var dirty = false;
var lastSavedAt = null;

function $(id) { return document.getElementById(id); }

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Marks the state changed, persists to the localStorage cache, then pushes to the
// connected file. The cache write is synchronous and always happens; the file write is
// async and may fail, which is what `dirty` and the status pill exist to surface.
function commit(opts) {
  var res = WM.save(state);
  if (!res.ok) toast("Could not save to this browser — storage may be full or blocked");
  if (!opts || opts.markDirty !== false) dirty = true;
  render();
  if (fileHandle && filePermission === "granted") saveToFile();
}

function saveToFile() {
  if (!fileHandle) return Promise.resolve(false);
  return WM.write(fileHandle, state).then(function () {
    dirty = false;
    lastSavedAt = new Date();
    render();
    return true;
  }).catch(function (err) {
    filePermission = "denied";
    render();
    toast("Could not write to the data file — reconnect to fix");
    console.error("File write failed:", err);
    return false;
  });
}

// `action` puts one button on the message ({ label, fn }) — Undo, for a change that can be
// taken back. Such a message stays long enough to be read and reached.
function toast(msg, action) {
  var s = $("snack");
  var btn = $("snackAction");
  $("snackMsg").textContent = msg;
  if (action) {
    btn.hidden = false;
    btn.textContent = action.label;
    btn.onclick = function () { s.classList.remove("on"); action.fn(); };
  } else {
    btn.hidden = true;
    btn.onclick = null;
  }
  s.classList.add("on");
  clearTimeout(toast._t);
  toast._t = setTimeout(function () { s.classList.remove("on"); }, action ? 8000 : 4200);
}

// ---- undo (P8) ---------------------------------------------------------------------------
// A figure can be typed over in three places and saves the moment the cursor leaves it, so
// a slipped digit replaces last month's number without a word. Every write of a month's
// figures first remembers what was there, and Undo puts exactly that back through the same
// domain function the write used, never by editing the store behind its back.
//
// Steps come off in the order they were made, so undoing never disturbs a later edit. The
// stack is dropped whenever the whole state is replaced (a file load, an import, a wipe): a
// step captured against data that no longer exists must not be able to write into the new.
var undoStack = [];
var undoSeq = 0;
var UNDO_MAX = 50;

function resetUndo() { undoStack.length = 0; }

function subjectName(id) {
  var s = WM.byId(state.holdings, id) || WM.byId(state.liabilities, id) || WM.byId(state.assets, id);
  return s ? s.name : "figure";
}

function captureValuations(period, ids) {
  return ids.map(function (id) {
    var v = WM.valuationFor(state, id, period);
    return { id: id, before: v ? JSON.parse(JSON.stringify(v)) : null };
  });
}

function restoreValuation(period, cap) {
  var subject = WM.byId(state.holdings, cap.id) || WM.byId(state.liabilities, cap.id) || WM.byId(state.assets, cap.id);
  if (!subject || subject.deleted) return;
  var b = cap.before;
  var entry = b
    ? { holdingId: b.holdingId, liabilityId: b.liabilityId, assetId: b.assetId, period: b.period, note: b.note }
    // Nothing was recorded before, so putting it back means clearing what was written.
    : { holdingId: cap.id, period: period };
  if (b) {
    WM.AMOUNT_FIELDS.concat(WM.UNIT_FIELDS, WM.RATE_FIELDS).forEach(function (f) { entry[f] = b[f]; });
  }
  WM.upsertValuation(state, entry, deviceId);
}

// Whether writing left any of these figures different. Saving the same number again reports an
// update, but there is nothing to take back, and an Undo step that does nothing is a trap.
function figuresDiffer(before, after) {
  var fields = ["balance", "contribution", "withdrawal", "income", "units", "unitPrice", "fxRate", "note"];
  return before.some(function (cap, i) {
    var x = cap.before, y = after[i].before;
    if (!x || !y) return x !== y;
    return fields.some(function (f) { return (x[f] === undefined ? null : x[f]) !== (y[f] === undefined ? null : y[f]); });
  });
}

// Runs `write`, and if it changed anything, keeps what it replaced. Returns what write did.
function recordChange(label, period, ids, write) {
  var before = captureValuations(period, ids);
  var res = write();
  if (res && (res.created || res.updated || res.deleted) && figuresDiffer(before, captureValuations(period, ids))) {
    undoStack.push({ label: label, period: period, before: before });
    if (undoStack.length > UNDO_MAX) undoStack.shift();
    undoSeq++;
  }
  return res;
}

function undoLast() {
  var step = undoStack.pop();
  if (!step) { toast("Nothing to undo"); return false; }
  step.before.forEach(function (cap) { restoreValuation(step.period, cap); });
  // The guided month-end forgets a figure that has just been taken back.
  if (guide.period === step.period) {
    var gone = {};
    step.before.forEach(function (cap) { gone[cap.id] = true; });
    guide.log = guide.log.filter(function (l) { return !gone[l.id]; });
    guide.focus = true;
  }
  commit();
  toast("Undone — " + step.label);
  return true;
}

function undoAction() { return { label: "Undo", fn: undoLast }; }

// Ctrl/Cmd+Z. Inside a box with text typed into it the browser's own undo is for that text,
// so it is left alone; a box holding what was last saved has nothing for the browser to
// undo, and the shortcut takes back the save instead.
document.addEventListener("keydown", function (e) {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || String(e.key).toLowerCase() !== "z") return;
  if (document.querySelector(".modal-bg.on")) return;
  var t = e.target, tag = t && t.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    var was = t.getAttribute("data-was");
    if (was === null || t.value !== was) return;
  }
  if (!undoStack.length) return;
  e.preventDefault();
  undoLast();
});

function liveCount(list) {
  return list.filter(function (r) { return !r.deleted; }).length;
}

// Explicit rather than rule-based: "liabilities" does not singularise by dropping an s,
// and loanPayments needs a space. A warning about losing data should read like English.
var ENTITY_LABELS = {
  institutions: ["institution", "institutions"],
  accounts: ["account", "accounts"],
  holdings: ["holding", "holdings"],
  valuations: ["valuation", "valuations"],
  assets: ["asset", "assets"],
  liabilities: ["liability", "liabilities"],
  loanPayments: ["loan payment", "loan payments"],
  scenarios: ["scenario", "scenarios"],
  goals: ["goal", "goals"],
  reference: ["reference row", "reference rows"]
};

function entityLabel(entity, count) {
  var pair = ENTITY_LABELS[entity] || [entity, entity];
  return count === 1 ? pair[0] : pair[1];
}

function relativeTime(date) {
  if (!date) return "";
  var secs = Math.round((Date.now() - date.getTime()) / 1000);
  if (secs < 10) return "just now";
  if (secs < 60) return secs + "s ago";
  if (secs < 3600) return Math.round(secs / 60) + " min ago";
  return Math.round(secs / 3600) + "h ago";
}

// ---- rendering -------------------------------------------------------------

function fileStatus() {
  if (!WM.isSupported()) return { cls: "", label: "Manual export", kind: "unsupported" };
  if (!fileHandle) return { cls: "", label: "Not connected", kind: "none" };
  if (filePermission !== "granted") return { cls: "err", label: "Reconnect needed", kind: "permission" };
  if (dirty) return { cls: "dirty", label: "Unsaved", kind: "dirty" };
  return { cls: "ok", label: "Saved " + relativeTime(lastSavedAt), kind: "saved" };
}

function renderFileSection() {
  var st = fileStatus();
  var pill = $("filePill");
  pill.className = "pill " + st.cls;
  $("fileLabel").textContent = st.label;

  var row = "", note = "";
  if (st.kind === "unsupported") {
    row = '<button class="btn" id="exportNowBtn">Export a copy now</button>';
    note = "This browser cannot hold a link to a file, so saving is manual. " +
      "Chrome or Edge on a desktop will save automatically. Export after every session — " +
      "this browser's storage is a cache, not a safe place to keep your only copy.";
  } else if (st.kind === "none") {
    row = '<button class="btn pri" id="connectNewBtn">Connect a new file</button>' +
      '<button class="btn" id="connectExistingBtn">Open an existing file</button>';
    note = "Pick a file in a folder that syncs — OneDrive, iCloud Drive — and every change " +
      "saves to it automatically. That file becomes the real home of your data; this " +
      "browser only holds a cache of it.";
  } else if (st.kind === "permission") {
    row = '<span class="fname">' + esc(fileHandle.name) + '</span>' +
      '<button class="btn pri" id="reconnectBtn">Reconnect</button>' +
      '<button class="btn" id="disconnectBtn">Disconnect</button>';
    note = "Your browser drops write permission between sessions. Reconnect to resume " +
      "automatic saving — nothing is lost in the meantime, but changes are only in this browser.";
  } else {
    row = '<span class="fname">' + esc(fileHandle.name) + '</span>' +
      '<button class="btn" id="saveNowBtn">Save now</button>' +
      '<button class="btn" id="disconnectBtn">Disconnect</button>';
    note = dirty
      ? "Changes not yet written to the file."
      : "Saved automatically on every change.";
  }
  $("fileRow").innerHTML = row;
  // A refusal replaces the standing note: it is the answer to "why did nothing happen",
  // and a toast would be gone before it was read.
  if (fileRefusal) {
    $("fileNote").innerHTML = '<span class="dangertext"><b>' + esc(fileRefusal.name) +
      " was not connected.</b> " + esc(fileRefusal.reason) + "</span>";
  } else {
    $("fileNote").textContent = note;
  }

  wire("connectNewBtn", function () { connect(WM.connectNew); });
  wire("connectExistingBtn", function () { connect(WM.connectExisting, true); });
  wire("reconnectBtn", reconnect);
  wire("disconnectBtn", disconnectFile);
  wire("saveNowBtn", function () { saveToFile().then(function (ok) { if (ok) toast("Saved"); }); });
  wire("exportNowBtn", exportJSON);
}

function wire(id, fn) {
  var el = $(id);
  if (el) el.onclick = fn;
}

// ---- net worth -------------------------------------------------------------

// What the ringgit totals are resting on: holdings left out because no rate converts
// them, and holdings converted at a rate carried from an earlier month. A total that
// quietly omits a holding is worse than one that says which (FR-9.6).
function renderFxNote(now) {
  // Rates are read before deciding whether to show anything: two rates for one currency
  // is worth saying even when every holding converted cleanly, because the total is then
  // built on one of two figures that disagree.
  var inForce = now ? WM.ratesInForce(state, WM.currentPeriod()) : [];
  var disagreeing = inForce.filter(function (r) { return r.disagrees; });

  if (!now || (!now.unconverted.length && !now.fxStaleCount && !disagreeing.length)) {
    $("fxWrap").style.display = "none";
    return;
  }
  $("fxWrap").style.display = "";

  var parts = [];
  if (now.unconverted.length) {
    parts.push("<b>" + now.unconverted.length + " foreign holding" +
      (now.unconverted.length === 1 ? " is" : "s are") + " not counted above.</b> " +
      "Without a rate for the month there is no ringgit figure, and counting the balance " +
      "as though it were ringgit would overstate it. Add a rate on the Month tab: " +
      now.unconverted.map(function (u) {
        return esc(u.name) + " (" + esc(u.currency) + " " +
          esc(concealed(Number(u.native).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 }))) + ")";
      }).join(", ") + ".");
  }
  if (now.fxStaleCount) {
    var rates = inForce.filter(function (r) { return r.stale; });
    parts.push(now.fxStaleCount + " holding" + (now.fxStaleCount === 1 ? " is" : "s are") +
      " converted at a rate carried from an earlier month" +
      (rates.length ? ": " + rates.map(function (r) {
        return esc(r.currency) + " at " + esc(String(r.rate)) + " from " + esc(r.sourcePeriod);
      }).join(", ") : "") + ". Rates move daily, so these figures are approximate.");
  }
  if (disagreeing.length) {
    parts.push("<b>" + disagreeing.map(function (r) { return esc(r.currency); }).join(", ") +
      " has more than one rate this month</b> (" +
      disagreeing.map(function (r) {
        return esc(String(r.low)) + " to " + esc(String(r.high));
      }).join("; ") + "). They cannot both be right — check for a typo.");
  }
  $("fxNote").innerHTML = parts.join("<br><br>");
}

// ---- household view (FR-13a) ------------------------------------------------
//
// The net worth screen, and the drill-down it opens, can show one person, what is joint,
// or the whole household. Every figure on it is computed from WM.scopeToPerson, so the
// engines never learn about people. Household is the default, and with one person the
// picker is not drawn at all.
var personView = WM.HOUSEHOLD;

function viewState() {
  var valid = WM.viewChoices(state).some(function (c) { return c.value === personView; });
  if (!valid) personView = WM.HOUSEHOLD;
  return WM.scopeToPerson(state, personView);
}

function renderPersonView() {
  var wrap = $("personViewWrap");
  if (!WM.isHousehold(state)) {
    personView = WM.HOUSEHOLD;
    wrap.hidden = true;
    $("personView").innerHTML = "";
    return;
  }
  viewState();
  wrap.hidden = false;
  $("personView").innerHTML = WM.viewChoices(state).map(function (c) {
    var on = c.value === personView;
    return '<button type="button" class="zbtn" data-person-view="' + esc(c.value) + '" aria-pressed="' +
      (on ? "true" : "false") + '">' + esc(c.label) + "</button>";
  }).join("");
  $("personViewNote").textContent = personView === WM.HOUSEHOLD ? "Everything, whoever holds it."
    : personView === WM.JOINT ? "Only what is held jointly. Each person's view leaves it out."
    : "Only what is " + WM.personName(state, personView) + "'s alone. Joint holdings are in their own view.";
}

$("personView").onclick = function (e) {
  var b = e.target.closest ? e.target.closest("[data-person-view]") : null;
  if (!b) return;
  personView = b.getAttribute("data-person-view");
  render();
};

function renderWorth() {
  var vs = viewState();
  var pts = WM.series(vs, WM.currentPeriod());
  if (!pts.length) {
    $("worthHero").innerHTML = "";
    $("catStrip").innerHTML = "";
    $("worthKpis").innerHTML = "";
    $("staleWrap").style.display = "none";
    renderFxNote(null);
    $("worthChart").innerHTML = "";
    $("worthLines").innerHTML = '<div class="empty"><div class="et">No figures yet</div>' +
      '<div class="es">Record a month to see what you are worth.</div></div>';
    return;
  }

  var now = pts[pts.length - 1];
  var prev = pts.length > 1 ? pts[pts.length - 2] : null;
  var change = WM.changeBetween(prev, now);

  var deltaHtml = '<span class="neu">First month recorded</span>';
  if (change) {
    var up = change.delta >= 0;
    deltaHtml = '<span class="' + (up ? "up" : "dn") + '">' + (up ? "▲ " : "▼ ") +
      esc(fmtRM(Math.abs(change.delta))) + "</span>" +
      (change.pct === null ? "" : ' <span class="neu">' + esc(Math.abs(change.pct).toFixed(1)) + "%</span>");
  }

  // Free cash plus investments: what is invested or ready to be, excluding the roof over
  // your head and money locked in EPF. The strip already agrees with the total above it.
  var cats = WM.categoryTotals(vs, WM.currentPeriod());
  var investable = 0;
  cats.categories.forEach(function (c) {
    if (c.key === "freeCash" || c.key === "investments") investable += c.total;
  });

  // Each card opens the lines behind it (P7.4). They are real links, so they can be opened
  // in a new tab and reached from the keyboard.
  $("worthKpis").innerHTML =
    '<div class="kpi primary"><a class="kpi-link" href="' + detailHash("net") + '" data-detail="net" title="See what makes it up">' +
      '<div class="k">Net worth' + (now.partial ? '<span class="stale-mark">*</span>' : "") +
      '</div><div class="v">' + esc(fmtRM(now.net)) + '</div><div class="d">' + deltaHtml + "</div></a>" +
      '<a class="kpi-split" href="' + detailHash("investable") + '" data-detail="investable" title="See what makes it up">' +
      '<div class="k">Investable assets</div>' +
      '<div class="v">' + esc(fmtRM(investable)) + "</div>" +
      '<div class="d neu">Free cash and investments</div></a></div>' +
    '<a class="kpi" href="' + detailHash("assets") + '" data-detail="assets" title="See what makes it up">' +
      '<div class="k">Assets</div><div class="v">' + esc(fmtRM(now.assets)) + "</div></a>" +
    '<a class="kpi" href="' + detailHash("liabilities") + '" data-detail="liabilities" title="See what makes it up">' +
      '<div class="k">Liabilities</div><div class="v">' + esc(fmtRM(now.liabilities)) + "</div></a>" +
    '<a class="kpi" href="' + detailHash("liquid") + '" data-detail="liquid" title="See what makes it up">' +
      '<div class="k">Liquid</div><div class="v">' + esc(fmtRM(now.liquid)) +
      '</div><div class="d neu">' + esc(fmtRM(now.illiquid)) + " illiquid</div></a>";

  // Staleness is stated in words, not only in colour — colour must never be the sole
  // signal (NFR-9).
  if (now.partial) {
    var stale = now.lines.filter(function (l) { return l.stale; });
    $("staleWrap").style.display = "";
    $("staleNote").innerHTML = "<b>* Carried forward.</b> " + stale.length + " of " + now.lines.length +
      " figures have not been updated for " + esc(monthLabel(now.period)) + ", so the last known balance is used: " +
      stale.map(function (l) {
        return esc(l.name) + " (" + esc(monthLabel(l.sourcePeriod)) + ")";
      }).join(", ") + ". The total is real but rests partly on older data.";
  } else {
    $("staleWrap").style.display = "none";
  }

  renderFxNote(now);

  renderHero(pts);
  renderCategoryStrip();

  drawWorthChart(pts);

  // Holdings and physical assets both sit on the asset side — listing only holdings
  // would leave the Assets subtotal unreconcilable against the lines above it (AC-1).
  var holdings = now.lines.filter(function (l) {
    return l.kind === "holding" || l.kind === "asset";
  });
  var liabs = now.lines.filter(function (l) { return l.kind === "liability"; });

  function lineHtml(l, negative) {
    return '<div class="wline"><div class="wn">' + esc(l.name) +
      (l.stale ? '<span class="stale-mark" title="carried forward">*</span>' : "") +
      '<div class="ws' + (l.stale ? " stale" : "") + '">' +
      (l.stale ? "carried from " + esc(monthLabel(l.sourcePeriod)) : esc(l.accountName || "")) +
      "</div></div>" +
      '<div class="wv">' + (negative ? "−" : "") + esc(fmtRM(l.balance)) + "</div></div>";
  }

  $("worthLines").innerHTML =
    (holdings.length ? holdings.map(function (l) { return lineHtml(l, false); }).join("") +
      '<div class="subtot"><span>Assets</span><span class="wv">' + esc(fmtRM(now.assets)) + "</span></div>" : "") +
    (liabs.length ? '<div style="height:14px"></div>' +
      liabs.map(function (l) { return lineHtml(l, true); }).join("") +
      '<div class="subtot"><span>Liabilities</span><span class="wv">−' + esc(fmtRM(now.liabilities)) + "</span></div>" : "") +
    '<div class="subtot"><span>Net worth</span><span class="wv">' + esc(fmtRM(now.net)) + "</span></div>";
}




// ---- recap (P6) ------------------------------------------------------------
//
// The past as a decomposition rather than a period: what you put in, what the market did,
// what the house was revalued at, what debt you cleared. Every figure comes from
// WM.recap, which reconciles to the change in net worth by construction.
function recapWindow() {
  var periods = WM.periodsInState(state);
  if (!periods.length) return null;
  var latest = periods[periods.length - 1];
  var earliest = periods[0];
  var from = $("recapFrom").value, to = $("recapTo").value;
  if (!WM.isPeriod(from) || !WM.isPeriod(to)) {
    // Twelve months back by default, or the whole history when it is shorter.
    to = latest;
    from = to;
    for (var i = 0; i < 12; i++) from = WM.prevPeriod(from);
    // Never open on a window that starts before anything was recorded: it would count a
    // whole portfolio as if it had appeared from nothing.
    if (WM.monthsBetween(from, earliest) > 0) from = earliest;
    $("recapFrom").value = from;
    $("recapTo").value = to;
  }
  return { from: $("recapFrom").value, to: $("recapTo").value };
}

function recapBar(value, widest) {
  var pct = widest ? Math.abs(value) / widest * 100 : 0;
  var up = value >= 0;
  return '<div class="rbar"><div class="rbar-f ' + (up ? "up" : "dn") + '" ' +
    'style="width:' + pct.toFixed(1) + '%"></div></div>';
}

function renderRecap() {
  var w = recapWindow();
  if (!w) {
    $("recapSummary").innerHTML = '<div class="card"><div class="empty">' +
      '<div class="et">Nothing to compare yet</div>' +
      '<div class="es">Record a couple of months and this will show what moved your net worth ' +
      "between them.</div></div></div>";
    $("recapParts").innerHTML = "";
    $("recapLines").innerHTML = "";
    return;
  }

  var r = WM.recap(state, w.from, w.to);
  if (!r) {
    $("recapSummary").innerHTML = '<div class="warnbox">Pick two different months, earliest first.</div>';
    $("recapParts").innerHTML = "";
    $("recapLines").innerHTML = "";
    return;
  }

  var up = r.change >= 0;
  $("recapSummary").innerHTML = '<div class="card">' +
    '<div class="p-sub">' + esc(monthLabel(r.from)) + " to " + esc(monthLabel(r.to)) +
      " · " + r.months + (r.months === 1 ? " month" : " months") + "</div>" +
    '<div class="hero-v" style="font-size:clamp(28px,4.4vw,44px)">' + (up ? "+" : "−") +
      esc(fmtRM(Math.abs(r.change))) + (r.partial ? '<span class="stale-mark">*</span>' : "") + "</div>" +
    '<div class="p-change">' + esc(fmtRM(r.startNet)) + " → " + esc(fmtRM(r.endNet)) +
      (r.pct === null ? "" : " · " + (up ? "+" : "−") + esc(Math.abs(r.pct).toFixed(1)) + "%") + "</div>" +
    (r.partial
      ? '<p class="note" style="margin-top:10px">* One or both ends rest on figures carried ' +
        "forward from an earlier month, so the comparison is less certain than it looks.</p>"
      : "") +
    "</div>";

  // A part that moved nothing is noise: "Withdrawals +RM 0.00" says less than its own
  // absence. They come back the moment they carry a figure.
  var moved = r.parts.filter(function (p) { return p.value !== 0; });
  var widest = moved.reduce(function (m, p) { return Math.max(m, Math.abs(p.value)); }, 0);
  $("recapParts").innerHTML = moved.map(function (p) {
    return '<div class="rrow"><div class="rrow-k">' + esc(p.label) +
      (p.residual ? ' <span class="tag">residual</span>' : "") + "</div>" +
      '<div class="rrow-b">' + recapBar(p.value, widest) + "</div>" +
      '<div class="rrow-v ' + (p.value >= 0 ? "up" : "dn") + '">' +
      (p.value >= 0 ? "+" : "−") + esc(fmtRM(Math.abs(p.value))) + "</div></div>";
  }).join("") +
    '<div class="rrow rrow-total"><div class="rrow-k">Change in net worth</div>' +
    '<div class="rrow-b"></div><div class="rrow-v">' + (up ? "+" : "−") +
    esc(fmtRM(Math.abs(r.change))) + "</div></div>";

  var lines = r.holdings.map(function (h) {
    var why = [];
    if (h.contributions) why.push("in " + fmtRM(h.contributions));
    if (h.withdrawals) why.push("out " + fmtRM(h.withdrawals));
    if (h.income) why.push("earned " + fmtRM(h.income));
    if (h.market) why.push((h.market >= 0 ? "market +" : "market −") + fmtRM(Math.abs(h.market)));
    return { name: h.name, change: h.change, why: why.join(" · ") };
  }).concat(r.assets.map(function (a) {
    return { name: a.name, change: a.change, why: "revalued" };
  })).concat(r.debts.map(function (d) {
    return { name: d.name, change: d.paidDown, why: d.paidDown >= 0 ? "paid down" : "borrowed" };
  })).filter(function (l) { return l.change !== 0 || l.why; })
    .sort(function (a, b) { return Math.abs(b.change) - Math.abs(a.change); });

  $("recapLines").innerHTML = lines.length
    ? lines.map(function (l) {
      return '<div class="wline"><div class="wn">' + esc(l.name) +
        '<div class="ws">' + esc(l.why) + "</div></div>" +
        '<div class="wv ' + (l.change >= 0 ? "up" : "dn") + '">' +
        (l.change >= 0 ? "+" : "−") + esc(fmtRM(Math.abs(l.change))) + "</div></div>";
    }).join("")
    : '<p class="note">Nothing changed between these two months.</p>';
}

// ---- row detail (P5.6) -----------------------------------------------------
//
// A row answers "what is it worth". The panel answers the rest without leaving the
// sheet: what it actually returned, what it is made of, what it has done, and what was
// recorded month by month. Every figure is read from the engines that already compute
// it — the panel is a view, and rendering it never writes anything.
var openRow = null;
var rowPanelReturn = null;

function rowSubject(kind, id) {
  if (kind === "holding") return WM.byId(state.holdings, id);
  if (kind === "asset") return WM.byId(state.assets, id);
  return WM.byId(state.liabilities, id);
}

function sparkline(subjectId) {
  var all = WM.series(state, sheetPeriod()).map(function (p) { return p.period; }).slice(-12);
  if (all.length < 2) return "";
  var pts = WM.balancePoints(state, subjectId, all).filter(function (p) { return p.value !== null; });
  if (pts.length < 2) return "";

  var W = 320, H = 64;
  var vals = pts.map(function (p) { return p.value; });
  var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
  if (hi === lo) { hi = lo + 1; }
  var X = function (i) { return (i / (pts.length - 1)) * W; };
  var Y = function (v) { return H - 4 - ((v - lo) / (hi - lo)) * (H - 10); };
  var line = pts.map(function (p, i) { return X(i).toFixed(1) + "," + Y(p.value).toFixed(1); }).join(" L");

  return '<svg class="chart spark" viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="none" ' +
    'role="img" aria-label="Balance over the last ' + pts.length + ' recorded months">' +
    '<path d="M' + line + " L" + X(pts.length - 1).toFixed(1) + "," + H + " L0," + H +
    '" fill="var(--accent-tint)" stroke="none"></path>' +
    '<path d="M' + line + '" fill="none" stroke="var(--accent)" stroke-width="2" ' +
    'stroke-linejoin="round"></path></svg>';
}

function panelFigure(label, value, note) {
  return '<div class="pf"><div class="pf-k">' + esc(label) + '</div><div class="pf-v">' + value + "</div>" +
    (note ? '<div class="pf-n">' + note + "</div>" : "") + "</div>";
}

// The months as recorded, most recent first: the figure, and what was put in or paid out
// beside it. A month that was never entered is not listed — it is not a zero.
function panelHistory(subjectId) {
  var periods = WM.series(state, sheetPeriod()).map(function (p) { return p.period; }).slice(-6).reverse();
  var rows = periods.map(function (p) {
    var v = WM.valuationFor(state, subjectId, p);
    if (!v || v.balance === null || v.balance === undefined) return "";
    var extras = [];
    if (v.contribution) extras.push("in " + esc(fmtRM(v.contribution)));
    if (v.withdrawal) extras.push("out " + esc(fmtRM(v.withdrawal)));
    if (v.income) extras.push("earned " + esc(fmtRM(v.income)));
    return '<div class="ph"><span class="ph-p">' + esc(monthLabel(p)) + "</span>" +
      (extras.length ? '<span class="ph-x">' + extras.join(" · ") + "</span>" : "") +
      '<span class="ph-v">' + esc(fmtRM(v.balance)) + "</span></div>";
  }).join("");
  return rows || '<p class="note">Nothing recorded in the last six months.</p>';
}

function renderRowPanel() {
  var el = $("rowPanel");
  if (!openRow) { el.hidden = true; document.body.classList.remove("panel-open"); return; }

  var subject = rowSubject(openRow.kind, openRow.id);
  if (!subject || subject.deleted) {
    openRow = null; el.hidden = true; document.body.classList.remove("panel-open"); return;
  }

  var fig = rowFigures(openRow.id);
  var body = "";
  var sub = "";

  if (openRow.kind === "holding") {
    var acct = WM.byId(state.accounts, subject.accountId);
    var inst = acct ? WM.byId(state.institutions, acct.institutionId) : null;
    sub = [inst ? inst.name : "", acct ? acct.name : "", subject.instrumentType || ""]
      .filter(Boolean).join(" · ");
  } else if (openRow.kind === "asset") {
    sub = subject.class || "";
  } else {
    sub = [subject.type || "", subject.rateBasis === "flat" ? "Flat rate" : "Reducing balance"]
      .filter(Boolean).join(" · ");
  }

  body += '<div class="p-sub">' + esc(sub) + "</div>";
  body += '<div class="p-value">' + fig.value +
    (fig.valueStale ? '<span class="stale-mark">*</span>' : "") + "</div>";
  body += '<div class="p-change">' + (fig.change || '<span class="srow-flat">no earlier figure</span>') +
    " · " + esc(monthLabel(sheetPeriod())) + "</div>";
  if (fig.valueStale) {
    body += '<p class="note">Carried forward — nothing was recorded for this month, so the ' +
      "last known balance is shown.</p>";
  }

  var figures = "";
  if (openRow.kind === "holding") {
    var n = WM.netOfFees(state, subject);
    if (n) {
      figures += panelFigure("Realised yield",
        esc(n.realisedPct.toFixed(2)) + "%",
        subject.rate ? "advertised " + esc(String(subject.rate)) + "%" : "over " + n.months + " months");
      if (n.feePct) {
        figures += panelFigure("After fees", esc(n.netPct.toFixed(2)) + "%",
          esc(String(n.feePct)) + "% a year");
      }
    }
    if (subject.unitBased) {
      var pos = WM.position(state, subject, sheetPeriod());
      if (pos && pos.units) {
        figures += panelFigure("Units", esc(concealed(pos.units.toLocaleString("en-MY"))),
          "at " + esc(concealed(WM.formatAmount(pos.unitPrice))) + (pos.fixedPrice ? " fixed" : ""));
        if (!pos.fixedPrice && pos.unrealisedPct !== null) {
          var up = pos.unrealisedGain >= 0;
          figures += panelFigure("Unrealised",
            '<span class="' + (up ? "up" : "dn") + '">' + (up ? "▲ " : "▼ ") +
            esc(fmtRM(Math.abs(pos.unrealisedGain))) + "</span>",
            esc(pos.unrealisedPct.toFixed(1)) + "% against cost");
        }
      }
    }
  } else if (openRow.kind === "asset") {
    var eq = WM.equityFor(state, subject.id, sheetPeriod());
    if (eq && eq.liabilityName) {
      // Equity belongs here and nowhere else: the asset and its loan already sit on
      // opposite sides of net worth, so a total that added equity would double count.
      figures += panelFigure("Equity", esc(fmtRM(eq.equity)),
        esc(fmtRM(eq.owed)) + " owed on " + esc(eq.liabilityName));
    }
  } else {
    if (subject.ratePct) figures += panelFigure("Rate", esc(String(subject.ratePct)) + "%",
      subject.rateBasis === "flat" ? "flat" : "reducing balance");
    if (subject.instalment) figures += panelFigure("Instalment", esc(fmtRM(subject.instalment)), "a month");
    if (subject.tenureMonths) figures += panelFigure("Tenure", esc(String(subject.tenureMonths)) + " months", "");
  }
  if (figures) body += '<div class="p-figures">' + figures + "</div>";

  var spark = sparkline(openRow.id);
  if (spark) body += '<div class="p-sec"><div class="p-t">Balance over time</div>' + spark + "</div>";

  body += '<div class="p-sec"><div class="p-t">As recorded</div>' + panelHistory(openRow.id) + "</div>";

  var editAttr = openRow.kind === "holding" ? "data-edit-hold"
    : openRow.kind === "asset" ? "data-edit-asset" : "data-edit-liab";
  body += '<div class="row p-actions">' +
    '<button class="btn pri" id="panelRecord">Record this month</button>' +
    '<button class="btn" ' + editAttr + '="' + esc(openRow.id) + '">Edit ' +
    (openRow.kind === "holding" ? "holding" : openRow.kind) + "</button>" +
    (openRow.kind === "liability" ? '<button class="btn" id="panelSchedule">Open schedule</button>' : "") +
    "</div>";

  $("rowPanelTitle").textContent = subject.name;
  $("rowPanelBody").innerHTML = body;
  el.hidden = false;
  // On a wide screen the sheet makes room rather than hiding behind the panel: the cell
  // "Record this month" focuses is in the column the panel would otherwise cover.
  document.body.classList.add("panel-open");

  bindAll("[data-edit-hold]", "data-edit-hold", openHold);
  bindAll("[data-edit-asset]", "data-edit-asset", openAsset);
  bindAll("[data-edit-liab]", "data-edit-liab", openLiab);
  // "Record this month" is the same cell the sheet edits, not a second way in. The id is
  // captured here rather than read from openRow when the button is pressed: the panel can
  // be closed by then, and a handler that reads global state later is a null waiting to
  // happen.
  var recordId = openRow.id;
  wire("panelRecord", function () {
    var cell = $("cell_" + recordId);
    if (!cell) { toast("This figure is not typed in directly"); return; }
    cell.focus();
    cell.select();
  });
  wire("panelSchedule", function () {
    var tab = document.querySelector('.tab[data-v="loans"]');
    if (tab) tab.click();
  });
}

function openRowPanel(kind, id, returnTo) {
  openRow = { kind: kind, id: id };
  rowPanelReturn = returnTo || null;
  renderRowPanel();
  $("rowPanelTitle").focus();
}

function closeRowPanel() {
  if (!openRow) return;
  openRow = null;
  $("rowPanel").hidden = true;
  document.body.classList.remove("panel-open");
  // Focus goes back where it came from, so the keyboard does not lose its place.
  if (rowPanelReturn && document.getElementById(rowPanelReturn)) {
    document.getElementById(rowPanelReturn).focus();
  }
  rowPanelReturn = null;
}

// The name is a real button, so the panel is reachable by keyboard; clicking anywhere
// else on the row that is not itself a control opens it too, the way a sheet behaves.
function bindRowOpeners(rootId) {
  var root = $(rootId);
  if (!root) return;
  Array.prototype.forEach.call(root.querySelectorAll("[data-row-id]"), function (btn) {
    btn.onclick = function () {
      openRowPanel(btn.getAttribute("data-row-kind"), btn.getAttribute("data-row-id"), btn.id);
    };
  });
  Array.prototype.forEach.call(root.querySelectorAll(".srow"), function (row) {
    row.onclick = function (e) {
      if (e.target.closest("button,input,select,a,label")) return;
      var opener = row.querySelector("[data-row-id]");
      if (opener) opener.click();
    };
  });
}

// ---- headline and category strip (P5.2) ------------------------------------

// One movement, said three ways: an arrow, a sign and a colour — never colour alone
// (NFR-9). A window with too little history behind it says so; it never reports RM 0,
// which would read as "nothing changed" rather than "not known yet".
function changeHtml(label, change) {
  if (!change) {
    return '<div class="hero-d"><div class="hero-dk">' + esc(label) + '</div>' +
      '<div class="hero-dv neu">Not enough history yet</div></div>';
  }
  var up = change.delta >= 0;
  var pct = change.pct === null ? "" : " (" + esc(Math.abs(change.pct).toFixed(1)) + "%)";
  return '<div class="hero-d"><div class="hero-dk">' + esc(label) + '</div>' +
    '<div class="hero-dv ' + (up ? "up" : "dn") + '">' + (up ? "▲ +" : "▼ −") +
    esc(fmtRM(Math.abs(change.delta))) + pct + "</div></div>";
}

function renderHero(pts) {
  var now = pts[pts.length - 1];
  $("worthHero").innerHTML =
    '<div class="hero">' +
      '<div class="hero-v">' + esc(fmtRM(now.net)) +
        (now.partial ? '<span class="stale-mark" title="includes figures carried forward">*</span>' : "") +
      "</div>" +
      '<div class="hero-ds">' +
        changeHtml("1 month", WM.deltaOver(pts, 1)) +
        changeHtml("1 year", WM.deltaOver(pts, 12)) +
      "</div>" +
    "</div>";
}

// The strip is a decomposition of the headline, so it is drawn only when it reconciles to
// it. Figures that do not add up are worse than no figures: the rest of the app exists to
// be trusted with arithmetic.
function renderCategoryStrip() {
  var t = WM.categoryTotals(viewState(), WM.currentPeriod());
  if (!t.reconciles) {
    $("catStrip").innerHTML = '<div class="warnbox">The category totals do not add up to net worth, ' +
      'so they are not shown. This is a bug — the figures above are still correct.</div>';
    return;
  }
  var items = t.categories.map(function (c) {
    return { key: c.key, label: c.label, value: fmtRM(c.total), partial: c.partial };
  });
  items.push({ key: "liabilities", label: "Liabilities", value: "−" + fmtRM(t.liabilities), partial: t.liabilitiesPartial });

  $("catStrip").innerHTML = '<div class="strip">' + items.map(function (i) {
    return '<a class="strip-i" href="' + detailHash(i.key) + '" data-detail="' + esc(i.key) +
      '" title="See what makes it up"><div class="strip-k">' + esc(i.label) + "</div>" +
      '<div class="strip-v">' + esc(i.value) +
      (i.partial ? '<span class="stale-mark" title="includes figures carried forward">*</span>' : "") +
      "</div></a>";
  }).join("") + "</div>";
}

// Hand-rolled SVG: no charting library, so the app stays offline and dependency-free.
function drawWorthChart(all) {
  var el = $("worthChart");
  if (all.length < 2) {
    el.innerHTML = '<div class="note" style="text-align:center;padding:30px 0">' +
      "A trend needs at least two months.</div>";
    return;
  }
  worthAll = all;
  bindWorthChart(el);
  paintWorth(el);
}

// ---- the window onto the trend (P7.3) --------------------------------------
// The chart shows worthAll[from..to]. null means the whole history, which is what a new
// visitor sees; anything else is the owner's own zoom and survives a re-render. A window
// that ends at the latest month stays on the latest month when a new one is recorded.
var worthAll = [];
var worthView = null;
var WORTH_ML = 62, WORTH_MR = 12, WORTH_MIN = 3;

// The drawing's own width, read from the attribute so it does not depend on layout.
function vbWidth(svg) {
  return parseFloat((svg.getAttribute("viewBox") || "").split(/\s+/)[2]) || 1;
}

function worthClamp(from, to) {
  var n = worthAll.length, min = Math.min(WORTH_MIN, n);
  var span = Math.max(min - 1, Math.min(to - from, n - 1));
  from = Math.max(0, Math.min(from, n - 1 - span));
  return { from: from, to: from + span };
}

function worthWindow() {
  var n = worthAll.length;
  if (!worthView) return { from: 0, to: n - 1 };
  var w = worthClamp(worthView.from, worthView.to);
  return worthView.pin ? worthClamp(n - 1 - (w.to - w.from), n - 1) : w;
}

function setWorthWindow(from, to) {
  var w = worthClamp(from, to), n = worthAll.length;
  worthView = (w.from === 0 && w.to === n - 1) ? null : { from: w.from, to: w.to, pin: w.to === n - 1 };
}

// frac is where in the visible window the zoom is anchored, so the month under the cursor
// (or between the fingers) stays put.
function worthZoom(factor, frac) {
  var w = worthWindow(), span = w.to - w.from;
  var next = Math.round(span * factor);
  next = factor < 1 ? Math.min(next, span - 1) : Math.max(next, span + 1);
  var from = Math.round(w.from + frac * span - frac * next);
  setWorthWindow(from, from + next);
}

function worthPan(months) {
  var w = worthWindow();
  setWorthWindow(w.from + months, w.to + months);
}

function worthPreset(months) {
  var n = worthAll.length;
  setWorthWindow(months === "all" ? 0 : n - 1 - months, n - 1);
}

function worthControls(win) {
  var n = worthAll.length, span = win.to - win.from, isAll = win.from === 0 && win.to === n - 1;
  function preset(label, m) {
    var on = m === "all" ? isAll : (win.to === n - 1 && span === m && !isAll);
    var off = m !== "all" && m >= n - 1;
    return '<button type="button" class="zbtn" data-zoom="' + m + '" aria-pressed="' + (on ? "true" : "false") + '"' +
      (off ? " disabled" : "") + ">" + label + "</button>";
  }
  return '<div class="zoombar"><span class="zrange">' + esc(monthLabel(worthAll[win.from].period)) + " – " +
    esc(monthLabel(worthAll[win.to].period)) + "</span>" +
    preset("6M", 6) + preset("1Y", 12) + preset("3Y", 36) + preset("All", "all") +
    '<button type="button" class="zbtn" data-zoom="out" aria-label="Zoom out"' + (isAll ? " disabled" : "") + ">−</button>" +
    '<button type="button" class="zbtn" data-zoom="in" aria-label="Zoom in"' +
      (span <= Math.min(WORTH_MIN, n) - 1 ? " disabled" : "") + ">+</button></div>";
}

// The whole history in miniature, with the visible window outlined: drag it to scroll,
// tap outside it to jump there.
function worthOverview(W, all, win) {
  var OH = 34, pw = W - WORTH_ML - WORTH_MR, n = all.length;
  var nets = all.map(function (p) { return p.net; });
  var lo = Math.min.apply(null, nets), hi = Math.max.apply(null, nets), range = hi - lo || 1;
  var X = function (i) { return WORTH_ML + (i / (n - 1)) * pw; };
  var Y = function (v) { return 4 + (OH - 8) * (1 - (v - lo) / range); };
  var line = all.map(function (p, i) { return X(i).toFixed(1) + "," + Y(p.net).toFixed(1); }).join(" L");
  var x1 = X(win.from), x2 = X(win.to);
  return '<svg class="ov" viewBox="0 0 ' + W + " " + OH + '" role="group" ' +
    'aria-label="All months. Drag the outlined window to scroll the trend.">' +
    '<path d="M' + line + '" fill="none" stroke="var(--tx3)" stroke-width="1.5" stroke-linejoin="round"></path>' +
    '<rect x="' + WORTH_ML + '" y="0" width="' + Math.max(0, x1 - WORTH_ML).toFixed(1) + '" height="' + OH +
      '" fill="var(--bg)" opacity="0.6"></rect>' +
    '<rect x="' + x2.toFixed(1) + '" y="0" width="' + Math.max(0, W - WORTH_MR - x2).toFixed(1) + '" height="' + OH +
      '" fill="var(--bg)" opacity="0.6"></rect>' +
    '<rect class="ov-win" x="' + x1.toFixed(1) + '" y="1" width="' + Math.max(2, x2 - x1).toFixed(1) +
      '" height="' + (OH - 2) + '" rx="3" fill="var(--accent-tint)" fill-opacity="0.35" stroke="var(--accent)" stroke-width="1.5"></rect>' +
    "</svg>";
}

// Zoom and pan are handled once, on the container, because the chart inside it is redrawn
// on every step: a listener on the svg would be thrown away with it.
function bindWorthChart(el) {
  if (el._worthBound) return;
  el._worthBound = true;

  function repaint(focus) {
    paintWorth(el);
    if (focus) { var f = el.querySelector(focus); if (f && !f.disabled) f.focus(); }
  }
  function plotFrac(svg, clientX) {
    var r = svg.getBoundingClientRect();
    if (!r.width) return 0.5;
    var vbW = vbWidth(svg);
    var x = (clientX - r.left) / r.width * vbW;
    return Math.max(0, Math.min(1, (x - WORTH_ML) / (vbW - WORTH_ML - WORTH_MR)));
  }
  function target(e, sel) { return e.target && e.target.closest ? e.target.closest(sel) : null; }

  el.addEventListener("click", function (e) {
    var b = target(e, "[data-zoom]");
    if (!b || b.disabled) return;
    var z = b.getAttribute("data-zoom");
    if (z === "in") worthZoom(0.7, 0.5);
    else if (z === "out") worthZoom(1 / 0.7, 0.5);
    else worthPreset(z === "all" ? "all" : parseInt(z, 10));
    repaint('[data-zoom="' + z + '"]');
  });

  // Ctrl+wheel (which is also how a trackpad pinch arrives) zooms; sideways scroll pans.
  // Plain vertical wheel is left alone, so scrolling the page never gets caught on a chart.
  el.addEventListener("wheel", function (e) {
    var svg = target(e, "svg.chart");
    if (!svg) return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      worthZoom(e.deltaY > 0 ? 1.2 : 1 / 1.2, plotFrac(svg, e.clientX));
      repaint();
    } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      e.preventDefault();
      var d = e.deltaX || e.deltaY;
      worthPan(d > 0 ? 1 : -1);
      repaint();
    }
  }, { passive: false });

  el.addEventListener("dblclick", function (e) {
    if (!target(e, "svg.chart")) return;
    worthPreset("all");
    repaint();
  });

  el.addEventListener("keydown", function (e) {
    if (!target(e, "svg.chart")) return;
    if (e.key === "+" || e.key === "=") worthZoom(0.7, 0.5);
    else if (e.key === "-" || e.key === "_") worthZoom(1 / 0.7, 0.5);
    else return;
    e.preventDefault();
    repaint("svg.chart");
  });

  // One finger (or the mouse) drags the chart; two fingers pinch it; the strip below moves
  // the window directly.
  var pointers = {}, drag = null, pinch = null, strip = null;
  function count() { return Object.keys(pointers).length; }
  function dist() {
    var p = Object.keys(pointers).map(function (k) { return pointers[k]; });
    return Math.abs(p[0].x - p[1].x) || 1;
  }
  function stripIndex(svg, clientX) {
    return plotFrac(svg, clientX) * (worthAll.length - 1);
  }

  el.addEventListener("pointerdown", function (e) {
    if (e.pointerType === "mouse" && e.button) return;
    var ov = target(e, "svg.ov"), svg = target(e, "svg.chart");
    if (!ov && !svg) return;
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    if (el.setPointerCapture) { try { el.setPointerCapture(e.pointerId); } catch (x) { /* not capturable */ } }

    if (ov) {
      var w = worthWindow(), idx = stripIndex(ov, e.clientX);
      var inside = idx >= w.from && idx <= w.to;
      strip = { svg: ov, span: w.to - w.from, offset: inside ? idx - (w.from + w.to) / 2 : 0 };
      if (!inside) {
        var f = Math.round(idx - strip.span / 2);
        setWorthWindow(f, f + strip.span);
        repaint();
      }
      return;
    }
    if (count() === 2) {
      var w2 = worthWindow();
      pinch = { d0: dist(), from: w2.from, to: w2.to, svg: svg };
      drag = null;
    } else {
      var w1 = worthWindow(), r = svg.getBoundingClientRect();
      var plotPx = r.width * (vbWidth(svg) - WORTH_ML - WORTH_MR) / vbWidth(svg);
      drag = { x0: e.clientX, from: w1.from, to: w1.to, perMonth: plotPx ? plotPx / (w1.to - w1.from) : 0, moved: false };
    }
  });

  el.addEventListener("pointermove", function (e) {
    if (!pointers[e.pointerId]) return;
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };

    if (strip) {
      var c = stripIndex(strip.svg, e.clientX) - strip.offset;
      var f = Math.round(c - strip.span / 2);
      var before = worthWindow().from;
      setWorthWindow(f, f + strip.span);
      if (worthWindow().from !== before) { el.classList.add("zdrag"); repaint(); }
      return;
    }
    if (pinch && count() === 2) {
      var span0 = pinch.to - pinch.from;
      var next = Math.max(1, Math.round(span0 * pinch.d0 / dist()));
      var mid = pinch.from + span0 / 2;
      setWorthWindow(Math.round(mid - next / 2), Math.round(mid - next / 2) + next);
      el.classList.add("zdrag");
      repaint();
      return;
    }
    if (drag && drag.perMonth) {
      var dx = e.clientX - drag.x0;
      if (!drag.moved && Math.abs(dx) < 4) return;
      drag.moved = true;
      var shift = -Math.round(dx / drag.perMonth);
      var w = worthWindow();
      if (drag.from + shift !== w.from) {
        el.classList.add("zdrag");
        setWorthWindow(drag.from + shift, drag.to + shift);
        repaint();
      }
    }
  });

  function release(e) {
    delete pointers[e.pointerId];
    if (count() < 2) pinch = null;
    if (!count()) { drag = null; strip = null; el.classList.remove("zdrag"); }
  }
  el.addEventListener("pointerup", release);
  el.addEventListener("pointercancel", release);

  // A rotated phone or a resized window changes the shape the chart is drawn for.
  var resizeTimer = null;
  window.addEventListener("resize", function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { if (worthAll.length > 1) paintWorth(el); }, 150);
  });
}

function paintWorth(el) {
  var win = worthWindow();
  var pts = worthAll.slice(win.from, win.to + 1);
  // A phone gets a taller, narrower drawing, so the text stays readable and the lines have
  // room. Drawn at desktop shape and shrunk, the labels came out about 4px high.
  var narrow = el.clientWidth && el.clientWidth < 520;
  var W = narrow ? 360 : 720, H = narrow ? 300 : 240, ml = WORTH_ML, mr = WORTH_MR, mt = 12, mb = 28;
  var pw = W - ml - mr, ph = H - mt - mb;

  // Assets above the line, liabilities below it, net worth between them. Three shapes of
  // the same month, so a rise can be read as growth or as debt paid down.
  var vals = pts.map(function (p) { return p.net; })
    .concat(pts.map(function (p) { return p.assets; }))
    .concat(pts.map(function (p) { return -p.liabilities; }));
  var lo = Math.min.apply(null, vals.concat([0]));
  var hi = Math.max.apply(null, vals.concat([0]));
  if (hi === lo) { hi = lo + 1; }
  var pad = (hi - lo) * 0.12;
  lo -= pad; hi += pad;

  var X = function (i) { return ml + (pts.length === 1 ? pw / 2 : (i / (pts.length - 1)) * pw); };
  var Y = function (v) { return mt + ph - ((v - lo) / (hi - lo)) * ph; };

  var body = "";
  [lo, (lo + hi) / 2, hi].forEach(function (t) {
    var y = Y(t);
    body += '<line class="gridline" x1="' + ml + '" y1="' + y.toFixed(1) + '" x2="' + (W - mr) +
      '" y2="' + y.toFixed(1) + '"></line>';
    body += '<text class="axis-t" x="' + (ml - 8) + '" y="' + (y + 3.5).toFixed(1) +
      '" text-anchor="end">' + esc(shortRM(t)) + "</text>";
  });
  if (lo < 0 && hi > 0) {
    body += '<line x1="' + ml + '" y1="' + Y(0).toFixed(1) + '" x2="' + (W - mr) + '" y2="' + Y(0).toFixed(1) +
      '" stroke="currentColor" stroke-width="1" opacity="0.35"></line>';
  }

  function band(valueOf, fill) {
    var top = pts.map(function (p, i) { return X(i).toFixed(1) + "," + Y(valueOf(p)).toFixed(1); }).join(" L");
    return '<path d="M' + top + " L" + X(pts.length - 1).toFixed(1) + "," + Y(0).toFixed(1) +
      " L" + X(0).toFixed(1) + "," + Y(0).toFixed(1) + '" fill="' + fill + '" stroke="none"></path>';
  }
  body += band(function (p) { return p.assets; }, "var(--accent-tint)");
  body += band(function (p) { return -p.liabilities; }, "var(--bad-tint)");

  var d = pts.map(function (p, i) { return X(i).toFixed(1) + "," + Y(p.net).toFixed(1); }).join(" L");
  body += '<path d="M' + d + '" fill="none" stroke="var(--accent)" stroke-width="2" ' +
    'stroke-linejoin="round" stroke-linecap="round"></path>';

  // A carried-forward month is drawn hollow, so the chart shows which points are
  // estimates rather than entries.
  pts.forEach(function (p, i) {
    var cx = X(i).toFixed(1), cy = Y(p.net).toFixed(1);
    body += p.partial
      ? '<circle cx="' + cx + '" cy="' + cy + '" r="3.4" fill="var(--bg)" stroke="var(--warn)" stroke-width="2"></circle>'
      : '<circle cx="' + cx + '" cy="' + cy + '" r="3" fill="var(--accent)"></circle>';
  });

  var step = Math.max(1, Math.ceil(pts.length / 6));
  pts.forEach(function (p, i) {
    if (i % step !== 0 && i !== pts.length - 1) return;
    body += '<text class="axis-t" x="' + X(i).toFixed(1) + '" y="' + (H - 8) +
      '" text-anchor="middle">' + esc(monthLabel(p.period)) + "</text>";
  });

  el.innerHTML = worthControls(win) + '<svg class="chart" viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="xMidYMid meet" ' +
    'role="img" aria-label="Net worth, with assets and liabilities as bands">' + body + "</svg>" +
    '<div class="legend"><span class="lg"><span class="lgd" style="background:var(--accent)"></span>' +
    "Net worth</span>" +
    '<span class="lg"><span class="lgd" style="background:var(--accent-tint)"></span>Assets</span>' +
    '<span class="lg"><span class="lgd" style="background:var(--bad-tint)"></span>Liabilities</span>' +
    (pts.some(function (p) { return p.partial; })
      ? '<span class="lg"><span class="lgd" style="border:2px solid var(--warn);background:var(--bg)"></span>' +
        "Carried forward</span>"
      : "") + "</div>" + worthOverview(W, worthAll, win);

  // Point at a month to read it: net worth, assets, liabilities and the move since last month.
  var svgLabel = el.querySelector("svg.chart");
  svgLabel.setAttribute("aria-label", svgLabel.getAttribute("aria-label") +
    ". Use the arrow keys to read each month.");
  WM.attachHover(el, {
    plot: { top: mt, bottom: mt + ph },
    points: pts.map(function (p, i) {
      return {
        x: X(i),
        html: worthTip(p, i ? pts[i - 1] : null),
        markers: [
          { y: Y(p.assets), colour: "var(--accent)" },
          { y: Y(p.net), colour: "var(--accent)", hollow: p.partial },
          { y: Y(-p.liabilities), colour: "var(--bad)" }
        ]
      };
    })
  });
}

function longMonth(period) {
  var names = ["January", "February", "March", "April", "May", "June", "July", "August",
    "September", "October", "November", "December"];
  return WM.isPeriod(period) ? names[parseInt(period.slice(5, 7), 10) - 1] + " " + period.slice(0, 4) : esc(period);
}

// The tooltip for one month. A month that rests on carried-forward figures says so in a
// sentence, as well as with the asterisk: colour or a mark alone is not enough.
function worthTip(p, prev) {
  var change = WM.changeBetween(prev, p);
  var mark = p.partial ? '<span class="stale-mark">*</span>' : "";
  var moved = "";
  if (change) {
    var up = change.delta >= 0;
    moved = '<div class="hv-row"><span>Since last month</span><b class="' + (up ? "up" : "dn") + '">' +
      (up ? "▲ " : "▼ ") + esc(fmtRM(Math.abs(change.delta))) +
      (change.pct === null ? "" : " · " + esc(Math.abs(change.pct).toFixed(1)) + "%") + "</b></div>";
  }
  return '<div class="hv-h">' + esc(longMonth(p.period)) + "</div>" +
    '<div class="hv-row"><span><i class="hv-sw" style="background:var(--accent)"></i>Net worth</span><b>' +
      esc(fmtRM(p.net)) + mark + "</b></div>" +
    '<div class="hv-row"><span><i class="hv-sw" style="background:var(--accent-tint)"></i>Assets</span><b>' +
      esc(fmtRM(p.assets)) + "</b></div>" +
    '<div class="hv-row"><span><i class="hv-sw" style="background:var(--bad-tint)"></i>Liabilities</span><b>' +
      esc(fmtRM(p.liabilities)) + "</b></div>" +
    moved +
    (p.partial ? '<div class="hv-note">* Includes figures carried forward from an earlier month.</div>' : "");
}

// Privacy mode (js/privacy.js): every amount is formatted through these, so hiding them here
// hides them in text, tooltips, axes and labels alike. `concealed` is for the few figures
// that are not money-formatted but give an amount away (units held, a unit price).
function concealed(text) {
  return WM.privacyOn() ? WM.HIDDEN_FIGURE : text;
}

function shortRM(n) {
  if (WM.privacyOn()) return "RM " + WM.HIDDEN_FIGURE;
  var abs = Math.abs(n);
  var sign = n < 0 ? "−" : "";
  if (abs >= 1000000) return sign + "RM " + (abs / 1000000).toFixed(1) + "m";
  if (abs >= 1000) return sign + "RM " + Math.round(abs / 1000) + "k";
  return sign + "RM " + Math.round(abs);
}

// ---- forecast --------------------------------------------------------------

// Theme-aware: CSS custom properties defined per theme in css/app.css.
var SCENARIO_COLOURS = { Conservative: "var(--warn)", Base: "var(--accent)", Optimistic: "var(--c5)" };

function scenarioColour(name, i) {
  return SCENARIO_COLOURS[name] || sliceColour(i);
}

// Defaults live in memory until the owner actually edits one. Writing them to the store
// on render would stamp three records the owner never created, and the import guard
// would then rightly report that an incoming file was about to discard them — turning
// every cross-device import into a false alarm. Rendering must not mutate state.
var defaultScenarioCache = null;

function activeScenarios() {
  var stored = WM.live(state.scenarios);
  if (stored.length) return stored;
  if (!defaultScenarioCache) defaultScenarioCache = WM.defaultScenarios(deviceId);
  return defaultScenarioCache;
}

// Called only from the editor: the moment the owner changes an assumption, the whole set
// becomes their data and is persisted with the ids already on screen.
function materialiseScenarios() {
  if (WM.live(state.scenarios).length) return;
  state.scenarios = state.scenarios.concat(activeScenarios());
}

function renderForecast() {
  var months = parseInt($("horizon").value, 10) || 120;
  var real = $("realTerms").checked;
  var projections = WM.projectAll(state, months, null, activeScenarios());

  if (!projections.length || !projections[0].points.length || projections[0].openingNet === 0) {
    $("forecastKpis").innerHTML = "";
    $("forecastChart").innerHTML = '<div class="note" style="text-align:center;padding:30px 0">' +
      "Record a month first — a projection needs somewhere to start from.</div>";
    $("forecastLegend").innerHTML = "";
    $("assumptions").innerHTML = "";
    return;
  }

  function shown(p, pt) {
    return real ? WM.inRealTerms(pt.net, p.assumptions.inflationPct, pt.monthsAhead) : pt.net;
  }

  var range = WM.rangeAt(projections, months);
  var years = Math.round(months / 12);

  // The headline is a RANGE, never one figure (R3). A single number here would read as
  // a prediction no matter how it were labelled.
  $("forecastKpis").innerHTML =
    '<div class="kpi"><div class="k">In ' + years + " years, between</div><div class=\"v\">" +
      esc(fmtRM(projections.map(function (p) { return shown(p, p.points[months]); })
        .reduce(function (a, b) { return Math.min(a, b); }))) + "</div>" +
      '<div class="d neu">and ' + esc(fmtRM(projections.map(function (p) { return shown(p, p.points[months]); })
        .reduce(function (a, b) { return Math.max(a, b); }))) + "</div></div>" +
    '<div class="kpi"><div class="k">Today</div><div class="v">' +
      esc(fmtRM(projections[0].openingNet)) + "</div></div>" +
    '<div class="kpi"><div class="k">Spread</div><div class="v">' + esc(fmtRM(range.spread)) +
      '</div><div class="d neu">between scenarios</div></div>' +
    (real ? '<div class="kpi"><div class="k">Shown in</div><div class="v" style="font-size:17px">Today\'s money</div>' +
      '<div class="d neu">inflation-adjusted</div></div>' : "");

  drawForecastChart(projections, months, real);

  $("assumptions").innerHTML = projections.map(function (p, i) {
    var sc = WM.byId(state.scenarios, p.scenarioId);
    var g = p.assumptions.growth;
    return '<div class="acct"><div class="acct-h">' +
      '<span class="lgd" style="background:' + scenarioColour(p.scenarioName, i) + '"></span>' +
      '<span class="acct-n">' + esc(p.scenarioName) + "</span>" +
      '<div class="spacer"></div>' +
      '<span class="wv">' + esc(fmtRM(shown(p, p.points[months]))) + "</span>" +
      '<button class="btn sm" data-edit-scenario="' + esc(p.scenarioId) + '">Edit</button></div>' +
      '<div class="prev">Cash ' + esc(String(g.cash || 0)) + "% · Investments " + esc(String(g.investment || 0)) +
      "% · Retirement " + esc(String(g.retirement || 0)) + "% · Inflation " +
      esc(String(p.assumptions.inflationPct)) + "%" +
      (p.assumptions.monthlyContribution ? " · Adding " + esc(fmtRM(p.assumptions.monthlyContribution)) + "/month" : "") +
      "</div></div>";
  }).join("");

  bindAll("[data-edit-scenario]", "data-edit-scenario", openScenario);
}

// Historical actuals continuing into the projected range (FR-6.5). Actuals are drawn
// solid, projections dashed, so the eye can tell recorded fact from arithmetic.
function drawForecastChart(projections, months, real) {
  var history = WM.series(state, WM.currentPeriod()).slice(-24);
  var W = 720, H = 260, ml = 62, mr = 12, mt = 12, mb = 28;
  var pw = W - ml - mr, ph = H - mt - mb;

  var histLen = history.length;
  var total = histLen + months;
  var all = [];
  history.forEach(function (h) { all.push(h.net); });
  projections.forEach(function (p) {
    p.points.forEach(function (pt) {
      all.push(real ? WM.inRealTerms(pt.net, p.assumptions.inflationPct, pt.monthsAhead) : pt.net);
    });
  });

  var lo = Math.min.apply(null, all.concat([0]));
  var hi = Math.max.apply(null, all.concat([0]));
  if (hi === lo) hi = lo + 1;
  var pad = (hi - lo) * 0.08;
  lo -= pad; hi += pad;

  var X = function (i) { return ml + (total <= 1 ? pw / 2 : (i / (total - 1)) * pw); };
  var Y = function (v) { return mt + ph - ((v - lo) / (hi - lo)) * ph; };

  var body = "";
  [lo, (lo + hi) / 2, hi].forEach(function (t) {
    var y = Y(t);
    body += '<line class="gridline" x1="' + ml + '" y1="' + y.toFixed(1) + '" x2="' + (W - mr) +
      '" y2="' + y.toFixed(1) + '"></line>' +
      '<text class="axis-t" x="' + (ml - 8) + '" y="' + (y + 3.5).toFixed(1) +
      '" text-anchor="end">' + esc(shortRM(t)) + "</text>";
  });

  // The boundary between what happened and what is merely assumed.
  if (histLen > 0) {
    var bx = X(histLen - 1);
    body += '<line x1="' + bx.toFixed(1) + '" y1="' + mt + '" x2="' + bx.toFixed(1) + '" y2="' + (mt + ph) +
      '" stroke="var(--line2)" stroke-width="1"></line>' +
      '<text class="axis-t" x="' + (bx + 5).toFixed(1) + '" y="' + (mt + 10) + '">projected →</text>';
  }

  if (histLen > 1) {
    body += '<path d="M' + history.map(function (h, i) {
      return X(i).toFixed(1) + "," + Y(h.net).toFixed(1);
    }).join(" L") + '" fill="none" stroke="var(--tx)" stroke-width="2"></path>';
  }

  projections.forEach(function (p, idx) {
    var d = p.points.map(function (pt, i) {
      var v = real ? WM.inRealTerms(pt.net, p.assumptions.inflationPct, pt.monthsAhead) : pt.net;
      return X(Math.max(0, histLen - 1) + i).toFixed(1) + "," + Y(v).toFixed(1);
    });
    body += '<path d="M' + d.join(" L") + '" fill="none" stroke="' +
      scenarioColour(p.scenarioName, idx) + '" stroke-width="2" stroke-dasharray="5 4"></path>';
  });

  $("forecastChart").innerHTML = '<svg class="chart" viewBox="0 0 ' + W + " " + H +
    '" preserveAspectRatio="xMidYMid meet" role="img" ' +
    'aria-label="Net worth recorded to date, continuing into three projected scenarios. ' +
    'Use the arrow keys to read each month.">' +
    body + "</svg>";

  // A projection is a range, never one number, so pointing at a future month reads every
  // scenario side by side and says outright that they are assumptions.
  var lastPeriod = histLen ? history[histLen - 1].period : WM.currentPeriod();
  var offset = Math.max(0, histLen - 1);
  var hoverPts = [];
  for (var hi2 = 0; hi2 < total; hi2++) {
    (function (i) {
      var recorded = i < histLen;
      var k = i - offset;
      var period = recorded ? history[i].period : (function () {
        var p = lastPeriod;
        for (var s = 0; s < k; s++) p = WM.nextPeriod(p);
        return p;
      })();
      function val(p, pt) { return real ? WM.inRealTerms(pt.net, p.assumptions.inflationPct, pt.monthsAhead) : pt.net; }
      hoverPts.push({
        x: X(i),
        markers: function () {
          if (recorded) return [{ y: Y(history[i].net), colour: "var(--tx)" }];
          return projections.filter(function (p) { return p.points[k]; }).map(function (p, idx) {
            return { y: Y(val(p, p.points[k])), colour: scenarioColour(p.scenarioName, idx) };
          });
        },
        html: function () {
          var h = '<div class="hv-h">' + esc(longMonth(period)) + (recorded ? "" : " · projected") + "</div>";
          if (recorded) {
            return h + '<div class="hv-row"><span><i class="hv-sw" style="background:var(--tx)"></i>Recorded</span><b>' +
              esc(fmtRM(history[i].net)) + (history[i].partial ? '<span class="stale-mark">*</span>' : "") + "</b></div>" +
              (history[i].partial ? '<div class="hv-note">* Includes figures carried forward from an earlier month.</div>' : "");
          }
          var rows = projections.filter(function (p) { return p.points[k]; }).map(function (p, idx) {
            return '<div class="hv-row"><span><i class="hv-sw" style="background:' + scenarioColour(p.scenarioName, idx) +
              '"></i>' + esc(p.scenarioName) + "</span><b>" + esc(fmtRM(val(p, p.points[k]))) + "</b></div>";
          }).join("");
          return h + rows + '<div class="hv-note hv-plain">' + (real ? "In today's money. " : "") +
            "Projected from your assumptions, not a promise.</div>";
        }
      });
    })(hi2);
  }
  WM.attachHover($("forecastChart"), { plot: { top: mt, bottom: mt + ph }, points: hoverPts });

  $("forecastLegend").innerHTML = '<div class="legend">' +
    '<span class="lg"><span class="lgd" style="background:var(--tx)"></span>Recorded</span>' +
    projections.map(function (p, i) {
      return '<span class="lg"><span class="lgd" style="background:' + scenarioColour(p.scenarioName, i) +
        '"></span>' + esc(p.scenarioName) + " (projected)</span>";
    }).join("") + "</div>";
}

function openScenario(id) {
  editing.scenario = id;
  var sc = WM.byId(activeScenarios(), id);
  if (!sc) return;
  var g = sc.growthAssumptions || {};
  $("scenarioModalT").textContent = "Assumptions — " + sc.name;
  $("sc_cash").value = g.cash || 0;
  $("sc_inv").value = g.investment || 0;
  $("sc_ret").value = g.retirement || 0;
  $("sc_prop").value = g.property || 0;
  $("sc_infl").value = sc.inflationPct || 0;
  $("sc_contrib").value = WM.formatAmount(sc.monthlyContribution || 0);
  showErrors("scenarioErr", []);
  openModal("scenarioModal");
}

// ---- tax relief (S6) -------------------------------------------------------

function renderRelief() {
  var years = WM.yearsWithContributions(state);
  var sel = $("taxYear");
  var current = String(new Date().getFullYear());
  if (!years.length) years = [current];

  var chosen = sel.value && years.indexOf(sel.value) !== -1 ? sel.value : years[0];
  sel.innerHTML = years.map(function (y) {
    return '<option value="' + esc(y) + '"' + (y === chosen ? " selected" : "") + ">" + esc(y) + "</option>";
  }).join("");

  var t = WM.totalsFor(state, chosen);

  if (!t.lines.length) {
    $("reliefList").innerHTML = '<div class="card"><div class="empty">' +
      '<div class="et">Nothing tagged for ' + esc(chosen) + "</div>" +
      '<div class="es">Tag a holding with a relief category when editing it, then record its contributions on the Month tab.</div></div></div>';
  } else {
    $("reliefList").innerHTML = '<div class="card">' + t.lines.map(function (l) {
      var over = l.overLimit;
      return '<div class="wline"><div class="wn">' + esc(l.label) +
        '<div class="ws">' + esc(fmtRM(l.contributed)) + " paid in" +
        (l.withdrawn ? ", less " + esc(fmtRM(l.withdrawn)) + " withdrawn" : "") +
        (l.limit ? " · limit " + esc(fmtRM(l.limit)) : " · no limit set") +
        (l.headroom !== null && !over && l.headroom > 0 ? " · " + esc(fmtRM(l.headroom)) + " headroom" : "") +
        "</div></div>" +
        '<div class="wv' + (over ? " stale" : "") + '">' + esc(fmtRM(l.claimable)) +
        (over ? '<span class="stale-mark" title="capped at the limit">*</span>' : "") + "</div></div>";
    }).join("") +
      '<div class="subtot"><span>Total to claim</span><span class="wv">' +
      esc(fmtRM(t.totalClaimable)) + "</span></div>" +
      (t.totalContributed > t.totalClaimable
        ? '<div class="prev">* ' + esc(fmtRM(t.totalContributed)) + " was contributed; the rest sits above the limits set below.</div>"
        : "") +
      "</div>";
  }

  $("reliefLimits").innerHTML = WM.CATEGORIES.map(function (c) {
    return '<div class="fitem"><label class="fl" for="lim_' + esc(c.key) + '">' + esc(c.label) + "</label>" +
      '<input type="text" inputmode="decimal" id="lim_' + esc(c.key) + '" value="' +
      esc(WM.formatAmount(WM.limitFor(state, c.key))) + '">' +
      '<div class="prev">' + esc(c.note) + "</div></div>";
  }).join("");
}

$("saveLimitsBtn").onclick = function () {
  var limits = {};
  var bad = null;
  WM.CATEGORIES.forEach(function (c) {
    var parsed = WM.parseAmount($("lim_" + c.key).value);
    if (parsed.error) bad = c.label;
    limits[c.key] = parsed.value === null ? 0 : parsed.value;
  });
  if (bad) { toast(bad + " limit must be a number"); return; }
  state.settings.reliefLimits = limits;
  commit();
  toast("Limits saved");
};

$("taxYear").onchange = renderRelief;

// ---- importing a balance sheet (FR-10.1 - 10.6) ----------------------------
//
// Extraction proposes, the owner confirms. Reading a file changes nothing; what it found
// is shown as a review table with every guess editable, and only the Import button writes.
//
// The undo (FR-10.4) is a snapshot of the whole store taken immediately before applying,
// held in memory. Reversing 772 valuations by computing inverses would have to be right
// about every one of them; restoring a copy is right by construction. It does not survive
// a reload, and the UI says so rather than implying a permanence it does not have — the
// connected data file's own version history is the longer-lived backstop.
var pendingImport = null;      // the analysis awaiting confirmation
var importUndo = null;         // { state, summary } captured at the moment of import

function resetReview() {
  pendingImport = null;
  $("reviewSec").style.display = "none";
  $("reviewRows").innerHTML = "";
  $("reviewSummary").innerHTML = "";
  $("reviewProblems").innerHTML = "";
}

// FileReader rather than file.text() / file.arrayBuffer(): the newer methods are absent
// from older Safari, which is one of the browsers this app has to degrade to, and absent
// from jsdom, which means the import path could not be tested through the real picker at
// all. One API that works everywhere beats two that mostly do.
function readFile(file, as) {
  return new Promise(function (resolve, reject) {
    var reader = new FileReader();
    reader.onload = function () { resolve(reader.result); };
    reader.onerror = function () {
      reject(reader.error || new Error("The file could not be read"));
    };
    if (as === "buffer") reader.readAsArrayBuffer(file);
    else reader.readAsText(file);
  });
}

$("sheetPickBtn").onclick = function () { $("sheetFileIn").click(); };

$("sheetFileIn").onchange = function (e) {
  var file = e.target.files && e.target.files[0];
  if (!file) return;
  $("sheetFileIn").value = "";
  $("sheetStatus").innerHTML = '<div class="prev">Reading ' + esc(file.name) + "…</div>";

  var isCsv = /\.csv$/i.test(file.name) || file.type === "text/csv";
  var read = isCsv
    ? readFile(file, "text").then(function (text) { return WM.parseCsvGrid(text); })
    : readFile(file, "buffer").then(function (buf) { return WM.readWorkbook(new Uint8Array(buf)); });

  read.then(function (grid) {
    var analysis = WM.analyseSheet(grid, state);
    if (!analysis.ok) {
      $("sheetStatus").innerHTML = '<div class="warnbox" style="margin-top:12px">' +
        esc(analysis.reason) + "</div>";
      return;
    }
    analysis.fileName = file.name;
    pendingImport = analysis;
    $("sheetStatus").innerHTML = "";
    renderReview();
    // Guarded: scrolling is a convenience, and an environment without layout throwing
    // here would land in the catch below and report a successful read as a failed one.
    var sec = $("reviewSec");
    if (sec.scrollIntoView) sec.scrollIntoView({ block: "start" });
  }).catch(function (err) {
    // A file that cannot be read is named, with the reason, rather than failing quietly.
    $("sheetStatus").innerHTML = '<div class="warnbox" style="margin-top:12px">' +
      esc(file.name) + " could not be read: " + esc(err && err.message ? err.message : String(err)) +
      "</div>";
    console.error("Sheet import failed:", err);
  });
};

function importTotals(a) {
  var t = { rows: 0, added: 0, updated: 0, unchanged: 0 };
  a.proposals.forEach(function (p) {
    if (!p.include) return;
    t.rows++;
    if (!p.diff) return;
    t.added += p.diff.added;
    t.updated += p.diff.updated;
    t.unchanged += p.diff.unchanged;
  });
  return t;
}

function renderReview() {
  var a = pendingImport;
  if (!a) { resetReview(); return; }
  $("reviewSec").style.display = "";

  var t = importTotals(a);
  var recon = a.reconciliation;

  // The reconciliation verdict leads, because it is the one thing that says whether the
  // file was read correctly at all.
  var verdict = recon.ok
    ? '<div class="kpi"><div class="k">Checks against its own totals</div>' +
      '<div class="v" style="font-size:16px;color:var(--good)">Adds up</div>' +
      '<div class="d neu">' + recon.checks.length + " total" +
      (recon.checks.length === 1 ? "" : "s") + " re-added and matched</div></div>"
    : '<div class="kpi"><div class="k">Checks against its own totals</div>' +
      '<div class="v" style="font-size:16px;color:var(--bad)">Does not add up</div>' +
      '<div class="d neu">' + recon.failed.length + " total" +
      (recon.failed.length === 1 ? "" : "s") + " disagree</div></div>";

  $("reviewSummary").innerHTML = '<div class="kpis">' + verdict +
    '<div class="kpi"><div class="k">Line items</div><div class="v">' + t.rows +
    '</div><div class="d neu">of ' + a.proposals.length + " found</div></div>" +
    '<div class="kpi"><div class="k">Months</div><div class="v">' + a.periods.length +
    '</div><div class="d neu">' + esc(a.periods[0]) + " to " +
    esc(a.periods[a.periods.length - 1]) + "</div></div>" +
    '<div class="kpi"><div class="k">Figures</div><div class="v">' + (t.added + t.updated) +
    '</div><div class="d neu">' + t.added + " new, " + t.updated + " changed, " +
    t.unchanged + " already right</div></div></div>";

  var warn = "";
  if (!recon.ok) {
    warn += '<div class="warnbox" style="margin-top:12px"><b>This file does not add up.</b> ' +
      "Its own totals disagree with the lines beneath them, which usually means the sheet " +
      "was read wrongly &mdash; a shifted column, or a total mistaken for a line item. " +
      "Nothing is adjusted to make them agree. Check these before importing:<br>" +
      recon.failed.map(function (c) {
        var first = c.mismatches[0];
        return "&middot; <b>" + esc(c.label) + "</b> — " + c.mismatches.length + " month" +
          (c.mismatches.length === 1 ? "" : "s") + " differ, first at " + esc(first.period) +
          ": the sheet says " + esc(fmtRM(first.stated)) + ", its lines add to " +
          esc(fmtRM(first.summed)) + ".";
      }).join("<br>") + "</div>";
  }
  if (a.problems.length) {
    warn += '<div class="warnbox" style="margin-top:12px"><b>' + a.problems.length +
      " thing" + (a.problems.length === 1 ? "" : "s") + " could not be imported as " +
      (a.problems.length === 1 ? "a figure" : "figures") + ".</b> Nothing is dropped " +
      "silently:<br>" +
      a.problems.map(function (p) { return "&middot; " + esc(p.reason); }).join("<br>") +
      "</div>";
  }
  $("reviewProblems").innerHTML = warn;

  $("reviewRows").innerHTML = a.proposals.map(function (p, i) {
    var d = p.diff || { added: p.count, updated: 0, unchanged: 0, recordStatus: "new" };
    var badge = d.recordStatus === "existing"
      ? (d.updated ? '<span class="ibadge upd">updates</span>'
                   : '<span class="ibadge same">matches</span>')
      : '<span class="ibadge new">new</span>';

    var fields = "";
    if (p.kind === "holding") {
      fields =
        '<div><label class="fl" for="ii_' + i + '">Institution</label>' +
        '<input type="text" id="ii_' + i + '" data-imp="institutionName" data-i="' + i +
        '" value="' + esc(p.institutionName || "") + '"></div>' +
        '<div><label class="fl" for="ic_' + i + '">Kind of account</label>' +
        '<select id="ic_' + i + '" data-imp="accountClass" data-i="' + i + '">' +
        ["cash", "investment", "retirement", "other"].map(function (c) {
          return '<option value="' + c + '"' + (p.accountClass === c ? " selected" : "") +
            ">" + c.charAt(0).toUpperCase() + c.slice(1) + "</option>";
        }).join("") + "</select></div>";
    } else if (p.kind === "liability") {
      fields = '<div><label class="fl" for="il_' + i + '">Kind of debt</label>' +
        '<select id="il_' + i + '" data-imp="liabilityType" data-i="' + i + '">' +
        ["mortgage", "hire purchase", "personal loan", "credit card", "PTPTN",
         "ASB financing", "other"].map(function (c) {
          return '<option value="' + esc(c) + '"' + (p.liabilityType === c ? " selected" : "") +
            ">" + esc(c) + "</option>";
        }).join("") + "</select></div>";
    } else {
      fields = '<div><label class="fl" for="ia_' + i + '">Kind of asset</label>' +
        '<select id="ia_' + i + '" data-imp="assetClass" data-i="' + i + '">' +
        ["property", "vehicle", "valuable", "other"].map(function (c) {
          return '<option value="' + c + '"' + (p.assetClass === c ? " selected" : "") +
            ">" + c.charAt(0).toUpperCase() + c.slice(1) + "</option>";
        }).join("") + "</select></div>";
    }

    return '<div class="irow' + (p.include ? "" : " off") + '" data-row="' + i + '">' +
      '<div class="ihead">' +
      '<label class="chk"><input type="checkbox" data-imp="include" data-i="' + i + '"' +
      (p.include ? " checked" : "") + "></label>" +
      '<div class="iname">' + esc(p.label) +
      '<div class="isub">' + esc(p.category || "no category") + " &middot; " +
      p.count + " month" + (p.count === 1 ? "" : "s") +
      (d.updated ? " &middot; " + d.updated + " would change" : "") +
      (d.unchanged ? " &middot; " + d.unchanged + " already right" : "") +
      "</div></div>" + badge + "</div>" +
      '<div class="ifields">' +
      '<div><label class="fl" for="in_' + i + '">Name</label>' +
      '<input type="text" id="in_' + i + '" data-imp="name" data-i="' + i +
      '" value="' + esc(p.name) + '"></div>' +
      '<div><label class="fl" for="ik_' + i + '">Import as</label>' +
      '<select id="ik_' + i + '" data-imp="kind" data-i="' + i + '">' +
      ["holding", "asset", "liability"].map(function (k) {
        return '<option value="' + k + '"' + (p.kind === k ? " selected" : "") + ">" +
          (k === "holding" ? "Holding" : k === "asset" ? "Physical asset" : "Liability") +
          "</option>";
      }).join("") + "</select></div>" + fields + "</div></div>";
  }).join("");
}

// Edits are delegated, so the table can be rebuilt without rewiring every control.
$("reviewRows").onchange = function (e) {
  var el = e.target;
  var field = el.getAttribute && el.getAttribute("data-imp");
  if (!field || !pendingImport) return;
  var p = pendingImport.proposals[parseInt(el.getAttribute("data-i"), 10)];
  if (!p) return;

  if (field === "include") {
    p.include = el.checked;
    // Only the affected row's dimming and the summary change, so the table is not rebuilt
    // underneath the owner mid-edit.
    var row = el.closest ? el.closest(".irow") : null;
    if (row) row.classList.toggle("off", !p.include);
    var t = importTotals(pendingImport);
    var v = $("reviewSummary").querySelectorAll(".kpi .v");
    if (v[1]) v[1].textContent = String(t.rows);
    if (v[3]) v[3].textContent = String(t.added + t.updated);
    return;
  }

  if (field === "name") {
    p.name = el.value.trim();
    // Renaming changes what it would match in the store, so the diff is recomputed.
    p.diff = WM.diffProposal(state, p);
    renderReview();
    return;
  }
  if (field === "kind") {
    p.kind = el.value;
    if (p.kind === "holding" && !p.accountClass) p.accountClass = "other";
    if (p.kind === "liability" && !p.liabilityType) p.liabilityType = "other";
    if (p.kind === "asset" && !p.assetClass) p.assetClass = "other";
    p.diff = WM.diffProposal(state, p);
    renderReview();
    return;
  }
  p[field] = el.value;
};

$("reviewAllBtn").onclick = function () {
  if (!pendingImport) return;
  pendingImport.proposals.forEach(function (p) { p.include = true; });
  renderReview();
};
$("reviewNoneBtn").onclick = function () {
  if (!pendingImport) return;
  pendingImport.proposals.forEach(function (p) { p.include = false; });
  renderReview();
};

function cancelReview() {
  resetReview();
  $("sheetStatus").innerHTML = '<div class="prev">Import cancelled. Nothing was changed.</div>';
}
$("reviewCancelBtn").onclick = cancelReview;
$("reviewCancelBtn2").onclick = cancelReview;

$("reviewConfirmBtn").onclick = function () {
  if (!pendingImport) return;
  var chosen = pendingImport.proposals.filter(function (p) { return p.include; });
  if (!chosen.length) { toast("Nothing is ticked to import"); return; }
  var unnamed = chosen.filter(function (p) { return !p.name; });
  if (unnamed.length) { toast("Every line being imported needs a name"); return; }

  // The snapshot is taken before a single record is written, and is what Undo restores.
  var snapshot = JSON.parse(JSON.stringify(state));
  var summary = WM.applyImport(state, pendingImport.proposals, deviceId,
    { keepNotes: $("reviewKeepNotes").checked });

  importUndo = { state: snapshot, summary: summary, fileName: pendingImport.fileName };
  resetUndo();
  resetReview();
  commit();

  var parts = [];
  if (summary.valuationsAdded) parts.push(summary.valuationsAdded + " added");
  if (summary.valuationsUpdated) parts.push(summary.valuationsUpdated + " changed");
  if (summary.valuationsUnchanged) parts.push(summary.valuationsUnchanged + " already right");
  toast("Imported " + summary.rows + " line" + (summary.rows === 1 ? "" : "s") +
    (parts.length ? " — " + parts.join(", ") : ""));
};

$("undoImportBtn").onclick = function () {
  if (!importUndo) return;
  // Restoring the snapshot wholesale is the reversal. Anything entered by hand since the
  // import would go with it, which is why the button says so and disappears once used.
  state = importUndo.state;
  resetUndo();
  var undone = importUndo.summary;
  importUndo = null;
  commit();
  toast("Import undone — " + undone.rows + " line" + (undone.rows === 1 ? "" : "s") +
    " rolled back");
};

// ---- CSV round trip (FR-7.7) -----------------------------------------------
//
// The other half of Export CSV. Same shape as the sheet import: read, show, confirm,
// undo — nothing reaches the store before the owner has seen what it would do.

var pendingCsv = null;

function resetCsvReview() {
  pendingCsv = null;
  $("csvReviewSec").style.display = "none";
  $("csvReviewRows").innerHTML = "";
  $("csvReviewSummary").innerHTML = "";
  $("csvReviewProblems").innerHTML = "";
}

$("csvImportBtn").onclick = function () { $("csvFileIn").click(); };

$("csvFileIn").onchange = function (e) {
  var file = e.target.files && e.target.files[0];
  if (!file) return;
  $("csvFileIn").value = "";
  resetCsvReview();
  $("csvStatus").innerHTML = '<div class="prev" style="margin-top:12px">Reading ' +
    esc(file.name) + "…</div>";

  readFile(file, "text").then(function (text) {
    var analysis = WM.analyseCsvFile(state, text, file.name);
    if (!analysis.ok) {
      $("csvStatus").innerHTML = '<div class="warnbox" style="margin-top:12px">' +
        esc(analysis.fatal) + "</div>";
      return;
    }
    $("csvStatus").innerHTML = "";
    pendingCsv = analysis;
    renderCsvReview();
  }).catch(function (err) {
    $("csvStatus").innerHTML = '<div class="warnbox" style="margin-top:12px">' +
      esc(err && err.message ? err.message : "That file could not be read") + "</div>";
  });
};

function csvCellText(v) {
  if (v === null || v === undefined || v === "") return "blank";
  // A number in an import is a figure; a name or a type is not.
  return isNaN(Number(v)) ? String(v) : concealed(String(v));
}

function renderCsvReview() {
  if (!pendingCsv) return;
  var a = pendingCsv;
  var c = a.counts;

  var bits = [];
  if (c.new) bits.push(c.new + " new");
  if (c.update) bits.push(c.update + " changed");
  if (c["delete"]) bits.push(c["delete"] + " to remove");
  if (c.unchanged) bits.push(c.unchanged + " already right");
  if (c.problems) bits.push(c.problems + " that cannot be read");

  $("csvReviewSummary").innerHTML =
    "<p><b>" + esc(a.fileName || "That file") + "</b> is " + esc(a.entity) + " — " +
    esc(bits.length ? bits.join(", ") : "nothing to do") + ".</p>" +
    '<p class="note" style="margin-top:8px">Rows not in this file are left exactly as they are. ' +
    "Untick anything you would rather not import.</p>" +
    (a.unknownColumns.length
      ? '<p class="note" style="margin-top:8px">Ignored columns: ' +
        esc(a.unknownColumns.join(", ")) + ".</p>"
      : "");

  var bad = a.rows.filter(function (r) { return r.problems.length; });
  $("csvReviewProblems").innerHTML = bad.length
    ? '<div class="warnbox" style="margin-top:12px"><b>' + bad.length + " row" +
      (bad.length === 1 ? "" : "s") + " cannot be imported.</b> The rest still can.<br>" +
      bad.map(function (r) {
        return "Line " + r.line + ": " + esc(r.problems.join("; "));
      }).join("<br>") + "</div>"
    : "";

  var shown = a.rows.filter(function (r) { return !r.problems.length && r.action !== "unchanged"; });
  $("csvReviewRows").innerHTML = shown.length
    ? shown.map(function (r, i) {
        var badge = r.action === "new" ? "new" : r.action === "delete" ? "removes" : "updates";
        var cls = r.action === "new" ? "new" : r.action === "delete" ? "upd" : "upd";
        var detail = r.action === "new"
          ? "added as a new record"
          : r.action === "delete"
            ? "marked deleted; its history is kept"
            : r.changes.map(function (ch) {
                return esc(ch.field) + " " + esc(csvCellText(ch.from)) + " → " +
                  esc(csvCellText(ch.to));
              }).join(", ");
        return '<div class="irow"><div class="ihead">' +
          '<input type="checkbox" data-csvrow="' + i + '"' + (r.include ? " checked" : "") + '>' +
          '<span class="iname">' + esc(r.name || "(unnamed)") + "</span>" +
          '<span class="ibadge ' + cls + '">' + badge + "</span></div>" +
          '<div class="isub">Line ' + r.line + " · " + detail + "</div></div>";
      }).join("")
    : '<p class="note" style="margin-top:12px">Nothing in this file would change anything.</p>';

  Array.prototype.forEach.call(document.querySelectorAll("[data-csvrow]"), function (box) {
    box.onchange = function () {
      shown[Number(box.getAttribute("data-csvrow"))].include = box.checked;
    };
  });

  $("csvReviewSec").style.display = "";
}

$("csvCancelBtn").onclick = function () {
  resetCsvReview();
  toast("Import cancelled — nothing was changed");
};

$("csvConfirmBtn").onclick = function () {
  if (!pendingCsv) return;
  var chosen = pendingCsv.rows.filter(function (r) { return r.include && !r.problems.length; });
  if (!chosen.length) { toast("Nothing is ticked to import"); return; }

  // Taken before a record is written, and what Undo restores.
  var snapshot = JSON.parse(JSON.stringify(state));
  var made = WM.applyCsvEntity(state, pendingCsv, deviceId);
  var entity = pendingCsv.entity;

  importUndo = {
    state: snapshot,
    summary: { rows: made.new + made.updated + made.deleted },
    fileName: pendingCsv.fileName
  };
  resetUndo();
  resetCsvReview();
  commit();

  var parts = [];
  if (made.new) parts.push(made.new + " added");
  if (made.updated) parts.push(made.updated + " changed");
  if (made.deleted) parts.push(made.deleted + " removed");
  toast("Imported " + entity + (parts.length ? " — " + parts.join(", ") : ""));
};

function renderImportState() {
  var btn = $("undoImportBtn");
  if (!importUndo) { btn.style.display = "none"; return; }
  btn.style.display = "";
  btn.textContent = "Undo import of " + importUndo.summary.rows + " line" +
    (importUndo.summary.rows === 1 ? "" : "s");
}

// ---- EPF three accounts (FR-9.1) -------------------------------------------
//
// The three balances come from the owner's statement as three separate holdings. This
// section adds only what EPF-specific arithmetic can be trusted to do: divide a
// contribution the way policy currently says, and estimate the annual dividend so the
// credited figure has something to be checked against. Neither ever writes over a
// recorded number.

function renderEpf() {
  var years = WM.yearsWithEntries(state);
  var currentYear = WM.currentPeriod().slice(0, 4);
  if (years.indexOf(currentYear) === -1) years = [currentYear].concat(years);
  var sel = $("epfYear");
  var chosenYear = sel.value && years.indexOf(sel.value) !== -1 ? sel.value : years[0];
  sel.innerHTML = years.map(function (y) {
    return '<option value="' + esc(y) + '"' + (y === chosenYear ? " selected" : "") + ">" + esc(y) + "</option>";
  }).join("");

  renderEpfBalances(chosenYear);
  renderEpfSplitFields();
  renderEpfSplitResult();
  renderEpfDividend(chosenYear);
}

// The period shown is the last month of the chosen year, or the current month when that
// year is still running — showing December of a year in progress would carry every
// balance forward into months that have not happened.
function epfPeriodFor(year) {
  var now = WM.currentPeriod();
  var december = year + "-12";
  return december > now ? now : december;
}

function renderEpfBalances(year) {
  var b = WM.balances(state, epfPeriodFor(year));
  var problems = WM.epfIssues(state);

  var tagged = b.lines.some(function (l) { return l.holdingId; });
  if (!tagged) {
    $("epfBalances").innerHTML = '<div class="card"><div class="empty">' +
      '<div class="et">No EPF accounts tagged</div>' +
      '<div class="es">Add a holding for each of Akaun Persaraan, Sejahtera and Fleksibel, ' +
      'then name the EPF account when editing it. Your statement gives all three figures.</div></div></div>';
    return;
  }

  var lines = b.lines.map(function (l) {
    var known = l.balance !== null && l.balance !== undefined;
    var sub = known
      ? (l.holdingName ? esc(l.holdingName) : "") +
        (l.sharePct !== null ? " · " + esc(l.sharePct.toFixed(1)) + "% of EPF" : "") +
        (l.stale ? " · carried from " + esc(l.sourcePeriod) : "")
      : "Not tagged, or never valued — not counted in the total";
    return '<div class="wline"><div class="wn">' + esc(l.label) +
      '<div class="ws">' + sub + "</div></div>" +
      '<div class="wv' + (l.stale ? " stale" : "") + '">' +
      (known ? esc(fmtRM(l.balance)) : "—") +
      (l.stale ? '<span class="stale-mark" title="carried forward from ' + esc(l.sourcePeriod) + '">*</span>' : "") +
      "</div></div>";
  }).join("");

  // A partial total is still a total, but the shares beside it are shares of what is
  // known — say so rather than letting them read as shares of the whole fund.
  var caveat = b.complete ? "" : (b.recordedCount
    ? '<div class="prev">Only ' + b.recordedCount + " of the three accounts " +
      (b.recordedCount === 1 ? "has a balance" : "have balances") +
      "; the total and shares cover those only.</div>"
    : '<div class="prev">Nothing recorded yet. Enter each account\'s balance on the Month tab.</div>');

  $("epfBalances").innerHTML = '<div class="card">' + lines +
    '<div class="subtot"><span>EPF total</span><span class="wv">' +
    esc(fmtRM(b.total)) + "</span></div>" + caveat +
    (problems.length
      ? '<div class="prev">' + problems.map(function (m) { return esc(m); }).join("<br>") + "</div>"
      : "") +
    "</div>";
}

function renderEpfSplitFields() {
  $("epfSplitFields").innerHTML = WM.splitFor(state).map(function (sp) {
    return '<div class="fitem"><label class="fl" for="epf_' + esc(sp.key) + '">' + esc(sp.label) +
      (sp.isDefault ? ' <span class="tag">confirm</span>' : "") + "</label>" +
      '<input type="number" step="0.1" id="epf_' + esc(sp.key) + '" value="' + esc(String(sp.sharePct)) + '">' +
      '<div class="prev">' + esc(sp.note) + "</div></div>";
  }).join("");
}

// Rendered on its own so typing an amount does not re-render the app — and, more to the
// point, does not touch state. Rendering must never mutate.
function renderEpfSplitResult() {
  var parsed = WM.parseAmount($("epfContrib").value);
  if (parsed.error) {
    $("epfSplitResult").innerHTML = '<div class="prev">That is not a number.</div>';
    return;
  }
  var split = WM.splitContribution(parsed.value, state);
  if (!split) { $("epfSplitResult").innerHTML = ""; return; }
  if (!split.allocatable) {
    $("epfSplitResult").innerHTML = '<div class="prev">The shares total 0% — nothing to divide by.</div>';
    return;
  }
  $("epfSplitResult").innerHTML = split.parts.map(function (part) {
    return '<div class="wline"><div class="wn">' + esc(part.label) +
      '<div class="ws">' + esc(String(part.sharePct)) + "%</div></div>" +
      '<div class="wv">' + esc(fmtRM(part.amount)) + "</div></div>";
  }).join("") +
    '<div class="subtot"><span>Divided</span><span class="wv">' +
    esc(fmtRM(split.total)) + "</span></div>" +
    (split.sumsTo100 ? "" :
      '<div class="prev">The shares total ' + esc(String(split.sharePctTotal)) +
      "%, not 100%. The amount is divided in proportion so nothing is lost, but check the percentages.</div>") +
    '<div class="prev">What EPF actually credits is on your statement. Enter that, not this.</div>';
}

function renderEpfDividend(year) {
  $("epfRateYear").textContent = year;
  var rate = WM.dividendRateFor(state, year);
  if (document.activeElement !== $("epfRate")) {
    $("epfRate").value = rate === null ? "" : String(rate);
  }

  var sum = WM.yearSummary(state, year, rate);

  if (!sum.hasRate) {
    $("epfDividend").innerHTML = '<div class="prev">No rate entered for ' + esc(year) +
      ". EPF declares it once a year; nothing is estimated until you enter the declared figure.</div>";
    return;
  }

  var rows = sum.lines.filter(function (l) { return l.holdingId; });
  if (!rows.length) {
    $("epfDividend").innerHTML = '<div class="prev">No EPF accounts tagged yet.</div>';
    return;
  }

  // A year still running has no dividend to compare against. The estimate covers twelve
  // months; income recorded so far covers fewer, and subtracting one from the other would
  // report a shortfall that is only the calendar. The difference is shown once the year
  // is over and the credit has landed.
  var yearOver = year < WM.currentPeriod().slice(0, 4);

  $("epfDividend").innerHTML = "<hr class=\"hr\">" + rows.map(function (l) {
    if (!l.estimate) {
      return '<div class="wline"><div class="wn">' + esc(l.label) +
        '<div class="ws">No balance recorded for December ' + esc(String(Number(year) - 1)) +
        ", so there is nothing to estimate from</div></div><div class=\"wv\">—</div></div>";
    }
    var diff = l.difference;
    var sub = "on " + esc(fmtRM(l.estimate.dividendBase)) +
      (l.estimate.openingStale ? " · opening balance carried from " + esc(l.estimate.openingPeriod) : "") +
      (l.recorded !== null
        ? " · " + esc(fmtRM(l.recorded)) + (yearOver ? " credited" : " income so far")
        : (yearOver ? " · nothing credited" : " · no income recorded yet"));
    return '<div class="wline"><div class="wn">' + esc(l.label) +
      '<div class="ws">' + sub +
      (yearOver && diff !== null && Math.abs(diff) >= 0.01
        ? "<br>Statement differs by " + esc(fmtRM(Math.abs(diff))) +
          (diff > 0 ? " more" : " less") + " than this estimate. The statement is the figure that counts."
        : "") +
      "</div></div><div class=\"wv\">" + esc(fmtRM(l.estimate.dividend)) + "</div></div>";
  }).join("") +
    '<div class="subtot"><span>Estimated for ' + esc(year) + '</span><span class="wv">' +
    esc(fmtRM(sum.totalEstimated)) + "</span></div>" +
    (sum.totalRecorded !== null
      ? '<div class="prev">' + esc(fmtRM(sum.totalRecorded)) +
        (yearOver ? " actually credited and recorded." : " of income recorded so far this year.") + "</div>"
      : "") +
    (yearOver ? "" :
      '<div class="prev">' + esc(year) + " is still running, so this is the whole year's estimate " +
      "against part of a year's entries. Nothing is compared until the year is over and the dividend is credited.</div>") +
    '<div class="prev">Illustrative. The opening balance earns a full year; money moving in month ' +
    "m earns for the months left after it. EPF has changed its basis before — the credited amount is authoritative.</div>";
}

$("epfYear").onchange = renderEpf;
$("epfContrib").oninput = renderEpfSplitResult;

$("saveEpfSplitBtn").onclick = function () {
  var shares = {};
  var bad = null;
  WM.ACCOUNTS.forEach(function (a) {
    var raw = $("epf_" + a.key).value;
    var n = parseFloat(raw);
    if (raw === "" || isNaN(n) || n < 0) bad = bad || a.label;
    shares[a.key] = n;
  });
  if (bad) { toast(bad + " share must be a number, zero or more"); return; }
  state.settings.epfSplit = shares;
  commit();
  toast("EPF shares saved");
};

$("resetEpfSplitBtn").onclick = function () {
  delete state.settings.epfSplit;
  commit();
  toast("Back to the default shares — still worth confirming against KWSP");
};

$("saveEpfRateBtn").onclick = function () {
  var year = $("epfYear").value;
  var raw = $("epfRate").value.trim();
  state.settings.epfDividendRates = state.settings.epfDividendRates || {};
  if (raw === "") {
    // Clearing restores "not declared", which is not the same as a year that paid
    // nothing. A rate of 0 stays 0 if that is what was typed.
    delete state.settings.epfDividendRates[year];
    commit();
    toast("Rate cleared for " + year);
    return;
  }
  var n = parseFloat(raw);
  if (isNaN(n) || n < 0) { toast("Dividend rate must be a number, zero or more"); return; }
  state.settings.epfDividendRates[year] = n;
  commit();
  toast("Dividend rate saved for " + year);
};

// ---- goals (S5) ------------------------------------------------------------

var GOAL_WORDS = {
  "on-track": "On track",
  "behind": "Behind",
  "reached": "Reached",
  "overdue": "Date passed",
  "unknown": "No contributions recorded",
  "no-date": "No target date",
  "no-target": "No target amount"
};

function renderGoals() {
  var list = WM.live(state.goals);
  if (!list.length) {
    $("goalList").innerHTML = '<div class="card"><div class="empty">' +
      '<div class="et">No goals</div>' +
      '<div class="es">Set a target and a date to see whether you are on track for it.</div>' +
      '<button class="btn pri" id="firstGoalBtn">Add first goal</button></div></div>';
    wire("firstGoalBtn", function () { openGoal(null); });
    return;
  }

  // Growth taken from the Base scenario, so a goal and the forecast never disagree.
  var base = activeScenarios().filter(function (s) { return s.name === "Base"; })[0] || activeScenarios()[0];
  var growthPct = base && base.growthAssumptions ? base.growthAssumptions.investment : 4;

  $("goalList").innerHTML = WM.progressAll(state, { growthPct: growthPct }).map(function (p) {
    var cls = p.status === "on-track" || p.status === "reached" ? "up"
      : p.status === "behind" || p.status === "overdue" ? "dn" : "neu";

    var detail = "";
    if (p.status === "behind") {
      detail = "Putting aside " + esc(fmtRM(p.actualMonthly)) + " a month against " +
        esc(fmtRM(p.requiredMonthly)) + " needed" +
        (p.monthsAtCurrentRate
          ? " — at this rate you get there in " + p.monthsAtCurrentRate + " months, not " + p.monthsRemaining
          : " — at this rate it does not get there") + ".";
    } else if (p.status === "on-track") {
      detail = "Putting aside " + esc(fmtRM(p.actualMonthly)) + " a month, against " +
        esc(fmtRM(p.requiredMonthly)) + " needed.";
    } else if (p.status === "reached") {
      detail = "Target met.";
    } else if (p.status === "overdue") {
      detail = "The target date has passed with " + esc(fmtRM(p.shortfall)) + " still to find.";
    } else if (p.status === "unknown") {
      detail = p.requiredMonthly !== null
        ? "Needs " + esc(fmtRM(p.requiredMonthly)) + " a month. Record contributions on the Month tab to track progress."
        : "Record contributions on the Month tab to track progress.";
    } else if (p.status === "no-date") {
      detail = "Add a target date to see what it needs each month.";
    }

    var pctWidth = Math.max(0, Math.min(100, p.pctComplete));
    return '<div class="acct"><div class="acct-h">' +
      '<span class="acct-n">' + esc(p.name) + "</span>" +
      '<span class="tag ' + (cls === "up" ? "good" : "") + '">' + esc(GOAL_WORDS[p.status] || p.status) + "</span>" +
      '<div class="spacer"></div>' +
      '<span class="wv">' + esc(fmtRM(p.current)) + " of " + esc(fmtRM(p.target)) + "</span>" +
      '<button class="btn sm" data-edit-goal="' + esc(p.goalId) + '">Edit</button></div>' +
      '<div style="height:6px;border-radius:3px;background:var(--surface3);margin-top:8px;overflow:hidden">' +
      '<div style="height:100%;width:' + pctWidth + '%;background:var(--' +
      (cls === "dn" ? "bad" : "good") + ')"></div></div>' +
      '<div class="prev">' + esc(p.pctComplete) + "% · " + detail + "</div></div>";
  }).join("");

  bindAll("[data-edit-goal]", "data-edit-goal", openGoal);
}

function openGoal(id) {
  editing.goal = id;
  var g = id ? WM.byId(state.goals, id) : null;
  $("goalModalT").textContent = g ? "Edit goal" : "Add goal";
  $("g_name").value = g ? g.name : "";
  $("g_target").value = g ? WM.formatAmount(g.targetAmount) : "";
  $("g_date").value = g && g.targetDate ? String(g.targetDate).slice(0, 7) : "";

  var linked = (g && g.linkedHoldingIds) || [];
  $("g_holdings").innerHTML = WM.contributingHoldings(state).map(function (h) {
    var acct = WM.byId(state.accounts, h.accountId);
    return '<option value="' + esc(h.id) + '"' + (linked.indexOf(h.id) !== -1 ? " selected" : "") + ">" +
      esc((acct ? acct.name + " · " : "") + h.name) + "</option>";
  }).join("");

  $("goalDelete").style.display = g ? "" : "none";
  showErrors("goalErr", []);
  openModal("goalModal");
}

$("goalSave").onclick = function () {
  var target = WM.parseAmount($("g_target").value);
  var errors = [];
  if (target.error) errors.push("Target amount must be a number");
  var date = $("g_date").value;
  if (date && !WM.isPeriod(date)) errors.push("Target date must be a valid month");

  var rec = {
    id: editing.goal || undefined,
    name: $("g_name").value.trim(),
    targetAmount: target.value,
    targetDate: date || null,
    linkedHoldingIds: Array.prototype.filter.call($("g_holdings").options, function (o) {
      return o.selected;
    }).map(function (o) { return o.value; })
  };
  errors = errors.concat(WM.validate("goals", rec, state));
  if (showErrors("goalErr", errors)) return;

  WM.upsert(state, "goals", rec, deviceId);
  closeModal("goalModal");
  commit();
  toast(editing.goal ? "Goal updated" : "Goal added");
};

$("goalDelete").onclick = function () { removeRecord("goals", editing.goal, "goalModal", "Goal"); };
$("addGoalBtn").onclick = function () { openGoal(null); };

// ---- overpay or invest (S3) ------------------------------------------------

function renderDecision() {
  var loansList = WM.live(state.liabilities);
  var sel = $("dec_loan");

  if (!loansList.length) {
    sel.innerHTML = "";
    $("decisionResult").innerHTML = '<p class="note" style="margin-top:12px">' +
      "Add a loan on the Accounts tab to compare against investing.</p>";
    return;
  }

  var previous = sel.value;
  sel.innerHTML = options(loansList, previous || loansList[0].id);
  if (previous) sel.value = previous;

  var liability = WM.byId(state.liabilities, sel.value) || loansList[0];
  var amount = WM.parseAmount($("dec_amount").value);
  var growth = parseFloat($("dec_growth").value);
  var months = parseInt($("horizon").value, 10) || 120;

  if (amount.error) {
    $("decisionResult").innerHTML = '<div class="dangerbox" style="margin-top:12px">' +
      "The monthly amount must be a number.</div>";
    return;
  }

  var res = WM.overpayVsInvest(liability, {
    monthlyAmount: amount.value || 0,
    growthPct: isNaN(growth) ? 0 : growth,
    horizonMonths: months
  });

  if (!res) {
    $("decisionResult").innerHTML = '<p class="note" style="margin-top:12px">' +
      "Enter this loan's principal, rate and tenure to compare it.</p>";
    return;
  }

  var years = Math.round(months / 12);

  if (res.flatRate) {
    // No overpay branch: inventing a saving here would be the R4 trap again.
    $("decisionResult").innerHTML = '<div class="warnbox" style="margin-top:12px"><b>Invest it.</b> ' +
      esc(res.reason) + "</div>" +
      '<div class="lsum">' +
      '<div><div class="k">Invested over ' + years + " yrs</div><div class=\"v\">" +
        esc(fmtRM(res.investOnly)) + "</div></div>" +
      (res.settlement ? '<div><div class="k">Or settle now for</div><div class="v">' +
        esc(fmtRM(res.settlement.settlementAmount)) + '</div></div>' +
        '<div><div class="k">Rebate if settled</div><div class="v">' +
        esc(fmtRM(res.settlement.rebate)) + "</div></div>" : "") +
      "</div>";
    return;
  }

  var winner = res.verdict === "similar" ? "Line ball"
    : res.verdict === "overpay" ? "Overpay the loan" : "Invest the money";
  var box = res.verdict === "similar" ? "warnbox" : "warnbox";

  $("decisionResult").innerHTML =
    '<div class="' + box + '" style="margin-top:12px"><b>' + esc(winner) + ".</b> " +
    (res.verdict === "similar" ? "" : "Ahead by <b>" + esc(fmtRM(res.difference)) +
      "</b> after " + years + " years. ") + esc(res.reason) + "</div>" +
    '<div class="lsum">' +
    '<div><div class="k">Overpaying</div><div class="v">' + esc(fmtRM(res.overpay.netAtHorizon)) +
      '</div><div class="k" style="margin-top:4px">clears ' + res.overpay.monthsSaved +
      " mths early, saves " + esc(fmtRM(res.overpay.interestSaved)) + " interest</div></div>" +
    '<div><div class="k">Investing</div><div class="v">' + esc(fmtRM(res.invest.netAtHorizon)) +
      '</div><div class="k" style="margin-top:4px">' +
      (res.invest.debtRemaining ? esc(fmtRM(res.invest.debtRemaining)) + " still owed at that point"
        : "loan repaid on schedule") + "</div></div>" +
    "</div>" +
    '<div class="cmp">Both spend <b>' + esc(fmtRM(res.monthlyAmount)) + "</b> a month and are valued at the " +
    "same date. The loan costs <b>" + esc(pct(res.loanRatePct)) + "</b>; the comparison assumes investments " +
    "return <b>" + esc(pct(res.growthPct)) + "</b>. Overpaying stops winning above roughly <b>" +
    esc(pct(WM.breakEvenGrowth(liability, { monthlyAmount: res.monthlyAmount, horizonMonths: months }))) +
    "</b> — and unlike the loan's interest, a return is an assumption rather than a certainty.</div>";
}

// ---- series over time (FR-6.3, FR-6.4, FR-6.8) -----------------------------
//
// One multi-line chart drives both per-holding views: balance over time and rolling
// realised yield are the same picture with a different y-value, and both need the same
// series toggling, so they share a renderer rather than duplicating one.
//
// Which series are hidden is VIEW state, not data. It lives here and is never written to
// the store — toggling a line off is not a fact about the portfolio, and persisting it
// would put a rendering decision into every export and every cross-device import.
var hiddenSeries = {};
var seriesMetric = "balance";

function seriesLabel(unit, v) {
  return unit === "percent" ? v.toFixed(2) + "%" : shortRM(v);
}

// Draws any number of lines on a shared scale. Null values break the line rather than
// bridging it: a gap means the holding had no balance then, and joining across it would
// draw a value that was never recorded.
function drawSeriesChart(elId, data, hidden, ariaLabel) {
  var el = $(elId);
  var visible = data.series.filter(function (s) { return !hidden[s.id]; });

  if (!data.series.length) {
    el.innerHTML = '<div class="note" style="text-align:center;padding:30px 0">' +
      "Nothing recorded to chart yet.</div>";
    return;
  }
  if (!visible.length) {
    el.innerHTML = '<div class="note" style="text-align:center;padding:30px 0">' +
      "Every series is switched off. Tap one below to bring it back.</div>";
    return;
  }
  if (data.periods.length < 2) {
    el.innerHTML = '<div class="note" style="text-align:center;padding:30px 0">' +
      "A line needs at least two months.</div>";
    return;
  }

  var W = 720, H = 300, ml = data.unit === "percent" ? 46 : 62, mr = 12, mt = 12, mb = 28;
  var pw = W - ml - mr, ph = H - mt - mb;

  // The scale follows what is actually shown: hiding the big series must let the small
  // ones open out, not leave them flat against the axis.
  var vals = [];
  visible.forEach(function (s) {
    s.points.forEach(function (pt) { if (pt.value !== null) vals.push(pt.value); });
  });
  // Anchored at zero, so the height of a line is proportional to the money it stands
  // for. Padding is added below only when something actually goes negative — otherwise
  // the axis grows a "−RM 12k" label on a chart where nothing is below zero.
  var trueLo = Math.min.apply(null, vals);
  var lo = Math.min(trueLo, 0);
  var hi = Math.max.apply(null, vals.concat([0]));
  if (hi === lo) hi = lo + 1;
  var pad = (hi - lo) * 0.12;
  hi += pad;
  if (trueLo < 0) lo -= pad;

  var X = function (i) { return ml + (i / (data.periods.length - 1)) * pw; };
  var Y = function (v) { return mt + ph - ((v - lo) / (hi - lo)) * ph; };

  var body = "";
  [lo, (lo + hi) / 2, hi].forEach(function (t) {
    var y = Y(t);
    body += '<line class="gridline" x1="' + ml + '" y1="' + y.toFixed(1) + '" x2="' + (W - mr) +
      '" y2="' + y.toFixed(1) + '"></line>';
    body += '<text class="axis-t" x="' + (ml - 8) + '" y="' + (y + 3.5).toFixed(1) +
      '" text-anchor="end">' + esc(seriesLabel(data.unit, t)) + "</text>";
  });
  if (lo < 0 && hi > 0) {
    body += '<line x1="' + ml + '" y1="' + Y(0).toFixed(1) + '" x2="' + (W - mr) + '" y2="' +
      Y(0).toFixed(1) + '" stroke="currentColor" stroke-width="1" opacity="0.35"></line>';
  }

  visible.forEach(function (sr) {
    var colour = sliceColour(data.series.indexOf(sr));
    var run = [];
    var segments = [];
    sr.points.forEach(function (pt, i) {
      if (pt.value === null) {
        if (run.length) segments.push(run);
        run = [];
        return;
      }
      run.push(X(i).toFixed(1) + "," + Y(pt.value).toFixed(1));
    });
    if (run.length) segments.push(run);

    segments.forEach(function (seg) {
      if (seg.length === 1) {
        // A lone recorded month is a dot, not a line — drawing nothing would lose it.
        var xy = seg[0].split(",");
        body += '<circle cx="' + xy[0] + '" cy="' + xy[1] + '" r="2.6" fill="' + colour + '"></circle>';
        return;
      }
      body += '<path d="M' + seg.join(" L") + '" fill="none" stroke="' + colour +
        '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"></path>';
    });

    // Carried-forward months are drawn hollow, the same mark the net worth trend uses,
    // so an estimate never looks like an entry.
    sr.points.forEach(function (pt, i) {
      if (pt.value === null || !pt.stale) return;
      body += '<circle cx="' + X(i).toFixed(1) + '" cy="' + Y(pt.value).toFixed(1) +
        '" r="3.2" fill="var(--bg)" stroke="var(--warn)" stroke-width="2"></circle>';
    });
  });

  var step = Math.max(1, Math.ceil(data.periods.length / 6));
  data.periods.forEach(function (p, i) {
    if (i % step !== 0 && i !== data.periods.length - 1) return;
    body += '<text class="axis-t" x="' + X(i).toFixed(1) + '" y="' + (H - 8) +
      '" text-anchor="middle">' + esc(monthLabel(p)) + "</text>";
  });

  el.innerHTML = '<svg class="chart" viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="xMidYMid meet" ' +
    'role="img" aria-label="' + esc(ariaLabel) + '. Use the arrow keys to read each month.">' + body + "</svg>";

  // One month across every line on show. A holding with nothing for that month says so:
  // blank is not zero.
  WM.attachHover(el, {
    plot: { top: mt, bottom: mt + ph },
    points: data.periods.map(function (period, i) {
      return {
        x: X(i),
        markers: function () {
          var m = [];
          visible.forEach(function (sr) {
            var pt = sr.points[i];
            if (pt && pt.value !== null) {
              m.push({ y: Y(pt.value), colour: sliceColour(data.series.indexOf(sr)), hollow: !!pt.stale });
            }
          });
          return m;
        },
        html: function () {
          var carried = false;
          var rows = visible.map(function (sr) {
            var pt = sr.points[i];
            var has = pt && pt.value !== null;
            if (has && pt.stale) carried = true;
            return '<div class="hv-row"><span><i class="hv-sw" style="background:' +
              sliceColour(data.series.indexOf(sr)) + '"></i>' + esc(sr.name) + "</span><b>" +
              (has ? esc(data.unit === "percent" ? pt.value.toFixed(2) + "%" : fmtRM(pt.value)) +
                (pt.stale ? '<span class="stale-mark">*</span>' : "") : '<span class="hv-none">no entry</span>') +
              "</b></div>";
          }).join("");
          return '<div class="hv-h">' + esc(longMonth(period)) + "</div>" + rows +
            (carried ? '<div class="hv-note">* Carried forward from an earlier month.</div>' : "");
        }
      };
    })
  });
}

// The legend doubles as the series switches (FR-6.3). Each entry is a real button with
// pressed state, so it works from a keyboard and reads correctly to a screen reader.
function drawSeriesLegend(elId, data, hidden) {
  $(elId).innerHTML = '<div class="legend">' + data.series.map(function (sr, i) {
    var on = !hidden[sr.id];
    return '<button type="button" class="lgt" aria-pressed="' + (on ? "true" : "false") +
      '" data-series="' + esc(sr.id) + '">' +
      '<span class="lgd" style="background:' + sliceColour(i) + '"></span>' +
      esc(sr.name) +
      (sr.latest !== null ? ' <span class="lgv">' + esc(seriesLabel(data.unit, sr.latest)) + "</span>" : "") +
      "</button>";
  }).join("") + "</div>";
}

function renderSeries() {
  var metric = $("seriesMetric").value || seriesMetric;
  seriesMetric = metric;
  var data = metric === "yield"
    ? WM.yieldSeries(state, WM.currentPeriod())
    : WM.balanceSeries(state, WM.currentPeriod());

  if (!data.series.length) {
    $("seriesWrap").style.display = "none";
    return;
  }
  $("seriesWrap").style.display = "";

  $("seriesNote").textContent = metric === "yield"
    ? "Income actually received over the trailing " + data.windowMonths +
      " months, annualised. A holding appears only once it has at least " +
      WM.MIN_YIELD_MONTHS + " months of recorded income — a rate from fewer is noise."
    : "Closing balance per holding. A hollow marker is a month carried forward from an " +
      "earlier entry, and a line starts only when that holding was first recorded.";

  drawSeriesChart("seriesChart", data, hiddenSeries,
    metric === "yield" ? "Rolling realised yield per holding" : "Balance over time per holding");
  drawSeriesLegend("seriesLegend", data, hiddenSeries);
}

$("seriesMetric").onchange = renderSeries;

// Delegated so the handler survives the legend being rewritten on every render.
$("seriesLegend").onclick = function (e) {
  var btn = e.target.closest ? e.target.closest("[data-series]") : null;
  if (!btn) return;
  var id = btn.getAttribute("data-series");
  if (hiddenSeries[id]) delete hiddenSeries[id]; else hiddenSeries[id] = true;
  renderSeries();
};

// Income stacked by the holding that paid it (FR-6.4). Bars, not a line: income is a
// flow recorded per month, and a line between two months would imply a value in between.
function renderIncome() {
  var data = WM.incomeByMonth(viewState(), WM.currentPeriod());
  if (!data.sources.length || data.grandTotal <= 0) {
    $("incomeWrap").style.display = "none";
    return;
  }
  $("incomeWrap").style.display = "";

  var W = 720, H = 240, ml = 62, mr = 12, mt = 12, mb = 28;
  var pw = W - ml - mr, ph = H - mt - mb;
  var hi = data.max > 0 ? data.max * 1.12 : 1;
  var Y = function (v) { return mt + ph - (v / hi) * ph; };

  var n = data.rows.length;
  var slot = pw / n;
  var bw = Math.max(2, Math.min(38, slot * 0.68));

  var body = "";
  [0, hi / 2, hi].forEach(function (t) {
    var y = Y(t);
    body += '<line class="gridline" x1="' + ml + '" y1="' + y.toFixed(1) + '" x2="' + (W - mr) +
      '" y2="' + y.toFixed(1) + '"></line>';
    body += '<text class="axis-t" x="' + (ml - 8) + '" y="' + (y + 3.5).toFixed(1) +
      '" text-anchor="end">' + esc(shortRM(t)) + "</text>";
  });

  data.rows.forEach(function (row, i) {
    var cx = ml + slot * i + slot / 2;
    var base = Y(0);
    row.parts.forEach(function (part, j) {
      if (part.value <= 0) return;
      var h = (part.value / hi) * ph;
      var top = base - h;
      body += '<rect x="' + (cx - bw / 2).toFixed(1) + '" y="' + top.toFixed(1) +
        '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) +
        '" fill="' + sliceColour(j) + '"></rect>';
      base = top;
    });
  });

  var step = Math.max(1, Math.ceil(n / 6));
  data.rows.forEach(function (row, i) {
    if (i % step !== 0 && i !== n - 1) return;
    body += '<text class="axis-t" x="' + (ml + slot * i + slot / 2).toFixed(1) + '" y="' + (H - 8) +
      '" text-anchor="middle">' + esc(monthLabel(row.period)) + "</text>";
  });

  $("incomeChart").innerHTML = '<svg class="chart" viewBox="0 0 ' + W + " " + H +
    '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Monthly income by source. ' +
    'Use the arrow keys to read each month.">' + body + "</svg>";

  WM.attachHover($("incomeChart"), {
    plot: { top: mt, bottom: mt + ph },
    points: data.rows.map(function (row, i) {
      return {
        x: ml + slot * i + slot / 2,
        html: function () {
          var parts = row.parts.filter(function (p) { return p.value > 0; });
          if (!parts.length) {
            return '<div class="hv-h">' + esc(longMonth(row.period)) + "</div>" +
              '<div class="hv-note hv-plain">No income recorded. Income is not carried forward.</div>';
          }
          var total = parts.reduce(function (a, p) { return a + p.value; }, 0);
          return '<div class="hv-h">' + esc(longMonth(row.period)) + "</div>" +
            parts.map(function (p) {
              return '<div class="hv-row"><span><i class="hv-sw" style="background:' +
                sliceColour(row.parts.indexOf(p)) + '"></i>' + esc(p.name || "") + "</span><b>" + esc(fmtRM(p.value)) + "</b></div>";
            }).join("") +
            (parts.length > 1 ? '<div class="hv-row hv-total"><span>Total</span><b>' + esc(fmtRM(total)) + "</b></div>" : "");
        }
      };
    })
  });

  $("incomeLegend").innerHTML = '<div class="legend">' + data.sources.map(function (src, i) {
    return '<span class="lg"><span class="lgd" style="background:' + sliceColour(i) + '"></span>' +
      esc(src.name) + ' <span class="lgv">' + esc(fmtRM(src.total)) + "</span></span>";
  }).join("") + "</div>";
}

// ---- allocation and PIDM ---------------------------------------------------

// Categorical palette, reused across the app. Chosen to stay distinguishable in both
// themes and for the commonest colour-vision deficiencies — but the legend always
// carries the label and figure too, so colour is never the only signal (NFR-9).
// Values are CSS custom properties (--c1 to --c10), so each theme supplies its own contrast.
var SLICE_COLOURS = [
  "var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)", "var(--c5)",
  "var(--c6)", "var(--c7)", "var(--c8)", "var(--c9)", "var(--c10)"
];

function sliceColour(i) { return SLICE_COLOURS[i % SLICE_COLOURS.length]; }

function polar(cx, cy, r, deg) {
  var a = (deg - 90) * Math.PI / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

function arcPath(cx, cy, rOut, rIn, a0, a1) {
  var big = (a1 - a0) > 180 ? 1 : 0;
  var p1 = polar(cx, cy, rOut, a0), p2 = polar(cx, cy, rOut, a1);
  var p3 = polar(cx, cy, rIn, a1), p4 = polar(cx, cy, rIn, a0);
  return "M" + p1[0].toFixed(2) + "," + p1[1].toFixed(2) +
    " A" + rOut + "," + rOut + " 0 " + big + " 1 " + p2[0].toFixed(2) + "," + p2[1].toFixed(2) +
    " L" + p3[0].toFixed(2) + "," + p3[1].toFixed(2) +
    " A" + rIn + "," + rIn + " 0 " + big + " 0 " + p4[0].toFixed(2) + "," + p4[1].toFixed(2) + " Z";
}

function drawDonut(chartId, legendId, slices, total, centre, ariaLabel) {
  if (!slices.length) {
    $(chartId).innerHTML = '<div class="note" style="text-align:center;padding:30px 0">' +
      "Nothing recorded to allocate yet.</div>";
    $(legendId).innerHTML = "";
    return;
  }
  var W = 300, H = 220, cx = 150, cy = 110, rO = 88, rI = 58;
  var body = "";
  if (slices.length === 1) {
    // A single slice as a full circle — an arc from 0 to 360 degenerates to nothing.
    body += '<circle cx="' + cx + '" cy="' + cy + '" r="' + ((rO + rI) / 2) +
      '" fill="none" stroke="' + sliceColour(0) + '" stroke-width="' + (rO - rI) + '" data-slice="0" ' +
      'role="img" aria-label="' + esc(sliceSummary(slices[0])) + '"></circle>';
  } else {
    var angle = 0;
    slices.forEach(function (s, i) {
      var sweep = s.value / total * 360;
      if (sweep <= 0) return;
      var gap = sweep > 3 ? 1 : 0;
      body += '<path data-slice="' + i + '" d="' + arcPath(cx, cy, rO, rI, angle, angle + sweep - gap) +
        '" fill="' + sliceColour(i) + '" role="img" aria-label="' + esc(sliceSummary(s)) + '"></path>';
      angle += sweep;
    });
  }
  body += '<text x="' + cx + '" y="' + (cy - 2) + '" text-anchor="middle" fill="currentColor" ' +
    'style="font-size:17px;font-weight:600">' + esc(fmtRM(total)) + "</text>";
  body += '<text x="' + cx + '" y="' + (cy + 16) + '" text-anchor="middle" class="axis-t">' +
    esc(centre) + "</text>";

  $(chartId).innerHTML = '<svg class="chart" viewBox="0 0 ' + W + " " + H +
    '" preserveAspectRatio="xMidYMid meet" style="max-height:230px" role="img" ' +
    'aria-label="' + esc(ariaLabel) + '">' + body + "</svg>";

  $(legendId).innerHTML = '<div class="legend">' + slices.map(function (s, i) {
    return '<span class="lg" data-slice="' + i + '"><span class="lgd" style="background:' + sliceColour(i) + '"></span>' +
      esc(s.label) + ' <span class="lgv">' + esc(s.share.toFixed(1)) + "% · " +
      esc(fmtRM(s.value)) + "</span></span>";
  }).join("") + "</div>";

  WM.attachSlices($(chartId), $(legendId), slices.map(function (s, i) {
    return { html: sliceTip(s, i) };
  }));
}

// A donut on the Net worth screen opens the lines behind a slice. Slices and legend rows are
// redrawn with the chart, so the click is handled once on their containers; `go` is null for
// a cut the drill-down has no matching filter for, which leaves the chart hover-only.
function makePickable(chartId, legendId, labels, go) {
  var chart = $(chartId), legend = $(legendId);
  var donut = chart.closest ? chart.closest(".donut") : null;
  chart._pick = go ? { labels: labels, go: go } : null;
  if (donut) donut.classList.toggle("pick", !!go);
  if (chart._pickBound) return;
  chart._pickBound = true;
  function handle(e) {
    var n = e.target && e.target.closest ? e.target.closest("[data-slice]") : null;
    if (!n || !chart._pick) return;
    var label = chart._pick.labels[parseInt(n.getAttribute("data-slice"), 10)];
    if (label !== undefined) chart._pick.go(label);
  }
  [chart, legend].forEach(function (node) {
    node.addEventListener("click", handle);
    node.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handle(e); }
    });
  });
}

function sliceSummary(s) {
  return s.label + ", " + s.share.toFixed(1) + " percent, " + fmtRM(s.value);
}

// The pop-out for one slice. A slice that rests on carried-forward figures says so in a
// sentence as well as the asterisk, the same as the trend chart's months.
function sliceTip(s, i) {
  var n = s.count;
  return '<div class="hv-h"><i class="hv-sw" style="background:' + sliceColour(i) + '"></i>' + esc(s.label) + "</div>" +
    '<div class="hv-row"><span>Value</span><b>' + esc(fmtRM(s.value)) +
      (s.partial ? '<span class="stale-mark">*</span>' : "") + "</b></div>" +
    '<div class="hv-row"><span>Share of assets</span><b>' + esc(s.share.toFixed(1)) + "%</b></div>" +
    (n ? '<div class="hv-row"><span>Made up of</span><b>' + n + (n === 1 ? " holding" : " holdings") + "</b></div>" : "") +
    (s.partial ? '<div class="hv-note">* Includes figures carried forward from an earlier month.</div>' : "");
}

// The categories of the strip, as a donut. Liabilities are not a slice of assets, so the
// donut is of what is owned and the strip below keeps the subtraction.
function renderCategoryDonut() {
  var t = WM.categoryTotals(viewState(), WM.currentPeriod());
  var slices = t.categories.filter(function (c) { return c.total > 0; }).map(function (c) {
    return {
      label: c.label, value: c.total, share: t.assets ? c.total / t.assets * 100 : 0,
      count: c.count, partial: c.partial
    };
  });
  drawDonut("classChart", "classLegend", slices, t.assets, "assets", "Assets by category");
  makePickable("classChart", "classLegend", slices.map(function (s) { return s.label; }), function (label) {
    openDetail("assets", { dim: "category", value: label });
  });
}

function renderAllocation() {
  renderCategoryDonut();
  var period = WM.currentPeriod();
  var sel = $("allocDim");
  // By person only once there is more than one person to divide by.
  var dims = Object.keys(WM.DIMENSIONS).filter(function (k) {
    return k !== "person" || WM.isHousehold(state);
  });
  if (sel.options.length !== dims.length) {
    var was = sel.value;
    sel.innerHTML = dims.map(function (k) {
      return '<option value="' + esc(k) + '">' + esc(WM.DIMENSIONS[k].label) + "</option>";
    }).join("");
    // The donut beside this one is already by category, so the second view opens on a
    // different question rather than drawing the same chart twice.
    sel.value = was && dims.indexOf(was) >= 0 ? was : "institution";
  }
  var alloc = WM.allocation(viewState(), period, sel.value || "class");
  $("allocTitle").textContent = "By " + alloc.label.charAt(0).toLowerCase() + alloc.label.slice(1);
  drawDonut("allocChart", "allocLegend", alloc.slices, alloc.total, "assets",
    "Allocation by " + alloc.label);
  // Only the cuts the drill-down also has: institution and liquidity.
  var pickDim = { institution: "institution", liquidity: "liquidity" }[alloc.dimension];
  makePickable("allocChart", "allocLegend", alloc.slices.map(function (s) { return s.label; }),
    pickDim ? function (label) {
      openDetail("assets", { dim: pickDim, value: label === "Unknown" ? "—" : label });
    } : null);
}

// The date the last debt clears, which the payoff engine already knows and no screen was
// showing. Paying the minimums is the honest baseline: it is what happens if nothing
// changes. The saving from paying more is shown beside it, so the card answers "when" and
// "how much sooner" in one line each.
function debtFreeHtml() {
  var base = WM.run(viewState(), "minimums", 0);
  if (!base || !base.monthsToDebtFree) return "";

  var when = WM.currentPeriod();
  for (var i = 0; i < base.monthsToDebtFree; i++) when = WM.nextPeriod(when);

  var extra = WM.parseAmount($("strat_extra") ? $("strat_extra").value : "");
  var sooner = "";
  if (extra.value) {
    var cmp = WM.compare(viewState(), extra.value);
    if (cmp && cmp.monthsSavedVsMinimums > 0) {
      sooner = cmp.monthsSavedVsMinimums + (cmp.monthsSavedVsMinimums === 1 ? " month" : " months") +
        " sooner with " + fmtRM(extra.value) + " extra";
    }
  }

  return '<div class="kpi"><div class="k">Debt-free</div><div class="v">' +
    esc(monthLabel(when)) + "</div>" +
    '<div class="d ' + (sooner ? "up" : "neu") + '">' +
    esc(sooner || base.monthsToDebtFree + " months at current instalments") + "</div></div>";
}

// Runway and savings rate share a home on the net worth screen: both answer "how solid
// is this", which is a different question from "how much is it".
function renderResilience() {
  var period = WM.currentPeriod();
  var vs = viewState();
  var run = WM.emergencyRunway(vs, period);
  var save = WM.savingsRate(vs, period, 12);
  // Take-home and spending belong to people, so a joint view has neither to divide by.
  var jointView = personView === WM.JOINT;
  // A household figure resting on some people's numbers but not others' says whose is missing.
  function gap(r) {
    return WM.isHousehold(vs) && r.missing && r.missing.length
      ? " · nothing from " + r.missing.join(", ") : "";
  }

  var runHtml;
  if (run.months === null) {
    runHtml = '<div class="kpi"><div class="k">Emergency runway</div><div class="v" style="font-size:16px">—</div>' +
      '<div class="d neu">' + (jointView ? "Spending is recorded per person, not jointly"
        : "Add your monthly spending on the Data tab") + "</div></div>";
  } else {
    // Three months is the common floor; six is the usual comfortable target.
    var tone = run.months >= 6 ? "up" : run.months >= 3 ? "neu" : "dn";
    runHtml = '<div class="kpi"><div class="k">Emergency runway</div><div class="v">' +
      esc(run.months) + (run.months === 1 ? " month" : " months") + "</div>" +
      '<div class="d ' + tone + '">' + esc(fmtRM(run.liquid)) + " liquid ÷ " +
      esc(fmtRM(run.monthlyExpenses)) + "/month" + esc(gap(run)) + "</div></div>";
  }

  var saveHtml;
  if (save.pct === null) {
    saveHtml = '<div class="kpi"><div class="k">Savings rate</div><div class="v" style="font-size:16px">—</div>' +
      '<div class="d neu">' + (jointView ? "Take-home is recorded per person, not jointly"
        : "Add your take-home on the Data tab") + "</div></div>";
  } else {
    saveHtml = '<div class="kpi"><div class="k">Savings rate</div><div class="v">' +
      esc(save.pct) + "%</div>" +
      '<div class="d neu">' + esc(fmtRM(save.monthlyAverage)) + "/month over 12 months" + esc(gap(save)) + "</div></div>";
  }

  // Fees as a third tile on the same row: runway and savings rate say how much is
  // coming in and how long it lasts, fee drag says what is quietly going out (FR-4.7).
  var drag = WM.feeDrag(vs, period);
  var feeHtml;
  if (!drag.lines.length) {
    feeHtml = '<div class="kpi"><div class="k">Fees</div><div class="v" style="font-size:16px">—</div>' +
      '<div class="d neu">No holding has a fee rate set</div></div>';
  } else {
    // The weighted average is the honest headline: a big ringgit figure on a big
    // portfolio is not the same news as the same figure on a small one.
    var charged = drag.lines.reduce(function (n, l) { return n + l.balance; }, 0);
    var avgPct = charged > 0 ? Math.round(drag.totalAnnualFee / charged * 10000) / 100 : 0;
    feeHtml = '<div class="kpi"><div class="k">Fees</div><div class="v">' +
      esc(fmtRM(drag.totalAnnualFee)) + "</div>" +
      '<div class="d dn">' + esc(avgPct.toFixed(2)) + "% a year on " + esc(fmtRM(charged)) + "</div></div>";
  }

  $("resilience").innerHTML = runHtml + saveHtml + feeHtml + debtFreeHtml();
}

// Which holdings the fees are actually coming from, dearest first — a total with no
// breakdown names no lever. Hidden entirely when no holding charges a fee, rather than
// showing an empty card on a portfolio that has none.
function renderFees() {
  var drag = WM.feeDrag(viewState(), WM.currentPeriod());
  if (!drag.lines.length) {
    $("feesWrap").style.display = "none";
    $("feesList").innerHTML = "";
    return;
  }
  $("feesWrap").style.display = "";

  var lines = drag.lines.slice().sort(function (a, b) { return b.annualFee - a.annualFee; });
  $("feesList").innerHTML = lines.map(function (l) {
    return '<div class="wline"><div class="wn">' + esc(l.name) +
      '<div class="ws">' + esc(String(l.feePct)) + "% a year on " + esc(fmtRM(l.balance)) +
      "</div></div>" +
      '<div class="wv">' + esc(fmtRM(Math.round(l.annualFee * 100) / 100)) + "</div></div>";
  }).join("") +
    '<div class="subtot"><span>A year in fees</span><span class="wv">' +
    esc(fmtRM(drag.totalAnnualFee)) + "</span></div>";
}

// One row per person: their name, take-home and spending (FR-13.3). The rows are rebuilt
// only when the people change, so a re-render cannot wipe a figure being typed.
var peopleRowsKey = null;

function renderPeopleRows() {
  var list = WM.people(state);
  var key = list.map(function (p) { return p.id; }).join("|");
  if (key !== peopleRowsKey) {
    peopleRowsKey = key;
    $("peopleRows").innerHTML = list.map(function (p) {
      var id = esc(p.id);
      var removable = p.id !== WM.SELF_ID;
      return '<div class="fgrid person-row" data-person="' + id + '">' +
        '<div class="fitem"><label class="fl" for="pp_name_' + id + '">Name</label>' +
          '<input type="text" id="pp_name_' + id + '" autocomplete="off"></div>' +
        '<div class="fitem"><label class="fl" for="set_income_' + id + '">Take-home each month</label>' +
          '<input type="text" inputmode="decimal" id="set_income_' + id + '" placeholder="—"></div>' +
        '<div class="fitem"><label class="fl" for="set_expenses_' + id + '">Spending each month</label>' +
          '<input type="text" inputmode="decimal" id="set_expenses_' + id + '" placeholder="—"></div>' +
        (removable ? '<div class="fitem person-rm"><button type="button" class="btn sm" data-remove-person="' + id +
          '">Remove</button></div>' : "") +
        "</div>";
    }).join("");
  }
  list.forEach(function (p) {
    [["pp_name_", p.name || ""], ["set_income_", WM.formatAmount(p.monthlyIncome)],
     ["set_expenses_", WM.formatAmount(p.monthlyExpenses)]].forEach(function (f) {
      var el = $(f[0] + p.id);
      if (el && document.activeElement !== el) el.value = f[1];
    });
  });
}

$("peopleRows").onclick = function (e) {
  var b = e.target.closest ? e.target.closest("[data-remove-person]") : null;
  if (!b) return;
  var id = b.getAttribute("data-remove-person");
  var name = WM.personName(state, id);
  var owned = WM.ownedBy(state, id);
  if (owned.total) {
    // Refused rather than reassigned: moving someone's accounts to another person without
    // asking would change two people's net worth from one tap.
    toast(name + " still owns " + owned.total + (owned.total === 1 ? " record" : " records") +
      ". Move them to someone else first.");
    return;
  }
  WM.softDelete(state.people, id, deviceId);
  commit();
  toast(name + " removed");
};

$("addPersonBtn").onclick = function () {
  var p = WM.newPerson(deviceId, null, "Person " + (WM.people(state).length + 1));
  state.people.push(p);
  commit();
  var el = $("pp_name_" + p.id);
  if (el) { el.focus(); el.select(); }
  toast("Added. Give them a name and Save");
};

function renderSettingsFields() {
  renderPeopleRows();
  if (document.activeElement !== $("set_concentration")) {
    // Blank shows the default as a placeholder rather than as a value, so the box says
    // "nothing set, 20% is in force" instead of claiming the owner chose 20%.
    var conc = state.settings.concentrationPct;
    $("set_concentration").value = (conc === null || conc === undefined || conc === "")
      ? "" : String(conc);
  }
  var income = WM.monthlyFigure(state, "monthlyIncome");
  var spend = WM.monthlyFigure(state, "monthlyExpenses");
  $("settingsNote").textContent = income.value === null && spend.value === null ? "Neither is set yet." : "";
}

$("saveSettingsBtn").onclick = function () {
  // Every row is checked before anything is written, so one bad figure saves nothing.
  var rows = [];
  var bad = false, unnamed = false;
  WM.people(state).forEach(function (p) {
    var nameEl = $("pp_name_" + p.id);
    if (!nameEl) return;
    var income = WM.parseAmount($("set_income_" + p.id).value);
    var expenses = WM.parseAmount($("set_expenses_" + p.id).value);
    if (income.error || expenses.error) bad = true;
    var name = nameEl.value.trim();
    if (!name) unnamed = true;
    rows.push({ person: p, name: name, income: income.value, expenses: expenses.value });
  });
  if (bad) {
    toast("Those must be numbers");
    return;
  }
  if (unnamed) {
    toast("Everyone needs a name");
    return;
  }
  // A share, not an amount — parsed as a plain number, and blank clears it back to the
  // default rather than being stored as zero, which would flag every holding.
  var raw = $("set_concentration").value.trim().replace(/%$/, "");
  var conc = null;
  if (raw !== "") {
    var n = Number(raw);
    if (isNaN(n) || n <= 0 || n > 100) {
      toast("The warning share must be between 1 and 100");
      return;
    }
    conc = n;
  }

  rows.forEach(function (r) {
    var p = r.person;
    // Only a real change is stamped, so an untouched person keeps the time they were last
    // edited — which is what the merge of ADR 002 will compare.
    if (p.name === r.name && p.monthlyIncome === r.income && p.monthlyExpenses === r.expenses) return;
    WM.upsert(state, "people", { id: p.id, name: r.name, monthlyIncome: r.income, monthlyExpenses: r.expenses }, deviceId);
  });
  state.settings.concentrationPct = conc;
  commit();
  toast("Saved");
};

function renderPidm() {
  var over = WM.pidmExposure(viewState(), WM.currentPeriod()).filter(function (e) { return e.overLimit; });
  if (!over.length) { $("pidmWrap").style.display = "none"; return; }
  $("pidmWrap").style.display = "";
  $("pidmNote").innerHTML = "<b>Above PIDM cover.</b> " + over.map(function (e) {
    return esc(fmtRM(e.protectedTotal)) + " held at <b>" + esc(e.institution) +
      "</b> — " + esc(fmtRM(e.excess)) + " above the " + esc(fmtRM(e.limit)) + " limit";
  }).join("; ") + ". The limit applies per depositor per member bank, so splitting across " +
    "institutions restores full cover.";
}

// FR-4.8. One holding carrying too much of the portfolio is a risk the allocation donut
// shows but does not name — a slice looks large only if you already know what large is.
// This states the share, the threshold it passed, and what it is worth, in words as well
// as position, because colour is never the only signal (NFR-9).
function renderConcentration() {
  var c = WM.concentration(viewState(), WM.currentPeriod());
  if (!c.over.length) { $("concWrap").style.display = "none"; return; }
  $("concWrap").style.display = "";

  var lead = c.over.length === 1
    ? "<b>One holding is " + esc(String(c.over[0].sharePct)) + "% of the portfolio.</b> "
    : "<b>" + esc(String(c.over.length)) + " holdings are each above " +
      esc(String(c.thresholdPct)) + "% of the portfolio.</b> ";

  var named = c.over.map(function (l) {
    return "<b>" + esc(l.name) + "</b> at " + esc(String(l.sharePct)) + "% (" +
      esc(fmtRM(l.balance)) + ")";
  }).join("; ");

  var tail = c.isDefault
    ? " Measured against the default of " + esc(String(c.thresholdPct)) +
      "%, which you can change on the Data tab."
    : " Measured against your " + esc(String(c.thresholdPct)) + "% setting.";

  // Shares are of what the total could count. Saying so matters: with a holding left out,
  // every share here is larger than it would be once a rate brings that holding back in.
  var excluded = c.excludedCount
    ? " " + esc(String(c.excludedCount)) + " holding" + (c.excludedCount === 1 ? " is" : "s are") +
      " left out of the total for want of an exchange rate, so these shares are of what" +
      " could be counted."
    : "";

  $("concNote").innerHTML = lead + named + "." + tail + excluded +
    " Concentration is not a mistake — it is a position. This only says how large it is.";
}

// ---- loan schedules --------------------------------------------------------

var openSchedules = {};

function pct(n) {
  return n === null || n === undefined || isNaN(n) ? "—" : Number(n).toFixed(2) + "%";
}

// What-if inputs, held in memory only — a simulation is not a decision, so nothing is
// written to the store until the owner actually pays the money.
var simInputs = {};

// The interest-saving simulator. Reducing-balance loans get a payment slider; flat-rate
// facilities get early settlement instead, because paying extra monthly does not reduce
// term charges that were fixed on day one.
function renderSimulator(l, s) {
  var sim = simInputs[l.id] || {};

  if (s.basis === "flat") {
    var paid = sim.settleAfter === undefined ? Math.min(12, s.months - 1) : sim.settleAfter;
    var set = WM.ruleOf78Settlement(s, paid);
    var body = "";
    if (set) {
      body = '<div class="lsum">' +
        '<div><div class="k">Settle after</div><div class="v">' + set.instalmentsPaid + " mths</div></div>" +
        '<div><div class="k">Settlement figure</div><div class="v">' + esc(fmtRM(set.settlementAmount)) + "</div></div>" +
        '<div><div class="k">Rebate (Rule of 78)</div><div class="v">' + esc(fmtRM(set.rebate)) + "</div></div>" +
        "</div>" +
        '<div class="cmp">Paying the remaining ' + set.instalmentsRemaining + " instalments in full would cost <b>" +
        esc(fmtRM(set.outstandingInstalments)) + "</b>. Settling now costs <b>" + esc(fmtRM(set.settlementAmount)) +
        "</b>, saving <b>" + esc(fmtRM(set.rebate)) + "</b>." +
        " Note the rebate is smaller than the <b>" + esc(fmtRM(set.interestIfContinued)) +
        "</b> of interest still nominally outstanding — Rule of 78 front-loads the charges.</div>";
    }
    return '<hr class="hr"><div class="sec-t" style="margin-bottom:8px">Early settlement</div>' +
      '<div class="warnbox" style="margin-bottom:10px">Paying extra each month does <b>not</b> cut the interest on a flat-rate hire purchase — the term charges were fixed when you signed. The only way to save is to settle early, and the rebate is set by the Hire Purchase Act.</div>' +
      '<div class="fgrid"><div class="fitem">' +
      '<label class="fl" for="sim_' + esc(l.id) + '">Instalments paid before settling</label>' +
      '<input type="number" id="sim_' + esc(l.id) + '" min="0" max="' + (s.months - 1) +
      '" value="' + paid + '" data-simsettle="' + esc(l.id) + '"></div></div>' + body;
  }

  var payment = sim.payment === undefined ? s.instalment : sim.payment;
  var result = WM.simulatePayment(l, payment);
  var body2 = "";
  if (result && result.error) {
    body2 = '<div class="dangerbox" style="margin-top:10px">' + esc(result.error) + "</div>";
  } else if (result && result.comparison) {
    var c = result.comparison;
    if (c.monthsSaved === 0 && c.interestSaved === 0) {
      body2 = '<div class="cmp">That is the contractual instalment, so there is nothing saved yet. ' +
        "Raise it to see the effect.</div>";
    } else {
      var years = Math.floor(Math.abs(c.monthsSaved) / 12);
      var rem = Math.abs(c.monthsSaved) % 12;
      var span = (years ? years + (years === 1 ? " year " : " years ") : "") +
        (rem ? rem + (rem === 1 ? " month" : " months") : "");
      body2 = '<div class="lsum">' +
        '<div><div class="k">Interest saved</div><div class="v">' + esc(fmtRM(c.interestSaved)) + "</div></div>" +
        '<div><div class="k">Time saved</div><div class="v">' + Math.abs(c.monthsSaved) + " mths</div></div>" +
        '<div><div class="k">New payoff</div><div class="v">' + esc(monthLabel(c.acceleratedPayoff)) + "</div></div>" +
        "</div>" +
        '<div class="cmp">Paying <b>' + esc(fmtRM(payment)) + "</b> instead of <b>" + esc(fmtRM(s.instalment)) +
        "</b> clears the loan in " + c.acceleratedMonths + " months rather than " + c.baselineMonths +
        (span ? " — <b>" + esc(span.trim()) + "</b> earlier" : "") +
        ", and cuts total interest from <b>" + esc(fmtRM(c.baselineInterest)) + "</b> to <b>" +
        esc(fmtRM(c.acceleratedInterest)) + "</b>.</div>" +
        drawPayoffChart(result.baseline, result.accelerated);
    }
  }

  return '<hr class="hr"><div class="sec-t" style="margin-bottom:8px">Interest saving scenario</div>' +
    '<p class="note" style="margin-bottom:10px">Type a different monthly payment to see what it saves. Nothing is saved to your data — this is a what-if.</p>' +
    '<div class="fgrid"><div class="fitem">' +
    '<label class="fl" for="sim_' + esc(l.id) + '">Monthly payment</label>' +
    '<input type="text" inputmode="decimal" id="sim_' + esc(l.id) + '" value="' +
    esc(WM.formatAmount(payment)) + '" data-simpay="' + esc(l.id) + '"></div></div>' + body2;
}

// Amortisation as a stacked area: interest below, principal above, per instalment
// (FR-6.6). On a reducing loan the interest band tapers as the balance falls; on a flat
// facility it is a constant slab, which makes the difference between the two visible at
// a glance rather than only in the numbers.
function drawAmortChart(schedule, simulated) {
  if (!schedule.rows.length) return "";

  var W = 720, H = 200, ml = 58, mr = 12, mt = 10, mb = 26;
  var pw = W - ml - mr, ph = H - mt - mb;
  var rows = schedule.rows;
  var maxPay = rows.reduce(function (m, r) { return Math.max(m, r.payment); }, 0);
  if (maxPay <= 0) return "";

  var X = function (i) { return ml + (rows.length === 1 ? pw / 2 : (i / (rows.length - 1)) * pw); };
  var Y = function (v) { return mt + ph - (v / maxPay) * ph; };

  var body = "";
  [0, maxPay / 2, maxPay].forEach(function (t) {
    var y = Y(t);
    body += '<line class="gridline" x1="' + ml + '" y1="' + y.toFixed(1) + '" x2="' + (W - mr) +
      '" y2="' + y.toFixed(1) + '"></line>' +
      '<text class="axis-t" x="' + (ml - 8) + '" y="' + (y + 3.5).toFixed(1) +
      '" text-anchor="end">' + esc(shortRM(t)) + "</text>";
  });

  // Interest band from the baseline up; principal band stacked on top of it.
  var interestTop = rows.map(function (r, i) { return X(i).toFixed(1) + "," + Y(r.interest).toFixed(1); });
  var totalTop = rows.map(function (r, i) { return X(i).toFixed(1) + "," + Y(r.payment).toFixed(1); });

  body += '<path d="M' + X(0).toFixed(1) + "," + Y(0).toFixed(1) + " L" + interestTop.join(" L") +
    " L" + X(rows.length - 1).toFixed(1) + "," + Y(0).toFixed(1) +
    ' Z" fill="var(--bad)" fill-opacity="0.55"></path>';
  body += '<path d="M' + interestTop.join(" L") + " L" + totalTop.slice().reverse().join(" L") +
    ' Z" fill="var(--accent)" fill-opacity="0.55"></path>';

  var step = Math.max(1, Math.ceil(rows.length / 6));
  rows.forEach(function (r, i) {
    if (i % step !== 0 && i !== rows.length - 1) return;
    body += '<text class="axis-t" x="' + X(i).toFixed(1) + '" y="' + (H - 8) +
      '" text-anchor="middle">' + esc(r.period ? monthLabel(r.period) : String(r.n)) + "</text>";
  });

  var key = queueHover({
    plot: { top: mt, bottom: mt + ph },
    points: rows.map(function (r, i) {
      return {
        x: X(i),
        markers: function () {
          return [{ y: Y(r.interest), colour: "var(--bad)" }, { y: Y(r.payment), colour: "var(--accent)" }];
        },
        html: function () {
          return '<div class="hv-h">Instalment ' + esc(String(r.n)) + (r.period ? " · " + esc(longMonth(r.period)) : "") + "</div>" +
            '<div class="hv-row"><span><i class="hv-sw" style="background:var(--bad)"></i>Interest</span><b>' + esc(fmtRM(r.interest)) + "</b></div>" +
            '<div class="hv-row"><span><i class="hv-sw" style="background:var(--accent)"></i>Principal</span><b>' + esc(fmtRM(r.principal)) + "</b></div>" +
            '<div class="hv-row hv-total"><span>Payment</span><b>' + esc(fmtRM(r.payment)) + "</b></div>" +
            '<div class="hv-row"><span>Balance after</span><b>' + esc(fmtRM(r.balance)) + "</b></div>";
        }
      };
    })
  });
  return '<div data-hvkey="' + key + '"><svg class="chart" viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="xMidYMid meet" ' +
    'role="img" aria-label="Interest and principal per instalment over the life of the loan. Use the arrow keys to read each instalment.">' +
    body + "</svg>" +
    '<div class="legend">' +
    '<span class="lg"><span class="lgd" style="background:var(--bad);opacity:.7"></span>Interest</span>' +
    '<span class="lg"><span class="lgd" style="background:var(--accent);opacity:.7"></span>Principal</span>' +
    "</div></div>";
}

// The loan charts are built as strings and put on the page by their caller, so the hover
// for each is queued here and attached once its drawing exists.
var hoverQueue = {}, hoverSeq = 0;
function queueHover(opts) {
  var key = "hv" + (++hoverSeq);
  hoverQueue[key] = opts;
  return key;
}
function attachQueuedHover(root) {
  Array.prototype.forEach.call(root.querySelectorAll("[data-hvkey]"), function (host) {
    var opts = hoverQueue[host.getAttribute("data-hvkey")];
    if (opts) WM.attachHover(host, opts);
    delete hoverQueue[host.getAttribute("data-hvkey")];
    host.removeAttribute("data-hvkey");
  });
  // Anything queued for a drawing that never reached the page is dropped, not kept.
  hoverQueue = {};
}

// Baseline against accelerated balance over time (FR-6.7).
function drawPayoffChart(baseline, accelerated) {
  if (!baseline.rows.length || !accelerated.rows.length) return "";
  var W = 720, H = 180, ml = 58, mr = 12, mt = 10, mb = 26;
  var pw = W - ml - mr, ph = H - mt - mb;
  var span = Math.max(baseline.rows.length, accelerated.rows.length);
  var maxBal = baseline.principal;

  var X = function (i) { return ml + (span === 1 ? pw / 2 : (i / (span - 1)) * pw); };
  var Y = function (v) { return mt + ph - (v / maxBal) * ph; };

  function line(rows, colour, dashed) {
    var d = rows.map(function (r, i) { return X(i).toFixed(1) + "," + Y(r.balance).toFixed(1); });
    return '<path d="M' + X(0).toFixed(1) + "," + Y(baseline.principal).toFixed(1) + " L" + d.join(" L") +
      '" fill="none" stroke="' + colour + '" stroke-width="2" stroke-linejoin="round"' +
      (dashed ? ' stroke-dasharray="5 4"' : "") + "></path>";
  }

  var body = '<line class="gridline" x1="' + ml + '" y1="' + Y(0).toFixed(1) + '" x2="' + (W - mr) +
    '" y2="' + Y(0).toFixed(1) + '"></line>' +
    '<text class="axis-t" x="' + (ml - 8) + '" y="' + (Y(maxBal) + 3.5).toFixed(1) +
    '" text-anchor="end">' + esc(shortRM(maxBal)) + "</text>" +
    line(baseline.rows, "var(--tx3)", true) + line(accelerated.rows, "var(--good)", false);

  var key = queueHover({
    plot: { top: mt, bottom: mt + ph },
    points: Array.apply(null, { length: span }).map(function (_, i) {
      var b = baseline.rows[i], a = accelerated.rows[i];
      return {
        x: X(i),
        markers: function () {
          var m = [];
          if (b) m.push({ y: Y(b.balance), colour: "var(--tx3)" });
          if (a) m.push({ y: Y(a.balance), colour: "var(--good)" });
          return m;
        },
        html: function () {
          var r = b || a;
          return '<div class="hv-h">Instalment ' + esc(String(r.n)) + (r.period ? " · " + esc(longMonth(r.period)) : "") + "</div>" +
            '<div class="hv-row"><span><i class="hv-sw" style="background:var(--tx3)"></i>As contracted</span><b>' +
              (b ? esc(fmtRM(b.balance)) : "Cleared") + "</b></div>" +
            '<div class="hv-row"><span><i class="hv-sw" style="background:var(--good)"></i>Paying more</span><b>' +
              (a ? esc(fmtRM(a.balance)) : "Cleared") + "</b></div>";
        }
      };
    })
  });
  return '<div data-hvkey="' + key + '"><svg class="chart" viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="xMidYMid meet" ' +
    'role="img" aria-label="Balance over time, contractual against accelerated. Use the arrow keys to read each instalment.">' + body + "</svg>" +
    '<div class="legend">' +
    '<span class="lg"><span class="lgd" style="background:var(--tx3)"></span>As contracted</span>' +
    '<span class="lg"><span class="lgd" style="background:var(--good)"></span>Paying more</span>' +
    "</div></div>";
}

// Only shown with two or more debts — with one, "which first" is not a question.
function renderStrategy() {
  var debts = WM.live(state.liabilities);
  if (debts.length < 2) { $("strategyWrap").style.display = "none"; return; }

  var extra = WM.parseAmount($("strat_extra").value);
  if (extra.error) {
    $("strategyWrap").style.display = "";
    $("strategyResult").innerHTML = '<div class="dangerbox">That must be a number.</div>';
    return;
  }

  var cmp = WM.compare(state, extra.value || 0);
  if (!cmp) { $("strategyWrap").style.display = "none"; return; }
  $("strategyWrap").style.display = "";

  var order = WM.costOrder(state);
  var misranked = order.filter(function (d) { return d.understated; });

  function months(n) {
    var y = Math.floor(n / 12), m = n % 12;
    return (y ? y + (y === 1 ? " yr " : " yrs ") : "") + (m ? m + " mths" : "");
  }

  var best = cmp[cmp.best];
  var rows = best.order.map(function (o, i) {
    return "<li><b>" + esc(o.name) + "</b> — cleared month " + o.month +
      " (" + esc(o.via) + ")</li>";
  }).join("");

  // A quoted rate can rank a hire purchase as the cheapest debt when it is the dearest.
  // Say so plainly, because it inverts the whole answer.
  var flatNote = misranked.length
    ? '<div class="warnbox" style="margin-top:12px"><b>Ranked by real cost.</b> ' +
      misranked.map(function (d) {
        return esc(d.name) + " quotes " + esc(pct(d.quotedRatePct)) + " flat but actually costs <b>" +
          esc(pct(d.effectiveRatePct)) + "</b>";
      }).join("; ") + ". Ordering by the quoted figure would pay it off last when it should " +
      "be first. Extra money cannot reduce a flat-rate loan's charges either, so here it is " +
      "accumulated until the facility can be settled outright.</div>"
    : "";

  $("strategyResult").innerHTML =
    '<p class="note" style="margin-bottom:12px">With ' + esc(fmtRM(extra.value || 0)) +
    " a month spare on top of every minimum. When a debt clears, its instalment rolls into the next.</p>" +
    '<div class="lsum">' +
    '<div><div class="k">Best order</div><div class="v" style="font-size:17px">' +
      (cmp.best === "avalanche" ? "Dearest first" : "Smallest first") + "</div></div>" +
    '<div><div class="k">Debt-free in</div><div class="v">' + esc(months(best.monthsToDebtFree)) + "</div></div>" +
    '<div><div class="k">Interest saved</div><div class="v">' + esc(fmtRM(cmp.interestSavedVsMinimums)) +
      '</div><div class="k" style="margin-top:4px">vs minimums only</div></div>' +
    '<div><div class="k">Time saved</div><div class="v">' + esc(months(cmp.monthsSavedVsMinimums)) + "</div></div>" +
    "</div>" +
    flatNote +
    '<div class="cmp"><b>Order to clear them in:</b><ul class="losslist">' + rows + "</ul>" +
    (cmp.avalancheAdvantage > 0
      ? "Paying the dearest first saves <b>" + esc(fmtRM(cmp.avalancheAdvantage)) +
        "</b> more than paying the smallest first. If clearing a small debt quickly would keep " +
        "you going, that is a reasonable trade for the difference."
      : "Both orders cost the same here, so take whichever keeps you at it.") + "</div>";
}

function renderLoans() {
  var list = WM.live(state.liabilities);
  if (!list.length) {
    $("loanList").innerHTML = '<div class="card"><div class="empty">' +
      '<div class="et">No loans</div>' +
      '<div class="es">Add a liability on the Accounts tab to see its schedule.</div></div></div>';
    return;
  }

  var period = WM.currentPeriod();
  $("loanList").innerHTML = list.map(function (l) {
    var s = WM.scheduleFor(l);

    if (s.error) {
      return '<div class="card" style="margin-bottom:12px"><div class="acct-h">' +
        '<span class="acct-n">' + esc(l.name) + "</span></div>" +
        '<div class="dangerbox" style="margin-top:10px">' + esc(s.error) + "</div></div>";
    }
    if (!s.rows.length) {
      return '<div class="card" style="margin-bottom:12px"><div class="acct-h">' +
        '<span class="acct-n">' + esc(l.name) + "</span>" +
        '<span class="tag">' + (l.rateBasis === "flat" ? "Flat rate" : "Reducing") + "</span></div>" +
        '<p class="note" style="margin-top:8px">Enter principal, rate and tenure to see a schedule.</p></div>';
    }

    var pos = WM.positionInSchedule(s, period);
    var open = !!openSchedules[l.id];

    // The same terms on the other basis. For a hire purchase this is the number that
    // shows what the flat quote actually costs.
    var other = l.rateBasis === "flat"
      ? WM.reducingSchedule({ principal: l.principal, ratePct: l.ratePct, tenureMonths: l.tenureMonths })
      : WM.flatSchedule({ principal: l.principal, ratePct: l.ratePct, tenureMonths: l.tenureMonths });
    var cmp = "";
    if (other.rows.length && l.rateBasis === "flat") {
      cmp = '<div class="cmp">At the same quoted rate on a reducing basis this loan would cost <b>' +
        esc(fmtRM(other.totalInterest)) + "</b> in interest instead of <b>" + esc(fmtRM(s.totalInterest)) +
        "</b> — a flat quote of " + esc(pct(l.ratePct)) + " really costs about <b>" +
        esc(pct(s.effectiveRatePct)) + "</b> a year.</div>";
    }

    var rows = s.rows.map(function (r) {
      var isPaid = r.period && r.period <= period;
      return '<tr' + (isPaid ? ' class="paid"' : "") + "><td>" + r.n + "</td><td>" +
        esc(r.period ? monthLabel(r.period) : "—") + '</td><td class="r">' + esc(fmtRM(r.payment)) +
        '</td><td class="r">' + esc(fmtRM(r.interest)) + '</td><td class="r">' + esc(fmtRM(r.principal)) +
        '</td><td class="r">' + esc(fmtRM(r.balance)) + "</td></tr>";
    }).join("");

    // Whether this loan has ever been checked against a real statement, and how it went.
    var chk = checkFor(l.id);
    var rec = chk ? WM.reconcile(s, chk) : null;
    var checkTag = '<span class="tag">Unverified</span>';
    if (rec && rec.found) {
      checkTag = rec.verdict === "exact"
        ? '<span class="tag good">Matches statement</span>'
        : rec.termsVerified
          // The instalment matched even though something else did not — the terms are
          // right, so the schedule's shape can be trusted even if a rest-basis detail
          // is still off.
          ? '<span class="tag good">Instalment verified</span>'
          : rec.verdict === "close" && !rec.mustBeExact
            ? '<span class="tag">Close to statement</span>'
            : '<span class="tag" style="background:rgba(226,80,79,.16);color:#f08585">Disagrees with statement</span>';
    }

    var sim = renderSimulator(l, s);

    return '<div class="card" style="margin-bottom:12px">' +
      '<div class="acct-h"><span class="acct-n">' + esc(l.name) + "</span>" +
      '<span class="tag">' + (s.basis === "flat" ? "Flat rate" : "Reducing balance") + "</span>" +
      '<span class="tag">' + esc(pct(l.ratePct)) + "</span>" +
      checkTag +
      "</div>" +
      '<div class="lsum">' +
      '<div><div class="k">Instalment</div><div class="v">' + esc(fmtRM(s.instalment)) + "</div></div>" +
      '<div><div class="k">Total interest</div><div class="v">' + esc(fmtRM(s.totalInterest)) + "</div></div>" +
      '<div><div class="k">Total payable</div><div class="v">' + esc(fmtRM(s.totalPaid)) + "</div></div>" +
      '<div><div class="k">Effective rate</div><div class="v">' + esc(pct(s.effectiveRatePct)) + "</div></div>" +
      '<div><div class="k">Payoff</div><div class="v">' + esc(s.payoffPeriod ? monthLabel(s.payoffPeriod) : "—") + "</div></div>" +
      (pos ? '<div><div class="k">Paid so far</div><div class="v">' + pos.instalmentsPaid + " / " + s.months + "</div></div>" : "") +
      "</div>" +
      drawAmortChart(s) + cmp + sim +
      '<button class="btn sm" data-sched="' + esc(l.id) + '">' +
      (open ? "Hide schedule" : "Show schedule (" + s.months + " rows)") + "</button>" +
      (open ? '<div class="tscroll"><table><thead><tr><th>#</th><th>Month</th>' +
        '<th class="r">Payment</th><th class="r">Interest</th><th class="r">Principal</th>' +
        '<th class="r">Balance</th></tr></thead><tbody>' + rows + "</tbody></table></div>" : "") +
      "</div>";
  }).join("");

  attachQueuedHover($("loanList"));

  bindAll("[data-sched]", "data-sched", function (id) {
    openSchedules[id] = !openSchedules[id];
    renderLoans();
  });

  // Recalculates on change rather than on every keystroke, so a half-typed "1,2" is not
  // briefly read as RM 1.20 and the caret is left where the owner put it.
  Array.prototype.forEach.call(document.querySelectorAll("[data-simpay]"), function (el) {
    el.onchange = function () {
      var id = el.getAttribute("data-simpay");
      var parsed = WM.parseAmount(el.value);
      simInputs[id] = simInputs[id] || {};
      simInputs[id].payment = parsed.error ? undefined : parsed.value;
      renderLoans();
    };
  });
  Array.prototype.forEach.call(document.querySelectorAll("[data-simsettle]"), function (el) {
    el.onchange = function () {
      var id = el.getAttribute("data-simsettle");
      simInputs[id] = simInputs[id] || {};
      simInputs[id].settleAfter = parseInt(el.value, 10) || 0;
      renderLoans();
    };
  });
}

// ---- physical assets -------------------------------------------------------

function renderAssets() {
  var list = WM.live(state.assets);
  if (!list.length) {
    $("assetList").innerHTML = '<div class="card"><div class="empty">' +
      '<div class="et">No physical assets</div>' +
      '<div class="es">Add a property or vehicle to include it in net worth.</div></div></div>';
    return;
  }
  var period = WM.currentPeriod();
  $("assetList").innerHTML = '<div class="sheet">' + list.map(function (a) {
    var eq = WM.equityFor(state, a.id, period);
    var equityLine = "";
    if (eq && eq.liabilityName) {
      // Equity is shown per asset only — the asset and its loan already sit on opposite
      // sides of the net worth total, so adding equity again would double count.
      equityLine = '<div class="prev">Equity ' + esc(fmtRM(eq.equity)) + " — " +
        esc(fmtRM(eq.value)) + " less " + esc(fmtRM(eq.owed)) + " owed on " + esc(eq.liabilityName) + "</div>";
    }
    var fig = rowFigures(a.id);
    return '<div class="srow"><div class="srow-n">' +
      '<button class="srow-t" id="open_' + esc(a.id) + '" data-row-kind="asset" ' +
      'data-row-id="' + esc(a.id) + '">' + esc(a.name) + "</button>" +
      '<span class="tag">' + esc(a.class || "—") + "</span>" +
      (a.liquid ? "" : '<span class="tag">Illiquid</span>') +
      equityLine +
      "</div>" +
      '<div class="srow-c">' + fig.change + "</div>" +
      valueCell(fig, "assetId", a.id, a.name, true) +
      '<div class="srow-a"><button class="btn sm" data-edit-asset="' + esc(a.id) + '">Edit</button></div>' +
      "</div>";
  }).join("") + "</div>";
  bindAll("[data-edit-asset]", "data-edit-asset", openAsset);
  bindCells("assetList");
  bindRowOpeners("assetList");
}

function openAsset(id) {
  editing.asset = id;
  var r = id ? WM.byId(state.assets, id) : null;
  var period = WM.currentPeriod();
  $("assetModalT").textContent = r ? "Edit asset" : "Add asset";
  $("s_name").value = r ? r.name : "";
  $("s_class").value = r ? (r.class || "property") : "property";
  $("s_acquired").value = r && r.acquiredOn ? String(r.acquiredOn).slice(0, 7) : period;
  $("s_cost").value = r ? WM.formatAmount(r.cost) : "";

  fillBalanceField($("s_value"), $("s_valueMonth"), r ? r.id : null, sheetPeriod());

  $("s_liab").innerHTML = '<option value="">Not financed</option>' +
    options(WM.live(state.liabilities), r ? r.linkedLiabilityId : null);
  $("s_liquid").checked = r ? !!r.liquid : false;
  $("s_person").innerHTML = WM.ownerChoices(state).map(function (c) {
    return '<option value="' + esc(c.value) + '">' + esc(c.label) + "</option>";
  }).join("");
  $("s_person").value = WM.ownerOf(r);
  $("s_personWrap").hidden = !WM.isHousehold(state);
  $("assetDelete").style.display = r ? "" : "none";

  var eq = r ? WM.equityFor(state, r.id, period) : null;
  $("s_equityNote").textContent = eq && eq.liabilityName
    ? "Equity today: " + fmtRM(eq.equity) + " (" + fmtRM(eq.value) + " less " + fmtRM(eq.owed) + " owed)."
    : "Changing the current value records it against " + monthLabel(period) +
      ", so past months keep the value they had at the time.";
  showErrors("assetErr", []);
  openModal("assetModal");
}

$("assetSave").onclick = function () {
  var cost = WM.parseAmount($("s_cost").value);
  var value = WM.parseAmount($("s_value").value);
  var acquired = $("s_acquired").value;
  var errors = [];
  if (cost.error) errors.push("Purchase cost must be a number");
  if (value.error) errors.push("Current value must be a number");
  if (acquired && !WM.isPeriod(acquired)) errors.push("Acquired must be a valid month");

  var rec = {
    id: editing.asset || undefined,
    name: $("s_name").value.trim(),
    class: $("s_class").value,
    acquiredOn: acquired || null,
    cost: cost.value,
    linkedLiabilityId: $("s_liab").value || null,
    liquid: $("s_liquid").checked,
    person: $("s_person").value || WM.SELF_ID
  };
  errors = errors.concat(WM.validate("assets", rec, state));
  if (showErrors("assetErr", errors)) return;

  var saved = WM.upsert(state, "assets", rec, deviceId);

  // The purchase cost is a real, dated figure — seed it at acquisition so historical
  // months show what the asset was worth then, not what it is worth now.
  if (acquired && cost.value !== null && !WM.valuationFor(state, saved.id, acquired)) {
    WM.upsertValuation(state, {
      assetId: saved.id, period: acquired, balance: cost.value, note: "purchase cost"
    }, deviceId);
  }
  // The month the sheet is on, not always the current one, and the rest of that month's
  // entry is kept.
  var undoMark = undoSeq;
  var assetBal = writeBalanceIfChanged($("s_value"), "assetId", saved.id, sheetPeriod());
  if (assetBal.errors.length) {
    showErrors("assetErr", ["Value must be a number"]);
    return;
  }

  closeModal("assetModal");
  commit();
  toast(editing.asset ? "Asset updated" : "Asset added", undoSeq !== undoMark ? undoAction() : null);
};

$("assetDelete").onclick = function () { removeRecord("assets", editing.asset, "assetModal", "Asset"); };
$("addAssetBtn").onclick = function () { openAsset(null); };

// ---- liabilities -----------------------------------------------------------

function renderLiabilities() {
  var list = WM.live(state.liabilities);
  if (!list.length) {
    $("liabList").innerHTML = '<div class="card"><div class="empty">' +
      '<div class="et">No liabilities</div>' +
      '<div class="es">Add a mortgage, car loan or card to include debt in net worth.</div></div></div>';
    return;
  }
  $("liabList").innerHTML = '<div class="sheet">' + list.map(function (l) {
    var fig = rowFigures(l.id);
    return '<div class="srow"><div class="srow-n">' +
      '<button class="srow-t" id="open_' + esc(l.id) + '" data-row-kind="liability" ' +
      'data-row-id="' + esc(l.id) + '">' + esc(l.name) + "</button>" +
      '<span class="tag">' + esc(l.type || "—") + "</span>" +
      '<span class="tag">' + (l.rateBasis === "flat" ? "Flat rate" : "Reducing") + "</span>" +
      "</div>" +
      '<div class="srow-c">' + fig.change + "</div>" +
      valueCell(fig, "liabilityId", l.id, l.name, true) +
      '<div class="srow-a"><button class="btn sm" data-edit-liab="' + esc(l.id) + '">Edit</button></div>' +
      "</div>";
  }).join("") + "</div>";
  bindAll("[data-edit-liab]", "data-edit-liab", openLiab);
  bindCells("liabList");
  bindRowOpeners("liabList");
}

function checkFor(liabilityId) {
  var list = WM.live(state.loanChecks);
  for (var i = 0; i < list.length; i++) {
    if (list[i].liabilityId === liabilityId) return list[i];
  }
  return null;
}

// Renders the verdict of the last statement check, in words as well as colour (NFR-9).
function renderCheckResult(liability) {
  var box = $("c_result");
  var chk = liability ? checkFor(liability.id) : null;
  if (!liability || !chk) { box.innerHTML = ""; return; }

  var res = WM.reconcile(WM.scheduleFor(liability), chk);
  if (!res) { box.innerHTML = ""; return; }
  if (!res.found) {
    box.innerHTML = '<div class="warnbox" style="margin-top:12px">' + esc(res.message) + "</div>";
    return;
  }

  function line(label, cmp) {
    if (!cmp) return "";
    var word = cmp.diff === 0 ? "matches exactly"
      : (cmp.diff > 0 ? "statement is " : "statement is ") + fmtRM(Math.abs(cmp.diff)) +
        (cmp.diff > 0 ? " higher" : " lower");
    return "<li>" + esc(label) + ": engine " + esc(fmtRM(cmp.expected)) +
      ", statement " + esc(fmtRM(cmp.actual)) + " — <b>" + esc(word) + "</b></li>";
  }

  var cls = res.verdict === "exact" ? "warnbox" : res.verdict === "close" ? "warnbox" : "dangerbox";
  var headline;
  if (res.verdict === "exact") {
    headline = "<b>Matches to the sen.</b> The engine agrees with your statement for " +
      esc(monthLabel(res.period)) + ".";
  } else if (res.verdict === "close" && !res.mustBeExact) {
    headline = "<b>Close, not exact.</b> Expected on a Malaysian mortgage: most are daily rest, " +
      "where interest depends on the exact day each payment lands, while this engine computes " +
      "monthly rest. A small, month-length-dependent gap is the signature of that.";
  } else {
    headline = "<b>Does not match.</b> " + (res.mustBeExact
      ? "Flat-rate hire purchase is fixed by the Hire Purchase Act, so any difference means the engine or the terms are wrong — not a rounding convention."
      : "The gap is too large to be a rest-basis difference. Check the rate, tenure and start month first.");
  }

  box.innerHTML = '<div class="' + cls + '" style="margin-top:12px">' + headline +
    '<ul class="losslist">' + line("Interest", res.interest) + line("Balance", res.balance) +
    line("Instalment", res.instalment) + "</ul></div>";
}

function openLiab(id) {
  editing.liab = id;
  var r = id ? WM.byId(state.liabilities, id) : null;
  var chk = r ? checkFor(r.id) : null;
  $("c_period").value = chk ? chk.period : "";
  $("c_interest").value = chk ? WM.formatAmount(chk.statementInterest) : "";
  $("c_balance").value = chk ? WM.formatAmount(chk.statementBalance) : "";
  $("c_instalment").value = chk ? WM.formatAmount(chk.statementInstalment) : "";
  renderCheckResult(r);
  $("liabModalT").textContent = r ? "Edit liability" : "Add liability";
  $("l_name").value = r ? r.name : "";
  $("l_type").value = r ? (r.type || "mortgage") : "mortgage";
  $("l_basis").value = r ? (r.rateBasis || "reducing") : "reducing";
  $("l_principal").value = r ? WM.formatAmount(r.principal) : "";
  $("l_rate").value = r && r.ratePct ? r.ratePct : "";
  $("l_tenure").value = r && r.tenureMonths ? r.tenureMonths : "";
  $("l_instalment").value = r ? WM.formatAmount(r.instalment) : "";
  fillBalanceField($("l_balance"), $("l_balanceMonth"), r ? r.id : null, sheetPeriod());
  $("l_person").innerHTML = WM.ownerChoices(state).map(function (c) {
    return '<option value="' + esc(c.value) + '">' + esc(c.label) + "</option>";
  }).join("");
  $("l_person").value = WM.ownerOf(r);
  $("l_personWrap").hidden = !WM.isHousehold(state);
  $("liabDelete").style.display = r ? "" : "none";
  showErrors("liabErr", []);
  openModal("liabModal");
}

// ---- month entry -----------------------------------------------------------

// The same figure, in the currency it is actually held in. Used wherever a foreign
// holding's own money is shown, so no screen ever labels USD as ringgit.
function fmtNative(n, currency) {
  if (n === null || n === undefined || isNaN(n)) return "—";
  if (WM.privacyOn()) return currency + " " + WM.HIDDEN_FIGURE;
  return currency + " " + Number(n).toLocaleString("en-MY",
    { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtRM(n) {
  if (n === null || n === undefined || isNaN(n)) return "—";
  if (WM.privacyOn()) return "RM " + WM.HIDDEN_FIGURE;
  return "RM " + Number(n).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function monthLabel(period) {
  if (!WM.isPeriod(period)) return period || "";
  var names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return names[parseInt(period.slice(5, 7), 10) - 1] + " " + period.slice(0, 4);
}

// Holdings whose account is neither archived nor tombstoned. Archived accounts drop out
// of entry but keep their history (FR-1.5).
function holdingsForEntry() {
  return WM.live(state.holdings).filter(function (h) {
    var a = WM.byId(state.accounts, h.accountId);
    return a && !a.deleted && !a.archived;
  });
}

// One row per thing that needs a monthly figure: holdings get four fields, liabilities
// just an outstanding balance.
function monthSubjects() {
  var subjects = holdingsForEntry().map(function (h) {
    var acct = WM.byId(state.accounts, h.accountId);
    var inst = acct ? WM.byId(state.institutions, acct.institutionId) : null;
    return {
      kind: "holding", id: h.id, name: h.name,
      context: (inst ? inst.name + " · " : "") + (acct ? acct.name : ""),
      fields: WM.AMOUNT_FIELDS,
      // A foreign holding needs a rate before its balance can join any total (FR-9.6).
      currency: WM.normCurrency(acct && acct.currency),
      needsRate: WM.needsConversion(acct)
    };
  });
  WM.live(state.liabilities).forEach(function (l) {
    subjects.push({
      kind: "liability", id: l.id, name: l.name,
      context: l.type || "liability",
      fields: ["balance"]
    });
  });
  return subjects;
}

function renderMonth() {
  var period = $("periodPick").value;
  var holdings = monthSubjects();
  renderMonthGuide();

  if (!holdings.length) {
    $("monthRows").innerHTML = '<div class="card"><div class="empty">' +
      '<div class="et">Nothing to record yet</div>' +
      '<div class="es">Add an institution, an account and a holding first.</div></div></div>';
    $("monthActions").style.display = "none";
    return;
  }
  $("monthActions").style.display = "";

  $("monthRows").innerHTML = holdings.map(function (h) {
    var existing = WM.isPeriod(period) ? WM.valuationFor(state, h.id, period) : null;
    var prior = WM.isPeriod(period) ? WM.lastRecordedBefore(state, h.id, period) : null;

    var fields = h.fields.map(function (f) {
      var label = {
        balance: h.kind === "liability" ? "Outstanding balance" : "Closing balance",
        contribution: "Added", withdrawal: "Withdrawn", income: "Income"
      }[f];
      var stored = existing && existing[f] !== null && existing[f] !== undefined ? existing[f] : null;
      // A foreign holding's figures are in its own currency, so they are neither labelled
      // nor formatted as ringgit. Showing USD 10,000 as "RM 10,000" is the very confusion
      // this feature exists to remove, and it would be the owner's own screen telling
      // them the wrong thing.
      var native = h.needsRate;
      var shown = native
        ? (stored === null ? "" : String(stored))
        : WM.formatAmount(stored);
      return '<div><label for="m_' + esc(h.id) + "_" + f + '">' + label +
        (native ? " (" + esc(h.currency) + ")" : "") + "</label>" +
        '<input type="text" inputmode="decimal" id="m_' + esc(h.id) + "_" + f + '"' +
        ' data-hold="' + esc(h.id) + '" data-field="' + f + '"' +
        (native ? ' data-native="1"' : "") +
        ' value="' + esc(shown) + '"' +
        ' placeholder="—"></div>';
    }).join("");

    // The rate sits with the figures it converts. Its placeholder carries the rate that
    // would otherwise be used, so somebody leaving it blank can see what they are
    // inheriting rather than discovering it on the net worth screen.
    var rateField = "";
    if (h.needsRate) {
      var storedRate = existing && existing.fxRate ? existing.fxRate : null;
      var carried = WM.isPeriod(period) ? WM.rateAt(state, h.id, period) : null;
      var hint = storedRate ? "" : (carried && carried.stale
        ? String(carried.rate) + " from " + carried.sourcePeriod
        : "needed");
      rateField = '<div><label for="m_' + esc(h.id) + '_fxRate">1 ' + esc(h.currency) +
        " in RM</label>" +
        '<input type="text" inputmode="decimal" id="m_' + esc(h.id) + '_fxRate"' +
        ' data-hold="' + esc(h.id) + '" data-field="fxRate" value="' +
        esc(storedRate === null ? "" : String(storedRate)) + '"' +
        ' placeholder="' + esc(hint) + '"></div>';
    }

    var fxNote = "";
    if (h.needsRate) {
      var r = WM.isPeriod(period) ? WM.rateAt(state, h.id, period) : null;
      var bal = existing && existing.balance !== null && existing.balance !== undefined
        ? existing.balance : null;
      fxNote = r
        ? '<div class="prev">Held in ' + esc(h.currency) + "." +
          (bal !== null ? " " + esc(fmtNative(bal, h.currency)) +
            " is " + esc(fmtRM(WM.convertAmount(bal, r.rate))) : "") +
          (r.stale ? " at " + esc(String(r.rate)) + ", carried from " + esc(r.sourcePeriod) : "") +
          "</div>"
        : '<div class="prev">Held in ' + esc(h.currency) +
          ". Without a rate this balance is left out of net worth rather than counted as ringgit.</div>";
    }

    return '<div class="mrow' + (h.kind === "liability" ? " liab" : "") + '" id="mrow_' + esc(h.id) + '">' +
      '<div class="mrow-h"><span class="mrow-n">' + esc(h.name) + "</span>" +
      '<span class="mrow-s">' + esc(h.context) +
      (h.needsRate ? ' <span class="tag">' + esc(h.currency) + "</span>" : "") + "</span></div>" +
      '<div class="mgrid">' + fields + rateField + "</div>" + fxNote +
      (prior ? '<div class="prev">Last recorded: ' +
        esc(h.needsRate ? fmtNative(prior.balance, h.currency) : fmtRM(prior.balance)) +
        " in " + esc(monthLabel(prior.period)) + "</div>" : "") +
      "</div>";
  }).join("");

  wireAmountFields();

  var recorded = holdings.filter(function (h) {
    return WM.isPeriod(period) && WM.valuationFor(state, h.id, period);
  }).length;
  $("monthSummary").textContent = recorded + " of " + holdings.length + " recorded for " + monthLabel(period);
}

// Formatted while at rest, plain digits while being edited. Formatting on blur rather
// than on every keystroke keeps the caret where the owner put it — live reformatting
// has to reposition the caret around inserted separators, and gets it wrong often
// enough to be worse than the problem it solves. A field left mid-edit still saves,
// because parseAmount reads the raw form too.
function wireAmountFields() {
  // Amount boxes only. An exchange rate shares the grid but is a multiplier, not money:
  // formatting it as currency turns 3.3 into "RM 3.30", which then fails to parse as a
  // rate and rejects the whole row. jsdom never caught this because setting .value in a
  // test fires no blur.
  Array.prototype.forEach.call(
    document.querySelectorAll('.mgrid input:not([data-field="fxRate"]):not([data-native="1"])'),
    function (el) {
    el.onfocus = function () {
      var parsed = WM.parseAmount(el.value);
      if (parsed.error === null) el.value = WM.rawAmount(parsed.value);
      if (el.select) el.select();
    };
    el.onblur = function () {
      var parsed = WM.parseAmount(el.value);
      // Leave an unparseable value exactly as typed — it is about to be flagged, and
      // blanking it would hide the mistake.
      if (parsed.error) return;
      el.value = WM.formatAmount(parsed.value);
      el.classList.remove("badfield");
    };
  });
}

$("saveMonthBtn").onclick = function () {
  var period = $("periodPick").value;
  var rows = monthSubjects().map(function (h) {
    var row = h.kind === "liability" ? { liabilityId: h.id } : { holdingId: h.id };
    h.fields.forEach(function (f) {
      var el = $("m_" + h.id + "_" + f);
      row[f] = el ? el.value : "";
    });
    // Only sent when the row has a rate box at all, so a month save cannot blank the
    // stored rate of a holding that is not foreign.
    if (h.needsRate) {
      var rateEl = $("m_" + h.id + "_fxRate");
      if (rateEl) row.fxRate = rateEl.value;
    }
    return row;
  });

  var mark = undoSeq;
  var ids = rows.map(function (r) { return r.holdingId || r.liabilityId; });
  var res = recordChange("month-end for " + monthLabel(period), period, ids, function () {
    return WM.applyMonth(state, period, rows, deviceId);
  });
  var saved = res.created + res.updated;

  // Save first — commit() re-renders these rows from state, so anything marked on the
  // DOM beforehand would be wiped, along with the text the owner actually typed.
  if (saved || res.deleted) commit();

  Array.prototype.forEach.call(document.querySelectorAll(".mrow"), function (el) {
    el.classList.remove("bad");
  });
  Array.prototype.forEach.call(document.querySelectorAll(".mgrid input"), function (el) {
    el.classList.remove("badfield");
  });

  if (res.errors.length) {
    // Point at the offending field, and put the rejected text back so it can be
    // corrected rather than retyped from memory.
    res.errors.forEach(function (e) {
      if (!e.holdingId) return;
      var row = $("mrow_" + e.holdingId);
      if (row) row.classList.add("bad");
      var field = $("m_" + e.holdingId + "_" + e.field);
      if (!field) return;
      field.classList.add("badfield");
      var typed = rows.filter(function (r) { return r.holdingId === e.holdingId; })[0];
      if (typed) field.value = typed[e.field];
    });
    showErrors("monthErr", res.errors.map(function (e) {
      var h = e.holdingId ? WM.byId(state.holdings, e.holdingId) : null;
      return h ? h.name + ": " + e.message + " in " + e.field : e.message;
    }));
  } else {
    showErrors("monthErr", []);
  }

  if (saved || res.deleted) {
    var parts = [];
    if (saved) parts.push(saved + " saved");
    if (res.deleted) parts.push(res.deleted + " cleared");
    if (res.errors.length) parts.push(res.errors.length + " skipped");
    toast(parts.join(", ") + " for " + monthLabel(period), undoSeq !== mark ? undoAction() : null);
  } else if (res.errors.length) {
    toast("Nothing saved — " + res.errors.length + " row(s) need fixing");
  } else {
    toast("Nothing to save");
  }
};

$("periodPick").onchange = renderMonth;

// ---- guided month-end (P8) ---------------------------------------------------------------
// The month-end screen leads with what is still to do: one figure at a time, the last known
// figure beside the box, Enter to save and move on. The full grid stays underneath for the
// occasions that want every field, including added, withdrawn, income and exchange rates.
var guide = { period: null, skipped: {}, log: [], draft: {}, focus: false };

function guideKey(kind) { return kind === "holding" ? "holdingId" : kind === "asset" ? "assetId" : "liabilityId"; }
function guideLabel(kind) {
  return kind === "liability" ? "Outstanding balance" : kind === "asset" ? "Estimated value" : "Closing balance";
}
var GUIDE_FIELDS = { contribution: "guideAdded", withdrawal: "guideWithdrawn", income: "guideIncome" };

function guideFigure(item, n) { return item.needsRate ? fmtNative(n, item.currency) : fmtRM(n); }

function renderMonthGuide() {
  var box = $("monthGuide");
  var period = $("periodPick").value;
  if (!WM.isPeriod(period)) { box.innerHTML = ""; return; }
  if (guide.period !== period) guide = { period: period, skipped: {}, log: [], draft: {}, focus: false };

  var q = WM.monthQueue(state, period);
  if (!q.total && !q.pricedByUnits.length) { box.innerHTML = ""; return; }

  var pending = q.items.filter(function (i) { return !guide.skipped[i.id]; });
  var skipped = q.items.length - pending.length;
  var current = pending[0] || null;
  var html = current ? guideStepHtml(q, current, pending.length)
    : skipped ? guideSkippedHtml(q, skipped)
    : guideDoneHtml(q);
  if (q.pricedByUnits.length) {
    html += '<p class="note" style="margin-top:8px">Priced by units, so not asked for here: ' +
      q.pricedByUnits.map(function (s) { return esc(s.name); }).join(", ") + ". Update these from Accounts.</p>";
  }
  box.innerHTML = html;

  Array.prototype.forEach.call(box.querySelectorAll("[data-gfield]"), function (el) {
    el.oninput = function () {
      guide.draft[current.id] = guide.draft[current.id] || {};
      guide.draft[current.id][el.id] = el.value;
      el.classList.remove("badfield");
    };
    el.onkeydown = function (e) {
      if (e.key !== "Enter") return;
      e.preventDefault();
      guideSave(current, false);
    };
  });
  if (current) {
    wire("guideSave", function () { guideSave(current, false); });
    wire("guideSame", function () { guideSave(current, true); });
    wire("guideSkip", function () { guide.skipped[current.id] = true; guide.focus = true; renderMonthGuide(); });
  }
  wire("guideReview", function () { guide.skipped = {}; guide.focus = true; renderMonthGuide(); });
  wire("guideUndo", undoLast);

  if (guide.focus && $("v-month").classList.contains("on")) {
    var f = $("guideBalance");
    if (f) { f.focus(); f.select(); }
  }
  guide.focus = false;
}

function guideStepHtml(q, item, left) {
  var d = guide.draft[item.id] || {};
  var ex = item.existing || {};
  var pct = q.total ? Math.round(q.recorded / q.total * 100) : 0;
  var native = item.needsRate;
  var label = guideLabel(item.kind) + (native ? " (" + item.currency + ")" : "");

  function field(id, text, value, placeholder) {
    var shown = d[id] !== undefined ? d[id] : value;
    return '<div><label for="' + id + '">' + esc(text) + "</label>" +
      '<input type="text" inputmode="decimal" id="' + id + '" data-gfield data-was="" value="' + esc(shown) + '" placeholder="' + esc(placeholder) + '"></div>';
  }
  var stored = function (f) { return ex[f] === null || ex[f] === undefined ? "" : (native ? String(ex[f]) : WM.formatAmount(ex[f])); };

  var optional = "";
  if (item.kind === "holding") {
    optional = '<details class="guide-more"><summary>Also added, withdrawn, income</summary><div class="mgrid">' +
      field("guideAdded", "Added", stored("contribution"), "—") +
      field("guideWithdrawn", "Withdrawn", stored("withdrawal"), "—") +
      field("guideIncome", "Income", stored("income"), "—") + "</div></details>";
  }
  var rate = "";
  if (native) {
    var carried = WM.rateAt(state, item.id, q.period);
    rate = field("guideRate", "1 " + item.currency + " in RM", ex.fxRate ? String(ex.fxRate) : "",
      carried ? String(carried.rate) + (carried.stale ? " from " + carried.sourcePeriod : "") : "needed");
  }

  return '<div class="card guide"><div class="guide-p"><span>' + left + (left === 1 ? " figure" : " figures") +
    " left for " + esc(monthLabel(q.period)) + "</span><span>" + q.recorded + " of " + q.total + " recorded</span></div>" +
    '<div class="guide-bar" role="progressbar" aria-label="Recorded so far" aria-valuemin="0" aria-valuemax="' + q.total +
      '" aria-valuenow="' + q.recorded + '"><i style="width:' + pct + '%"></i></div>' +
    '<div class="guide-n">' + esc(item.name) + (item.status === "fresh" ? ' <span class="tag">New</span>' : "") + "</div>" +
    '<div class="guide-s">' + esc(item.context) + "</div>" +
    '<div class="guide-prior">' + (item.prior
      ? "Last recorded " + esc(guideFigure(item, item.prior.balance)) + " in " + esc(monthLabel(item.prior.period))
      : "Nothing recorded for this yet") + "</div>" +
    '<div class="mgrid guide-main">' +
      field("guideBalance", label, d.guideBalance !== undefined ? d.guideBalance : "",
        item.prior ? concealed(WM.formatAmount(item.prior.balance)) : "—") +
      rate + "</div>" + optional +
    '<div class="row guide-actions"><button class="btn pri" id="guideSave">Save &amp; next</button>' +
    (item.prior ? '<button class="btn" id="guideSame" title="Record last month\'s figure as this month\'s">Same as last month</button>' : "") +
    '<button class="btn" id="guideSkip">Skip</button></div>' +
    '<p class="note guide-hint">Enter saves and moves on. A figure you do not have yet: skip it. Blank is not saved as zero.</p></div>';
}

function guideSkippedHtml(q, skipped) {
  return '<div class="card guide"><div class="guide-n">' + skipped + (skipped === 1 ? " figure" : " figures") +
    " skipped</div>" + '<div class="guide-s">Everything else is recorded for ' + esc(monthLabel(q.period)) + ".</div>" +
    '<div class="row guide-actions"><button class="btn pri" id="guideReview">Go back to them</button></div></div>';
}

function guideDoneHtml(q) {
  var pos = WM.positionAt(state, q.period);
  var prev = WM.positionAt(state, WM.prevPeriod(q.period));
  var move = "";
  if (prev.lines.length) {
    var d = pos.net - prev.net;
    move = ' <span class="' + (d >= 0 ? "up" : "dn") + '">' + (d >= 0 ? "▲ +" : "▼ −") + esc(fmtRM(Math.abs(d))) +
      "</span> since " + esc(monthLabel(WM.prevPeriod(q.period)));
  }
  var log = guide.log.slice(-12).map(function (l) {
    var f = function (n) { return l.native ? fmtNative(n, l.currency) : fmtRM(n); };
    return "<li><span>" + esc(l.name) + "</span><span>" +
      (l.same ? "unchanged at " + esc(f(l.to)) : (l.from === null ? "new · " : esc(f(l.from)) + " → ") + esc(f(l.to))) + "</span></li>";
  }).join("");
  return '<div class="card guide done"><div class="guide-n">' +
    (guide.log.length ? "All caught up for " : "Nothing to do for ") + esc(monthLabel(q.period)) + "</div>" +
    '<div class="guide-s">' + (guide.log.length
      ? guide.log.length + (guide.log.length === 1 ? " figure" : " figures") + " recorded this time."
      : "Every figure already has an entry for this month.") + "</div>" +
    (log ? '<ul class="guide-log">' + log + "</ul>" : "") +
    '<div class="guide-net">Net worth <b>' + esc(fmtRM(pos.net)) + "</b>" + (pos.partial ? '<span class="stale-mark">*</span>' : "") + move + "</div>" +
    (guide.log.length && undoStack.length ? '<div class="row guide-actions"><button class="btn" id="guideUndo">Undo last</button></div>' : "") +
    "</div>";
}

function guideSave(item, same) {
  var period = guide.period;
  var balanceEl = $("guideBalance");
  var raw = same ? (item.prior ? String(item.prior.balance) : "") : balanceEl.value.trim();
  if (!raw) {
    balanceEl.classList.add("badfield");
    balanceEl.focus();
    toast("Type a figure, or skip it. A blank is not saved as zero.");
    return;
  }
  var ex = item.existing || {};
  var row = {};
  row[guideKey(item.kind)] = item.id;
  row.balance = raw;
  ["contribution", "withdrawal", "income"].forEach(function (f) {
    // What is already in this month's entry stays, unless the box for it was filled in.
    var typed = !same && item.kind === "holding" && $(GUIDE_FIELDS[f]) ? $(GUIDE_FIELDS[f]).value.trim() : "";
    row[f] = typed !== "" ? typed : (ex[f] === undefined ? null : ex[f]);
  });
  if (item.needsRate && !same && $("guideRate") && $("guideRate").value.trim()) row.fxRate = $("guideRate").value.trim();

  var mark = undoSeq;
  var label = item.name + ", " + monthLabel(period);
  var res = recordChange(label, period, [item.id], function () {
    return WM.applyMonth(state, period, [row], deviceId);
  });
  if (res.errors.length) {
    var bad = res.errors[0].field === "fxRate" ? $("guideRate") : (GUIDE_FIELDS[res.errors[0].field] && $(GUIDE_FIELDS[res.errors[0].field])) || balanceEl;
    if (bad) { bad.classList.add("badfield"); bad.focus(); }
    toast("That is not a number — " + raw);
    return;
  }
  guide.log.push({ id: item.id, name: item.name, from: item.prior ? item.prior.balance : null,
    to: WM.parseAmount(raw).value, native: item.needsRate, currency: item.currency, same: !!same });
  delete guide.draft[item.id];
  guide.focus = true;
  commit();
  toast("Saved " + label, undoSeq !== mark ? undoAction() : null);
}

// ---- accounts view ---------------------------------------------------------

// The holdings sheet (P5.4a). Rows carry what a spreadsheet row carries: what it is,
// what it is worth, and what it did last month. Sections are institutions, sub-headers are
// accounts, and every figure is the same one net worth uses — nothing is recomputed here.
//
// Structural edits (add an account, rename a holding) stay in the existing dialogs. Only
// the reading is new; editing figures in place is P5.4b.
function sheetPeriod() {
  var picked = $("sheetPeriod").value;
  return WM.isPeriod(picked) ? picked : WM.currentPeriod();
}

function rowFigures(subjectId) {
  var period = sheetPeriod();
  var now = WM.basePositionFor(state, subjectId, period);
  if (!now) return { value: "—", raw: "", valueStale: false, change: "", total: 0 };

  if (now.convertible === false) {
    return {
      value: esc(fmtNative(now.nativeBalance, now.currency)),
      raw: "", foreign: true,
      valueStale: false,
      change: '<span class="srow-warn">no rate</span>',
      total: 0
    };
  }

  var prev = WM.basePositionFor(state, subjectId, WM.prevPeriod(period));
  var change = "";
  // A carried-forward figure has not moved because nothing was recorded, not because the
  // holding stood still. Reporting that as a RM 0 change would be a claim about the month.
  if (now.stale) {
    change = '<span class="srow-warn">not updated</span>';
  } else if (prev && prev.convertible !== false) {
    var delta = now.balance - prev.balance;
    if (delta === 0) {
      change = '<span class="srow-flat">no change</span>';
    } else {
      var up = delta > 0;
      var pct = prev.balance ? " (" + esc((Math.abs(delta) / Math.abs(prev.balance) * 100).toFixed(1)) + "%)" : "";
      change = '<span class="yield ' + (up ? "up" : "dn") + '">' + (up ? "▲ +" : "▼ −") +
        esc(fmtRM(Math.abs(delta))) + pct + "</span>";
    }
  }
  return {
    value: esc(fmtRM(now.balance)), raw: WM.formatAmount(now.balance),
    valueStale: now.stale, change: change, total: now.balance
  };
}

// A cell is editable when its figure is a plain recorded balance. A unit-based holding
// is not: its balance is units x price, so typing a ringgit figure over it would be
// overwritten by the unit maths and read as a silent rejection. Those rows stay text and
// say where to edit them.
// `second` is for the drill-down list, which draws the same rows as the Accounts screen: a
// page must not carry two elements with one id, so its cells get their own.
function valueCell(fig, kind, id, name, editable, second) {
  // A foreign figure with no rate is shown in its own currency and left read-only: a cell
  // that formats ringgit would invite a ringgit figure over a USD balance.
  if (!editable || fig.foreign) {
    return '<div class="srow-v">' + fig.value +
      (fig.valueStale ? '<span class="stale-mark" title="carried forward">*</span>' : "") + "</div>";
  }
  // A carried-forward figure goes in as a placeholder, never as a value: it is last
  // month's number, and leaving the cell must not record it as this month's entry.
  var recorded = fig.valueStale ? "" : fig.raw;
  var placeholder = fig.valueStale ? fig.value.replace(/<[^>]*>/g, "") + " carried" : "—";
  return '<div class="srow-v"><input class="cellin" type="text" inputmode="decimal" ' +
    (second ? 'id="dcell_' : 'id="cell_') + esc(id) + '" data-cell="' + esc(id) + '" data-cellkind="' + esc(kind) + '" ' +
    'value="' + esc(recorded) + '" placeholder="' + esc(placeholder) + '" ' +
    'aria-label="' + esc(name) + ", " + esc(monthLabel(sheetPeriod())) + '">' +
    (fig.valueStale ? '<span class="stale-mark" title="carried forward">*</span>' : "") + "</div>";
}

// Saving redraws the sheet, which replaces the very element a click was travelling to, so
// the cell being clicked into is remembered before the blur that saves the old one and
// focused again afterwards. Without this, every click from one cell to the next drops
// focus to the body and the sheet cannot be filled in without the mouse twice over.
var pendingCell = null;
document.addEventListener('mousedown', function (e) {
  var el = e.target && e.target.closest ? e.target.closest('.cellin') : null;
  pendingCell = el ? el.id : null;
}, true);

// Saving one cell must not touch the rest of the month's entry. applyMonth blanks every
// amount field it is not given, so the contribution, withdrawal and income already
// recorded for this month are read back and passed through untouched. Losing them to a
// balance edit would be exactly the silent data loss this app exists to avoid.
function writeBalance(kind, id, raw, period) {
  var existing = WM.valuationFor(state, id, period);
  var row = { balance: raw };
  row[kind] = id;
  ["contribution", "withdrawal", "income"].forEach(function (f) {
    row[f] = existing ? existing[f] : null;
  });
  return WM.applyMonth(state, period, [row], deviceId);
}

// What a dialog should show in its balance field: the figure recorded for this month, or
// nothing at all when the figure on screen is carried from an earlier one. Offering a
// carried figure as the field's value would record last month's number on the next save.
function fillBalanceField(el, monthEl, id, period) {
  var f = id ? balanceFieldFor(id, period) : { value: "", placeholder: "—" };
  el.value = f.value;
  el.placeholder = f.placeholder;
  el.setAttribute("data-was", f.value);
  if (monthEl) monthEl.textContent = "for " + monthLabel(period);
}

function writeBalanceIfChanged(el, kind, id, period) {
  if (el.value === (el.getAttribute("data-was") || "")) return { errors: [] };
  return recordChange(subjectName(id) + ", " + monthLabel(period), period, [id], function () {
    return writeBalance(kind, id, el.value, period);
  });
}

function balanceFieldFor(id, period) {
  var recorded = WM.valuationFor(state, id, period);
  if (recorded && recorded.balance !== null && recorded.balance !== undefined) {
    return { value: WM.formatAmount(recorded.balance), placeholder: "—" };
  }
  var carried = WM.basePositionFor(state, id, period);
  return {
    value: "",
    placeholder: carried && carried.convertible !== false && carried.stale
      ? concealed(WM.formatAmount(carried.balance)) + " carried" : "—"
  };
}

function saveCell(el) {
  var id = el.getAttribute("data-cell");
  var kind = el.getAttribute("data-cellkind");
  var period = sheetPeriod();
  var mark = undoSeq;
  var label = subjectName(id) + ", " + monthLabel(period);
  var res = recordChange(label, period, [id], function () { return writeBalance(kind, id, el.value, period); });
  if (res.errors.length) {
    el.classList.add("badfield");
    toast("That is not a number — " + esc(el.value));
    return false;
  }
  el.classList.remove("badfield");
  if (!res.created && !res.updated && !res.deleted) return true;
  commit();
  toast("Saved " + label, undoSeq !== mark ? undoAction() : null);
  if (pendingCell) {
    var target = document.getElementById(pendingCell);
    pendingCell = null;
    if (target) { target.focus(); target.select(); }
  }
  return true;
}

// Enter and Tab move down the sheet the way a spreadsheet does. commit() re-renders, so
// the next cell is found again by id after the save rather than held across it.
function bindCells(rootId) {
  var cells = Array.prototype.slice.call(document.querySelectorAll("#" + rootId + " .cellin"));
  cells.forEach(function (el, i) {
    el.setAttribute("data-was", el.value);
    el.onblur = function () {
      if (el.value === el.getAttribute("data-was")) return;
      saveCell(el);
    };
    el.onkeydown = function (e) {
      if (e.key === "Escape") {
        el.value = el.getAttribute("data-was");
        el.classList.remove("badfield");
        el.blur();
        return;
      }
      if (e.key !== "Enter") return;
      e.preventDefault();
      var next = cells[i + 1];
      var nextId = next ? next.id : null;
      if (el.value !== el.getAttribute("data-was") && !saveCell(el)) return;
      var target = nextId ? document.getElementById(nextId) : null;
      if (target) { target.focus(); target.select(); }
    };
  });
}

function renderTree() {
  var E = WM;
  var institutions = E.live(state.institutions);
  var showArchived = $("showArchived").checked;

  if (!institutions.length) {
    $("tree").innerHTML = '<div class="card"><div class="empty">' +
      '<div class="et">No institutions yet</div>' +
      '<div class="es">Add the bank, fund provider or broker that holds your money.</div>' +
      '<button class="btn pri" id="firstInstBtn">Add first institution</button></div></div>';
    wire("firstInstBtn", function () { openInst(null); });
    return;
  }

  var html = institutions.map(function (inst) {
    var accounts = E.accountsFor(state, inst.id).filter(function (a) {
      return showArchived || !a.archived;
    });
    var instTotal = 0, instHasFigure = false;

    var acctHtml = accounts.map(function (a) {
      var holdings = E.holdingsFor(state, a.id);
      var tags = "";
      if (a.pidmProtected) tags += '<span class="tag good">PIDM</span> ';
      if (a.shariah) tags += '<span class="tag">Shariah</span> ';
      if (!a.liquid) tags += '<span class="tag">Illiquid</span> ';
      if (a.archived) tags += '<span class="tag mute">Archived</span> ';
      var acctTotal = 0, acctHasFigure = false;

      var holdHtml = holdings.map(function (h) {
        var fig = rowFigures(h.id);
        acctTotal += fig.total;
        if (fig.value !== "—") acctHasFigure = true;

        // Realised beside advertised — the Fund Desk principle (G5). A fund quoting
        // 4.5% that actually paid 3.9% should say so on the same line.
        var n = WM.netOfFees(state, h);
        var yieldHtml = "";
        if (n) {
          var beat = n.versusAdvertised >= 0;
          yieldHtml = '<span class="yield ' + (beat ? "up" : "dn") + '">' +
            (beat ? "▲ " : "▼ ") + esc(n.realisedPct.toFixed(2)) + "% realised" +
            (n.feePct ? " · " + esc(n.netPct.toFixed(2)) + "% net" : "") +
            " · " + n.months + (n.months === 1 ? " month" : " months") + "</span>";
        }
        // Units and cost basis for a unit-based holding. A fixed-price fund reports no
        // unrealised gain by design — its return is the dividend, already counted.
        var unitHtml = "";
        if (h.unitBased) {
          var pos = WM.position(state, h, WM.currentPeriod());
          if (pos && pos.units) {
            unitHtml = '<span class="yield neu">' +
              esc(concealed(pos.units.toLocaleString("en-MY"))) + " units @ " +
              esc(concealed(WM.formatAmount(pos.unitPrice))) +
              (pos.fixedPrice ? " fixed" : "") + "</span>";
            if (!pos.fixedPrice && pos.unrealisedPct !== null) {
              var up = pos.unrealisedGain >= 0;
              unitHtml += '<span class="yield ' + (up ? "up" : "dn") + '">' +
                (up ? "▲ " : "▼ ") + esc(fmtRM(Math.abs(pos.unrealisedGain))) +
                " (" + esc(pos.unrealisedPct.toFixed(1)) + "%) unrealised</span>";
            }
          }
        }
        var detail = yieldHtml + unitHtml;

        return '<div class="srow"><div class="srow-n">' +
          '<button class="srow-t" id="open_' + esc(h.id) + '" data-row-kind="holding" ' +
          'data-row-id="' + esc(h.id) + '">' + esc(h.name) + "</button>" +
          '<span class="tag">' + esc(h.instrumentType || "—") + "</span>" +
          (h.rate ? '<span class="srow-sub">' + esc(String(h.rate)) + "% advertised</span>" : "") +
          (detail ? '<div class="srow-d">' + detail + "</div>" : "") +
          "</div>" +
          '<div class="srow-c">' + fig.change + "</div>" +
          valueCell(fig, "holdingId", h.id, h.name, !h.unitBased) +
          '<div class="srow-a"><button class="btn sm" data-edit-hold="' + esc(h.id) + '">Edit</button></div>' +
          "</div>";
      }).join("");

      instTotal += acctTotal;
      if (acctHasFigure) instHasFigure = true;

      return '<div class="sheet-acct"><div class="sheet-sub">' +
        '<span class="acct-n">' + esc(a.name) + "</span>" +
        '<span class="tag">' + esc(a.class) + "</span>" +
        (a.currency && a.currency !== "MYR" ? '<span class="tag">' + esc(a.currency) + "</span>" : "") +
        tags +
        '<div class="spacer"></div>' +
        '<button class="btn sm" data-edit-acct="' + esc(a.id) + '">Edit</button>' +
        '<button class="btn sm" data-add-hold="' + esc(a.id) + '">+ Holding</button>' +
        "</div>" +
        (holdHtml || '<div class="srow"><div class="srow-n"><span class="srow-sub">No holdings yet.</span></div></div>') +
        (acctHasFigure ? '<div class="srow sub-total"><div class="srow-n"><span class="srow-sub">' +
          esc(a.name) + " total</span></div><div class=\"srow-c\"></div>" +
          '<div class="srow-v">' + esc(fmtRM(acctTotal)) + '</div><div class="srow-a"></div></div>' : "") +
        "</div>";
    }).join("");

    return '<div class="sheet"><div class="sheet-h">' +
      '<span class="inst-n">' + esc(inst.name) + "</span>" +
      '<span class="tag">' + esc(inst.type || "—") + "</span>" +
      (inst.pidmMember ? '<span class="tag good">PIDM member</span>' : "") +
      '<div class="spacer"></div>' +
      (instHasFigure ? '<span class="sheet-total">' + esc(fmtRM(instTotal)) + "</span>" : "") +
      '<button class="btn sm" data-edit-inst="' + esc(inst.id) + '">Edit</button>' +
      '<button class="btn sm" data-add-acct="' + esc(inst.id) + '">+ Account</button>' +
      "</div>" +
      '<div class="srow sheet-cols"><div class="srow-n">Holding</div>' +
      '<div class="srow-c">1 month</div><div class="srow-v">Value</div><div class="srow-a"></div></div>' +
      (acctHtml || '<div class="srow"><div class="srow-n"><span class="srow-sub">No accounts yet.</span></div></div>') +
      "</div>";
  }).join("");

  $("tree").innerHTML = html;

  bindAll("[data-edit-inst]", "data-edit-inst", openInst);
  bindAll("[data-edit-acct]", "data-edit-acct", openAcct);
  bindAll("[data-edit-hold]", "data-edit-hold", openHold);
  bindAll("[data-add-acct]", "data-add-acct", function (id) { openAcct(null, id); });
  bindAll("[data-add-hold]", "data-add-hold", function (id) { openHold(null, id); });
  bindCells("tree");
  bindRowOpeners("tree");
}


function bindAll(selector, attr, fn) {
  Array.prototype.forEach.call(document.querySelectorAll(selector), function (el) {
    el.onclick = function () { fn(el.getAttribute(attr)); };
  });
}

// ---- editors ---------------------------------------------------------------

var editing = { inst: null, acct: null, hold: null, liab: null, asset: null, scenario: null, goal: null };

function openModal(id) { $(id).classList.add("on"); }
function closeModal(id) { $(id).classList.remove("on"); }

function showErrors(boxId, errors) {
  var box = $(boxId);
  if (!errors.length) { box.classList.remove("on"); box.innerHTML = ""; return false; }
  box.innerHTML = "<ul>" + errors.map(function (e) { return "<li>" + esc(e) + "</li>"; }).join("") + "</ul>";
  box.classList.add("on");
  return true;
}

function options(list, selectedId, labelFn) {
  return list.map(function (r) {
    return '<option value="' + esc(r.id) + '"' + (r.id === selectedId ? " selected" : "") + ">" +
      esc(labelFn ? labelFn(r) : r.name) + "</option>";
  }).join("");
}

function openInst(id) {
  editing.inst = id;
  var r = id ? WM.byId(state.institutions, id) : null;
  $("instModalT").textContent = r ? "Edit institution" : "Add institution";
  $("i_name").value = r ? r.name : "";
  $("i_type").value = r ? (r.type || "bank") : "bank";
  $("i_pidm").checked = r ? !!r.pidmMember : false;
  $("instDelete").style.display = r ? "" : "none";
  showErrors("instErr", []);
  openModal("instModal");
}

$("instSave").onclick = function () {
  var rec = {
    id: editing.inst || undefined,
    name: $("i_name").value.trim(),
    type: $("i_type").value,
    pidmMember: $("i_pidm").checked
  };
  if (showErrors("instErr", WM.validate("institutions", rec, state))) return;
  WM.upsert(state, "institutions", rec, deviceId);
  closeModal("instModal");
  commit();
  toast(editing.inst ? "Institution updated" : "Institution added");
};

$("instDelete").onclick = function () { removeRecord("institutions", editing.inst, "instModal", "Institution"); };

function openAcct(id, institutionId) {
  editing.acct = id;
  var r = id ? WM.byId(state.accounts, id) : null;
  $("acctModalT").textContent = r ? "Edit account" : "Add account";
  $("a_inst").innerHTML = options(WM.live(state.institutions), r ? r.institutionId : institutionId);
  $("a_name").value = r ? r.name : "";
  $("a_class").value = r ? r.class : "cash";
  $("a_cur").value = r ? r.currency : "MYR";
  $("a_shariah").checked = r ? !!r.shariah : false;
  $("a_liquid").checked = r ? !!r.liquid : true;
  $("a_pidm").checked = r ? !!r.pidmProtected : false;
  $("a_arch").checked = r ? !!r.archived : false;
  $("a_person").innerHTML = WM.ownerChoices(state).map(function (c) {
    return '<option value="' + esc(c.value) + '">' + esc(c.label) + "</option>";
  }).join("");
  $("a_person").value = WM.ownerOf(r);
  $("a_personWrap").hidden = !WM.isHousehold(state);
  $("acctDelete").style.display = r ? "" : "none";
  showErrors("acctErr", []);
  openModal("acctModal");
}

$("acctSave").onclick = function () {
  var rec = {
    id: editing.acct || undefined,
    name: $("a_name").value.trim(),
    institutionId: $("a_inst").value,
    class: $("a_class").value,
    currency: $("a_cur").value.trim().toUpperCase(),
    shariah: $("a_shariah").checked,
    liquid: $("a_liquid").checked,
    pidmProtected: $("a_pidm").checked,
    archived: $("a_arch").checked,
    person: $("a_person").value || WM.SELF_ID
  };
  if (showErrors("acctErr", WM.validate("accounts", rec, state))) return;
  WM.upsert(state, "accounts", rec, deviceId);
  closeModal("acctModal");
  commit();
  toast(editing.acct ? "Account updated" : "Account added");
};

$("acctDelete").onclick = function () { removeRecord("accounts", editing.acct, "acctModal", "Account"); };

function openHold(id, accountId) {
  editing.hold = id;
  var r = id ? WM.byId(state.holdings, id) : null;
  $("holdModalT").textContent = r ? "Edit holding" : "Add holding";
  $("h_acct").innerHTML = options(WM.live(state.accounts), r ? r.accountId : accountId, function (a) {
    var inst = WM.byId(state.institutions, a.institutionId);
    return (inst ? inst.name + " · " : "") + a.name;
  });
  $("h_name").value = r ? r.name : "";
  $("h_type").value = r ? (r.instrumentType || "Money market") : "Money market";
  $("h_rate").value = r && r.rate ? r.rate : "";
  $("h_fee").value = r && r.feePct ? r.feePct : "";
  $("h_sales").value = r && r.salesPct ? r.salesPct : "";
  $("h_relief").innerHTML = '<option value="">Not relief-eligible</option>' +
    WM.CATEGORIES.map(function (c) {
      return '<option value="' + esc(c.key) + '"' + (r && r.reliefCategory === c.key ? " selected" : "") + ">" + esc(c.label) + "</option>";
    }).join("");
  $("h_epf").innerHTML = '<option value="">Not an EPF account</option>' +
    WM.ACCOUNTS.map(function (a) {
      return '<option value="' + esc(a.key) + '"' + (r && r.epfAccount === a.key ? " selected" : "") + ">" + esc(a.label) + "</option>";
    }).join("");
  fillBalanceField($("h_balance"), $("h_balanceMonth"), r ? r.id : null, sheetPeriod());
  // A unit-based holding's balance is units times price, so it is not typed in ringgit
  // here any more than it is in the sheet.
  $("h_balance").disabled = r ? !!r.unitBased : false;
  $("h_units").checked = r ? !!r.unitBased : false;
  $("h_fixed").value = r && r.fixedPrice ? String(r.fixedPrice) : "";
  $("holdDelete").style.display = r ? "" : "none";
  showErrors("holdErr", []);
  openModal("holdModal");
}

$("holdSave").onclick = function () {
  var fixedPrice = WM.parseAmount($("h_fixed").value);
  var rec = {
    id: editing.hold || undefined,
    name: $("h_name").value.trim(),
    accountId: $("h_acct").value,
    instrumentType: $("h_type").value,
    rate: parseFloat($("h_rate").value) || 0,
    feePct: parseFloat($("h_fee").value) || 0,
    salesPct: parseFloat($("h_sales").value) || 0,
    unitBased: $("h_units").checked,
    reliefCategory: $("h_relief").value || null,
    epfAccount: $("h_epf").value || null,
    fixedPrice: fixedPrice.value
  };
  var holdErrors = WM.validate("holdings", rec, state);
  if (fixedPrice.error) holdErrors = holdErrors.concat(["Fixed unit price must be a number"]);
  if (showErrors("holdErr", holdErrors)) return;
  var savedHolding = WM.upsert(state, "holdings", rec, deviceId);
  var undoMark = undoSeq;

  if (!rec.unitBased) {
    var balRes = writeBalanceIfChanged($("h_balance"), "holdingId", savedHolding.id, sheetPeriod());
    if (balRes.errors.length) {
      showErrors("holdErr", ["Balance must be a number"]);
      return;
    }
  }

  closeModal("holdModal");
  commit();
  toast(editing.hold ? "Holding updated" : "Holding added", undoSeq !== undoMark ? undoAction() : null);
};

$("holdDelete").onclick = function () { removeRecord("holdings", editing.hold, "holdModal", "Holding"); };

// Refuses rather than cascading: tombstoning a parent would detach years of history
// from one tap. The owner archives, or clears the children first.
function removeRecord(entity, id, modalId, label) {
  var check = WM.canDelete(state, entity, id);
  if (!check.ok) {
    var blocking = Object.keys(check.dependents).filter(function (k) { return check.dependents[k] > 0; });
    var total = blocking.reduce(function (n, k) { return n + check.dependents[k]; }, 0);
    var parts = blocking.map(function (k) {
      return check.dependents[k] + " " + entityLabel(k, check.dependents[k]);
    });
    // Derived, not a hardcoded chain: a new modal previously fell through to the
    // holdings error box, so the refusal appeared nowhere and the delete looked inert.
    showErrors(modalId.replace("Modal", "Err"),
      ["Cannot delete — " + parts.join(" and ") + (total === 1 ? " still belongs" : " still belong") +
       " to this record. Remove them first, or archive instead to keep the history."]);
    return;
  }
  WM.softDelete(state[entity], id, deviceId);
  closeModal(modalId);
  commit();
  toast(label + " deleted");
}

Array.prototype.forEach.call(document.querySelectorAll("[data-close]"), function (b) {
  b.onclick = function () { closeModal(b.getAttribute("data-close")); };
});
Array.prototype.forEach.call(document.querySelectorAll(".modal-bg"), function (bg) {
  bg.onclick = function (e) { if (e.target === bg) bg.classList.remove("on"); };
});

$("liabSave").onclick = function () {
  var principal = WM.parseAmount($("l_principal").value);
  var instalment = WM.parseAmount($("l_instalment").value);
  var errors = [];
  if (principal.error) errors.push("Original principal must be a number");
  if (instalment.error) errors.push("Monthly instalment must be a number");

  var rec = {
    id: editing.liab || undefined,
    name: $("l_name").value.trim(),
    type: $("l_type").value,
    rateBasis: $("l_basis").value,
    principal: principal.value,
    ratePct: parseFloat($("l_rate").value) || 0,
    tenureMonths: parseInt($("l_tenure").value, 10) || 0,
    instalment: instalment.value,
    person: $("l_person").value || WM.SELF_ID
  };
  errors = errors.concat(WM.validate("liabilities", rec, state));
  if (showErrors("liabErr", errors)) return;

  var savedLiab = WM.upsert(state, "liabilities", rec, deviceId);
  var undoMark = undoSeq;

  var liabBal = writeBalanceIfChanged($("l_balance"), "liabilityId", savedLiab.id, sheetPeriod());
  if (liabBal.errors.length) {
    showErrors("liabErr", ["Outstanding balance must be a number"]);
    return;
  }

  // The statement check is the owner's own record of what the bank said. Saved as data,
  // never folded back into the calculation.
  var cPeriod = $("c_period").value;
  var cInterest = WM.parseAmount($("c_interest").value);
  var cBalance = WM.parseAmount($("c_balance").value);
  var cInstalment = WM.parseAmount($("c_instalment").value);
  var anyFigure = cInterest.value !== null || cBalance.value !== null || cInstalment.value !== null;

  if (cPeriod && !WM.isPeriod(cPeriod)) {
    showErrors("liabErr", ["Statement month must be a valid month"]);
    return;
  }
  if (anyFigure && !cPeriod) {
    showErrors("liabErr", ["Give the statement month those figures belong to"]);
    return;
  }
  if (cInterest.error || cBalance.error || cInstalment.error) {
    showErrors("liabErr", ["Statement figures must be numbers"]);
    return;
  }

  var existingCheck = checkFor(savedLiab.id);
  if (cPeriod && anyFigure) {
    var chk = existingCheck || WM.newLoanCheck(deviceId);
    chk.liabilityId = savedLiab.id;
    chk.period = cPeriod;
    chk.statementInterest = cInterest.value;
    chk.statementBalance = cBalance.value;
    chk.statementInstalment = cInstalment.value;
    chk.updatedAt = WM.nowIso();
    chk.deviceId = deviceId;
    chk.deleted = false;
    if (!existingCheck) state.loanChecks.push(chk);
  } else if (existingCheck && !anyFigure) {
    WM.softDelete(state.loanChecks, existingCheck.id, deviceId);
  }

  closeModal("liabModal");
  commit();
  toast(editing.liab ? "Liability updated" : "Liability added", undoSeq !== undoMark ? undoAction() : null);
};

$("liabDelete").onclick = function () { removeRecord("liabilities", editing.liab, "liabModal", "Liability"); };
$("addLiabBtn").onclick = function () { openLiab(null); };

$("scenarioSave").onclick = function () {
  var contrib = WM.parseAmount($("sc_contrib").value);
  if (contrib.error) { showErrors("scenarioErr", ["Monthly amount must be a number"]); return; }

  // Editing an assumption is the point at which the defaults become the owner's own
  // data — until now they existed only in memory.
  materialiseScenarios();
  var sc = WM.byId(state.scenarios, editing.scenario);
  if (!sc) return;

  sc.growthAssumptions = {
    cash: parseFloat($("sc_cash").value) || 0,
    investment: parseFloat($("sc_inv").value) || 0,
    retirement: parseFloat($("sc_ret").value) || 0,
    property: parseFloat($("sc_prop").value) || 0,
    other: 0,
    vehicle: (sc.growthAssumptions && sc.growthAssumptions.vehicle) || -10
  };
  sc.inflationPct = parseFloat($("sc_infl").value) || 0;
  sc.monthlyContribution = contrib.value || 0;
  sc.updatedAt = WM.nowIso();
  sc.deviceId = deviceId;

  closeModal("scenarioModal");
  commit();
  toast(sc.name + " assumptions updated");
};

$("horizon").onchange = function () { renderForecast(); renderDecision(); };
$("strat_extra").onchange = function () { renderStrategy(); renderResilience(); };
$("dec_loan").onchange = renderDecision;
$("dec_amount").onchange = renderDecision;
$("dec_growth").onchange = renderDecision;
$("realTerms").onchange = renderForecast;

$("addInstBtn").onclick = function () { openInst(null); };
$("showArchived").onchange = renderTree;
$("recapFrom").onchange = renderRecap;
$("recapTo").onchange = renderRecap;
// Closing the panel is delegated rather than bound to the button, so it keeps working
// however the panel is redrawn, and a click outside it closes it too. A panel that can
// trap the reader is worse than no panel.
document.addEventListener("click", function (e) {
  if (!openRow) return;
  if (e.target.closest("#rowPanelClose")) { closeRowPanel(); return; }
  if (e.target.closest("#rowPanel") || e.target.closest("[data-row-id]")) return;
  if (e.target.closest(".modal-bg")) return;
  closeRowPanel();
});
document.addEventListener("keydown", function (e) {
  if (e.key === "Escape" && openRow) closeRowPanel();
});
// The sheet reads and writes one month at a time; changing it redraws the three lists.
$("sheetPeriod").onchange = function () { renderTree(); renderAssets(); renderLiabilities(); renderDetail(); };
$("allocDim").onchange = renderAllocation;

function showView(name) {
  Array.prototype.forEach.call(document.querySelectorAll(".view"), function (v) {
    v.classList.toggle("on", v.id === "v-" + name);
  });
}

// The drill-down is a page, not a tab: the navigation keeps showing the tab it was opened
// from, and leaving it by any tab clears its address.
var lastTab = "worth";
Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (t) {
  t.onclick = function () {
    lastTab = t.getAttribute("data-v");
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (x) {
      x.classList.toggle("on", x === t);
    });
    showView(lastTab);
    if (parseDetailHash(location.hash)) replaceAddress(location.pathname + location.search);
    window.scrollTo(0, 0);
    // Arriving to record the month: the cursor is already in the first box.
    if (lastTab === "month" && $("guideBalance")) $("guideBalance").focus();
  };
});

// ---- drill-down (P7.4) -------------------------------------------------------------------
// A card opens the lines behind its number: a list that can be edited in place, and a few
// charts of just those lines. One page serves every card; the address says which, so Back
// works and a filtered view can be bookmarked. The list is the Accounts sheet's own row and
// cell code, so there is one editor and the two screens cannot disagree.
var detail = { scope: null, dim: null, group: null, sort: { key: "value", dir: -1 }, text: "", filter: null };
var detailLabels = { a: { dim: null, labels: [] }, b: { dim: null, labels: [] } };
var detailPushed = false;

function detailHash(scope, filter, period) {
  var q = [];
  if (filter) q.push("f=" + encodeURIComponent(filter.dim + "~" + filter.value));
  if (period) q.push("m=" + encodeURIComponent(period));
  return "#/detail/" + encodeURIComponent(scope) + (q.length ? "?" + q.join("&") : "");
}

function parseDetailHash(hash) {
  var m = /^#\/detail\/([^?]+)(?:\?(.*))?$/.exec(hash || "");
  if (!m) return null;
  var out = { scope: "", filter: null, period: null };
  try { out.scope = decodeURIComponent(m[1]); } catch (e) { return null; }
  (m[2] || "").split("&").forEach(function (kv) {
    var i = kv.indexOf("=");
    if (i < 0) return;
    var k = kv.slice(0, i), v;
    try { v = decodeURIComponent(kv.slice(i + 1)); } catch (e) { return; }
    if (k === "f") {
      var j = v.indexOf("~");
      if (j > 0) out.filter = { dim: v.slice(0, j), value: v.slice(j + 1) };
    } else if (k === "m" && WM.isPeriod(v)) {
      out.period = v;
    }
  });
  return out;
}

// history.pushState refuses some addresses (a file opened from disk, for one); the hash
// still works there, it just fires its own event.
function pushAddress(hash) {
  try { history.pushState(null, "", hash); return true; } catch (e) { location.hash = hash; return false; }
}
function replaceAddress(url) {
  try { history.replaceState(null, "", url); } catch (e) { /* the address just stays as it was */ }
}

function openDetail(scope, filter) {
  var h = detailHash(scope, filter || null, null);
  if (location.hash !== h) { detailPushed = true; pushAddress(h); }
  applyRoute();
}

function applyRoute() {
  var r = parseDetailHash(location.hash);
  if (!r) {
    if ($("v-detail").classList.contains("on")) showView(lastTab);
    return;
  }
  var changed = detail.scope !== r.scope;
  detail.scope = r.scope;
  detail.filter = r.filter;
  if (changed) {
    detail.dim = null; detail.group = null; detail.text = "";
    $("detailFilter").value = "";
  }
  // A card describes the current month, so that is what it opens onto.
  $("sheetPeriod").value = r.period || WM.currentPeriod();
  showView("detail");
  renderDetail();
  if (changed) window.scrollTo(0, 0);
}
window.addEventListener("popstate", applyRoute);
window.addEventListener("hashchange", applyRoute);

document.addEventListener("click", function (e) {
  var a = e.target && e.target.closest ? e.target.closest("[data-detail]") : null;
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
  e.preventDefault();
  openDetail(a.getAttribute("data-detail"));
});

$("detailBack").onclick = function () {
  if (detailPushed && history.length > 1) { detailPushed = false; history.back(); return; }
  replaceAddress(location.pathname + location.search);
  showView(lastTab);
};

$("detailPeriod").onchange = function () {
  if (!WM.isPeriod(this.value)) return;
  $("sheetPeriod").value = this.value;
  $("sheetPeriod").onchange();
  replaceAddress(detailHash(detail.scope, detail.filter, this.value));
};

function setDetailFilter(dim, value) {
  detail.filter = dim ? { dim: dim, value: value } : null;
  replaceAddress(detailHash(detail.scope, detail.filter, sheetPeriod() === WM.currentPeriod() ? null : sheetPeriod()));
  renderDetailList();
}

// Slices and legend rows are redrawn with the charts, so the click is handled on the
// containers, which are not.
["a", "b"].forEach(function (which) {
  var ids = which === "a" ? ["detailCatChart", "detailCatLegend"] : ["detailDimChart", "detailDimLegend"];
  ids.forEach(function (id) {
    function pick(e) {
      var n = e.target && e.target.closest ? e.target.closest("[data-slice]") : null;
      if (!n) return;
      var group = detailLabels[which];
      var label = group.labels[parseInt(n.getAttribute("data-slice"), 10)];
      if (label !== undefined) setDetailFilter(group.dim, label);
    }
    $(id).addEventListener("click", pick);
    $(id).addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(e); }
    });
  });
});

$("detailDim").onchange = function () { detail.dim = this.value; renderDetail(); };
$("detailGroup").onchange = function () { detail.group = this.value; renderDetailList(); };
$("detailFilter").oninput = function () { detail.text = this.value; renderDetailList(); };
$("detailList").addEventListener("click", function (e) {
  var s = e.target && e.target.closest ? e.target.closest("[data-sort]") : null;
  if (s) {
    var key = s.getAttribute("data-sort");
    detail.sort = detail.sort.key === key
      ? { key: key, dir: -detail.sort.dir }
      : { key: key, dir: key === "name" ? 1 : -1 };
    renderDetailList();
    var again = document.querySelector('#detailList [data-sort="' + key + '"]');
    if (again) again.focus();
  }
});
$("detailChip").addEventListener("click", function (e) {
  if (e.target && e.target.closest && e.target.closest("[data-clear-filter]")) setDetailFilter(null);
});

function detailDefaultGroup(scope) {
  if (scope === "liabilities") return "type";
  return WM.drillDimensionsFor(scope)[0];
}

function moveHtml(delta, pct, goodWhenUp) {
  var up = delta >= 0, good = goodWhenUp ? up : !up;
  return '<span class="' + (good ? "up" : "dn") + '">' + (up ? "▲ +" : "▼ −") +
    esc(fmtRM(Math.abs(delta))) + "</span>" +
    (pct === null ? "" : ' <span class="neu">' + esc(Math.abs(pct).toFixed(1)) + "%</span>");
}

function renderDetail() {
  if (!detail.scope || !$("v-detail").classList.contains("on")) return;
  var info = WM.drillScopeInfo(detail.scope);
  var period = sheetPeriod();
  $("detailPeriod").value = period;

  var rows = info ? WM.drillScope(WM.drillRows(viewState(), period), detail.scope) : [];
  if (!info || !rows.length) {
    $("detailHead").innerHTML = '<div class="card"><div class="empty"><div class="et">' +
      (info ? "Nothing recorded here yet" : "Nothing to show here") + '</div><div class="es">' +
      (info ? esc(info.label) + " has no figures for " + esc(monthLabel(period)) + "."
            : "This link does not match anything on the Net worth screen.") + "</div></div></div>";
    $("detailBody").style.display = "none";
    return;
  }
  $("detailBody").style.display = "";

  var scope = detail.scope;
  var liabilityScope = scope === "liabilities";
  var tot = WM.drillTotal(rows, scope);
  var chg = WM.drillChange(rows, scope);
  // Which view the figures are from, when it is not the whole household.
  var whose = personView === WM.HOUSEHOLD ? "" : WM.personName(state, personView) + " · ";
  $("detailHead").innerHTML = '<div class="kpi primary detail-h"><div class="k">' + esc(whose + info.label) +
    (tot.partial ? '<span class="stale-mark">*</span>' : "") + '</div><div class="v">' +
    esc(fmtRM(tot.value)) + "</div>" +
    '<div class="d">' + (chg ? moveHtml(chg.delta, chg.pct, !liabilityScope) + ' <span class="neu">since last month</span>'
      : '<span class="neu">No earlier month to compare with</span>') + "</div>" +
    '<div class="d neu">' + tot.count + (tot.count === 1 ? " line" : " lines") + " · as of " + esc(monthLabel(period)) +
    (tot.partial ? " · includes figures carried forward" : "") + "</div></div>";

  // ---- trend ----
  drawDetailTrend(WM.drillTrend(viewState(), scope), info.label);

  // ---- breakdown ----
  var dims = WM.drillDimensionsFor(scope);
  var dimA = dims[0];
  var others = dims.slice(1);
  if (others.indexOf(detail.dim) < 0) detail.dim = others[0];
  $("detailDim").innerHTML = others.map(function (k) {
    return '<option value="' + esc(k) + '">' + esc(WM.DRILL_DIMENSIONS[k].label) + "</option>";
  }).join("");
  $("detailDim").value = detail.dim;

  var chartRows = scope === "net" ? rows.filter(function (r) { return r.side === "asset"; }) : rows;
  var gA = WM.drillGroups(chartRows, dimA), gB = WM.drillGroups(chartRows, detail.dim);
  var centre = liabilityScope ? "owed" : "assets";
  detailLabels.a = { dim: dimA, labels: gA.slices.map(function (s) { return s.label; }) };
  detailLabels.b = { dim: detail.dim, labels: gB.slices.map(function (s) { return s.label; }) };
  $("detailCatTitle").textContent = "By " + gA.label.toLowerCase();
  $("detailDimTitle").textContent = "By " + gB.label.toLowerCase();
  drawDonut("detailCatChart", "detailCatLegend", gA.slices, gA.total, centre, "By " + gA.label);
  drawDonut("detailDimChart", "detailDimLegend", gB.slices, gB.total, centre, "By " + gB.label);
  $("detailChartNote").textContent = (scope === "net" ? "Assets only: debt is not a share of what you own. " : "") +
    "Click a slice, or its label, to filter the list below.";

  // ---- what moved ----
  var movers = rows.filter(function (r) { return r.change !== null && r.change !== 0; })
    .sort(function (a, b) { return Math.abs(b.change) - Math.abs(a.change); }).slice(0, 5);
  $("detailMovers").style.display = movers.length ? "" : "none";
  if (movers.length) {
    var top = Math.abs(movers[0].change);
    $("detailMoversList").innerHTML = movers.map(function (r) {
      var up = r.change > 0, good = r.side === "liability" ? !up : up;
      return '<div class="mover"><span class="mv-n">' + esc(r.name) + "</span>" +
        '<span class="mv-bar" aria-hidden="true"><i class="' + (good ? "up" : "dn") + '" style="width:' +
        (Math.abs(r.change) / top * 100).toFixed(1) + '%"></i></span>' +
        '<span class="mv-v yield ' + (good ? "up" : "dn") + '">' + (up ? "▲ +" : "▼ −") +
        esc(fmtRM(Math.abs(r.change))) + "</span></div>";
    }).join("");
  }

  // ---- the list ----
  var groups = dims.concat(["none"]);
  if (groups.indexOf(detail.group) < 0) detail.group = detailDefaultGroup(scope);
  $("detailGroup").innerHTML = groups.map(function (k) {
    return '<option value="' + esc(k) + '">' + esc(k === "none" ? "No grouping" : WM.DRILL_DIMENSIONS[k].label) + "</option>";
  }).join("");
  $("detailGroup").value = detail.group;
  $("detailListTitle").textContent = "Lines";
  renderDetailList();
}

function detailRow(r) {
  var fig = rowFigures(r.id);
  var kindKey = r.kind === "holding" ? "holdingId" : r.kind === "asset" ? "assetId" : "liabilityId";
  var editAttr = r.kind === "holding" ? "data-edit-hold" : r.kind === "asset" ? "data-edit-asset" : "data-edit-liab";
  var editable = true;
  if (r.kind === "holding") {
    var h = WM.byId(state.holdings, r.id);
    editable = !(h && h.unitBased);
  }
  return '<div class="srow"><div class="srow-n">' +
    '<button class="srow-t" id="dopen_' + esc(r.id) + '" data-row-kind="' + esc(r.kind) + '" ' +
    'data-row-id="' + esc(r.id) + '">' + esc(r.name) + "</button>" +
    (r.type ? '<span class="tag">' + esc(r.type) + "</span>" : "") +
    (r.institution && r.side === "asset" ? '<span class="srow-sub">' + esc(r.institution) + "</span>" : "") +
    (r.side === "asset" && !r.liquid ? '<span class="tag">Illiquid</span>' : "") +
    "</div>" +
    '<div class="srow-c">' + fig.change + "</div>" +
    valueCell(fig, kindKey, r.id, r.name, editable, true) +
    '<div class="srow-a"><button class="btn sm" ' + editAttr + '="' + esc(r.id) + '">Edit</button></div></div>';
}

function renderDetailList() {
  if (!detail.scope || !WM.drillScopeInfo(detail.scope)) return;
  var scope = detail.scope;
  var rows = WM.drillScope(WM.drillRows(viewState(), sheetPeriod()), scope);

  var chip = "";
  if (detail.filter && WM.DRILL_DIMENSIONS[detail.filter.dim]) {
    var def = WM.DRILL_DIMENSIONS[detail.filter.dim];
    rows = rows.filter(function (r) { return def.of(r) === detail.filter.value; });
    chip = '<span class="chip">' + esc(def.label) + ": " + esc(detail.filter.value) +
      ' <button type="button" data-clear-filter aria-label="Clear the ' + esc(def.label.toLowerCase()) + ' filter">✕</button></span>';
  }
  $("detailChip").innerHTML = chip;

  var needle = detail.text.trim().toLowerCase();
  if (needle) rows = rows.filter(function (r) { return r.name.toLowerCase().indexOf(needle) !== -1; });

  var key = detail.sort.key, dir = detail.sort.dir;
  function order(a, b) {
    if (key === "name") return dir * a.name.localeCompare(b.name);
    var av = key === "change" ? a.change : a.value, bv = key === "change" ? b.change : b.value;
    if (av === null && bv === null) return a.name.localeCompare(b.name);
    if (av === null) return 1;
    if (bv === null) return -1;
    return dir * (av - bv) || a.name.localeCompare(b.name);
  }
  rows.sort(order);

  function sortBtn(k, label) {
    var on = key === k;
    return '<button type="button" class="zbtn" data-sort="' + k + '" aria-pressed="' + (on ? "true" : "false") + '"' +
      (on ? ' aria-label="Sorted by ' + label.toLowerCase() + (dir > 0 ? ", ascending" : ", descending") + '"' : "") + ">" +
      label + (on ? (dir > 0 ? " ↑" : " ↓") : "") + "</button>";
  }
  var bar = '<div class="sortbar"><span>Sort by</span>' + sortBtn("name", "Name") + sortBtn("change", "1 month") +
    sortBtn("value", "Value") + '<span class="sortbar-n">' + rows.length + (rows.length === 1 ? " line" : " lines") + "</span></div>";

  if (!rows.length) {
    $("detailList").innerHTML = bar + '<div class="card"><div class="empty"><div class="et">No lines match</div>' +
      '<div class="es">Clear the filter to see everything in ' + esc(WM.drillScopeInfo(scope).label) + ".</div></div></div>";
    return;
  }

  var groupDim = WM.DRILL_DIMENSIONS[detail.group];
  var groups = [], byKey = {};
  rows.forEach(function (r) {
    var k = groupDim ? groupDim.of(r) : "";
    if (!byKey[k]) { byKey[k] = { label: k, rows: [], total: 0, has: false, liab: true }; groups.push(byKey[k]); }
    var g = byKey[k];
    g.rows.push(r);
    if (r.value !== null) { g.total += r.value; g.has = true; }
    if (r.side !== "liability") g.liab = false;
  });
  if (groupDim) groups.sort(function (a, b) { return b.total - a.total; });

  $("detailList").innerHTML = bar + groups.map(function (g) {
    var minus = scope === "net" && g.liab ? "−" : "";
    return '<div class="sheet">' + (groupDim
      ? '<div class="sheet-h"><span class="inst-n">' + esc(g.label) + '</span><span class="tag">' + g.rows.length +
        '</span><div class="spacer"></div>' + (g.has ? '<span class="sheet-total">' + esc(minus + fmtRM(g.total)) + "</span>" : "") + "</div>"
      : "") +
      g.rows.map(detailRow).join("") + "</div>";
  }).join("");

  bindAll("#detailList [data-edit-hold]", "data-edit-hold", openHold);
  bindAll("#detailList [data-edit-asset]", "data-edit-asset", openAsset);
  bindAll("#detailList [data-edit-liab]", "data-edit-liab", openLiab);
  bindCells("detailList");
  bindRowOpeners("detailList");
}

// One line, one scope: the same drawing as the Net worth trend, without the bands.
function drawDetailTrend(pts, label) {
  var el = $("detailTrend");
  if (pts.length < 2) {
    el.innerHTML = '<div class="note" style="text-align:center;padding:30px 0">A trend needs at least two months.</div>';
    return;
  }
  var narrow = el.clientWidth && el.clientWidth < 520;
  var W = narrow ? 360 : 720, H = narrow ? 240 : 200, ml = 62, mr = 12, mt = 12, mb = 28;
  var pw = W - ml - mr, ph = H - mt - mb;
  var vals = pts.map(function (p) { return p.value; });
  var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
  if (hi === lo) { hi = lo + 1; }
  var pad = (hi - lo) * 0.12;
  lo -= pad; hi += pad;
  var X = function (i) { return ml + (i / (pts.length - 1)) * pw; };
  var Y = function (v) { return mt + ph - ((v - lo) / (hi - lo)) * ph; };

  var body = "";
  [lo, (lo + hi) / 2, hi].forEach(function (t) {
    var y = Y(t);
    body += '<line class="gridline" x1="' + ml + '" y1="' + y.toFixed(1) + '" x2="' + (W - mr) + '" y2="' + y.toFixed(1) + '"></line>';
    body += '<text class="axis-t" x="' + (ml - 8) + '" y="' + (y + 3.5).toFixed(1) + '" text-anchor="end">' + esc(shortRM(t)) + "</text>";
  });
  var line = pts.map(function (p, i) { return X(i).toFixed(1) + "," + Y(p.value).toFixed(1); }).join(" L");
  body += '<path d="M' + line + " L" + X(pts.length - 1).toFixed(1) + "," + (mt + ph) + " L" + X(0).toFixed(1) + "," + (mt + ph) +
    '" fill="var(--accent-tint)" stroke="none"></path>';
  body += '<path d="M' + line + '" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"></path>';
  pts.forEach(function (p, i) {
    var cx = X(i).toFixed(1), cy = Y(p.value).toFixed(1);
    body += p.partial
      ? '<circle cx="' + cx + '" cy="' + cy + '" r="3.4" fill="var(--bg)" stroke="var(--warn)" stroke-width="2"></circle>'
      : '<circle cx="' + cx + '" cy="' + cy + '" r="3" fill="var(--accent)"></circle>';
  });
  var step = Math.max(1, Math.ceil(pts.length / (narrow ? 4 : 6)));
  pts.forEach(function (p, i) {
    if (i % step !== 0 && i !== pts.length - 1) return;
    body += '<text class="axis-t" x="' + X(i).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + esc(monthLabel(p.period)) + "</text>";
  });

  el.innerHTML = '<svg class="chart" viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="xMidYMid meet" role="img" ' +
    'aria-label="' + esc(label) + " over time. Use the arrow keys to read each month." + '">' + body + "</svg>" +
    (pts.some(function (p) { return p.partial; })
      ? '<div class="legend"><span class="lg"><span class="lgd" style="border:2px solid var(--warn);background:var(--bg)"></span>Carried forward</span></div>'
      : "");

  WM.attachHover(el, {
    plot: { top: mt, bottom: mt + ph },
    points: pts.map(function (p, i) {
      var prev = i ? pts[i - 1] : null;
      var d = prev ? p.value - prev.value : null;
      return {
        x: X(i),
        markers: [{ y: Y(p.value), colour: "var(--accent)", hollow: p.partial }],
        html: '<div class="hv-h">' + esc(longMonth(p.period)) + "</div>" +
          '<div class="hv-row"><span>' + esc(label) + "</span><b>" + esc(fmtRM(p.value)) +
          (p.partial ? '<span class="stale-mark">*</span>' : "") + "</b></div>" +
          (d === null ? "" : '<div class="hv-row"><span>Since last month</span><b class="' + (d >= 0 ? "up" : "dn") + '">' +
            (d >= 0 ? "▲ +" : "▼ −") + esc(fmtRM(Math.abs(d))) + "</b></div>") +
          (p.partial ? '<div class="hv-note">* Includes figures carried forward from an earlier month.</div>' : "")
      };
    })
  });
}

function render() {
  if (!$("periodPick").value) $("periodPick").value = WM.currentPeriod();
  if (!$("sheetPeriod").value) $("sheetPeriod").value = WM.currentPeriod();
  renderPersonView();
  renderWorth();
  renderForecast();
  renderRelief();
  renderGoals();
  renderDecision();
  renderAllocation();
  renderResilience();
  renderFees();
  renderIncome();
  renderSeries();
  renderSettingsFields();
  renderPidm();
  renderConcentration();
  renderMonth();
  renderTree();
  renderImportState();
  renderEpf();
  renderLiabilities();
  renderAssets();
  renderDetail();
  renderStrategy();
  renderLoans();
  renderRecap();
  WM.renderNavTotals(state, document);
  renderRowPanel();

  var counts = [
    ["Institutions", liveCount(state.institutions)],
    ["Accounts", liveCount(state.accounts)],
    ["Holdings", liveCount(state.holdings)],
    ["Valuations", liveCount(state.valuations)],
    ["Assets", liveCount(state.assets)],
    ["Liabilities", liveCount(state.liabilities)]
  ];
  $("kpis").innerHTML = counts.map(function (c) {
    return '<div class="kpi"><div class="k">' + esc(c[0]) + '</div><div class="v">' + c[1] + "</div></div>";
  }).join("");

  var bytes = 0;
  try { bytes = (localStorage.getItem(WM.STORE_KEY) || "").length; } catch (e) {}
  $("storageInfo").textContent = "Schema v" + state.schemaVersion + " · about " +
    (bytes < 1024 ? bytes + " bytes" : (bytes / 1024).toFixed(1) + " KB") + " cached in this browser.";

  $("csvRow").innerHTML = Object.keys(WM.COLUMNS).map(function (entity) {
    return '<button class="btn sm" data-csv="' + esc(entity) + '">' + esc(entity) + "</button>";
  }).join("");
  Array.prototype.forEach.call(document.querySelectorAll("[data-csv]"), function (b) {
    b.onclick = function () { exportCsv(b.getAttribute("data-csv")); };
  });

  renderFileSection();
}

// ---- data file -------------------------------------------------------------

// The data file is the app's own store, written as JSON. A spreadsheet is not one, and
// adopting one here is worse than useless: the handle becomes the save target, and the
// next change of any kind writes JSON over the file. Somebody who means to import a
// balance sheet and reaches for this control instead would lose the spreadsheet.
function looksLikeDataFile(handle) {
  return WM.isDataFileName(handle && handle.name);
}

// Held as state rather than written straight into the card, because connect() renders
// again after this resolves and would paint over anything written out of band. Rendering
// is a function of state here as everywhere else.
var fileRefusal = null;

function refuseFile(name, reason) {
  fileRefusal = { name: name, reason: reason };
  return WM.disconnect().then(function () {
    fileHandle = null;
    filePermission = "prompt";
    lastSavedAt = null;
    render();
  });
}

function connect(picker, readFirst) {
  fileRefusal = null;
  picker("wealth-master.json").then(function (handle) {
    if (!looksLikeDataFile(handle)) {
      // Refused before anything is written. connectNew uses a save picker, so keeping
      // this handle and calling saveToFile() would overwrite the chosen file immediately.
      return refuseFile(handle.name,
        "The data file is where Wealth Master keeps its own records, as a .json file, and " +
        "it is overwritten on every change. To bring a spreadsheet's figures in, use " +
        "\u201cImport a balance sheet\u201d above instead \u2014 that reads the file and never writes to it.");
    }
    fileHandle = handle;
    return WM.checkPermission(handle).then(function (p) {
      if (p !== "granted") return WM.requestPermission(handle);
      return p;
    }).then(function (p) {
      filePermission = p;
      // Opening an existing file means adopting its contents — but only through the
      // same guard as any other import, so a stale file cannot quietly win.
      if (readFirst && p === "granted") {
        return WM.read(handle).then(function (text) {
          if (!applyImport(text, "file")) {
            // It ends in .json but is not our data. Keeping the handle would still arm an
            // overwrite of a file we could not read, so it is let go.
            return refuseFile(handle.name,
              "It could not be read as Wealth Master data, so it has been left alone.");
          }
        });
      }
      return saveToFile();
    });
  }).then(render).catch(function (err) {
    if (err && err.name === "AbortError") return;
    console.error("Connect failed:", err);
    toast("Could not connect to that file");
  });
}

function reconnect() {
  if (!fileHandle) return;
  WM.requestPermission(fileHandle).then(function (p) {
    filePermission = p;
    if (p === "granted") return saveToFile().then(function () { toast("Reconnected"); });
    toast("Permission denied — changes stay in this browser only");
    render();
  });
}

function disconnectFile() {
  WM.disconnect().then(function () {
    fileHandle = null;
    filePermission = "prompt";
    lastSavedAt = null;
    render();
    toast("Disconnected — export manually to keep a copy");
  });
}

function restoreFile() {
  WM.restore().then(function (handle) {
    if (!handle) return;
    fileHandle = handle;
    return WM.checkPermission(handle).then(function (p) {
      filePermission = p;
      render();
    });
  }).catch(function () { /* no handle stored; stay disconnected */ });
}

// ---- import, guarded -------------------------------------------------------

var pendingImport = null;

// Runs every inbound state through the guard before it can replace anything.
// Returns whether the text was recognised as Wealth Master data. Callers need to know:
// connect() must not keep a handle to a file it could not read, because that handle is
// what the next save writes to.
function applyImport(text, source) {
  var incoming;
  try {
    incoming = WM.migrate(JSON.parse(text));
  } catch (err) {
    toast("That file could not be read");
    return false;
  }

  var assessment = WM.assessImport(incoming, state);
  if (assessment.safe) {
    adoptState(incoming);
    toast(source === "file" ? "Loaded from file" : "Imported");
    return true;
  }
  pendingImport = incoming;
  showImportWarning(assessment);
  return true;
}

function adoptState(incoming) {
  state = incoming;
  resetUndo();
  if (state.settings && state.settings.theme) {
    document.documentElement.setAttribute("data-theme", state.settings.theme);
  }
  commit();
}

function showImportWarning(a) {
  var device = a.incomingDevices.length ? a.incomingDevices[0].deviceId : "another device";
  var age = a.daysApart === null ? "an unknown age"
    : a.daysApart === 0 ? "less than a day older" : a.daysApart + " day" + (a.daysApart === 1 ? "" : "s") + " older";

  var items = Object.keys(a.losses.byEntity).map(function (k) {
    var n = a.losses.byEntity[k];
    return "<li>" + n + " " + esc(entityLabel(k, n)) + "</li>";
  }).join("");

  $("importModalBody").innerHTML =
    '<div class="dangerbox">This file was last changed on <b>' + esc(device) + '</b> and is ' +
    esc(age) + ' than the data in this browser. Importing it discards <b>' +
    a.losses.total + ' change' + (a.losses.total === 1 ? "" : "s") + '</b> made here:' +
    '<ul class="losslist">' + items + "</ul></div>" +
    '<p class="note" style="margin-top:12px">Export a copy first if you are unsure — this cannot be undone.</p>';
  $("importModal").classList.add("on");
}

$("importConfirm").onclick = function () {
  if (pendingImport) adoptState(pendingImport);
  pendingImport = null;
  $("importModal").classList.remove("on");
  toast("Imported — local changes discarded");
};
$("importCancel").onclick = function () {
  pendingImport = null;
  $("importModal").classList.remove("on");
};
$("importModal").onclick = function (e) {
  if (e.target === $("importModal")) $("importCancel").onclick();
};

// ---- export ----------------------------------------------------------------

function download(blob, name) {
  var a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
}

function stamp() {
  return new Date().toISOString().slice(0, 10);
}

async function exportJSON() {
  var blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  var name = "wealth-master-" + stamp() + ".json";
  if (window.showSaveFilePicker) {
    try {
      var h = await window.showSaveFilePicker({
        suggestedName: name,
        types: [{ description: "JSON", accept: { "application/json": [".json"] } }]
      });
      var w = await h.createWritable();
      await w.write(blob);
      await w.close();
      toast("Exported");
      return;
    } catch (err) {
      if (err && err.name === "AbortError") return;
    }
  }
  download(blob, name);
  toast("Exported");
}

function exportCsv(entity) {
  var csv = WM.entityToCsv(state, entity);
  if (csv === null) return;
  download(new Blob([csv], { type: "text/csv" }), "wealth-master-" + entity + "-" + stamp() + ".csv");
  toast(entity + " exported");
}

$("exportBtn").onclick = exportJSON;
$("importBtn").onclick = function () { $("fileIn").click(); };
$("fileIn").onchange = function () {
  var f = this.files && this.files[0];
  if (!f) return;
  var r = new FileReader();
  r.onload = function () { applyImport(r.result, "import"); };
  r.readAsText(f);
  this.value = "";
};

$("migrateBtn").onclick = function () { $("migrateFile").click(); };
$("migrateFile").onchange = function () {
  var f = this.files && this.files[0];
  if (!f) return;
  var r = new FileReader();
  r.onload = function () {
    try {
      var res = WM.migrateFromFundDesk(JSON.parse(r.result), deviceId, state.institutions);
      state.institutions = state.institutions.concat(res.institutions);
      state.accounts = state.accounts.concat(res.accounts);
      state.holdings = state.holdings.concat(res.holdings);
      state.valuations = state.valuations.concat(res.valuations);
      commit();
      if (res.warnings.length) {
        toast("Imported with " + res.warnings.length + " warning(s) — see console");
        res.warnings.forEach(function (w) { console.warn(w); });
      } else {
        toast("Migrated " + res.holdings.length + " holdings, " + res.valuations.length + " valuations");
      }
    } catch (err) {
      toast("That file could not be read");
    }
  };
  r.readAsText(f);
  this.value = "";
};

function applyPrivacy() {
  var on = WM.privacyOn();
  document.documentElement.classList.toggle("privacy", on);
  $("privacyBtn").setAttribute("aria-pressed", on ? "true" : "false");
  $("privacyBtn").setAttribute("title", on ? "Show amounts" : "Hide amounts");
}

$("privacyBtn").onclick = function () {
  WM.setPrivacy(!WM.privacyOn(), window.localStorage);
  // Redrawing rebuilds the month-end grid, so anything typed there and not yet saved is
  // carried across: reaching for this button must never cost an entry.
  var typed = Array.prototype.filter.call(document.querySelectorAll("#monthRows input"), function (el) {
    return el.value !== el.defaultValue;
  }).map(function (el) { return { id: el.id, value: el.value }; });
  applyPrivacy();
  render();
  // The import reviews are drawn when a file is read, not by render().
  if (pendingImport) renderReview();
  if (pendingCsv) renderCsvReview();
  typed.forEach(function (t) { if ($(t.id)) $(t.id).value = t.value; });
  toast(WM.privacyOn() ? "Amounts hidden" : "Amounts shown");
};

$("themeBtn").onclick = function () {
  var next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  state.settings.theme = next;
  commit();
};

$("wipeBtn").onclick = function () {
  if (!confirm("Erase all Wealth Master data from this browser? Export first if you want a copy.")) return;
  state = WM.blank();
  resetUndo();
  commit();
  toast("Everything erased");
};

// Last line of defence for the manual-export browsers: never let the tab close on
// unsaved work without the browser's own confirmation.
// Paper has no disclosure triangle, so every collapsed explanation is opened for the
// print and put back afterwards.
var reopenAfterPrint = [];
window.addEventListener("beforeprint", function () {
  reopenAfterPrint = Array.prototype.filter.call(
    document.querySelectorAll("details.warnbox"), function (d) { return !d.open; });
  reopenAfterPrint.forEach(function (d) { d.open = true; });
});
window.addEventListener("afterprint", function () {
  reopenAfterPrint.forEach(function (d) { d.open = false; });
  reopenAfterPrint = [];
});

window.addEventListener("beforeunload", function (e) {
  if (!dirty) return;
  if (fileHandle && filePermission === "granted") return;
  e.preventDefault();
  e.returnValue = "";
});

if (state.settings && state.settings.theme) {
  document.documentElement.setAttribute("data-theme", state.settings.theme);
}
// Before the first draw, so hidden amounts are never on screen even for a moment.
WM.loadPrivacy(window.localStorage);
applyPrivacy();
render();
applyRoute();
restoreFile();
WM.initPwa(window, document, { toast: toast });
