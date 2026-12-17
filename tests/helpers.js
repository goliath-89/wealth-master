"use strict";
var fs = require("fs");
var path = require("path");
var vm = require("vm");
var jsdom = require("jsdom");
var JSDOM = jsdom.JSDOM;

// jsdom implements no layout, so scrollTo and friends report themselves as
// "not implemented" on its virtual console. That is a gap in the test environment, not a
// fault in the app, so it is filtered here rather than worked around in app code. Real
// page errors still surface: only jsdom's own not-implemented notices are dropped.
function quietConsole() {
  var vc = new jsdom.VirtualConsole();
  vc.sendTo(console, { omitJSDOMErrors: true });
  vc.on("jsdomError", function (err) {
    if (err && /Not implemented/.test(err.message)) return;
    console.error(err);
  });
  return vc;
}

var ROOT = path.join(__dirname, "..");

// Fresh jsdom window per call — jsdom's localStorage is per-window, so tests don't leak state.
function freshWindow(seedState) {
  var dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
  if (seedState !== undefined) {
    dom.window.localStorage.setItem("wealthmaster.state", JSON.stringify(seedState));
  }
  return dom.window;
}

// Loads schema.js + store.js + migrate-funddesk.js as plain Node modules against
// a caller-supplied `localStorage` (so schema.js's getDeviceId / store.js's load/save
// resolve to that window's storage rather than Node's real globals). schema.js and
// store.js reference `localStorage` as a free variable resolved at CALL time, not at
// require time, so global.localStorage must stay set to `window.localStorage` for as
// long as the caller keeps using the returned lib — it is deliberately not restored.
function loadLib(window) {
  global.localStorage = window.localStorage;
  delete require.cache[require.resolve("../js/schema.js")];
  delete require.cache[require.resolve("../js/store.js")];
  delete require.cache[require.resolve("../js/migrate-funddesk.js")];
  delete require.cache[require.resolve("../js/import-guard.js")];
  delete require.cache[require.resolve("../js/csv.js")];
  delete require.cache[require.resolve("../js/csv-import.js")];
  delete require.cache[require.resolve("../js/feed-import.js")];
  delete require.cache[require.resolve("../js/entities.js")];
  delete require.cache[require.resolve("../js/valuations.js")];
  delete require.cache[require.resolve("../js/networth.js")];
  delete require.cache[require.resolve("../js/loans.js")];
  delete require.cache[require.resolve("../js/analytics.js")];
  delete require.cache[require.resolve("../js/forecast.js")];
  delete require.cache[require.resolve("../js/decisions.js")];
  delete require.cache[require.resolve("../js/goals.js")];
  delete require.cache[require.resolve("../js/strategy.js")];
  delete require.cache[require.resolve("../js/relief.js")];
  delete require.cache[require.resolve("../js/units.js")];
  delete require.cache[require.resolve("../js/epf.js")];
  delete require.cache[require.resolve("../js/series.js")];
  delete require.cache[require.resolve("../js/xlsx.js")];
  delete require.cache[require.resolve("../js/sheet-import.js")];
  delete require.cache[require.resolve("../js/fx.js")];
  delete require.cache[require.resolve("../js/categories.js")];
  delete require.cache[require.resolve("../js/recap.js")];
  delete require.cache[require.resolve("../js/chart-hover.js")];
  delete require.cache[require.resolve("../js/drill.js")];
  delete require.cache[require.resolve("../js/monthend.js")];
  delete require.cache[require.resolve("../js/pwa.js")];
  delete require.cache[require.resolve("../js/privacy.js")];
  delete require.cache[require.resolve("../js/ui-shell.js")];
  var schema = require("../js/schema.js");
  var store = require("../js/store.js");
  var migrateFundDesk = require("../js/migrate-funddesk.js");
  var importGuard = require("../js/import-guard.js");
  var csv = require("../js/csv.js");
  var csvImport = require("../js/csv-import.js");
  var feedImport = require("../js/feed-import.js");
  var entities = require("../js/entities.js");
  var valuations = require("../js/valuations.js");
  var networth = require("../js/networth.js");
  var loans = require("../js/loans.js");
  var analytics = require("../js/analytics.js");
  var forecast = require("../js/forecast.js");
  var decisions = require("../js/decisions.js");
  var goals = require("../js/goals.js");
  var strategy = require("../js/strategy.js");
  var relief = require("../js/relief.js");
  var units = require("../js/units.js");
  var epf = require("../js/epf.js");
  var series = require("../js/series.js");
  var xlsx = require("../js/xlsx.js");
  var sheetImport = require("../js/sheet-import.js");
  var fx = require("../js/fx.js");
  var categories = require("../js/categories.js");
  var recap = require("../js/recap.js");
  var chartHover = require("../js/chart-hover.js");
  var drill = require("../js/drill.js");
  var monthend = require("../js/monthend.js");
  var pwa = require("../js/pwa.js");
  var privacy = require("../js/privacy.js");
  var uiShell = require("../js/ui-shell.js");
  return {
    schema: schema, store: store, migrateFundDesk: migrateFundDesk,
    importGuard: importGuard, csv: csv, csvImport: csvImport, feedImport: feedImport, entities: entities, valuations: valuations, networth: networth, loans: loans, analytics: analytics, forecast: forecast, decisions: decisions, goals: goals, strategy: strategy, relief: relief, units: units, epf: epf, series: series, xlsx: xlsx, sheetImport: sheetImport, fx: fx, categories: categories, recap: recap, chartHover: chartHover, drill: drill, monthend: monthend, pwa: pwa, privacy: privacy, uiShell: uiShell
  };
}

