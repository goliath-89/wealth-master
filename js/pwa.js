"use strict";
// Wealth Master — install and offline (P9)
//
// Registers the service worker (sw.js), and tells the owner in plain words what state the
// app is in: whether it can be installed, whether it will open with no connection, and
// whether the browser has been asked to keep its data.
//
// What differs by device, because it is the part that surprises people:
//   - Android and desktop Chrome offer an install prompt the page can trigger. iPhone and
//     iPad never do: Add to Home Screen is a manual step in the Share menu, so the page
//     says how.
//   - On iPhone and iPad an app added to the Home Screen keeps its OWN copy of the data,
//     separate from Safari. Figures already entered in Safari have to be exported and
//     imported into the installed app. Saying so is the difference between a smooth switch
//     and "where did my numbers go".
//   - A browser may clear a site's storage when a device runs low on space. Asking it not
//     to is a request the owner makes with a click (Firefox turns it into a permission
//     prompt, which should never appear unasked).
//
// Nothing here reads or writes the owner's figures.
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.WM = root.WM || {};
    var exported = factory();
    for (var k in exported) root.WM[k] = exported[k];
  }
})(typeof self !== "undefined" ? self : this, function () {

  function pwaPlatform(win) {
    var nav = (win && win.navigator) || {};
    var ua = nav.userAgent || "";
    return {
      // iPadOS reports itself as a Mac; a Mac with a touch screen is an iPad.
      ios: /iPad|iPhone|iPod/.test(ua) || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1),
      android: /Android/i.test(ua),
      standalone: nav.standalone === true ||
        !!(win.matchMedia && win.matchMedia("(display-mode: standalone)").matches)
    };
  }

  function initPwa(win, doc, hooks) {
    hooks = hooks || {};
    var nav = win.navigator || {};
    var plat = pwaPlatform(win);
    var el = function (id) { return doc.getElementById(id); };

    var deferred = null;          // the browser's install prompt, once it offers one
    var installed = plat.standalone;
    var offline = "pending";      // pending | ready | unavailable
    var persisted = null;         // null = unknown, true, false
    var storageApi = !!(nav.storage && nav.storage.persist);

    function paint() {
      var lead = el("installLead"), btn = el("installBtn"), help = el("iosHelp");
      var off = el("offlineNote"), keep = el("persistNote"), keepBtn = el("persistBtn");
      if (!lead) return;

      if (installed) {
        lead.textContent = "You are using the installed app. Your figures stay on this device.";
      } else if (deferred) {
        lead.textContent = "Install Wealth Master to open it from your home screen and use it with no connection.";
      } else if (plat.ios) {
        lead.textContent = "Add it to your Home Screen to open it like an app and use it with no connection.";
      } else {
        lead.textContent = "Your browser's menu has an Install app or Add to Home screen option. " +
          "It opens like an app and works with no connection.";
      }
      btn.hidden = !deferred || installed;
      help.hidden = !(plat.ios && !installed);

      off.textContent = offline === "ready"
        ? "✓ Ready to work with no connection. Everything you enter is saved on this device."
        : offline === "unavailable"
          ? "Offline use is not available in this browser or at this address. The app still works while you are online."
          : "Getting ready for offline use…";

      if (persisted === true) {
        keep.textContent = "✓ The browser has been asked to keep this app's data and not clear it when space runs low.";
        keepBtn.hidden = true;
      } else if (storageApi) {
        keep.textContent = "The browser may clear this app's data if the device runs low on space. " +
          "Ask it to keep the data, and export a backup from Data now and then.";
        keepBtn.hidden = false;
      } else {
        keep.textContent = "This browser may clear saved data if the device runs low on space. " +
          "Export a backup from Data now and then.";
        keepBtn.hidden = true;
      }
    }

    win.addEventListener("beforeinstallprompt", function (e) {
      e.preventDefault();          // the page offers it, in its own place, when asked
      deferred = e;
      paint();
    });
    win.addEventListener("appinstalled", function () {
      deferred = null;
      installed = true;
      if (hooks.toast) hooks.toast("Installed. Open it from your home screen.");
      paint();
    });

    if (el("installBtn")) {
      el("installBtn").onclick = function () {
        if (!deferred) return;
        var prompt = deferred;
        prompt.prompt();
        Promise.resolve(prompt.userChoice).then(function () { deferred = null; paint(); });
      };
    }
    if (el("persistBtn")) {
      el("persistBtn").onclick = function () {
        nav.storage.persist().then(function (granted) { persisted = !!granted; paint(); });
      };
    }

    if (storageApi && nav.storage.persisted) {
      nav.storage.persisted().then(function (p) { persisted = !!p; paint(); }, function () {});
    }

    var sw = nav.serviceWorker;
    if (sw && /^https?:$/.test(win.location.protocol)) {
      var hadController = !!sw.controller;
      sw.addEventListener("controllerchange", function () {
        // The first claim after a first install is not an update; every later one is.
        if (hadController && hooks.toast) {
          hooks.toast("A new version is ready.", { label: "Reload", fn: hooks.reload || function () { win.location.reload(); } });
        }
        hadController = true;
      });
      sw.register("sw.js").then(function () { return sw.ready; }).then(function () {
        offline = "ready";
        paint();
      }, function () {
        offline = "unavailable";
        paint();
      });
    } else {
      offline = "unavailable";
    }

    // The browser's own chrome (the status bar on a phone) takes the colour of the theme.
    var themeMeta = doc.querySelector('meta[name="theme-color"]');
    var chrome = { dark: "#0f1211", light: "#f5f7f5" };
    function syncThemeColour() {
      if (themeMeta) themeMeta.setAttribute("content", chrome[doc.documentElement.getAttribute("data-theme")] || chrome.dark);
    }
    syncThemeColour();
    if (win.MutationObserver) {
      new win.MutationObserver(syncThemeColour).observe(doc.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    }

    paint();
    return { platform: plat };
  }

  return { pwaPlatform: pwaPlatform, initPwa: initPwa };
});
