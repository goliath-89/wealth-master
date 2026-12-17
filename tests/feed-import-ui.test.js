"use strict";
var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var helpers = require("./helpers.js");

// FR-8.5 against the real DOM: pick the Warrant Desk file, review, import, undo.
var FEED = fs.readFileSync(path.join(__dirname, "fixtures", "warrantdesk-feed.json"), "utf8");

function stubReader(win) {
  win.FileReader = function () {
    this.readAsText = function (file) {
      this.result = file.__text;
      var self = this;
      setTimeout(function () { if (self.onload) self.onload(); }, 0);
    };
  };
}

function pick(app, name, text) {
  var win = app.window;
  var input = win.document.getElementById("feedFileIn");
  Object.defineProperty(input, "files", { value: [{ name: name, __text: text }], configurable: true });
  input.dispatchEvent(new win.Event("change", { bubbles: true }));
  return new Promise(function (resolve) { setTimeout(resolve, 0); });
}

function saved(app) { return JSON.parse(app.window.localStorage.getItem("wealthmaster.state")); }

function blankApp() {
  var l = helpers.loadLib(helpers.freshWindow());
  return helpers.loadApp(l.schema.blank(), stubReader);
}

test("the Warrant Desk file is reviewed before anything is written, then imported and undone", async function () {
  var app = blankApp();
  var doc = app.window.document;
  doc.querySelector('.tab[data-v="data"]').click();

  await pick(app, "warrantdesk-wealthmaster-2026-12-17.json", FEED);
  assert.equal(doc.getElementById("feedReviewSec").style.display, "");
  var summary = doc.getElementById("feedReviewSummary").textContent;
  assert.match(summary, /Warrant Desk export from 2026-12-17/);
  assert.match(summary, /3 new months/);
  assert.match(summary, /Creates HSI warrants/);
  assert.equal(doc.querySelectorAll("#feedReviewRows .irow").length, 3);
  assert.match(doc.getElementById("feedReviewRows").textContent, /Nov 2026/);
  assert.equal((saved(app).holdings || []).length, 0, "nothing written before Import");

  doc.getElementById("feedConfirmBtn").click();
  var s = saved(app);
  assert.equal(s.holdings.length, 1);
  assert.equal(s.holdings[0].feedKey, "warrantdesk:hsi-warrants");
  assert.equal(s.valuations.length, 3);
  assert.equal(doc.getElementById("feedReviewSec").style.display, "none");

  var undo = doc.getElementById("undoImportBtn");
  assert.notEqual(undo.style.display, "none");
  undo.click();
  assert.equal(saved(app).holdings.length, 0);
  assert.deepEqual(app.consoleErrors, []);
});

test("an unticked month is not imported, and a non-feed file is refused in words", async function () {
  var app = blankApp();
  var doc = app.window.document;
  doc.querySelector('.tab[data-v="data"]').click();

  await pick(app, "wd.json", FEED);
  var box = doc.querySelector('[data-feedrow="0"]');
  box.checked = false;
  box.dispatchEvent(new app.window.Event("change"));
  doc.getElementById("feedConfirmBtn").click();
  assert.deepEqual(saved(app).valuations.map(function (v) { return v.period; }).sort(), ["2026-11", "2026-12"]);

  await pick(app, "backup.json", "{\"schemaVersion\":11}");
  assert.match(doc.getElementById("feedStatus").textContent, /not a Wealth Master feed/);
  assert.equal(doc.getElementById("feedReviewSec").style.display, "none");
});