// Loads the real index.html into jsdom and evals the app's own <script src> files
// in the window's context, exactly as a browser would — for asserting on rendered
// DOM output rather than re-implementing the app's logic in the test.
// `beforeApp` runs after the library modules are loaded and immediately before app.js,
// which is the only moment a test can stub a browser API the app reads at startup — the
// File System Access API, for one, which jsdom does not implement at all.
function loadApp(seedState, beforeApp) {
  var html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  // Strip <script src="..."> tags — jsdom won't fetch local files without a
  // ResourceLoader, so scripts are eval'd manually below in document order instead.
  var htmlNoScripts = html.replace(/<script src="[^"]+"><\/script>\s*/g, "");
  // Same reason for stylesheets: inline each linked file as a <style> block, so tests that
  // assert on declared CSS (NFR-6 touch targets) read what the browser actually applies.
  htmlNoScripts = htmlNoScripts.replace(/<link rel="stylesheet" href="([^"]+)">/g, function (_, href) {
    // The ?v= marker is for browsers, not for the file system (docs/parallel-work.md).
    var file = href.split("?")[0];
    return "<style data-src=\"" + href + "\">" + fs.readFileSync(path.join(ROOT, file), "utf8") + "</style>";
  });
  var dom = new JSDOM(htmlNoScripts, {
    url: "http://localhost/",
    runScripts: "dangerously",
    virtualConsole: quietConsole()
  });
  var window = dom.window;

  if (seedState !== undefined) {
    window.localStorage.setItem("wealthmaster.state", JSON.stringify(seedState));
  }

  var consoleErrors = [];
  window.console.error = function () {
    consoleErrors.push(Array.prototype.slice.call(arguments).join(" "));
  };

  ["js/schema.js", "js/store.js", "js/migrate-funddesk.js", "js/import-guard.js",
   "js/csv.js", "js/csv-import.js", "js/feed-import.js", "js/filestore.js", "js/entities.js", "js/valuations.js", "js/networth.js", "js/loans.js", "js/analytics.js", "js/forecast.js", "js/decisions.js", "js/goals.js", "js/strategy.js", "js/relief.js", "js/units.js", "js/epf.js", "js/series.js", "js/xlsx.js", "js/sheet-import.js", "js/fx.js", "js/categories.js", "js/recap.js", "js/chart-hover.js", "js/drill.js", "js/monthend.js", "js/pwa.js", "js/privacy.js", "js/ui-shell.js", "js/app.js"].forEach(function (rel) {
    if (rel === "js/app.js" && typeof beforeApp === "function") beforeApp(window);
    var code = fs.readFileSync(path.join(ROOT, rel), "utf8");
    window.eval(code);
  });

  return { dom: dom, window: window, consoleErrors: consoleErrors };
}

module.exports = { freshWindow: freshWindow, loadLib: loadLib, loadApp: loadApp };
