/**
 * Tray Stack & Mobile Keyboard Viewport Manager.
 * Ensures only the topmost tray is visible at any time (no backdrop or shadow
 * bleed-through when stacked) and dynamically resizes trays when the mobile
 * virtual keyboard opens.
 */

import { $ } from "../utils.js";

/** Ordered stack of open tray descriptors: `{ id, onClose }`. */
const trayStack = [];

/**
 * Push and reveal a tray by backdrop element ID.
 * Any tray currently open below it is occluded (`tray-occluded`) while keeping
 * its DOM state and scroll position intact.
 */
export function openTray(id, { onClose = null } = {}) {
  const el = $(id);
  if (!el) return;

  // Avoid duplicate entries if re-opening an already stacked tray.
  const existingIdx = trayStack.findIndex((item) => item.id === id);
  if (existingIdx !== -1) {
    if (existingIdx === trayStack.length - 1) return;
    trayStack.splice(existingIdx, 1);
  }

  // Occlude all underlying trays so backdrops & shadows never stack visibly.
  for (const item of trayStack) {
    $(item.id)?.classList.add("tray-occluded");
  }

  trayStack.push({ id, onClose });
  el.classList.remove("hidden", "tray-occluded");
}

/**
 * Close a specific tray by backdrop ID and reveal the tray immediately beneath it.
 */
export function closeTray(id) {
  const el = $(id);
  if (el) {
    el.classList.add("hidden");
    el.classList.remove("tray-occluded");
  }

  const idx = trayStack.findIndex((item) => item.id === id);
  if (idx === -1) return;

  const [removed] = trayStack.splice(idx, 1);
  removed.onClose?.();

  // Un-occlude the new topmost tray if one remains on the stack.
  if (trayStack.length > 0) {
    const top = trayStack[trayStack.length - 1];
    $(top.id)?.classList.remove("tray-occluded");
  }
}

/** Close only the topmost open tray (used by Escape key handling). */
export function closeTopTray() {
  if (!trayStack.length) return false;
  const top = trayStack[trayStack.length - 1];
  closeTray(top.id);
  return true;
}

/** Close all open trays from top to bottom. */
export function closeAllTrays() {
  while (trayStack.length > 0) {
    const top = trayStack[trayStack.length - 1];
    closeTray(top.id);
  }
}

/** Check whether a tray is currently open anywhere in the stack. */
export function isTrayOpen(id) {
  return trayStack.some((item) => item.id === id);
}

/** Wire backdrop click and optional close button click to dismiss a tray. */
export function bindTrayClose(trayId, closeBtnId = null) {
  if (closeBtnId) {
    $(closeBtnId)?.addEventListener("click", () => closeTray(trayId));
  }
  $(trayId)?.addEventListener("click", (e) => {
    if (e.target === $(trayId)) closeTray(trayId);
  });
}

/**
 * Bind `visualViewport` listeners so trays shrink cleanly above mobile on-screen
 * keyboards and focused inputs scroll into view inside the active tray.
 */
export function initViewportKeyboardHandler() {
  const root = document.documentElement;

  const syncViewport = () => {
    const vv = window.visualViewport;
    if (!vv) {
      root.style.removeProperty("--vv-height");
      root.style.removeProperty("--vv-offset-top");
      return;
    }
    root.style.setProperty("--vv-height", `${Math.round(vv.height)}px`);
    root.style.setProperty("--vv-offset-top", `${Math.round(vv.offsetTop)}px`);
  };

  syncViewport();

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", syncViewport);
    window.visualViewport.addEventListener("scroll", syncViewport);
  }
  window.addEventListener("resize", syncViewport);

  // When an input/textarea inside a tray gains focus, scroll it comfortably into view.
  document.addEventListener("focusin", (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    if (!target.closest(".sheet")) return;
    if (!target.matches("input, textarea")) return;

    setTimeout(() => {
      syncViewport();
      target.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }, 150);
  });
}
