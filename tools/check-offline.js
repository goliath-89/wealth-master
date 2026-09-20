"use strict";
// Proves the offline promise in a real browser, which the unit tests cannot: jsdom has no
// service workers, and the embedded browsers used for quick looks refuse to register one.
//
//   node tools/check-offline.js         (needs Google Chrome; set CHROME=path if it is elsewhere)
//
// It builds a copy of the site exactly as the deploy does (asset URLs and the worker stamped
// with a version, served under /wealth-master/ like GitHub Pages), opens it in headless
// Chrome, and checks that:
//   - the worker installs and stores everything the page names
//   - Chrome itself finds the manifest valid and nothing blocking installation
//   - with the server switched OFF, the app still opens, runs and shows the owner's data
//   - a new release replaces the old release's files, and also opens offline
//
// Not part of `npm test`: it needs a browser. Run it before changing sw.js, the manifest,
// the content policy, or the list of files index.html loads.
var http = require("http");
var fs = require("fs");
var os = require("os");
var path = require("path");
var cp = require("child_process");

var ROOT = path.join(__dirname, "..");
var PORT = 8766, DEBUG_PORT = 9333;
var PAGE = "http://localhost:" + PORT + "/wealth-master/";
var TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png",
  ".webmanifest": "application/manifest+json" };

