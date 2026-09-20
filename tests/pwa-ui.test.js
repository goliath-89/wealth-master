"use strict";
// P9: what the owner is told about installing, working offline and keeping their data — on
// each kind of device, since the answers differ.
var test = require("node:test");
var assert = require("node:assert/strict");
var helpers = require("./helpers.js");

var IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
var ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36";

function define(win, name, value) { Object.defineProperty(win.navigator, name, { value: value, configurable: true }); }

// A stand-in service worker container: register resolves, ready resolves, and the test can
// fire controllerchange.
function swStub(opts) {
  opts = opts || {};
  var listeners = {};
  var stub = {
    controller: opts.controller ? {} : null,
    registered: [],
    addEventListener: function (t, fn) { listeners[t] = fn; },
    register: function (url) {
      stub.registered.push(url);
      return opts.fail ? Promise.reject(new Error("no")) : Promise.resolve({});
    },
    get ready() { return opts.fail ? new Promise(function () {}) : Promise.resolve({}); },
    changed: function () { listeners.controllerchange && listeners.controllerchange(); }
  };
  return stub;
}

function load(setup) {
  var app = helpers.loadApp(undefined, function (win) { if (setup) setup(win); });
  return { app: app, win: app.window, doc: app.window.document };
}
function tick() { return new Promise(function (r) { setTimeout(r, 0); }); }
function text(c, id) { return c.doc.getElementById(id).textContent; }
function hidden(c, id) { return c.doc.getElementById(id).hidden; }

test("the Data screen has a section on using it like an app", function () {
  var c = load();
  ["installSec", "installLead", "installBtn", "iosHelp", "offlineNote", "persistNote", "persistBtn"].forEach(function (id) {
    assert.ok(c.doc.getElementById(id), "#" + id);
  });
  assert.deepEqual(c.app.consoleErrors, []);
});

test("in an ordinary browser with no install offer, it points to the browser's own menu", function () {
  var c = load();
  assert.match(text(c, "installLead"), /Install app or Add to Home screen/);
  assert.equal(hidden(c, "installBtn"), true);
  assert.equal(hidden(c, "iosHelp"), true);
});

test("where offline is not possible it says so plainly and the app carries on", function () {
  var c = load();
  assert.match(text(c, "offlineNote"), /not available in this browser or at this address/);
  assert.deepEqual(c.app.consoleErrors, []);
});

// ---- Android and desktop Chrome: a real install button ------------------------------------

function promptEvent(win, outcome) {
  var e = new win.Event("beforeinstallprompt", { cancelable: true });
  e.calls = 0;
  e.prompt = function () { e.calls++; };
  e.userChoice = Promise.resolve({ outcome: outcome || "accepted" });
  return e;
}

test("when the browser offers to install, an Install button appears and the browser's own banner is held back", function () {
  var c = load(function (w) { define(w, "userAgent", ANDROID); });
  var e = promptEvent(c.win);
  c.win.dispatchEvent(e);
  assert.equal(e.defaultPrevented, true, "the page offers it in its own place");
  assert.equal(hidden(c, "installBtn"), false);
  assert.match(text(c, "installLead"), /Install Wealth Master/);
  assert.equal(hidden(c, "iosHelp"), true, "no iPhone instructions on Android");
});

test("pressing Install asks the browser, and the button goes away afterwards", async function () {
  var c = load(function (w) { define(w, "userAgent", ANDROID); });
  var e = promptEvent(c.win);
  c.win.dispatchEvent(e);
  c.doc.getElementById("installBtn").click();
  await tick();
  assert.equal(e.calls, 1);
  assert.equal(hidden(c, "installBtn"), true);
});

test("once installed it says so, and stops offering", function () {
  var c = load(function (w) { define(w, "userAgent", ANDROID); });
  c.win.dispatchEvent(promptEvent(c.win));
  c.win.dispatchEvent(new c.win.Event("appinstalled"));
  assert.match(text(c, "installLead"), /using the installed app/);
  assert.equal(hidden(c, "installBtn"), true);
  assert.match(c.doc.getElementById("snackMsg").textContent, /Installed/);
});

test("inside the installed app there is nothing left to install", function () {
  var c = load(function (w) {
    define(w, "userAgent", ANDROID);
    w.matchMedia = function (q) { return { matches: /standalone/.test(q) }; };
  });
  assert.match(text(c, "installLead"), /using the installed app/);
  assert.equal(hidden(c, "installBtn"), true);
});

// ---- iPhone and iPad: no prompt exists, so the steps and the warning are shown -------------

test("on an iPhone it shows the Share → Add to Home Screen steps", function () {
  var c = load(function (w) { define(w, "userAgent", IPHONE); });
  assert.equal(hidden(c, "iosHelp"), false);
  assert.match(text(c, "iosHelp"), /Share/);
  assert.match(text(c, "iosHelp"), /Add to Home Screen/);
  assert.match(text(c, "installLead"), /Add it to your Home Screen/);
  assert.equal(hidden(c, "installBtn"), true, "there is no install prompt on iOS to trigger");
});

test("and it warns that the installed app has its own copy of the data", function () {
  var c = load(function (w) { define(w, "userAgent", IPHONE); });
  assert.match(text(c, "iosHelp"), /keeps its own copy of your data/);
  assert.match(text(c, "iosHelp"), /Export/);
  assert.match(text(c, "iosHelp"), /Import/);
});

test("an iPad, which calls itself a Mac, is treated as iOS", function () {
  var c = load(function (w) {
    define(w, "userAgent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15");
    define(w, "platform", "MacIntel");
    define(w, "maxTouchPoints", 5);
  });
  assert.equal(hidden(c, "iosHelp"), false);
});

