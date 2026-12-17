"use strict";
// P10: privacy mode takes every amount off the screen. The promise is "every", so the main
// test visits each screen, panel, tooltip and result box and fails on any amount anywhere in
// the page — text or attribute. The same walk with the switch off finds hundreds, which is
// what shows the scanner can see them.
var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var helpers = require("./helpers.js");

var KEY = "wealthmaster.privacy";

function seeded() {
  var l = helpers.loadLib(helpers.freshWindow());
  var s = l.schema.blank();
  var now = l.valuations.currentPeriod(), periods = [], p = now;
  for (var i = 0; i < 8; i++) { periods.unshift(p); p = l.valuations.prevPeriod(p); }
  var inst = l.schema.newInstitution("d"); inst.name = "Maybank"; s.institutions.push(inst);
  var ids = {};

  function holding(key, name, cls, o) {
    var a = l.schema.newAccount("d");
    a.institutionId = inst.id; a.name = name; a.class = cls; a.pidmProtected = !!o.pidm;
    if (o.currency) a.currency = o.currency;
    s.accounts.push(a);
    var h = l.schema.newHolding("d");
    h.accountId = a.id; h.name = name;
    if (o.rate) h.rate = o.rate;
    if (o.fee) h.feePct = o.fee;
    if (o.unitBased) h.unitBased = true;
    if (o.epf) h.epfAccount = o.epf;
    s.holdings.push(h); ids[key] = h.id;
    o.months.forEach(function (m) {
      var e = { holdingId: h.id, period: periods[m], balance: o.balance(m) };
      if (o.income) e.income = 345.67;
      if (o.contribution) e.contribution = 456.78;
      if (o.unitBased) { e.units = 77777; e.unitPrice = 1.2345; }
      l.valuations.upsertValuation(s, e, "d");
    });
  }
  var all = [0, 1, 2, 3, 4, 5, 6, 7], stale = [0, 1, 2, 3, 4, 5, 6];
  holding("savings", "Savings", "cash", { months: all, balance: function (m) { return 260000 + m * 1111; }, rate: 4, income: true, contribution: true, pidm: true });
  holding("late", "Fixed deposit", "investment", { months: stale, balance: function (m) { return 123456 + m; }, rate: 3, fee: 1.5, income: true });
  holding("epf", "EPF", "retirement", { months: all, balance: function (m) { return 234567 + m * 999; } });
  holding("units", "Unit trust", "investment", { months: stale, balance: function () { return 96015; }, unitBased: true });
  holding("usd", "USD account", "cash", { months: stale, balance: function () { return 65432; }, currency: "USD" });

  var loan = l.schema.newLiability("d");
  loan.name = "Car loan"; loan.type = "personal loan"; loan.rateBasis = "reducing";
  loan.principal = 456789; loan.ratePct = 4; loan.tenureMonths = 60; loan.instalment = 8412.34;
  loan.startDate = periods[0];
  s.liabilities.push(loan); ids.loan = loan.id;
  stale.forEach(function (m) {
    l.valuations.upsertValuation(s, { liabilityId: loan.id, period: periods[m], balance: 400000 - m * 5555 }, "d");
  });

  var house = l.schema.newAsset("d");
  house.name = "House"; house.cost = 654321; house.linkedLiabilityId = loan.id;
  s.assets.push(house); ids.house = house.id;
  all.forEach(function (m) { l.valuations.upsertValuation(s, { assetId: house.id, period: periods[m], balance: 987654 }, "d"); });

  s.people[0].monthlyIncome = 54321;
  s.people[0].monthlyExpenses = 43210;
  return { l: l, state: s, ids: ids, now: now, periods: periods };
}

function load(opts) {
  opts = opts || {};
  var f = seeded();
  var app = helpers.loadApp(f.state, function (w) {
    if (opts.hidden) w.localStorage.setItem(KEY, "1");
    if (opts.before) opts.before(w);
  });
  return { f: f, app: app, win: app.window, doc: app.window.document };
}

// ---- the scanner ------------------------------------------------------------------------------