function findChrome() {
  var candidates = [process.env.CHROME,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return candidates.filter(Boolean).filter(function (p) { return fs.existsSync(p); })[0];
}

var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
var results = [];
function check(name, ok, detail) {
  results.push(ok);
  console.log((ok ? "PASS " : "FAIL ") + name + (detail !== undefined && !ok ? "  " + JSON.stringify(detail) : ""));
}

// ---- the site, as deployed -----------------------------------------------------------------
var site = fs.mkdtempSync(path.join(os.tmpdir(), "wm-site-"));
var appDir = path.join(site, "wealth-master");
fs.mkdirSync(appDir, { recursive: true });
["css", "js", "icons"].forEach(function (d) { fs.cpSync(path.join(ROOT, d), path.join(appDir, d), { recursive: true }); });
["index.html", "manifest.webmanifest", "sw.js"].forEach(function (f) { fs.copyFileSync(path.join(ROOT, f), path.join(appDir, f)); });

function stamp(version) {
  ["index.html", "sw.js"].forEach(function (f) {
    var p = path.join(appDir, f);
    var s = fs.readFileSync(p, "utf8")
      .replace(/\?v=[A-Za-z0-9]+/g, "?v=" + version)
      .replace(/var VERSION = "[A-Za-z0-9]+";/, 'var VERSION = "' + version + '";');
    fs.writeFileSync(p, s);
  });
}

var server = null;
function start() {
  return new Promise(function (resolve) {
    server = http.createServer(function (req, res) {
      var u = decodeURIComponent(req.url.split("?")[0]);
      if (u.slice(-1) === "/") u += "index.html";
      var p = path.join(site, u);
      if (p.indexOf(site) !== 0) { res.writeHead(403); return res.end(); }
      fs.readFile(p, function (err, data) {
        if (err) { res.writeHead(404); return res.end("not found"); }
        res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream", "Cache-Control": "no-cache" });
        res.end(data);
      });
    }).listen(PORT, resolve);
  });
}
function stop() {
  return new Promise(function (resolve) {
    if (!server) return resolve();
    server.closeAllConnections();
    server.close(function () { server = null; resolve(); });
  });
}

// ---- a minimal DevTools client -----------------------------------------------------------------
async function main() {
  var chromePath = findChrome();
  if (!chromePath) { console.log("Chrome not found. Set CHROME=/path/to/chrome."); process.exit(2); }
  var profile = fs.mkdtempSync(path.join(os.tmpdir(), "wm-chrome-"));

  stamp("e2e11111");
  await start();
  var chrome = cp.spawn(chromePath, ["--headless=new", "--remote-debugging-port=" + DEBUG_PORT, "--user-data-dir=" + profile,
    "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });

  var targets;
  for (var i = 0; i < 40 && !(targets && targets.length); i++) {
    try { targets = await (await fetch("http://localhost:" + DEBUG_PORT + "/json/list")).json(); } catch (e) { await sleep(250); }
  }
  var target = (targets || []).filter(function (t) { return t.type === "page"; })[0];
  if (!target) { console.log("Could not attach to Chrome."); chrome.kill(); process.exit(2); }

  var ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(function (r) { ws.onopen = r; });
  var nextId = 0, waiting = new Map();
  ws.onmessage = function (m) {
    var d = JSON.parse(m.data);
    if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); }
  };
  function send(method, params) {
    return new Promise(function (res) { var n = ++nextId; waiting.set(n, res); ws.send(JSON.stringify({ id: n, method: method, params: params })); });
  }
  async function js(expr) {
    var r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception || r.result.exceptionDetails));
    return r.result.result.value;
  }
  async function go(url) {
    await send("Page.navigate", { url: url });
    for (var k = 0; k < 60; k++) {
      await sleep(250);
      try { if (await js("document.readyState") === "complete") return; } catch (e) { /* mid-navigation */ }
    }
  }
  await send("Page.enable"); await send("Runtime.enable");

  try {
    await go(PAGE);
    check("the service worker installs and becomes active", await js(
      "(async()=>{var r=await Promise.race([navigator.serviceWorker.ready,new Promise(r=>setTimeout(()=>r(null),8000))]);return !!(r&&r.active)})()"));
    check("there is one cache, named for the release", JSON.stringify(await js("caches.keys()")) === '["wm-e2e11111"]');
    var stored = await js("(async()=>{var c=await caches.open('wm-e2e11111');return (await c.keys()).map(r=>r.url.replace(location.origin,''))})()");
    check("everything the page names is stored", stored.length > 30 &&
      stored.some(function (u) { return /js\/app\.js\?v=e2e11111/.test(u); }) &&
      stored.some(function (u) { return /icon-192/.test(u); }) && stored.some(function (u) { return /manifest/.test(u); }), stored.length);
    check("the page says it is ready for offline use", /Ready to work with no connection/.test(await js("document.getElementById('offlineNote').textContent")));

    var manifest = (await send("Page.getAppManifest")).result;
    check("Chrome parses the manifest with no errors", !(manifest.errors || []).length, manifest.errors);
    var install = (await send("Page.getInstallabilityErrors")).result;
    check("Chrome finds nothing that stops the app being installed", !(install.installabilityErrors || []).length, install.installabilityErrors);

    await js("(()=>{var sc=WM.schema||WM,st=sc.blank(),i=sc.newInstitution('d');i.name='Maybank';st.institutions.push(i);var a=sc.newAccount('d');a.institutionId=i.id;a.name='Savings';a.class='cash';st.accounts.push(a);var h=sc.newHolding('d');h.accountId=a.id;h.name='Savings';st.holdings.push(h);WM.upsertValuation(st,{holdingId:h.id,period:WM.currentPeriod(),balance:12345},'d');localStorage.setItem('wealthmaster.state',JSON.stringify(st));return 1})()");
    await go(PAGE);
    check("the page is controlled by the worker", await js("!!navigator.serviceWorker.controller"));

    await stop();   // the network is gone
    await go(PAGE);
    check("with the server off, the app still opens", await js("document.title") === "Wealth Master");
    check("it runs and shows the owner's figure", /12,345/.test(await js("document.getElementById('worthKpis').textContent")));
    check("its styles applied", await js("getComputedStyle(document.body).backgroundColor") === "rgb(15, 18, 17)");
    check("a script is answered from the stored copy", await js("(async()=>{try{return (await fetch('js/app.js?v=e2e11111')).status}catch(e){return 'network error'}})()") === 200);
    check("something never stored is a real network failure, not an invented answer",
      await js("(async()=>{try{await fetch('js/never-existed.js');return false}catch(e){return true}})()"));
    await go(PAGE + "index.html");
    check("opened as index.html offline too", await js("document.title") === "Wealth Master");

    stamp("e2e22222");   // a new release
    await start();
    await go(PAGE);
    var names = await js("caches.keys()");
    for (var n = 0; n < 12 && JSON.stringify(names) !== '["wm-e2e22222"]'; n++) { await sleep(800); names = await js("caches.keys()"); }
    check("the new release replaced the old release's files", JSON.stringify(names) === '["wm-e2e22222"]', names);
    await go(PAGE);
    check("the page now runs the new release", /js\/app\.js\?v=e2e22222/.test(await js("document.documentElement.outerHTML")));
    await stop();
    await go(PAGE);
    check("the new release also opens offline, with the data intact",
      await js("document.title") === "Wealth Master" && /12,345/.test(await js("document.getElementById('worthKpis').textContent")));
  } catch (e) {
    check("the check ran to the end: " + String(e).slice(0, 200), false);
  }

  ws.close(); chrome.kill(); await stop();
  await sleep(800);
  [profile, site].forEach(function (d) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* still in use */ } });
  var failed = results.filter(function (r) { return !r; }).length;
  console.log("\n" + (results.length - failed) + " passed, " + failed + " failed");
  process.exit(failed ? 1 : 0);
}
main();
