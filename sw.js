"use strict";
// Wealth Master — service worker (P9).
//
// Its one job is that the app opens with no connection: the files are kept on the device.
// It never touches the owner's figures, which live in the browser's own storage and are
// never fetched.
//
// The deploy replaces VERSION with the commit, so every release is a new worker with a new
// cache and the old one is removed. Locally VERSION stays "dev" and this worker steps
// aside entirely: a cache in front of a working copy would show yesterday's edits.
//
// How it stays correct:
//   - Everything index.html asks for is stored together, or the install fails and the
//     previous version keeps running. A half-cached release is worse than none.
//   - Assets are stored under their ?v= URLs, so a new release cannot be served an old file.
//   - The page itself is fetched from the network first, so an update is seen as soon as
//     there is a connection; the stored copy is only for when there is not.
//   - Only same-origin GETs are ever handled. The Google sign-in and Sheets calls go
//     straight through and are never stored.
var VERSION = "dev";
var DEV = VERSION === "dev";
var CACHE = "wm-" + VERSION;
var BASE = self.registration.scope;
var NETWORK_WAIT_MS = 4000;

// The local files a page refers to, as absolute addresses on this origin.
function assetsIn(html) {
  var out = [];
  var re = /<(?:script|link)\b[^>]*?\b(?:src|href)="([^"#]+)"/g, m;
  while ((m = re.exec(html))) {
    if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(m[1])) continue;   // another origin
    out.push(new URL(m[1], BASE).href);
  }
  return out;
}

function unique(list) {
  return list.filter(function (u, i) { return list.indexOf(u) === i; });
}

self.addEventListener("install", function (event) {
  if (DEV) { self.skipWaiting(); return; }
  event.waitUntil((async function () {
    var page = await fetch(new Request(BASE + "index.html", { cache: "reload" }));
    if (!page.ok) throw new Error("index.html answered " + page.status);
    var html = await page.clone().text();
    var cache = await caches.open(CACHE);

    var urls = unique(assetsIn(html));
    await Promise.all(urls.map(async function (u) {
      var res = await fetch(new Request(u, { cache: "reload" }));
      if (!res.ok) throw new Error(u + " answered " + res.status);
      await cache.put(u, res);
    }));
    await cache.put(BASE + "index.html", page.clone());
    await cache.put(BASE, page.clone());
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", function (event) {
  event.waitUntil((async function () {
    var names = await caches.keys();
    await Promise.all(names.filter(function (n) { return n.indexOf("wm-") === 0 && n !== CACHE; })
      .map(function (n) { return caches.delete(n); }));
    await self.clients.claim();
  })());
});

function isAppPage(url) {
  var base = new URL(BASE);
  return url.pathname === base.pathname || url.pathname === base.pathname + "index.html";
}

// The page: the network if it answers in time, the stored copy if not. Nothing is written
// here — the stored copy belongs to the version whose assets are stored beside it.
async function pageRequest(request) {
  try {
    return await new Promise(function (resolve, reject) {
      var t = setTimeout(function () { reject(new Error("slow")); }, NETWORK_WAIT_MS);
      fetch(request).then(function (r) { clearTimeout(t); resolve(r); },
        function (e) { clearTimeout(t); reject(e); });
    });
  } catch (e) {
    var hit = await caches.match(BASE + "index.html", { ignoreSearch: true });
    return hit || Response.error();
  }
}

async function assetRequest(request) {
  var hit = await caches.match(request);
  if (hit) return hit;
  var res = await fetch(request);
  if (res.ok && res.type !== "opaque") {
    var cache = await caches.open(CACHE);
    cache.put(request, res.clone());
  }
  return res;
}

self.addEventListener("fetch", function (event) {
  if (DEV) return;
  var request = event.request;
  if (request.method !== "GET") return;
  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    if (isAppPage(url)) event.respondWith(pageRequest(request));
    return;
  }
  event.respondWith(assetRequest(request));
});
