/**
 * Tray Stack & Mobile Keyboard Viewport Manager.
 * Ensures only the topmost tray is visible at any time (no backdrop or shadow
 * bleed-through when stacked) and dynamically resizes trays when the mobile
 * virtual keyboard opens.
 */

import { $, getScrollBehavior } from "../utils.js";

/** Ordered stack of open tray descriptors: `{ id, onClose, triggerEl }`. */
const trayStack = [];
let trapBound = false;
let focusScrollTimer = null;

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** Toggle visibility and assistive/keyboard isolation for an occluded underlying tray. */
function setTrayOccluded(el, occluded) {
  if (!el) return;
  el.classList.toggle("tray-occluded", occluded);
  if ("inert" in el) {
    el.inert = occluded;
  }
  if (occluded) {
    el.setAttribute("aria-hidden", "true");
  } else {
    el.removeAttribute?.("aria-hidden");
  }
}

/** Toggle background app interactivity and accessibility exposure while any modal tray is open. */
function syncBackgroundInert() {
  const appEl = document.querySelector(".app");
  if (!appEl) return;
  const occluded = trayStack.length > 0;
  if ("inert" in appEl) {
    appEl.inert = occluded;
  }
  if (occluded) {
    appEl.setAttribute("aria-hidden", "true");
  } else {
    appEl.removeAttribute("aria-hidden");
  }
}

/** Trap Tab navigation inside the currently active topmost tray dialog. */
function bindFocusTrap() {
  if (trapBound) return;
  trapBound = true;
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || trayStack.length === 0) return;
    const top = trayStack[trayStack.length - 1];
    const sheetEl = $(top.id)?.querySelector(".sheet");
    if (!sheetEl) return;

    const focusables = [...sheetEl.querySelectorAll(FOCUSABLE_SELECTOR)].filter(
      (el) => el.offsetParent !== null,
    );
    if (focusables.length === 0) {
      e.preventDefault();
      sheetEl.focus({ preventScroll: true });
      return;
    }

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (!sheetEl.contains(active)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
      return;
    }
    if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  });
}

/**
 * Push and reveal a tray by backdrop element ID.
 * Any tray currently open below it is occluded (`tray-occluded`) while keeping
 * its DOM state and scroll position intact.
 */
export function openTray(id, { onClose = null, returnFocusEl = null } = {}) {
  const el = $(id);
  if (!el) return;
  bindFocusTrap();

  const triggerEl =
    returnFocusEl instanceof HTMLElement
      ? returnFocusEl
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

  // Avoid duplicate entries if re-opening an already stacked tray.
  const existingIdx = trayStack.findIndex((item) => item.id === id);
  if (existingIdx !== -1) {
    if (existingIdx === trayStack.length - 1) return;
    trayStack.splice(existingIdx, 1);
  }

  // Occlude all underlying trays so backdrops & shadows never stack visibly.
  for (const item of trayStack) {
    setTrayOccluded($(item.id), true);
  }

  trayStack.push({ id, onClose, triggerEl });
  el.classList.remove("hidden");
  setTrayOccluded(el, false);
  syncBackgroundInert();

  const sheetEl = el.querySelector(".sheet");
  if (sheetEl) {
    if (!sheetEl.hasAttribute("tabindex")) sheetEl.setAttribute("tabindex", "-1");
    sheetEl.focus({ preventScroll: true });
  }
}

/**
 * Close a specific tray by backdrop ID and reveal the tray immediately beneath it.
 */
export function closeTray(id) {
  const el = $(id);
  if (el) {
    el.classList.add("hidden");
    setTrayOccluded(el, false);
  }

  const idx = trayStack.findIndex((item) => item.id === id);
  if (idx === -1) return;

  const [removed] = trayStack.splice(idx, 1);
  removed.onClose?.();

  // Un-occlude the new topmost tray if one remains on the stack.
  const topEl = trayStack.length > 0 ? $(trayStack[trayStack.length - 1].id) : null;
  const topSheet = topEl?.querySelector(".sheet") ?? null;
  if (topEl) {
    setTrayOccluded(topEl, false);
  }
  syncBackgroundInert();

  const trigger = removed.triggerEl;
  if (
    trigger &&
    trigger.isConnected &&
    !trigger.closest(".hidden, .tray-occluded") &&
    (!topSheet || topSheet.contains?.(trigger))
  ) {
    trigger.focus({ preventScroll: true });
  } else if (topSheet && !topSheet.contains?.(document.activeElement)) {
    if (!topSheet.hasAttribute("tabindex")) topSheet.setAttribute("tabindex", "-1");
    topSheet.focus({ preventScroll: true });
  }
}

/** Close only the topmost open tray (used by Escape key handling). */
export function closeTopTray() {
  if (!trayStack.length) return false;
  const top = trayStack[trayStack.length - 1];
  closeTray(top.id);
  return true;
}

/** Close all open trays from top to bottom without un-occluding lower trays mid-close. */
export function closeAllTrays() {
  if (!trayStack.length) return;
  const removed = [];
  while (trayStack.length > 0) {
    const item = trayStack.pop();
    const el = $(item.id);
    if (el) {
      el.classList.add("hidden");
      setTrayOccluded(el, false);
    }
    removed.push(item);
  }
  for (const item of removed) {
    item.onClose?.();
  }
  syncBackgroundInert();

  const baseTrigger = removed[removed.length - 1]?.triggerEl;
  if (
    baseTrigger &&
    baseTrigger.isConnected &&
    !baseTrigger.closest(".hidden, .tray-occluded")
  ) {
    baseTrigger.focus({ preventScroll: true });
  }
}

/** Check whether a tray is currently open anywhere in the stack. */
export function isTrayOpen(id) {
  return trayStack.some((item) => item.id === id);
}

/** Check whether any modal tray is currently open. */
export function hasOpenTray() {
  return trayStack.length > 0;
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

  // When an input, textarea, or select inside a tray gains focus, scroll it into view.
  document.addEventListener("focusin", (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    if (!target.closest(".sheet")) return;
    if (!target.matches("input, textarea, select")) return;

    clearTimeout(focusScrollTimer);
    focusScrollTimer = setTimeout(() => {
      if (!target.isConnected || target.closest(".hidden, .tray-occluded")) {
        return;
      }
      syncViewport();
      target.scrollIntoView({ block: "nearest", behavior: getScrollBehavior() });
    }, 150);
  });
}
