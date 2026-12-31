/**
 * Entry point module for delta-v: boots the app and registers the offline service worker.
 */

import { startApp } from "./js/app.js";

startApp();

if ("serviceWorker" in navigator) {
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
