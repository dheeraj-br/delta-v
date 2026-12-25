/**
 * Controller for `#aiKeySheet` (local BYOK Gemini API key, single model picker,
 * and local request/token usage + optional RPD remaining budget display).
 */

import {
  fetchAvailableGeminiModels,
  getAiUsageStats,
  getDailyRequestLimit,
  getGeminiApiKey,
  getSelectedGeminiModel,
  hasGeminiApiKey,
  normalizeGeminiModelId,
  resetAiUsageStats,
  setDailyRequestLimit,
  setGeminiApiKey,
  setSelectedGeminiModel,
} from "../ai.js";
import { DEFAULT_GEMINI_MODEL, GEMINI_MODEL_OPTIONS } from "../constants.js";
import { $, esc } from "../utils.js";
import { toast } from "./modalSheets.js";
import { bindTrayClose, closeTray, openTray } from "./trayManager.js";

const CUSTOM_MODEL_SENTINEL = "__custom__";

let onSavedCallback = null;
let focusTimer = null;
let dynamicModelOptions = [...GEMINI_MODEL_OPTIONS];
let fetchingModels = false;
let modelAbortController = null;

/** Build pure HTML for the usage & remaining quota readout inside `#aiUsageSummary`. */
export function buildAiUsageSummaryHTML(stats) {
  const s = stats || getAiUsageStats();
  const todayReqs = s.todayRequests || 0;
  const todayTokens = s.todayTotalTokens || 0;
  const totalReqs = s.totalRequests || 0;
  const totalTokens = s.totalTokens || 0;

  const breakdownParts = [];
  if (s.todayInputTokens > 0) breakdownParts.push(`in ${s.todayInputTokens.toLocaleString()}`);
  if (s.todayOutputTokens > 0) breakdownParts.push(`out ${s.todayOutputTokens.toLocaleString()}`);
  if (s.todayThoughtTokens > 0) {
    breakdownParts.push(`thought ${s.todayThoughtTokens.toLocaleString()}`);
  }
  if (s.todayToolTokens > 0) breakdownParts.push(`tool ${s.todayToolTokens.toLocaleString()}`);
  const breakdownHtml =
    breakdownParts.length > 0
      ? `<span class="ai-usage-breakdown">${esc(breakdownParts.join(" · "))}</span>`
      : "";

  let quotaHtml = "";
  if (s.dailyLimit != null && s.dailyLimit > 0) {
    const remaining = Math.max(0, s.dailyLimit - todayReqs);
    const usedPct = Math.min(100, Math.round((todayReqs / s.dailyLimit) * 100));
    quotaHtml = `<div class="ai-quota-box">
      <div class="ai-quota-row">
        <span>Remaining today (est.)</span>
        <strong>${remaining.toLocaleString()} / ${s.dailyLimit.toLocaleString()}</strong>
      </div>
      <div class="data-usage-track" aria-hidden="true">
        <div class="data-usage-fill ai-quota-fill${remaining === 0 ? " is-exhausted" : ""}" style="width:${usedPct}%"></div>
      </div>
    </div>`;
  } else {
    quotaHtml =
      '<p class="ai-usage-note">Enter your AI Studio daily request limit (RPD) below to estimate remaining requests today.</p>';
  }

  let lastCallHtml = "";
  if (s.lastRequestAt && s.lastModel) {
    const timeStr = new Date(s.lastRequestAt).toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
    const lastTok = s.lastUsage?.totalTokens ?? 0;
    lastCallHtml = `<p class="ai-usage-note">Last call: ${esc(s.lastModel)} · ${lastTok.toLocaleString()} tokens (${esc(timeStr)})</p>`;
  }

  const rateLimitHtml = s.lastRateLimitAt
    ? `<p class="ai-usage-note is-warn">Last 429 rate limit hit at ${esc(
        new Date(s.lastRateLimitAt).toLocaleTimeString(undefined, {
          hour: "numeric",
          minute: "2-digit",
        }),
      )}</p>`
    : "";

  return `<div class="ai-usage-stats-grid">
      <div class="ai-usage-stat">
        <span class="ai-usage-label">Today (${esc(s.pacificDay)} PT)</span>
        <strong class="ai-usage-val">${todayReqs.toLocaleString()} req · ${todayTokens.toLocaleString()} tok</strong>
        ${breakdownHtml}
      </div>
      <div class="ai-usage-stat">
        <span class="ai-usage-label">All-time (this browser)</span>
        <strong class="ai-usage-val">${totalReqs.toLocaleString()} req · ${totalTokens.toLocaleString()} tok</strong>
      </div>
    </div>
    ${quotaHtml}
    ${lastCallHtml}
    ${rateLimitHtml}`;
}

