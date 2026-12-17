"use strict";
// Wealth Master — feed import from another app (FR-8.5, FR-10.2, FR-10.3, FR-10.4, FR-10.6)
//
// A feed is a small JSON file another of the owner's apps writes for this one — first,
// Warrant Desk's "⬇ Wealth Master" button on its Portfolio tab. It describes ONE holding
// and its figures month by month:
//
//   { "format": "wealth-master-feed", "version": 1, "source": "warrantdesk",
//     "currency": "MYR", "asOf": "2026-12-17",
//     "holding": { "key": "warrantdesk:hsi-warrants", "name": "HSI warrants",
//                  "instrumentType": "Other",
//                  "account": { "name": "...", "class": "investment", "currency": "MYR", "liquid": true },
//                  "institution": { "name": "Warrant Desk", "type": "broker" } },
//     "months": [ { "period": "2026-11", "balance": 5160, "contribution": 0,
//                   "withdrawal": 0, "income": 160, "note": "..." } ] }
//
// The rules are the CSV import's, for the same reasons:
//
//   THE KEY, NOT THE NAME, FINDS THE HOLDING. The first import creates an institution,
//   account and holding and stamps the holding with feedKey. Every later import finds it
//   by that key, so the owner can rename or move it and the next import still lands there,
//   instead of adding a second "HSI warrants" beside the renamed one.
//
//   A MONTH THE FILE LEAVES OUT IS LEFT ALONE. Only the months in the file are proposed.
//
//   NOTHING IS WRITTEN UNTIL THE OWNER HAS SEEN IT. analyseFeed() reports; applyFeed() writes.
//
//   A MONTH THAT CANNOT BE READ IS REPORTED, NEVER DROPPED.
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./schema.js"), require("./entities.js"),
      require("./valuations.js"));
  } else {
    root.WM = root.WM || {};
    var exported = factory(root.WM, root.WM, root.WM);
    for (var k in exported) root.WM[k] = exported[k];
  }
})(typeof self !== "undefined" ? self : this, function (schema, ent, val) {

  var FORMAT = "wealth-master-feed";
  var SUPPORTED_VERSION = 1;
  var FIGURES = ["balance", "contribution", "withdrawal", "income"];
  var SOURCE_NAMES = { warrantdesk: "Warrant Desk" };

  function fail(msg) { return { ok: false, fatal: msg }; }
  function str(v, fallback) {
    var s = v === null || v === undefined ? "" : String(v).trim();
    return s || fallback;
  }

  // Is this text a feed at all? The Data tab's other JSON importers use this to step aside.
  function isFeedText(text) {
    try {
      var j = JSON.parse(String(text).replace(/^\uFEFF/, ""));
      return !!j && j.format === FORMAT;
    } catch (e) { return false; }
  }

  function findFeedHolding(state, key) {
    var list = state.holdings || [];
    for (var i = 0; i < list.length; i++) {
      if (!list[i].deleted && list[i].feedKey === key) return list[i];
    }
    return null;
  }

  function figure(raw, field) {
    if (raw === null || raw === undefined || raw === "") return { value: null };   // blank is not zero
    var n = typeof raw === "number" ? raw : Number(raw);
    if (!isFinite(n)) return { error: field + ': "' + raw + '" is not a number' };
    return { value: Math.round(n * 100) / 100 };
  }

  function analyseFeed(state, text, fileName) {
    var j;
    try { j = JSON.parse(String(text === null || text === undefined ? "" : text).replace(/^\uFEFF/, "")); }
    catch (e) { return fail("That file is not JSON."); }
    if (!j || j.format !== FORMAT) return fail("That file is not a Wealth Master feed.");
    if (typeof j.version !== "number" || j.version > SUPPORTED_VERSION) {
      return fail("That feed is version " + j.version + "; this Wealth Master reads version " +
        SUPPORTED_VERSION + ". Reload to pick up the latest app, then try again.");
    }
    var h = j.holding || {};
    var key = str(h.key, "");
    if (!key) return fail("That feed does not say which holding it is for (holding.key is missing).");
    if (!Array.isArray(j.months) || !j.months.length) return fail("That feed has no months in it.");

    var acct = h.account || {};
    var inst = h.institution || {};
    var currency = str(acct.currency || j.currency, "MYR").toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) return fail('That feed\'s currency "' + currency + '" is not a 3-letter code.');

    var existing = findFeedHolding(state, key);
    var target = existing
      ? { holding: existing, account: ent.byId(state.accounts, existing.accountId) }
      : {
          holding: null,
          create: {
            institution: { name: str(inst.name, SOURCE_NAMES[j.source] || "Imported"), type: str(inst.type, "other") },
            account: { name: str(acct.name, str(h.name, "Imported holding")), class: str(acct.class, "investment"),
                       currency: currency, liquid: acct.liquid !== false },
            holding: { name: str(h.name, "Imported holding"), instrumentType: str(h.instrumentType, "Other") }
          }
        };

    var rows = [];
    var seen = {};
    j.months.forEach(function (m, idx) {
      var line = idx + 1;
      var problems = [];
      m = m || {};
      var period = str(m.period, "");
      if (!val.isPeriod(period)) problems.push('period "' + period + '" is not a month like 2026-03');
      else if (seen[period]) problems.push(period + " appears twice in this file (month " + seen[period] + ")");
      else seen[period] = line;

      var incoming = {};
      FIGURES.forEach(function (f) {
        var got = figure(m[f], f);
        if (got.error) problems.push(got.error);
        else incoming[f] = got.value;
      });
      if (!problems.length && incoming.balance === null) problems.push("balance is missing");
      if (typeof m.note === "string" && m.note.trim()) incoming.note = m.note.trim().slice(0, 500);

      var current = existing && val.isPeriod(period) ? val.valuationFor(state, existing.id, period) : null;
      var changes = [];
      if (current) {
        Object.keys(incoming).forEach(function (f) {
          var a = current[f], b = incoming[f];
          var same = (a === null || a === undefined || a === "") ? (b === null || b === "") : String(a) === String(b);
          if (!same) changes.push({ field: f, from: a === undefined ? null : a, to: b });
        });
      }
      var action = !current ? "new" : changes.length ? "update" : "unchanged";
      rows.push({
        line: line, period: period, action: action, incoming: incoming,
        changes: changes, problems: problems,
        include: !problems.length && action !== "unchanged"
      });
    });

    var counts = { new: 0, update: 0, unchanged: 0, problems: 0 };
    rows.forEach(function (r) {
      if (r.problems.length) counts.problems++;
      else counts[r.action]++;
    });

    return {
      ok: true,
      kind: "feed",
      fileName: fileName || "",
      source: str(j.source, ""),
      sourceName: SOURCE_NAMES[j.source] || str(j.source, "another app"),
      asOf: str(j.asOf, ""),
      key: key,
      target: target,
      summary: j.summary && typeof j.summary === "object" ? j.summary : null,
      rows: rows,
      counts: counts
    };
  }

  // Writes the ticked months, creating the institution, account and holding on the first
  // import. Returns what it did, for the toast.
  function applyFeed(state, analysis, deviceId) {
    var made = { created: false, new: 0, updated: 0, skipped: 0, holdingId: null };
    var chosen = analysis.rows.filter(function (r) { return r.include && !r.problems.length; });
    made.skipped = analysis.rows.length - chosen.length;
    if (!chosen.length) return made;

    var holding = findFeedHolding(state, analysis.key);
    if (!holding) {
      var c = analysis.target.create;
      var inst = schema.newInstitution(deviceId);
      inst.name = c.institution.name; inst.type = c.institution.type;
      state.institutions.push(inst);

      var acct = schema.newAccount(deviceId);
      acct.institutionId = inst.id; acct.name = c.account.name; acct["class"] = c.account["class"];
      acct.currency = c.account.currency; acct.liquid = c.account.liquid;
      state.accounts.push(acct);

      holding = schema.newHolding(deviceId);
      holding.accountId = acct.id; holding.name = c.holding.name;
      holding.instrumentType = c.holding.instrumentType; holding.feedKey = analysis.key;
      state.holdings.push(holding);
      made.created = true;
    }
    made.holdingId = holding.id;

    chosen.forEach(function (r) {
      var current = val.valuationFor(state, holding.id, r.period);
      if (current) {
        var patch = { id: current.id };
        for (var f in r.incoming) patch[f] = r.incoming[f];
        ent.upsert(state, "valuations", patch, deviceId);
        made.updated++;
      } else {
        var v = schema.newValuation(deviceId);
        v.holdingId = holding.id; v.period = r.period;
        for (var g in r.incoming) v[g] = r.incoming[g];
        state.valuations.push(v);
        made.new++;
      }
    });
    return made;
  }

  return {
    FEED_FORMAT: FORMAT,
    isFeedText: isFeedText,
    findFeedHolding: findFeedHolding,
    analyseFeed: analyseFeed,
    applyFeed: applyFeed
  };
});