test("a Mac without a touch screen is not", function () {
  var c = load(function (w) {
    define(w, "userAgent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15");
    define(w, "platform", "MacIntel");
    define(w, "maxTouchPoints", 0);
  });
  assert.equal(hidden(c, "iosHelp"), true);
});

test("opened from the Home Screen on an iPhone, the steps are gone", function () {
  var c = load(function (w) { define(w, "userAgent", IPHONE); define(w, "standalone", true); });
  assert.equal(hidden(c, "iosHelp"), true);
  assert.match(text(c, "installLead"), /using the installed app/);
});

// ---- offline readiness ----------------------------------------------------------------------

test("the worker is registered by a relative address, so it works under a sub-path", function () {
  var stub = swStub();
  load(function (w) { define(w, "serviceWorker", stub); w.location.protocol; });
  // jsdom serves the test page over http://localhost, which counts as a place workers run.
  assert.deepEqual(stub.registered, ["sw.js"]);
});

test("once the worker is active the page says it will work with no connection", async function () {
  var c = load(function (w) { define(w, "serviceWorker", swStub()); });
  assert.match(text(c, "offlineNote"), /Getting ready/);
  await tick();
  assert.match(text(c, "offlineNote"), /Ready to work with no connection/);
});

test("if the worker cannot start it says so instead of promising offline use", async function () {
  var c = load(function (w) { define(w, "serviceWorker", swStub({ fail: true })); });
  await tick();
  assert.match(text(c, "offlineNote"), /not available/);
  assert.deepEqual(c.app.consoleErrors, []);
});

test("a new version arriving offers a Reload, and reloads when asked", function () {
  var c = load();
  var stub = swStub({ controller: true });
  define(c.win, "serviceWorker", stub);
  var said = [], reloaded = 0;
  // Started again here so the test can see the message and the reload it would trigger.
  c.win.WM.initPwa(c.win, c.doc, {
    toast: function (msg, action) { said.push({ msg: msg, action: action }); },
    reload: function () { reloaded++; }
  });
  stub.changed();
  assert.equal(said.length, 1);
  assert.match(said[0].msg, /new version is ready/i);
  assert.equal(said[0].action.label, "Reload");
  said[0].action.fn();
  assert.equal(reloaded, 1);
});

test("the very first install is not announced as an update", function () {
  var stub = swStub({ controller: false });
  var c = load(function (w) { define(w, "serviceWorker", stub); });
  c.doc.getElementById("snackMsg").textContent = "";
  stub.changed();
  assert.equal(/new version/i.test(c.doc.getElementById("snackMsg").textContent), false);
});

test("the second change after a first install is an update", function () {
  var stub = swStub({ controller: false });
  var c = load(function (w) { define(w, "serviceWorker", stub); });
  stub.changed();   // the first worker claiming the page
  stub.changed();   // a later release
  assert.match(c.doc.getElementById("snackMsg").textContent, /new version is ready/i);
});

// ---- keeping the data -----------------------------------------------------------------------

function storageStub(persisted, grants) {
  return {
    calls: 0,
    persisted: function () { return Promise.resolve(persisted); },
    persist: function () { this.calls++; return Promise.resolve(grants !== false); }
  };
}

test("the browser is never asked to keep the data until the owner presses the button", async function () {
  var s = storageStub(false);
  var c = load(function (w) { define(w, "storage", s); });
  await tick();
  assert.equal(s.calls, 0, "persist() prompts in Firefox, so it waits for a click");
  assert.equal(hidden(c, "persistBtn"), false);
  assert.match(text(c, "persistNote"), /may clear this app's data/);
});

test("pressing it asks, and the note confirms", async function () {
  var s = storageStub(false, true);
  var c = load(function (w) { define(w, "storage", s); });
  await tick();
  c.doc.getElementById("persistBtn").click();
  await tick();
  assert.equal(s.calls, 1);
  assert.match(text(c, "persistNote"), /asked to keep/);
  assert.equal(hidden(c, "persistBtn"), true);
});

test("when the browser refuses, the button stays and the note keeps telling the truth", async function () {
  var s = storageStub(false, false);
  var c = load(function (w) { define(w, "storage", s); });
  await tick();
  c.doc.getElementById("persistBtn").click();
  await tick();
  assert.match(text(c, "persistNote"), /may clear this app's data/);
  assert.equal(hidden(c, "persistBtn"), false);
});

test("already protected is shown as such, with no button", async function () {
  var c = load(function (w) { define(w, "storage", storageStub(true)); });
  await tick();
  assert.match(text(c, "persistNote"), /asked to keep/);
  assert.equal(hidden(c, "persistBtn"), true);
});

test("a browser with no storage controls just points at backups", function () {
  var c = load();
  assert.match(text(c, "persistNote"), /Export a backup/);
  assert.equal(hidden(c, "persistBtn"), true);
});

// ---- the phone's own chrome -------------------------------------------------------------------

test("the browser bar colour follows the theme", async function () {
  var c = load();
  var meta = c.doc.querySelector('meta[name="theme-color"]');
  assert.equal(meta.getAttribute("content"), "#0f1211");
  c.doc.documentElement.setAttribute("data-theme", "light");
  await tick();
  assert.equal(meta.getAttribute("content"), "#f5f7f5");
  c.doc.documentElement.setAttribute("data-theme", "dark");
  await tick();
  assert.equal(meta.getAttribute("content"), "#0f1211");
});

// jsdom reads the attribute, not the pixels, so this is checked in the stylesheet itself: a
// class that sets display must not be able to bring back something marked hidden.
test("an element marked hidden is hidden whatever its own styling says", function () {
  var css = require("fs").readFileSync(require("path").join(__dirname, "..", "css", "app.css"), "utf8");
  assert.match(css, /\[hidden\]\{display:none!important\}/);
});
