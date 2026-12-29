/**
 * Runs before the development page's scripts: a service worker registered by
 * an earlier production run on this origin stays active while `next dev` never
 * registers one, and its cache-first asset cache then serves stale chunks from
 * old code next to freshly served chunks, crashing hydration. Unregister it
 * and drop its caches, then reload once so this page loads from the server.
 *
 * Lives in the HTML, not in a bundled module: the stale worker can serve an
 * old copy of that module too, so a fix shipped only in client code would
 * never run for an affected browser.
 */
export const DEV_SERVICE_WORKER_CLEANUP_SCRIPT = `(function () {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  var reloadedKey = "pi-dev-service-worker-cleaned";
  var hadController = !!navigator.serviceWorker.controller;
  if (hadController) {
    var reloaded = false;
    try { reloaded = sessionStorage.getItem(reloadedKey) === "1"; } catch (e) {}
    if (reloaded) return;
  } else {
    try { sessionStorage.removeItem(reloadedKey); } catch (e) {}
  }
  var unregister = navigator.serviceWorker.getRegistrations().then(function (registrations) {
    return Promise.all(registrations.map(function (registration) { return registration.unregister(); }));
  });
  var clearCaches = typeof caches === "undefined" ? Promise.resolve() : caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (key) { return key.indexOf("pi-web-") === 0; }).map(function (key) {
      return caches.delete(key);
    }));
  });
  Promise.all([unregister, clearCaches]).then(function () {
    if (!hadController) return;
    try { sessionStorage.setItem(reloadedKey, "1"); } catch (e) {}
    location.reload();
  }).catch(function () {});
})();`;
