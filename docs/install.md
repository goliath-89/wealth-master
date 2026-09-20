# Installing and using it offline (P9)

Wealth Master is a static site that keeps every figure on the device. Installing it does not
move any data anywhere; it only lets the app open from the home screen and with no connection.

## For the owner

| Device | How |
|---|---|
| **Android** (Chrome) | Open **Data**, tap **Install**. Or Chrome's menu, **Install app**. |
| **iPhone / iPad** (Safari) | Tap **Share**, then **Add to Home Screen**, then **Add**. Safari has no install button the page can press, so **Data** shows these steps. |
| **Desktop Chrome / Edge** | **Data**, **Install**, or the install icon in the address bar. |

**iPhone and iPad: the installed app has its own copy of your data**, separate from Safari's.
If you already entered figures in Safari, use **Data, Export** there, then **Import** in the
installed app. Android and desktop share one copy between the browser and the installed app.

**Keeping the data.** A browser may clear a site's storage when a device runs low on space.
**Data, Keep my data** asks it not to (Firefox turns this into a permission prompt, so it is
only ever asked on a click). Export a backup now and then either way.

## How it works

- `manifest.webmanifest` and `icons/` make it installable. Addresses are relative, so it works
  at `/wealth-master/` on GitHub Pages as well as at a root.
- `sw.js` stores every file `index.html` names, under its `?v=` address, in a cache named for
  the release. Install is all-or-nothing: if any file is missing, the previous release keeps
  running. The page itself is fetched from the network first (an update shows as soon as there
  is a connection), and the stored copy is used only when there is not.
- The deploy stamps the commit into `sw.js` (`var VERSION = "dev"`) as well as the asset URLs.
  Locally VERSION stays `"dev"` and the worker steps aside, so a working copy is never served
  from a cache.
- When a new release takes over, the page offers **Reload**.
- Only same-origin GETs are handled. The Google sign-in and Sheets calls pass straight through
  and are never stored. The worker never touches the owner's figures.
- The content policy needed `manifest-src 'self'` and `worker-src 'self'`: with `default-src
  'none'`, the browser otherwise silently ignores the manifest and refuses the worker.

## Known limits

- Offline opening works from the address with its trailing slash (the installed app always
  uses it). A URL typed without the slash is outside a service worker's scope, so no worker can
  serve it while offline; online, GitHub Pages redirects it.
- Google sign-in and Sheets sync need a connection, as they always did.
- Icons are drawn by `tools/make-icons.js` (`node tools/make-icons.js`), not hand-kept binaries.

## Checking it

- `npm test` runs the worker against a fake cache and network, and checks the manifest, icons
  and content policy.
- `npm run check:offline` (needs Chrome) is the real thing: it builds the site as the deploy
  does, installs it in headless Chrome, switches the server off, and confirms the app still
  opens and shows the data, then ships a "new release" and confirms it replaces the old one.
  Run it before changing `sw.js`, the manifest, the policy, or the list of files `index.html`
  loads. The embedded browser used for quick looks refuses to register a worker, so it cannot
  verify any of this.
