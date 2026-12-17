"use strict";
// FR-13a — whose is whose. Engine-level: the schema, the v11 -> v12 migration, and the
// scoping that every per-person figure on screen is computed from.
var test = require("node:test");
var assert = require("node:assert/strict");
var helpers = require("./helpers.js");

// A household of two: Aina holds savings, Ben holds an investment, a joint account and a
// joint mortgage-financed house, and Ben has a car loan.
function household() {
  var l = helpers.loadLib(helpers.freshWindow());
  var s = l.schema.blank();
  var period = l.valuations.currentPeriod();
  s.people[0].name = "Aina";
  var ben = l.schema.newPerson("dev-1", null, "Ben");
  s.people.push(ben);

  var inst = l.schema.newInstitution("dev-1");
  inst.name = "Maybank";
  s.institutions.push(inst);

  function account(name, owner, cls, balance, liquid) {
    var a = l.schema.newAccount("dev-1");
    a.institutionId = inst.id; a.name = name; a.class = cls; a.person = owner;
    a.liquid = liquid !== false;
    s.accounts.push(a);
    var h = l.schema.newHolding("dev-1");
    h.accountId = a.id; h.name = name;
    s.holdings.push(h);
    l.valuations.upsertValuation(s, { holdingId: h.id, period: period, balance: balance }, "dev-1");
    return h;
  }
  account("Aina savings", "self", "cash", 30000);
  account("Ben unit trust", ben.id, "investment", 50000);
  account("Joint current", "joint", "cash", 10000);

  var house = l.schema.newAsset("dev-1");
  house.name = "House"; house.person = "joint";
  s.assets.push(house);
  l.valuations.upsertValuation(s, { assetId: house.id, period: period, balance: 500000 }, "dev-1");

  var car = l.schema.newLiability("dev-1");
  car.name = "Car loan"; car.person = ben.id; car.rateBasis = "flat";
  s.liabilities.push(car);
  l.valuations.upsertValuation(s, { liabilityId: car.id, period: period, balance: 40000 }, "dev-1");

  return { l: l, p: l.people, state: s, period: period, ben: ben };
}

function netAt(l, state, period) {
  var pts = l.networth.series(state, period);
  return pts[pts.length - 1];
}

test("a blank store has one person, the owner, who nobody has edited yet", function () {
  var l = helpers.loadLib(helpers.freshWindow());
  var s = l.schema.blank();
  assert.equal(s.schemaVersion, 12);
  assert.equal(s.people.length, 1);
  assert.equal(s.people[0].id, "self");
  assert.equal(s.people[0].monthlyIncome, null, "not recorded is not zero");
  // Unstamped, so a fresh store never looks newer than a file imported into it.
  assert.equal(s.people[0].updatedAt, null);
  assert.equal(l.importGuard.latestChangeAt(s), null);
});

test("new accounts, assets and liabilities belong to the owner by default", function () {
  var l = helpers.loadLib(helpers.freshWindow());
  assert.equal(l.schema.newAccount("d").person, "self");
  assert.equal(l.schema.newAsset("d").person, "self");
  assert.equal(l.schema.newLiability("d").person, "self");
});

test("v11 -> v12 makes the single owner the first person and moves their monthly figures", function () {
  var l = helpers.loadLib(helpers.freshWindow());
  var v11 = {
    schemaVersion: 11,
    accounts: [{ id: "a1", name: "Savings" }],
    assets: [{ id: "s1", name: "House" }],
    liabilities: [{ id: "l1", name: "Car" }],
    settings: { theme: "dark", monthlyIncome: 9000, monthlyExpenses: 6000, concentrationPct: 30 }
  };
  var s = l.store.migrate(v11);
  assert.equal(s.schemaVersion, 12);
  assert.equal(s.people.length, 1);
  assert.equal(s.people[0].id, "self");
  assert.equal(s.people[0].monthlyIncome, 9000);
  assert.equal(s.people[0].monthlyExpenses, 6000);
  // Moved, not copied: a second copy would drift from the first.
  assert.equal("monthlyIncome" in s.settings, false);
  assert.equal("monthlyExpenses" in s.settings, false);
  assert.equal(s.settings.concentrationPct, 30, "other settings are left alone");
  assert.equal(s.accounts[0].person, "self");
  assert.equal(s.assets[0].person, "self");
  assert.equal(s.liabilities[0].person, "self");
});

test("the migration keeps a person already marked, and never makes a second owner", function () {
  var l = helpers.loadLib(helpers.freshWindow());
  var s = l.store.migrate({
    schemaVersion: 11,
    people: [{ id: "self", name: "Aina", monthlyIncome: 7000, monthlyExpenses: null, updatedAt: "2026-01-01T00:00:00Z" }],
    accounts: [{ id: "a1", person: "joint" }],
    settings: { monthlyIncome: 1, monthlyExpenses: 2 }
  });
  assert.equal(s.people.length, 1);
  assert.equal(s.people[0].name, "Aina");
  assert.equal(s.people[0].monthlyIncome, 7000, "a figure already recorded is not overwritten");
  assert.equal(s.people[0].monthlyExpenses, 2);
  assert.equal(s.accounts[0].person, "joint");
});