var AMOUNT = /(?:RM|USD)\s?[−\-]?\s?\d[\d,.]*/g;
// Figures that are part of the app's own wording, not the owner's: taken from index.html as
// a browser reads it, so entities such as non-breaking spaces compare equal.
var PAGE = new (require("jsdom").JSDOM)(fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8")).window.document;
var STATIC = (PAGE.body.textContent + " " + Array.prototype.map.call(PAGE.querySelectorAll("[placeholder]"),
  function (el) { return el.getAttribute("placeholder"); }).join(" ")).match(AMOUNT) || [];
// The seeded figures with no currency in front: units, unit price, and balances.
var BARE = /77,777|1\.2345|65,432|260,00\d|260,0\d\d|123,45\d|234,5\d\d|987,654|456,789|8,412/;

function leaksNow(c) {
  var found = [];
  function check(text, where) {
    var m = String(text).match(AMOUNT) || [];
    m.forEach(function (x) { if (STATIC.indexOf(x) === -1) found.push(x + " in " + where); });
    var b = BARE.exec(String(text));
    if (b) found.push(b[0] + " in " + where);
  }
  function walk(node, where) {
    if (node.nodeType === 3) { check(node.nodeValue, where); return; }
    if (node.nodeType !== 1 || node.tagName === "SCRIPT" || node.tagName === "STYLE") return;
    var here = node.id ? "#" + node.id : where;
    Array.prototype.forEach.call(node.attributes, function (a) {
      // A box's value is what gets saved; the stylesheet blurs it (tested below).
      if (node.tagName === "INPUT" && (a.name === "value" || a.name === "data-was")) return;
      if (a.name === "d" || a.name === "viewBox" || a.name === "points") return; // drawing coordinates
      check(a.value, here + " [" + a.name + "]");
    });
    Array.prototype.forEach.call(node.childNodes, function (n) { walk(n, here); });
  }
  walk(c.doc.body, "body");
  return found;
}

function each(c, selector, fn) { Array.prototype.forEach.call(c.doc.querySelectorAll(selector), fn); }
function ev(c, node, type, init) {
  var Type = type === "keydown" ? c.win.KeyboardEvent : c.win.Event;
  node.dispatchEvent(new Type(type, Object.assign({ bubbles: true, cancelable: true }, init || {})));
}
function set(c, id, value, type) {
  var el = c.doc.getElementById(id);
  if (!el) return;
  el.value = value;
  ev(c, el, type || "change");
}

// Every place an amount can appear, collecting what is on screen after each step.
function walkTheApp(c) {
  var found = [];
  function scan(step) { leaksNow(c).forEach(function (x) { found.push(step + ": " + x); }); }

  scan("all screens as first drawn");

  set(c, "epfContrib", "7654.32", "input");
  set(c, "dec_amount", "6543");
  set(c, "strat_extra", "1234");
  var sim = c.doc.querySelector("[data-simpay]");
  if (sim) { sim.value = "9999"; ev(c, sim, "change"); }
  var sched = c.doc.querySelector("[data-sched]");
  if (sched) sched.click();
  scan("calculators and loan schedule");

  // every chart, read at both ends; every donut slice
  var charts = c.doc.querySelectorAll("svg.chart");
  for (var i = 0; i < charts.length; i++) {
    ev(c, charts[i], "keydown", { key: "Home" });
    scan("chart tooltip (first)");
    ev(c, charts[i], "keydown", { key: "End" });
    scan("chart tooltip (last)");
  }
  each(c, "[data-slice]", function (s) { ev(c, s, "focus"); scan("donut pop-out"); });

  // the side panel for each kind of row
  var openers = Array.prototype.map.call(c.doc.querySelectorAll("[id^=open_]"), function (b) { return b.id; });
  openers.forEach(function (id) {
    if (c.doc.getElementById(id)) { c.doc.getElementById(id).click(); scan("row panel " + id); }
  });

  // every drill-down page
  ["net", "assets", "liabilities", "liquid", "investable", "freeCash", "investments", "retirement", "useAssets"].forEach(function (scope) {
    c.win.history.pushState(null, "", "#/detail/" + scope);
    ev(c, c.win, "popstate");
    scan("drill-down " + scope);
    var svg = c.doc.querySelector("#detailTrend svg.chart");
    if (svg) { ev(c, svg, "keydown", { key: "End" }); scan("drill-down trend " + scope); }
  });

  // the editors, which carry figures and computed notes
  ["data-edit-hold", "data-edit-asset", "data-edit-liab", "data-edit-goal", "data-edit-scenario"].forEach(function (attr) {
    var b = c.doc.querySelector("[" + attr + "]");
    if (b) { b.click(); scan("dialog " + attr); }
    each(c, ".modal-bg.on", function (m) { m.classList.remove("on"); });
  });

  // the guided month-end, one step at a time
  var guard = 0;
  while (c.doc.getElementById("guideSkip") && guard++ < 12) { scan("month-end step"); c.doc.getElementById("guideSkip").click(); }
  scan("month-end skipped");
  if (c.doc.getElementById("guideReview")) c.doc.getElementById("guideReview").click();
  guard = 0;
  while (c.doc.getElementById("guideSame") && guard++ < 12) { c.doc.getElementById("guideSame").click(); scan("month-end recorded"); }

  return found;
}

test("with the switch off the walk finds amounts everywhere (so the scanner works)", function () {
  var c = load();
  var found = walkTheApp(c);
  assert.ok(found.length > 200, "only " + found.length);
  assert.ok(found.some(function (x) { return /drill-down/.test(x); }));
  assert.ok(found.some(function (x) { return /\[aria-label\]/.test(x); }), "labels are scanned too");
});

test("with privacy on, no amount appears anywhere in the page", function () {
  var c = load({ hidden: true });
  var found = walkTheApp(c);
  var unique = found.filter(function (x, i) { return found.indexOf(x) === i; });
  assert.deepEqual(unique.slice(0, 15), [], unique.length + " leaks");
  assert.deepEqual(c.app.consoleErrors, []);
});

test("it shows a mask where the figures were, the same whatever their size", function () {
  var c = load({ hidden: true });
  assert.match(c.doc.getElementById("worthHero").textContent, /RM ••••/);
  assert.equal(c.doc.getElementById("navNet").textContent.replace("*", ""), "RM ••••");
  assert.equal(c.doc.getElementById("navDebts").textContent.replace("*", ""), "RM ••••");
  assert.match(c.doc.querySelector("#worthChart svg.chart").textContent, /RM ••••/, "axis labels too");
});

test("blank is still blank: a figure never recorded is a dash, not a mask", function () {
  var l = helpers.loadLib(helpers.freshWindow());
  var s = l.schema.blank();
  var inst = l.schema.newInstitution("d"); inst.name = "Maybank"; s.institutions.push(inst);
  var a = l.schema.newAccount("d"); a.institutionId = inst.id; a.name = "Savings"; a.class = "cash"; s.accounts.push(a);
  var h = l.schema.newHolding("d"); h.accountId = a.id; h.name = "Savings"; s.holdings.push(h);
  var app = helpers.loadApp(s, function (w) { w.localStorage.setItem(KEY, "1"); });
  var cell = app.window.document.getElementById("cell_" + h.id);
  assert.equal(cell.getAttribute("placeholder"), "—");
  assert.equal(app.window.document.getElementById("navNet").textContent, "");
});

test("what is not an amount stays readable: names, percentages, the carried-forward mark", function () {
  var c = load({ hidden: true });
  var text = c.doc.body.textContent;
  assert.match(text, /Maybank/);
  assert.match(text, /\d\.\d%/);
  assert.ok(c.doc.querySelector("#worthHero .stale-mark"));
});

// ---- the switch ---------------------------------------------------------------------------------

function btn(c) { return c.doc.getElementById("privacyBtn"); }
function hero(c) { return c.doc.getElementById("worthHero").textContent; }

test("the button hides and shows, and says which state it is in", function () {
  var c = load();
  assert.equal(btn(c).getAttribute("aria-pressed"), "false");
  assert.match(hero(c), /RM [\d,]+/);
  btn(c).click();
  assert.equal(btn(c).getAttribute("aria-pressed"), "true");
  assert.equal(btn(c).getAttribute("title"), "Show amounts");
  assert.ok(c.doc.documentElement.classList.contains("privacy"));
  assert.match(hero(c), /RM ••••/);
  assert.match(c.doc.getElementById("snackMsg").textContent, /Amounts hidden/);
  btn(c).click();
  assert.match(hero(c), /RM [\d,]+/);
  assert.equal(btn(c).getAttribute("aria-label"), "Hide amounts", "the label names the switch; the state says which way");
});

test("it is remembered for the next visit, and forgotten when switched off", function () {
  var c = load();
  btn(c).click();
  assert.equal(c.win.localStorage.getItem(KEY), "1");
  btn(c).click();
  assert.equal(c.win.localStorage.getItem(KEY), null);
});

test("it is a preference of the device, not part of the data", function () {
  var c = load();
  var before = c.win.localStorage.getItem("wealthmaster.state");
  btn(c).click();
  btn(c).click();
  assert.equal(c.win.localStorage.getItem("wealthmaster.state"), before, "nothing written, nothing marked unsaved");
});

test("hiding and showing changes no figure that is stored", function () {
  var c = load();
  var cell = c.doc.getElementById("cell_" + c.f.ids.savings);
  var was = cell.value;
  btn(c).click();
  var hidden = c.doc.getElementById("cell_" + c.f.ids.savings);
  assert.equal(hidden.value, was, "the box keeps the real value, or leaving it would save a mask");
  ev(c, hidden, "blur");
  btn(c).click();
  assert.equal(c.doc.getElementById("cell_" + c.f.ids.savings).value, was);
});

test("a figure can still be typed and saved while amounts are hidden", function () {
  var c = load({ hidden: true });
  var cell = c.doc.getElementById("cell_" + c.f.ids.savings);
  cell.value = "270000";
  ev(c, cell, "blur");
  var s = JSON.parse(c.win.localStorage.getItem("wealthmaster.state"));
  var v = s.valuations.filter(function (x) { return x.holdingId === c.f.ids.savings && x.period === c.f.now; })[0];
  assert.equal(v.balance, 270000);
  assert.deepEqual(leaksNow(c), [], "and saving it reveals nothing");
});

test("something typed in the month grid and not yet saved survives the switch", function () {
  var c = load();
  var id = "m_" + c.f.ids.late + "_balance";
  c.doc.getElementById(id).value = "111222";
  btn(c).click();
  assert.equal(c.doc.getElementById(id).value, "111222");
});

test("privacy still works where storage refuses to write", function () {
  var l = helpers.loadLib(helpers.freshWindow()).privacy;
  var broken = { getItem: function () { throw new Error("blocked"); }, setItem: function () { throw new Error("full"); }, removeItem: function () { throw new Error("full"); } };
  assert.equal(l.loadPrivacy(broken), false);
  assert.equal(l.setPrivacy(true, broken), true);
  assert.equal(l.privacyOn(), true);
  l.setPrivacy(false, broken);
});

// ---- an import review ------------------------------------------------------------------------

function stubReader(win) {
  win.FileReader = function () {
    this.readAsText = function (file) {
      this.result = file.__text;
      var self = this;
      setTimeout(function () { if (self.onload) self.onload(); }, 0);
    };
  };
}

test("a CSV review open when you hide is redrawn without its figures", async function () {
  var c = load({ before: stubReader });
  var input = c.doc.getElementById("csvFileIn");
  Object.defineProperty(input, "files", { value: [{ name: "wealth-master-holdings.csv", type: "text/csv", __text: "id,rate\r\n" + c.f.ids.late + ",98765" }], configurable: true });
  input.dispatchEvent(new c.win.Event("change", { bubbles: true }));
  await new Promise(function (r) { setTimeout(r, 0); });
  assert.match(c.doc.getElementById("csvReviewRows").textContent, /98765/, "shown while amounts are shown");
  btn(c).click();
  assert.equal(/98765/.test(c.doc.getElementById("csvReviewRows").textContent), false);
  assert.match(c.doc.getElementById("csvReviewRows").textContent, /••••/);
});

test("a foreign figure with no rate is never labelled as ringgit", function () {
  var c = load();
  var row = c.doc.getElementById("open_" + c.f.ids.usd).closest(".srow").textContent;
  assert.match(row, /USD 65,432/);
  assert.equal(/RM\s?65,432/.test(row), false);
});

// ---- the boxes -----------------------------------------------------------------------------------

test("boxes you type amounts into are blurred until focused", function () {
  var css = fs.readFileSync(path.join(__dirname, "..", "css", "app.css"), "utf8");
  assert.match(css, /html\.privacy input\[inputmode="decimal"\]:not\(:focus\)\{color:transparent;text-shadow:/);
});

test("every box that holds money is one the stylesheet blurs", function () {
  var c = load();
  c.doc.querySelector("[data-edit-hold]").click();
  var money = ["set_income_self", "set_expenses_self", "h_balance", "l_balance", "l_principal", "l_instalment", "s_value", "s_cost",
    "c_balance", "c_interest", "c_instalment", "g_target", "sc_contrib", "strat_extra", "dec_amount", "epfContrib",
    "cell_" + c.f.ids.savings, "m_" + c.f.ids.savings + "_balance", "guideBalance"];
  money.forEach(function (id) {
    var el = c.doc.getElementById(id);
    assert.ok(el, "#" + id);
    assert.equal(el.getAttribute("inputmode"), "decimal", "#" + id + " would be left readable");
  });
});
