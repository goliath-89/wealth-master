"use strict";
// FR-13a on screen: the person picker on the net worth screen, the Whose field in the edit
// dialogs, and the per-person monthly figures on the Data tab. Driven through the real
// index.html, like every other UI test.
var test = require("node:test");
var assert = require("node:assert/strict");
var helpers = require("./helpers.js");

function build(opts) {
  opts = opts || {};
  var l = helpers.loadLib(helpers.freshWindow());
  var s = l.schema.blank();
  var period = l.valuations.currentPeriod();
  s.people[0].name = "Aina";
  var ids = {};
  if (opts.two !== false) {
    var ben = l.schema.newPerson("dev-1", null, "Ben");
    s.people.push(ben);
    ids.ben = ben.id;
  }
  var inst = l.schema.newInstitution("dev-1");
  inst.name = "Maybank";
  s.institutions.push(inst);

  function account(name, owner, balance) {
    var a = l.schema.newAccount("dev-1");
    a.institutionId = inst.id; a.name = name; a.person = owner;
    s.accounts.push(a);
    var h = l.schema.newHolding("dev-1");
    h.accountId = a.id; h.name = name;
    s.holdings.push(h);
    l.valuations.upsertValuation(s, { holdingId: h.id, period: period, balance: balance }, "dev-1");
    return a;
  }
  ids.aina = account("Aina savings", "self", 30000).id;
  if (opts.two !== false) {
    ids.benAcct = account("Ben savings", ids.ben, 20000).id;
    if (opts.joint !== false) ids.joint = account("Joint current", "joint", 10000).id;
  }
  return { l: l, state: s, ids: ids };
}

function load(opts) {
  var f = build(opts);
  var app = helpers.loadApp(f.state);
  return { f: f, app: app, doc: app.window.document };
}

function saved(c) { return JSON.parse(c.app.window.localStorage.getItem("wealthmaster.state")); }
function netWorth(doc) { return doc.querySelector("#worthKpis .kpi.primary .v").textContent; }
function pick(doc, label) {
  var b = Array.prototype.filter.call(doc.querySelectorAll("[data-person-view]"), function (x) {
    return x.textContent === label;
  })[0];
  assert.ok(b, "no view button for " + label);
  b.click();
}

test("with one person nothing about households is shown", function () {
  var c = load({ two: false });
  assert.equal(c.doc.getElementById("personViewWrap").hidden, true);
  var dims = Array.prototype.map.call(c.doc.getElementById("allocDim").options, function (o) { return o.value; });
  assert.equal(dims.indexOf("person"), -1, "a by-person donut of one person says nothing");
  c.doc.querySelector('[data-edit-acct="' + c.f.ids.aina + '"]').click();
  assert.equal(c.doc.getElementById("a_personWrap").hidden, true);
  assert.deepEqual(c.app.consoleErrors, []);
});