test("the two migrated copies of one file agree on who the owner is", function () {
  // ADR 002 merges per record by id: two devices must not mint two different owners.
  var a = helpers.loadLib(helpers.freshWindow()).store.migrate({ schemaVersion: 11 });
  var b = helpers.loadLib(helpers.freshWindow()).store.migrate({ schemaVersion: 11 });
  assert.equal(a.people[0].id, b.people[0].id);
});

test("the household view is the state itself, untouched", function () {
  var h = household();
  assert.equal(h.p.scopeToPerson(h.state, "household"), h.state);
  assert.equal(h.p.scopeToPerson(h.state, null), h.state);
});

test("each person's view and the joint view add up to the household", function () {
  var h = household();
  var all = netAt(h.l, h.state, h.period);
  var aina = netAt(h.l, h.p.scopeToPerson(h.state, "self"), h.period);
  var ben = netAt(h.l, h.p.scopeToPerson(h.state, h.ben.id), h.period);
  var joint = netAt(h.l, h.p.scopeToPerson(h.state, "joint"), h.period);

  assert.equal(all.net, 30000 + 50000 + 10000 + 500000 - 40000);
  assert.equal(aina.net, 30000);
  assert.equal(ben.net, 50000 - 40000);
  assert.equal(joint.net, 510000);
  assert.equal(aina.net + ben.net + joint.net, all.net, "views partition, never overlap");
});

test("a holding goes with its account, and the scope does not change the stored state", function () {
  var h = household();
  var before = JSON.stringify(h.state);
  var ben = h.p.scopeToPerson(h.state, h.ben.id);
  assert.deepEqual(ben.holdings.map(function (x) { return x.name; }), ["Ben unit trust"]);
  assert.deepEqual(ben.liabilities.map(function (x) { return x.name; }), ["Car loan"]);
  assert.equal(ben.assets.length, 0);
  assert.equal(ben.valuations.length, 2);
  assert.equal(JSON.stringify(h.state), before);
});

test("a person's view carries their own monthly figures, and the joint view none", function () {
  var h = household();
  h.state.people[0].monthlyExpenses = 4000;
  h.ben.monthlyExpenses = 6000;
  var aina = h.p.scopeToPerson(h.state, "self");
  assert.equal(h.p.monthlyFigure(aina, "monthlyExpenses").value, 4000);
  assert.equal(h.p.monthlyFigure(h.p.scopeToPerson(h.state, "joint"), "monthlyExpenses").value, null);
});

test("household monthly figures add up everyone's, and say whose are missing", function () {
  var h = household();
  var none = h.p.monthlyFigure(h.state, "monthlyIncome");
  assert.equal(none.value, null, "nobody has recorded one: unknown, not zero");
  assert.deepEqual(none.missing, ["Aina", "Ben"]);

  h.state.people[0].monthlyIncome = 8000;
  var one = h.p.monthlyFigure(h.state, "monthlyIncome");
  assert.equal(one.value, 8000);
  assert.deepEqual(one.missing, ["Ben"]);

  h.ben.monthlyIncome = 6000;
  assert.equal(h.p.monthlyFigure(h.state, "monthlyIncome").value, 14000);
});

test("the runway divides household liquid money by everyone's spending", function () {
  var h = household();
  h.state.people[0].monthlyExpenses = 4000;
  h.ben.monthlyExpenses = 6000;
  var run = h.l.analytics.emergencyRunway(h.state, h.period);
  // Liquid: 30k + 50k + 10k; the house is not liquid.
  assert.equal(run.monthlyExpenses, 10000);
  assert.equal(run.months, 9);
});

test("a removed person's figures stop counting", function () {
  var h = household();
  h.ben.monthlyIncome = 6000;
  h.ben.deleted = true;
  assert.equal(h.p.monthlyFigure(h.state, "monthlyIncome").value, null);
  assert.equal(h.p.isHousehold(h.state), false);
});

test("allocation can be cut by person, and the slices still total the assets", function () {
  var h = household();
  var alloc = h.l.analytics.allocation(h.state, h.period, "person");
  var by = {};
  alloc.slices.forEach(function (s) { by[s.label] = s.value; });
  assert.deepEqual(by, { Joint: 510000, Ben: 50000, Aina: 30000 });
  assert.equal(alloc.total, 590000);
});

test("the views offered include joint only once something is joint", function () {
  var h = household();
  var labels = h.p.viewChoices(h.state).map(function (c) { return c.label; });
  assert.deepEqual(labels, ["Household", "Aina", "Ben", "Joint"]);

  h.state.accounts.forEach(function (a) { a.person = "self"; });
  h.state.assets[0].person = "self";
  labels = h.p.viewChoices(h.state).map(function (c) { return c.label; });
  assert.deepEqual(labels, ["Household", "Aina", "Ben"]);
});

test("what a person owns is counted, so they cannot be removed out from under it", function () {
  var h = household();
  assert.deepEqual(h.p.ownedBy(h.state, h.ben.id), { accounts: 1, assets: 0, liabilities: 1, total: 2 });
  assert.equal(h.p.ownedBy(h.state, "joint").total, 2);
});

test("a record written before people existed reads as the owner's", function () {
  var h = household();
  assert.equal(h.p.ownerOf({ id: "x" }), "self");
  assert.equal(h.p.personName(h.state, "joint"), "Joint");
});
