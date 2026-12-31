/**
 * Shared modal trays: toast feedback, confirm dialog,
 * and expandable popout text editor (shared by Title, Description & Comment inputs).
 */

import { NAME_MAX } from "../constants.js";
import {
  $,
  esc,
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
  suggestions: null,
  suggestMenuOpen: false,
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

/** Sync the optional "Suggest" button and dropdown menu inside `#textPopoutSheet`. */
function renderPopoutSuggestUI() {
  const wrapEl = $("textPopoutSuggestWrap");
  const btnEl = $("textPopoutSuggestBtn");
  const menuEl = $("textPopoutSuggestMenu");

  const spec = popoutState.suggestions;
  if (!spec) {
    wrapEl?.classList.add("hidden");
    menuEl?.classList.add("hidden");
    if (menuEl) menuEl.innerHTML = "";
    btnEl?.setAttribute("aria-expanded", "false");
    return;
  }

  const items = Array.isArray(spec.items) ? spec.items : [];
  const enabled = Boolean(spec.enabled && items.length > 0);
  const open = enabled && popoutState.suggestMenuOpen;

  wrapEl?.classList.remove("hidden");
  if (btnEl) {
    btnEl.disabled = !enabled;
    btnEl.setAttribute("aria-expanded", String(open));
    btnEl.setAttribute(
      "title",
      enabled
        ? "Suggest comment"
        : "Suggestions available when status is done or wont do",
    );
  }
  if (menuEl) {
    menuEl.classList.toggle("hidden", !open);
    menuEl.innerHTML = items
      .map(
        (text) =>
          `<button class="popout-suggest-option" type="button" role="menuitem" data-suggest-value="${esc(text)}">${esc(text)}</button>`,
      )
      .join("");
  }
}

/** Insert or replace suggestion text inside `#textPopoutInput` without auto-posting. */
function applySuggestionToInput(suggestionText) {
  const input = $("textPopoutInput");
  if (!input || !suggestionText) return;

  const known = new Set(
    Array.isArray(popoutState.suggestions?.items)
      ? popoutState.suggestions.items
      : [],
  );
  const trimmed = input.value.trim();
  let nextValue;
  if (!trimmed || known.has(trimmed)) {
    nextValue = suggestionText;
  } else {
    const base = input.value.trimEnd();
    const sep = base.includes("\n") ? "\n" : " ";
    nextValue = `${base}${sep}${suggestionText}`;
  }

  input.value = nextValue.slice(0, popoutState.max);
  updateCharCount($("textPopoutCount"), input.value, popoutState.max);
  popoutState.suggestMenuOpen = false;
  renderPopoutSuggestUI();
  input.focus();
  const len = input.value.length;
  input.setSelectionRange(len, len);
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
  suggestions = null,
  onApply,
}) {
  popoutState = {
    multiline,
    max,
    required,
    emptyMsg,
    onApply,
    suggestions,
    suggestMenuOpen: false,
  };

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
  renderPopoutSuggestUI();
  openTray("textPopoutSheet", {
    onClose: () => {
      clearTimeout(popoutFocusTimer);
      popoutFocusTimer = null;
      popoutState.onApply = null;
      popoutState.suggestions = null;
      popoutState.suggestMenuOpen = false;
      renderPopoutSuggestUI();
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

  $("textPopoutSuggestBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const spec = popoutState.suggestions;
    if (!spec?.enabled || !spec.items?.length) return;
    popoutState.suggestMenuOpen = !popoutState.suggestMenuOpen;
    renderPopoutSuggestUI();
  });

  $("textPopoutSuggestMenu")?.addEventListener("click", (e) => {
    const opt = e.target.closest?.("[data-suggest-value]");
    if (!opt) return;
    applySuggestionToInput(opt.dataset.suggestValue || "");
  });

  $("textPopoutSheet")?.addEventListener("click", (e) => {
    if (!popoutState.suggestMenuOpen) return;
    if (!e.target.closest?.("#textPopoutSuggestWrap")) {
      popoutState.suggestMenuOpen = false;
      renderSuggestMenuClosed();
    }
  });

  function renderSuggestMenuClosed() {
    renderPopoutSuggestUI();
  }

  $("textPopoutSheet")?.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && popoutState.suggestMenuOpen) {
      e.preventDefault();
      e.stopPropagation();
      popoutState.suggestMenuOpen = false;
      renderPopoutSuggestUI();
      $("textPopoutSuggestBtn")?.focus();
    }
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
