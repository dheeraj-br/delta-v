/**
 * Controller for `#aiKeySheet` (local BYOK Gemini API key configuration).
 */

import { getGeminiApiKey, hasGeminiApiKey, setGeminiApiKey } from "../ai.js";
import { $ } from "../utils.js";
import { toast } from "./modalSheets.js";
import { bindTrayClose, closeTray, openTray } from "./trayManager.js";

let onSavedCallback = null;
let focusTimer = null;

/** Sync mask state, existing-key removal button, and input value when opening. */
function syncAiKeySheetState() {
  const input = $("aiKeyInput");
  const toggleBtn = $("aiKeyToggleBtn");
  const removeBtn = $("removeAiKeyBtn");
  const existing = getGeminiApiKey();

  if (input) {
    input.type = "password";
    input.value = existing;
  }
  if (toggleBtn) {
    toggleBtn.textContent = "Show";
    toggleBtn.setAttribute("aria-pressed", "false");
  }
  if (removeBtn) {
    removeBtn.classList.toggle("hidden", !existing);
  }
}

/** Open the local Gemini API key configuration sheet. */
export function openGeminiApiKeySheet({ onSaved = null } = {}) {
  onSavedCallback = onSaved;
  syncAiKeySheetState();

  openTray("aiKeySheet", {
    onClose: () => {
      clearTimeout(focusTimer);
      focusTimer = null;
      onSavedCallback = null;
    },
  });

  clearTimeout(focusTimer);
  focusTimer = setTimeout(() => {
    focusTimer = null;
    const input = $("aiKeyInput");
    if (!input || input.closest(".hidden, .tray-occluded")) return;
    input.focus();
  }, 50);
}

/** Bind interactions on `#aiKeySheet`. */
export function initAiKeySheet() {
  bindTrayClose("aiKeySheet", "closeAiKeySheet");

  const input = $("aiKeyInput");
  const toggleBtn = $("aiKeyToggleBtn");

  toggleBtn?.addEventListener("click", () => {
    if (!input) return;
    const nextReveal = input.type === "password";
    input.type = nextReveal ? "text" : "password";
    toggleBtn.textContent = nextReveal ? "Hide" : "Show";
    toggleBtn.setAttribute("aria-pressed", nextReveal ? "true" : "false");
  });

  input?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      $("saveAiKeyBtn")?.click();
    }
  });

  $("saveAiKeyBtn")?.addEventListener("click", () => {
    const val = String(input?.value ?? "").trim();
    if (!val) {
      toast("Paste a Gemini API key or tap Remove");
      input?.focus();
      return;
    }

    const res = setGeminiApiKey(val);
    if (!res.ok) {
      toast(res.error);
      return;
    }
    const cb = onSavedCallback;
    closeTray("aiKeySheet");
    toast("Gemini API key saved");
    cb?.({ hasKey: hasGeminiApiKey() });
  });

  $("removeAiKeyBtn")?.addEventListener("click", () => {
    const res = setGeminiApiKey("");
    if (!res.ok) {
      toast(res.error);
      return;
    }
    const cb = onSavedCallback;
    closeTray("aiKeySheet");
    toast("Gemini API key removed");
    cb?.({ hasKey: false });
  });
}