/** Populate `#aiModelSelect` options and synchronize custom model input visibility. */
function renderModelSelector(selectedModelId) {
  const selectEl = $("aiModelSelect");
  const customRow = $("aiCustomModelRow");
  const customInput = $("aiCustomModelInput");
  if (!selectEl) return;

  const modelId = normalizeGeminiModelId(selectedModelId);
  const inOptions = dynamicModelOptions.some((m) => m.id === modelId);

  selectEl.innerHTML = `${dynamicModelOptions
    .map(
      (opt) =>
        `<option value="${esc(opt.id)}">${esc(opt.label || opt.id)}</option>`,
    )
    .join("")}<option value="${CUSTOM_MODEL_SENTINEL}">Custom model ID…</option>`;

  if (inOptions) {
    selectEl.value = modelId;
    customRow?.classList.add("hidden");
    if (customInput) customInput.value = "";
  } else {
    selectEl.value = CUSTOM_MODEL_SENTINEL;
    customRow?.classList.remove("hidden");
    if (customInput) customInput.value = modelId;
  }
}

/** Refresh usage, quota, key mask, and model controls inside `#aiKeySheet`. */
function syncAiKeySheetState() {
  const input = $("aiKeyInput");
  const toggleBtn = $("aiKeyToggleBtn");
  const removeBtn = $("removeAiKeyBtn");
  const rpdInput = $("aiRpdLimitInput");
  const refreshBtn = $("aiModelRefreshBtn");
  const existing = getGeminiApiKey();
  const savedLimit = getDailyRequestLimit();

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
  if (refreshBtn) {
    refreshBtn.disabled = fetchingModels || !existing;
    refreshBtn.textContent = fetchingModels ? "…" : "Refresh";
  }
  if (rpdInput) {
    rpdInput.value = savedLimit != null ? String(savedLimit) : "";
  }

  renderModelSelector(getSelectedGeminiModel());
  renderUsageSection();
}

/** Refresh `#aiUsageSummary` using live `localStorage` usage and current RPD input. */
function renderUsageSection() {
  const container = $("aiUsageSummary");
  if (!container) return;
  const stats = getAiUsageStats();
  const rpdInput = $("aiRpdLimitInput");
  if (rpdInput) {
    const raw = String(rpdInput.value ?? "").trim();
    if (raw) {
      const parsed = Number(raw);
      if (Number.isInteger(parsed) && parsed >= 1) {
        stats.dailyLimit = parsed;
        stats.remainingToday = Math.max(0, parsed - stats.todayRequests);
      }
    } else {
      stats.dailyLimit = null;
      stats.remainingToday = null;
    }
  }
  container.innerHTML = buildAiUsageSummaryHTML(stats);
}

/** Resolve the currently chosen model ID from `#aiModelSelect` or `#aiCustomModelInput`. */
function readSelectedModelFromUI() {
  const selectEl = $("aiModelSelect");
  const customInput = $("aiCustomModelInput");
  if (!selectEl) return DEFAULT_GEMINI_MODEL;
  if (selectEl.value === CUSTOM_MODEL_SENTINEL) {
    return String(customInput?.value ?? "").trim();
  }
  return selectEl.value;
}

