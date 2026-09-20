"use strict";
// P9: the app can be installed and opens with no connection. These check the files a
// browser reads (manifest, icons, policy) and run the service worker itself against a fake
// cache and network, so what it does offline is tested rather than assumed.
var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var vm = require("vm");

var ROOT = path.join(__dirname, "..");
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), "utf8"); }
var html = read("index.html");
var manifest = JSON.parse(read("manifest.webmanifest"));

// ---- the manifest and its icons -----------------------------------------------------------

test("the manifest describes an installable, standalone app", function () {
  assert.equal(manifest.name, "Wealth Master");
  assert.ok(manifest.short_name && manifest.short_name.length <= 12, "short enough for a home screen label");
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.description);
});

test("its addresses are relative, so it works under /wealth-master/ as well as at a root", function () {
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  manifest.icons.forEach(function (i) {
    assert.equal(i.src.charAt(0) === "/", false, i.src + " must not start with a slash");
  });
});

function pngSize(rel) {
  var b = fs.readFileSync(path.join(ROOT, rel));
  assert.equal(b.slice(1, 4).toString("ascii"), "PNG", rel + " is a PNG");
  return b.readUInt32BE(16) + "x" + b.readUInt32BE(20);
}

test("every icon it names exists and is the size it claims", function () {
  manifest.icons.forEach(function (i) {
    assert.equal(pngSize(i.src), i.sizes, i.src);
    assert.equal(i.type, "image/png");
  });
});

test("there is an ordinary and a maskable icon at 192 and 512, as installers require", function () {
  function has(size, purpose) {
    return manifest.icons.some(function (i) { return i.sizes === size && i.purpose === purpose; });
  }
  assert.ok(has("192x192", "any"));
  assert.ok(has("512x512", "any"));
  assert.ok(has("512x512", "maskable"));
});

test("the colours are the app's own background, not a guess", function () {
  var css = read("css/app.css");
  var bg = /--bg:\s*(#[0-9a-f]{6})/i.exec(css)[1].toLowerCase();
  assert.equal(manifest.background_color.toLowerCase(), bg);
  assert.equal(manifest.theme_color.toLowerCase(), bg);
  assert.match(html, new RegExp('<meta name="theme-color" content="' + bg + '"', "i"));
});

// ---- the page points at them ------------------------------------------------------------

test("index.html links the manifest and the iPhone icon and says it is an app", function () {
  assert.match(html, /<link rel="manifest" href="manifest\.webmanifest">/);
  var touch = /<link rel="apple-touch-icon" href="([^"]+)">/.exec(html);
  assert.ok(touch, "an apple-touch-icon");
  assert.equal(pngSize(touch[1]), "180x180");
  assert.match(html, /<meta name="apple-mobile-web-app-capable" content="yes">/);
  assert.match(html, /<meta name="apple-mobile-web-app-title" content="Wealth Master">/);
});

test("the content policy lets the manifest and worker load, and nothing else changes", function () {
  var csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  // default-src is 'none', so without these two the browser silently ignores the manifest
  // and refuses to start the worker.
  assert.match(csp, /manifest-src 'self'/);
  assert.match(csp, /worker-src 'self'/);
  assert.match(csp, /default-src 'none'/);
  var script = /script-src ([^;]+);/.exec(csp)[1];
  assert.equal(/unsafe-inline|unsafe-eval/.test(script), false, "scripts are still external files only");
  assert.equal(/worker-src[^;]*(https?:|\*)/.test(csp), false, "workers only from this origin");
});

// ---- the service worker file ------------------------------------------------------------

var swSource = read("sw.js");

