/**
 * Shared modal trays: toast feedback, confirm dialog,
 * and expandable popout text editor (shared by Title, Description & Comment inputs).
 */

import { NAME_MAX } from "../constants.js";
import {
  $,
  normalizeMultiline,
  normalizeSingleLine,
  updateCharCount,
} from "../utils.js";
import { bindTrayClose, closeTray, openTray } from "./trayManager.js";

let toastTimer = null;
let popoutFocusTimer = null;
let confirmResolver = null;
let confirmBusy = false;
let popoutState = {
  multiline: false,
  max: NAME_MAX,
  required: true,
  emptyMsg: "Enter a value",
  onApply: null,
};

/** Display a brief floating toast message centered in the visual viewport. */
export function toast(message) {
  const el = $("toast");
  if (!el) return;
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2000);
}

/** Open a confirmation tray and resolve to `true` (OK) or `false` (Cancel). */
export function askConfirm(
  message,
  okLabel = "Delete",
  { variant = "danger" } = {},
) {
  // Prevent concurrent confirm prompts from clobbering each other.
  if (confirmResolver) return Promise.resolve(false);

  $("confirmMsg").textContent = message;
  const okBtn = $("confirmOkBtn");
  okBtn.textContent = okLabel;
  okBtn.classList.toggle("danger", variant === "danger");
  okBtn.classList.toggle("primary", variant === "primary");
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
  doneLabel = "Done",
  onApply,
}) {
  popoutState = { multiline, max, required, emptyMsg, onApply };

  $("textPopoutTitle").textContent = title;
  $("textPopoutLabel").textContent = label;
  $("textPopoutDoneBtn").textContent = doneLabel;

  const input = $("textPopoutInput");
  input.placeholder = placeholder;
  input.maxLength = max;
  input.rows = multiline ? 7 : 4;
  input.classList.toggle("is-title", !multiline);
  input.value = String(value ?? "").slice(0, max);

  updateCharCount($("textPopoutCount"), input.value, max);
  openTray("textPopoutSheet", {
    onClose: () => {
      clearTimeout(popoutFocusTimer);
      popoutFocusTimer = null;
      popoutState.onApply = null;
    },
  });

  clearTimeout(popoutFocusTimer);
  popoutFocusTimer = setTimeout(() => {
    popoutFocusTimer = null;
    if (input.closest(".hidden, .tray-occluded")) return;
    input.focus();
    const len = input.value.length;
    input.setSelectionRange(len, len);
  }, 50);
}

/**
 * Build Add/Rename single-line popout handlers for simple named entities
 * (workspaces, habit chains) backed by the shared `#textPopoutSheet`.
 */
export function createNamePopoutController({
  entityLabel,
  fieldLabel,
  placeholder,
  emptyMsg,
  missingMsg,
  addedMsg,
  renamedMsg,
  getById,
  createItem,
  updateItem,
}) {
  let onDataChanged = null;

  return {
    init(cb) {
      onDataChanged = cb;
    },
    openAdd() {
      openTextPopoutSheet({
        title: `New ${entityLabel}`,
        label: fieldLabel,
        value: "",
        placeholder,
        max: NAME_MAX,
        multiline: false,
        required: true,
        emptyMsg,
        doneLabel: "Save",
        onApply: (val) => {
          const res = createItem({ name: val });
          if (!res.ok) {
            toast(res.error);
            return;
          }
          onDataChanged?.();
          toast(addedMsg);
        },
      });
    },
    openRename(id) {
      const item = getById(id);
      if (!item) {
        toast(missingMsg);
        onDataChanged?.();
        return false;
      }

      openTextPopoutSheet({
        title: `Rename ${entityLabel}`,
        label: fieldLabel,
        value: item.name,
        placeholder,
        max: NAME_MAX,
        multiline: false,
        required: true,
        emptyMsg,
        doneLabel: "Save",
        onApply: (val) => {
          const res = updateItem(id, { name: val });
          if (!res.ok) {
            toast(res.error);
            onDataChanged?.();
            return;
          }
          onDataChanged?.();
          toast(renamedMsg);
        },
      });
      return true;
    },
  };
}

/** Wire event listeners for confirm and popout text editor trays. */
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

  bindTrayClose("confirmSheet", "confirmCancelBtn");

  // Expandable text editor handlers.
  const popoutInput = $("textPopoutInput");

  // Normalize single-line inputs on input, clamp length, and refresh the live counter.
  popoutInput.addEventListener("input", () => {
    const prevValue = popoutInput.value;
    const prevStart = popoutInput.selectionStart;
    let nextValue = popoutState.multiline
      ? prevValue
      : prevValue.replace(/[\r\n]+/g, " ");
    if (nextValue.length > popoutState.max) {
      nextValue = nextValue.slice(0, popoutState.max);
    }
    if (nextValue !== prevValue) {
      popoutInput.value = nextValue;
      if (prevStart != null) {
        const nextPos = Math.min(prevStart, nextValue.length);
        popoutInput.setSelectionRange(nextPos, nextPos);
      }
    }
    updateCharCount($("textPopoutCount"), popoutInput.value, popoutState.max);
  });

  // Submit single-line popout inputs with the Enter key.
  popoutInput.addEventListener("keydown", (e) => {
    if (!popoutState.multiline && e.key === "Enter") {
      e.preventDefault();
      $("textPopoutDoneBtn").click();
    }
  });

  bindTrayClose("textPopoutSheet", "textPopoutCancelBtn");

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