/** Open the local Gemini API key, model, and usage sheet. */
export function openGeminiApiKeySheet({ onSaved = null } = {}) {
  onSavedCallback = onSaved;
  syncAiKeySheetState();

  openTray("aiKeySheet", {
    onClose: () => {
      clearTimeout(focusTimer);
      focusTimer = null;
      if (modelAbortController) {
        modelAbortController.abort();
        modelAbortController = null;
      }
      fetchingModels = false;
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

/** Refresh the `#aiUsageSummary` live if the sheet is open. */
export function refreshAiKeyUsageUI() {
  const sheet = $("aiKeySheet");
  if (!sheet || sheet.classList.contains("hidden")) return;
  renderUsageSection();
}

/** Bind interactions on `#aiKeySheet`. */
export function initAiKeySheet() {
  bindTrayClose("aiKeySheet", "closeAiKeySheet");

  const input = $("aiKeyInput");
  const toggleBtn = $("aiKeyToggleBtn");
  const selectEl = $("aiModelSelect");
  const customRow = $("aiCustomModelRow");
  const customInput = $("aiCustomModelInput");
  const refreshBtn = $("aiModelRefreshBtn");
  const rpdInput = $("aiRpdLimitInput");

  toggleBtn?.addEventListener("click", () => {
    if (!input) return;
    const nextReveal = input.type === "password";
    input.type = nextReveal ? "text" : "password";
    toggleBtn.textContent = nextReveal ? "Hide" : "Show";
    toggleBtn.setAttribute("aria-pressed", nextReveal ? "true" : "false");
  });

  input?.addEventListener("input", () => {
    if (!refreshBtn) return;
    refreshBtn.disabled = fetchingModels || !String(input.value ?? "").trim();
  });

  input?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      $("saveAiKeyBtn")?.click();
    }
  });

  selectEl?.addEventListener("change", () => {
    const isCustom = selectEl.value === CUSTOM_MODEL_SENTINEL;
    customRow?.classList.toggle("hidden", !isCustom);
    if (isCustom) {
      customInput?.focus();
    }
  });

  rpdInput?.addEventListener("input", () => {
    renderUsageSection();
  });

  refreshBtn?.addEventListener("click", async () => {
    if (fetchingModels) return;
    const typedKey = String(input?.value ?? "").trim();
    if (typedKey && typedKey !== getGeminiApiKey()) {
      const saved = setGeminiApiKey(typedKey);
      if (!saved.ok) {
        toast(saved.error);
        return;
      }
    }
    if (!hasGeminiApiKey()) {
      toast("Paste your Gemini API key first");
      return;
    }

    fetchingModels = true;
    refreshBtn.disabled = true;
    refreshBtn.textContent = "…";
    modelAbortController = new AbortController();

    try {
      const currentVal = readSelectedModelFromUI() || getSelectedGeminiModel();
      const models = await fetchAvailableGeminiModels({
        signal: modelAbortController.signal,
      });
      dynamicModelOptions = models;
      renderModelSelector(currentVal);
      toast(`Loaded ${models.length} models`);
    } catch (err) {
      if (err?.name !== "AbortError") {
        toast(err?.message || "Could not refresh models");
      }
    } finally {
      modelAbortController = null;
      fetchingModels = false;
      if (refreshBtn) {
        refreshBtn.disabled = !hasGeminiApiKey() && !String(input?.value ?? "").trim();
        refreshBtn.textContent = "Refresh";
      }
    }
  });

  $("resetAiUsageBtn")?.addEventListener("click", () => {
    const res = resetAiUsageStats();
    if (!res.ok) {
      toast(res.error);
      return;
    }
    renderUsageSection();
    toast("Usage counters cleared");
  });

  $("saveAiKeyBtn")?.addEventListener("click", () => {
    const keyVal = String(input?.value ?? "").trim();
    const chosenModel = readSelectedModelFromUI();
    if (selectEl?.value === CUSTOM_MODEL_SENTINEL && !chosenModel) {
      toast("Enter a model ID or choose one from the list");
      customInput?.focus();
      return;
    }

    const limitRes = setDailyRequestLimit(rpdInput?.value ?? "");
    if (!limitRes.ok) {
      toast(limitRes.error);
      rpdInput?.focus();
      return;
    }

    const modelRes = setSelectedGeminiModel(chosenModel || DEFAULT_GEMINI_MODEL);
    if (!modelRes.ok) {
      toast(modelRes.error);
      return;
    }

    const keyRes = setGeminiApiKey(keyVal);
    if (!keyRes.ok) {
      toast(keyRes.error);
      return;
    }

    const cb = onSavedCallback;
    closeTray("aiKeySheet");
    toast(keyRes.hasKey ? "Gemini settings saved" : "Model & limit saved");
    cb?.({ hasKey: hasGeminiApiKey(), model: modelRes.model });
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
    cb?.({ hasKey: false, model: getSelectedGeminiModel() });
  });
}
