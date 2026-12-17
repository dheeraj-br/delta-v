/**
 * Shared modal trays: toast feedback, confirm dialog, read-only description viewer,
 * and expandable popout text editor (shared by Title and Description inputs).
 */

import { NAME_MAX } from "../constants.js";
import {
  $,
  normalizeMultiline,
  normalizeSingleLine,
  updateCharCount,
} from "../utils.js";
import { closeTray, openTray } from "./trayManager.js";

let toastTimer = null;
let confirmResolver = null;
let confirmBusy = false;
let popoutState = {
  multiline: false,
  max: NAME_MAX,
  required: true,
  emptyMsg: "Enter a value",
  onApply: null,
};

/** Display a brief floating toast message at the bottom of the screen. */
export function toast(message) {
  const el = $("toast");
  if (!el) return;
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2000);
}

/** Open a confirmation tray and resolve to `true` (OK) or `false` (Cancel). */
export function askConfirm(message, okLabel = "Delete") {
  // Prevent concurrent confirm prompts from clobbering each other.
  if (confirmResolver) return Promise.resolve(false);

  $("confirmMsg").textContent = message;
  $("confirmOkBtn").textContent = okLabel;
  confirmBusy = false;

  return new Promise((resolve) => {
    confirmResolver = resolve;
    openTray("confirmSheet", {
      onClose: () => {
        if (confirmResolver) {
          const r = confirmResolver;
          confirmResolver = null;
          r(false);
        }
      },
    });
  });
}

/** Open the read-only description viewer tray from a task or subtask row. */
export function openDescSheet(title, descriptionText) {
  $("descTargetTitle").textContent = title || "Description";
  $("descPopoutText").textContent = descriptionText;
  openTray("descSheet");
}

/**
 * Open the expandable popout text editor tray for either single-line titles
 * or multiline descriptions (up to 1000 characters).
 */
export function openTextPopoutSheet({
  title = "Edit text",
  label = "Text",
  value = "",
  placeholder = "Enter text…",
  max = NAME_MAX,
  multiline = false,
  required = true,
  emptyMsg = "Enter text",
  onApply,
}) {
  popoutState = { multiline, max, required, emptyMsg, onApply };

  $("textPopoutTitle").textContent = title;
  $("textPopoutLabel").textContent = label;

  const input = $("textPopoutInput");
  input.placeholder = placeholder;
  input.maxLength = max;
  input.rows = multiline ? 7 : 4;
  input.classList.toggle("is-title", !multiline);
  input.value = String(value ?? "").slice(0, max);

  updateCharCount($("textPopoutCount"), input.value, max);
  openTray("textPopoutSheet", {
    onClose: () => {
      popoutState.onApply = null;
    },
  });

  setTimeout(() => {
    input.focus();
    const len = input.value.length;
    input.setSelectionRange(len, len);
  }, 50);
}

/** Wire event listeners for confirm, description viewer, and popout text editor trays. */
export function initModalSheets() {
  // Confirm tray handlers (locked against double-tap).
  $("confirmOkBtn").addEventListener("click", () => {
    if (confirmBusy || !confirmResolver) return;
    confirmBusy = true;
    const resolve = confirmResolver;
    confirmResolver = null;
    closeTray("confirmSheet");
    resolve(true);
  });

  $("confirmCancelBtn").addEventListener("click", () => {
    closeTray("confirmSheet");
  });

  $("confirmSheet").addEventListener("click", (e) => {
    if (e.target === $("confirmSheet")) closeTray("confirmSheet");
  });

  // Description read-only viewer handlers.
  $("descCloseBtn").addEventListener("click", () => closeTray("descSheet"));
  $("descSheet").addEventListener("click", (e) => {
    if (e.target === $("descSheet")) closeTray("descSheet");
  });

  // Expandable text editor handlers.
  const popoutInput = $("textPopoutInput");

  popoutInput.addEventListener("input", () => {
    if (!popoutState.multiline) {
      const clean = popoutInput.value.replace(/[\r\n]+/g, " ");
      if (clean !== popoutInput.value) popoutInput.value = clean;
    }
    if (popoutInput.value.length > popoutState.max) {
      popoutInput.value = popoutInput.value.slice(0, popoutState.max);
    }
    updateCharCount($("textPopoutCount"), popoutInput.value, popoutState.max);
  });

  popoutInput.addEventListener("keydown", (e) => {
    if (!popoutState.multiline && e.key === "Enter") {
      e.preventDefault();
      $("textPopoutDoneBtn").click();
    }
  });

  $("textPopoutCancelBtn").addEventListener("click", () => {
    closeTray("textPopoutSheet");
  });

  $("textPopoutSheet").addEventListener("click", (e) => {
    if (e.target === $("textPopoutSheet")) closeTray("textPopoutSheet");
  });

  $("textPopoutDoneBtn").addEventListener("click", () => {
    const val = popoutState.multiline
      ? normalizeMultiline(popoutInput.value, popoutState.max)
      : normalizeSingleLine(popoutInput.value, popoutState.max);

    if (popoutState.required && !val) {
      toast(popoutState.emptyMsg);
      popoutInput.focus();
      return;
    }

    const cb = popoutState.onApply;
    closeTray("textPopoutSheet");
    cb?.(val);
  });
}
