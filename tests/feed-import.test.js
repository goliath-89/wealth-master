"use strict";
var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var helpers = require("./helpers.js");

// FR-8.5: Warrant Desk's "⬇ Wealth Master" file. The fixture is that button's real output
// (warrantdesk engine/wmfeed.js), so this is the contract between the two apps.
var FEED = fs.readFileSync(path.join(__dirname, "fixtures", "warrantdesk-feed.json"), "utf8");

function lib() { return helpers.loadLib(helpers.freshWindow()); }

test("a first import proposes a new holding and three new months, and writes nothing", function () {
  var l = lib();
  var s = l.schema.blank();
  var a = l.feedImport.analyseFeed(s, FEED, "wd.json");
  assert.equal(a.ok, true);
  assert.equal(a.target.holding, null);
  assert.equal(a.target.create.account.name, "Warrant Desk trading");
  assert.deepEqual(a.rows.map(function (r) { return r.period; }), ["2026-10", "2026-11", "2026-12"]);
  assert.deepEqual(a.counts, { new: 3, update: 0, unchanged: 0, problems: 0 });
  assert.equal(s.holdings.length, 0);
  assert.equal(s.valuations.length, 0);
});

test("applying creates one institution, account and keyed holding with the monthly figures", function () {
  var l = lib();
  var s = l.schema.blank();
  var made = l.feedImport.applyFeed(s, l.feedImport.analyseFeed(s, FEED), "dev-1");
  assert.equal(made.created, true);
  assert.equal(made.new, 3);
  assert.equal(s.institutions.length, 1);
  assert.equal(s.accounts.length, 1);
  assert.equal(s.accounts[0].institutionId, s.institutions[0].id);
  assert.equal(s.holdings[0].feedKey, "warrantdesk:hsi-warrants");
  assert.deepEqual(l.entities.validate("accounts", s.accounts[0], s), []);
  assert.deepEqual(l.entities.validate("holdings", s.holdings[0], s), []);
  var nov = l.valuations.valuationFor(s, s.holdings[0].id, "2026-11");
  assert.equal(nov.balance, 5160);
  assert.equal(nov.income, 160);
  assert.equal(nov.contribution, 0);
  var oct = l.valuations.valuationFor(s, s.holdings[0].id, "2026-10");
  assert.equal(oct.contribution, 5000);
});

test("re-importing the same file changes nothing; a newer one updates the renamed holding in place", function () {
  var l = lib();
  var s = l.schema.blank();
  l.feedImport.applyFeed(s, l.feedImport.analyseFeed(s, FEED), "dev-1");
  s.holdings[0].name = "My HSI pot";                       // the owner renames it

  var again = l.feedImport.analyseFeed(s, FEED);
  assert.deepEqual(again.counts, { new: 0, update: 0, unchanged: 3, problems: 0 });
  assert.equal(again.target.holding.name, "My HSI pot");

  var j = JSON.parse(FEED);
  j.months[2].balance = 5600;
  j.months.push({ period: "2027-01", balance: 5700, contribution: 0, withdrawal: 0, income: 100 });
  var next = l.feedImport.analyseFeed(s, JSON.stringify(j));
  assert.deepEqual(next.counts, { new: 1, update: 1, unchanged: 2, problems: 0 });
  var dec = next.rows[2];
  assert.deepEqual(dec.changes, [{ field: "balance", from: 5440, to: 5600 }]);

  var made = l.feedImport.applyFeed(s, next, "dev-1");
  assert.equal(made.created, false);
  assert.equal(s.holdings.length, 1);
  assert.equal(s.valuations.length, 4);
  assert.equal(l.valuations.valuationFor(s, s.holdings[0].id, "2026-12").balance, 5600);
});

test("bad months are reported one by one and the rest still import", function () {
  var l = lib();
  var s = l.schema.blank();
  var j = JSON.parse(FEED);
  j.months.push({ period: "2026-13", balance: 1 });
  j.months.push({ period: "2026-11", balance: 1 });
  j.months.push({ period: "2027-02", balance: "lots" });
  j.months.push({ period: "2027-03" });
  var a = l.feedImport.analyseFeed(s, JSON.stringify(j));
  assert.equal(a.counts.problems, 4);
  assert.equal(a.counts.new, 3);
  assert.match(a.rows[3].problems[0], /not a month/);
  assert.match(a.rows[4].problems[0], /appears twice/);
  assert.match(a.rows[5].problems[0], /not a number/);
  assert.match(a.rows[6].problems[0], /balance is missing/);
  l.feedImport.applyFeed(s, a, "dev-1");
  assert.equal(s.valuations.length, 3);
});

test("files that are not a feed, or from a newer version, are refused with a reason", function () {
  var l = lib();
  var s = l.schema.blank();
  assert.match(l.feedImport.analyseFeed(s, "nope").fatal, /not JSON/);
  assert.match(l.feedImport.analyseFeed(s, "{\"schemaVersion\":11}").fatal, /not a Wealth Master feed/);
  var j = JSON.parse(FEED); j.version = 2;
  assert.match(l.feedImport.analyseFeed(s, JSON.stringify(j)).fatal, /version 2/);
  j = JSON.parse(FEED); delete j.holding.key;
  assert.match(l.feedImport.analyseFeed(s, JSON.stringify(j)).fatal, /holding\.key/);
  j = JSON.parse(FEED); j.months = [];
  assert.match(l.feedImport.analyseFeed(s, JSON.stringify(j)).fatal, /no months/);
  assert.equal(l.feedImport.isFeedText(FEED), true);
  assert.equal(l.feedImport.isFeedText("{}"), false);
});