test("the worker carries one version marker, which the deploy replaces", function () {
  assert.equal((swSource.match(/var VERSION = "dev";/g) || []).length, 1);
  var wf = read(".github/workflows/pages.yml");
  assert.match(wf, /sed -i "s\/var VERSION = \\"dev\\";\//, "the deploy stamps the worker with the commit");
  assert.match(wf, /the service worker was left unstamped/, "and fails if the marker survives");
});

test("the worker never reads or writes the owner's data", function () {
  assert.equal(/localStorage|sessionStorage|indexedDB/.test(swSource), false);
});

// ---- the service worker, run --------------------------------------------------------------

var ORIGIN = "https://app.test";
var BASE = ORIGIN + "/wealth-master/";

function stampedCode(version) { return swSource.replace('var VERSION = "dev";', 'var VERSION = "' + version + '";'); }

// A fake network (a map of url -> body) and a fake CacheStorage, enough for the worker.
function harness(version) {
  var listeners = {}, timers = [];
  var net = { online: true, files: {}, hits: [] };
  var stores = new Map();
  var state = { skipped: false, claimed: false };

  function keyOf(r) { return typeof r === "string" ? r : r.url; }
  function stripSearch(u) { var x = new URL(u); x.search = ""; return x.href; }
  function find(m, r, o) {
    var k = keyOf(r);
    if (m.has(k)) return m.get(k).clone();
    if (o && o.ignoreSearch) {
      var want = stripSearch(k);
      for (var e of m) if (stripSearch(e[0]) === want) return e[1].clone();
    }
    return undefined;
  }
  var caches = {
    open: async function (n) {
      if (!stores.has(n)) stores.set(n, new Map());
      var m = stores.get(n);
      return {
        put: async function (r, res) { m.set(keyOf(r), res.clone()); },
        match: async function (r, o) { return find(m, r, o); }
      };
    },
    keys: async function () { return Array.from(stores.keys()); },
    delete: async function (n) { return stores.delete(n); },
    match: async function (r, o) {
      for (var m of stores.values()) { var h = find(m, r, o); if (h) return h; }
      return undefined;
    }
  };

  async function fetchFake(req) {
    var url = keyOf(req);
    net.hits.push(url);
    if (net.pending) return new Promise(function () {});   // a connection that never answers
    if (!net.online) throw new TypeError("offline");
    var f = net.files[url];
    if (!f) return new Response("not found", { status: 404 });
    return new Response(f, { status: 200 });
  }

  var sandbox = {
    self: {
      registration: { scope: BASE },
      location: { origin: ORIGIN, href: BASE + "sw.js" },
      addEventListener: function (t, fn) { listeners[t] = fn; },
      skipWaiting: function () { state.skipped = true; },
      clients: { claim: async function () { state.claimed = true; } }
    },
    caches: caches, fetch: fetchFake, Request: Request, Response: Response, URL: URL,
    Promise: Promise, Error: Error, TypeError: TypeError,
    setTimeout: function (fn) { timers.push(fn); return timers.length; },
    clearTimeout: function () {}
  };
  vm.runInNewContext(stampedCode(version), sandbox);

  async function lifecycle(type) {
    var waits = [];
    listeners[type]({ waitUntil: function (p) { waits.push(p); } });
    await Promise.all(waits);
  }
  function fetchEvent(request) {
    var out = { handled: false, response: null };
    listeners.fetch({
      request: request,
      respondWith: function (p) { out.handled = true; out.response = Promise.resolve(p); }
    });
    return out;
  }
  return { net: net, stores: stores, state: state, timers: timers, lifecycle: lifecycle, fetchEvent: fetchEvent };
}

// The real site: index.html and every file it names, served from disk.
function assetUrls() {
  var out = [], re = /<(?:script|link)\b[^>]*?\b(?:src|href)="([^"#]+)"/g, m;
  while ((m = re.exec(html))) if (!/^[a-z][a-z0-9+.-]*:|^\/\//i.test(m[1])) out.push(m[1]);
  return out;
}
function serveSite(net) {
  net.files[BASE + "index.html"] = html;
  net.files[BASE] = html;
  assetUrls().forEach(function (rel) {
    net.files[BASE + rel] = fs.readFileSync(path.join(ROOT, rel.split("?")[0]));
  });
}

test("every file index.html asks for exists on disk (or the install would fail for everyone)", function () {
  var missing = assetUrls().filter(function (rel) { return !fs.existsSync(path.join(ROOT, rel.split("?")[0])); });
  assert.deepEqual(missing, []);
  assert.ok(assetUrls().length > 25, "the scripts, stylesheet, manifest and icons");
});

test("installing stores the page and every file it names, under their versioned addresses", async function () {
  var h = harness("abc12345");
  serveSite(h.net);
  await h.lifecycle("install");
  var cached = Array.from(h.stores.get("wm-abc12345").keys());
  assetUrls().forEach(function (rel) {
    assert.ok(cached.indexOf(BASE + rel) >= 0, rel + " is stored");
  });
  assert.ok(cached.indexOf(BASE + "index.html") >= 0);
  assert.ok(cached.indexOf(BASE) >= 0, "and the bare address people open");
  assert.equal(h.state.skipped, true, "the new version takes over at once");
});

test("the versioned address is what is stored, so a new release can never be served an old file", async function () {
  var h = harness("abc12345");
  serveSite(h.net);
  await h.lifecycle("install");
  var app = Array.from(h.stores.get("wm-abc12345").keys()).filter(function (u) { return /js\/app\.js/.test(u); })[0];
  assert.match(app, /js\/app\.js\?v=dev$/, "index.html in the repo says ?v=dev; the deploy stamps it before the worker reads it");
});

test("installing goes to the network for fresh copies, not the browser's own cache", async function () {
  assert.match(swSource, /new Request\(u, \{ cache: "reload" \}\)/, "each file is fetched past the HTTP cache");
  assert.match(swSource, /new Request\(BASE \+ "index\.html", \{ cache: "reload" \}\)/);
  var h = harness("abc12345");
  serveSite(h.net);
  await h.lifecycle("install");
  assert.ok(h.net.hits.length >= assetUrls().length, "every file was requested from the network");
});

test("if any file is missing the install fails and nothing takes over", async function () {
  var h = harness("abc12345");
  serveSite(h.net);
  delete h.net.files[BASE + assetUrls().filter(function (u) { return /app\.js/.test(u); })[0]];
  await assert.rejects(h.lifecycle("install"), /answered 404/);
  assert.equal(h.state.skipped, false, "the previous release keeps running rather than a broken one");
});

test("if the page itself cannot be fetched the install fails", async function () {
  var h = harness("abc12345");
  serveSite(h.net);
  h.net.online = false;
  await assert.rejects(h.lifecycle("install"));
  assert.equal(h.state.skipped, false);
});

test("activating removes older releases' caches, keeps this one, and leaves other caches alone", async function () {
  var h = harness("new00001");
  h.stores.set("wm-old00000", new Map());
  h.stores.set("wm-new00001", new Map());
  h.stores.set("somebody-elses", new Map());
  await h.lifecycle("activate");
  assert.deepEqual(Array.from(h.stores.keys()).sort(), ["somebody-elses", "wm-new00001"]);
  assert.equal(h.state.claimed, true, "open pages are taken over");
});

async function installed() {
  var h = harness("abc12345");
  serveSite(h.net);
  await h.lifecycle("install");
  await h.lifecycle("activate");
  h.net.hits.length = 0;
  return h;
}
function nav(url) { return { url: url, method: "GET", mode: "navigate" }; }
function asset(url) { return { url: url, method: "GET", mode: "no-cors" }; }

test("opening the app with a connection gets the live page", async function () {
  var h = await installed();
  h.net.files[BASE] = "<html>LIVE</html>";
  var e = h.fetchEvent(nav(BASE));
  assert.equal(e.handled, true);
  assert.match(await (await e.response).text(), /LIVE/);
});

test("opening the app with no connection gets the stored page", async function () {
  var h = await installed();
  h.net.online = false;
  var e = h.fetchEvent(nav(BASE));
  var res = await e.response;
  assert.equal(res.ok, true);
  assert.equal(await res.text(), html);
});

test("the same offline, whichever way the app is opened", async function () {
  var h = await installed();
  h.net.online = false;
  for (var u of [BASE + "index.html", BASE + "?source=pwa", BASE + "index.html?x=1"]) {
    var res = await h.fetchEvent(nav(u)).response;
    assert.equal(await res.text(), html, u);
  }
});

test("a connection that never answers falls back to the stored page rather than hanging", async function () {
  var h = await installed();
  h.net.pending = true;
  var e = h.fetchEvent(nav(BASE));
  assert.equal(h.timers.length, 1, "a time limit was set");
  h.timers[0]();   // the limit passes
  assert.equal(await (await e.response).text(), html);
});

test("a live page never overwrites the stored one, which belongs to the assets stored beside it", async function () {
  var h = await installed();
  h.net.files[BASE] = "<html>NEWER</html>";
  await h.fetchEvent(nav(BASE)).response;
  h.net.online = false;
  assert.equal(await (await h.fetchEvent(nav(BASE)).response).text(), html);
});

test("a page that is not the app is left to the network", async function () {
  var h = await installed();
  assert.equal(h.fetchEvent(nav(ORIGIN + "/somewhere-else/")).handled, false);
});

test("stored files are served without touching the network", async function () {
  var h = await installed();
  var rel = assetUrls().filter(function (u) { return /js\/app\.js/.test(u); })[0];
  var e = h.fetchEvent(asset(BASE + rel));
  assert.equal(e.handled, true);
  assert.equal((await e.response).ok, true);
  assert.deepEqual(h.net.hits, [], "not asked for again");
});

test("a file that is not stored is fetched once and then kept", async function () {
  var h = await installed();
  h.net.files[BASE + "docs/extra.txt"] = "hello";
  var first = h.fetchEvent(asset(BASE + "docs/extra.txt"));
  assert.equal(await (await first.response).text(), "hello");
  h.net.online = false;
  var again = h.fetchEvent(asset(BASE + "docs/extra.txt"));
  assert.equal(await (await again.response).text(), "hello", "still there with no connection");
});

test("an error answer is passed on and not stored", async function () {
  var h = await installed();
  var res = await h.fetchEvent(asset(BASE + "nope.js")).response;
  assert.equal(res.status, 404);
  h.net.online = false;
  await assert.rejects(h.fetchEvent(asset(BASE + "nope.js")).response, "a 404 was not kept as if it were a file");
});

test("another release's file is not served from this release's store", async function () {
  var h = await installed();
  var rel = assetUrls().filter(function (u) { return /js\/app\.js/.test(u); })[0].replace("?v=dev", "?v=older");
  h.net.files[BASE + rel] = "OLDER CODE";
  var res = await h.fetchEvent(asset(BASE + rel)).response;
  assert.equal(await res.text(), "OLDER CODE", "fetched as its own address, not answered by the stored ?v=dev file");
  assert.ok(h.net.hits.indexOf(BASE + rel) >= 0);
});

test("only GET requests on this origin are handled: sync calls and sign-in go straight through", async function () {
  var h = await installed();
  assert.equal(h.fetchEvent({ url: BASE + "index.html", method: "POST", mode: "cors" }).handled, false);
  assert.equal(h.fetchEvent(asset("https://sheets.googleapis.com/v4/spreadsheets/x")).handled, false);
  assert.equal(h.fetchEvent(asset("https://accounts.google.com/gsi/client")).handled, false);
  assert.equal(h.fetchEvent(nav("https://accounts.google.com/o/oauth2/auth")).handled, false);
});

test("run locally, as 'dev', the worker steps aside so edits show at once", async function () {
  var h = harness("dev");
  serveSite(h.net);
  await h.lifecycle("install");
  assert.equal(h.stores.size, 0, "nothing is stored");
  assert.equal(h.net.hits.length, 0);
  assert.equal(h.state.skipped, true);
  assert.equal(h.fetchEvent(nav(BASE)).handled, false);
  assert.equal(h.fetchEvent(asset(BASE + "js/app.js?v=dev")).handled, false);
});