test("with two people the net worth screen can show each person, joint, or the household", function () {
  var c = load();
  var doc = c.doc;
  assert.equal(doc.getElementById("personViewWrap").hidden, false);
  var labels = Array.prototype.map.call(doc.querySelectorAll("[data-person-view]"), function (b) { return b.textContent; });
  assert.deepEqual(labels, ["Household", "Aina", "Ben", "Joint"]);
  assert.equal(doc.querySelector('[data-person-view="household"]').getAttribute("aria-pressed"), "true");
  assert.match(netWorth(doc), /60,000/);

  pick(doc, "Ben");
  assert.match(netWorth(doc), /20,000/);
  assert.equal(doc.querySelector('[data-person-view="' + c.f.ids.ben + '"]').getAttribute("aria-pressed"), "true");
  assert.match(doc.getElementById("personViewNote").textContent, /Ben's alone/);
  assert.doesNotMatch(doc.getElementById("worthLines").textContent, /Aina savings|Joint current/);

  pick(doc, "Joint");
  assert.match(netWorth(doc), /10,000/);

  pick(doc, "Household");
  assert.match(netWorth(doc), /60,000/);
  assert.deepEqual(c.app.consoleErrors, []);
});

test("the allocation can be cut by person once there are two", function () {
  var c = load();
  var sel = c.doc.getElementById("allocDim");
  sel.value = "person";
  sel.dispatchEvent(new c.app.window.Event("change"));
  var legend = c.doc.getElementById("allocLegend").textContent;
  assert.match(legend, /Aina/);
  assert.match(legend, /Ben/);
  assert.match(legend, /Joint/);
});

test("the drill-down opened from a person's view shows that person's lines", function () {
  var c = load();
  pick(c.doc, "Aina");
  c.doc.querySelector('#worthKpis [data-detail="assets"]').click();
  assert.match(c.doc.getElementById("detailHead").textContent, /Aina · /);
  assert.match(c.doc.getElementById("detailHead").textContent, /30,000/);
});

test("an account can be marked joint from its edit dialog", function () {
  var c = load({ joint: false });
  var doc = c.doc;
  doc.querySelector('[data-edit-acct="' + c.f.ids.aina + '"]').click();
  assert.equal(doc.getElementById("a_personWrap").hidden, false);
  var opts = Array.prototype.map.call(doc.getElementById("a_person").options, function (o) { return o.textContent; });
  assert.deepEqual(opts, ["Aina", "Ben", "Joint"]);
  assert.equal(doc.getElementById("a_person").value, "self");

  doc.getElementById("a_person").value = "joint";
  doc.getElementById("acctSave").click();
  var acct = saved(c).accounts.filter(function (a) { return a.id === c.f.ids.aina; })[0];
  assert.equal(acct.person, "joint");
  // Something is joint now, so the joint view appears.
  assert.ok(doc.querySelector('[data-person-view="joint"]'));
});

test("assets and liabilities carry a Whose field too", function () {
  var c = load();
  var doc = c.doc;
  doc.getElementById("addAssetBtn").click();
  assert.equal(doc.getElementById("s_personWrap").hidden, false);
  doc.getElementById("s_name").value = "Car";
  doc.getElementById("s_person").value = c.f.ids.ben;
  doc.getElementById("assetSave").click();
  assert.equal(saved(c).assets[0].person, c.f.ids.ben);

  doc.getElementById("addLiabBtn").click();
  assert.equal(doc.getElementById("l_personWrap").hidden, false);
  doc.getElementById("l_name").value = "Car loan";
  doc.getElementById("l_person").value = "joint";
  doc.getElementById("liabSave").click();
  assert.equal(saved(c).liabilities[0].person, "joint");
});

test("a second person is added, named and given their own figures on the Data tab", function () {
  var c = load({ two: false });
  var doc = c.doc;
  doc.querySelector('.tab[data-v="data"]').click();
  doc.getElementById("addPersonBtn").click();

  var people = saved(c).people;
  assert.equal(people.length, 2);
  var id = people[1].id;
  doc.getElementById("pp_name_" + id).value = "Ben";
  doc.getElementById("set_income_" + id).value = "6000";
  doc.getElementById("set_expenses_self").value = "4000";
  doc.getElementById("set_expenses_" + id).value = "RM 6,000";
  doc.getElementById("saveSettingsBtn").click();

  people = saved(c).people;
  assert.equal(people[1].name, "Ben");
  assert.equal(people[1].monthlyIncome, 6000);
  assert.equal(people[1].monthlyExpenses, 6000);
  assert.equal(people[0].monthlyExpenses, 4000);
  // Household runway: 30,000 liquid over 10,000 a month of everyone's spending.
  assert.match(doc.getElementById("resilience").textContent, /3 months/);
  assert.equal(doc.getElementById("personViewWrap").hidden, false);
});

test("a person cannot be saved without a name, and nothing else on the form is saved", function () {
  var c = load();
  var doc = c.doc;
  doc.querySelector('.tab[data-v="data"]').click();
  doc.getElementById("pp_name_" + c.f.ids.ben).value = "  ";
  doc.getElementById("set_income_self").value = "9000";
  doc.getElementById("saveSettingsBtn").click();
  assert.match(doc.getElementById("snackMsg").textContent, /needs a name/);
  var s = saved(c);
  assert.equal(s.people[0].monthlyIncome, null);
});

test("a household figure resting on one person's numbers says whose is missing", function () {
  var f = build({ joint: false });
  f.state.people[0].monthlyExpenses = 5000;
  var doc = helpers.loadApp(f.state).window.document;
  var text = doc.getElementById("resilience").textContent;
  assert.match(text, /10 months/);
  assert.match(text, /nothing from Ben/);
});

test("the joint view does not ask for a joint take-home", function () {
  var c = load();
  pick(c.doc, "Joint");
  var text = c.doc.getElementById("resilience").textContent;
  assert.match(text, /recorded per person, not jointly/);
  assert.doesNotMatch(text, /Add your/);
});

test("someone who still owns records cannot be removed; once they own nothing, they can", function () {
  var c = load({ joint: false });
  var doc = c.doc;
  doc.querySelector('.tab[data-v="data"]').click();
  assert.equal(doc.querySelector('[data-remove-person="self"]'), null, "the first person is never removable");

  doc.querySelector('[data-remove-person="' + c.f.ids.ben + '"]').click();
  assert.match(doc.getElementById("snackMsg").textContent, /Ben still owns 1 record/);
  assert.equal(saved(c).people.filter(function (p) { return !p.deleted; }).length, 2);

  doc.querySelector('[data-edit-acct="' + c.f.ids.benAcct + '"]').click();
  doc.getElementById("a_person").value = "self";
  doc.getElementById("acctSave").click();
  doc.querySelector('[data-remove-person="' + c.f.ids.ben + '"]').click();
  var live = saved(c).people.filter(function (p) { return !p.deleted; });
  assert.equal(live.length, 1);
  assert.equal(doc.getElementById("personViewWrap").hidden, true, "back to one person, no picker");
});

test("the person picker meets the 44px tap target", function () {
  var c = load();
  var css = Array.prototype.map.call(c.doc.querySelectorAll("style"), function (s) { return s.textContent; }).join("");
  assert.match(css, /#personView \.zbtn\{min-height:44px/);
});
