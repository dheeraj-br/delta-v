/**
 * Entry point module for delta-v: boots the app and registers the offline service worker.
 */

import { startApp } from "./js/app.js";

startApp();

if ("serviceWorker" in navigator) {
  let refreshing = false;
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    // Reload only when replacing an existing controller so first install never flashes.
    if (!hadController || refreshing) return;
    refreshing = true;
    window.location.reload();
  });

  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("./sw.js", {
        updateViaCache: "none",
      })
      .catch((err) => {
        console.warn("Service worker registration failed:", err);
      });
  });
}
