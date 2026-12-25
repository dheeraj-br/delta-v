/**
 * Controller for `#aiKeySheet` (local BYOK Gemini API key, single model picker,
 * and local request/token usage + optional RPD remaining budget display).
 */

import {
  buildCompactWeeklyPayload,
  classifyGeminiModelTier,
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
import { getWeeklyReviewSnapshot } from "../store.js";
import { $, esc } from "../utils.js";
import { toast } from "./modalSheets.js";
import { bindTrayClose, closeTray, openTray } from "./trayManager.js";

const CUSTOM_MODEL_SENTINEL = "__custom__";

const SHEET_IDS = Object.freeze({
  keyInput: "aiKeyInput",
  keyToggleBtn: "aiKeyToggleBtn",
  modelSelect: "aiModelSelect",
  modelRefreshBtn: "aiModelRefreshBtn",
  customModelRow: "aiCustomModelRow",
  customModelInput: "aiCustomModelInput",
  usageSummary: "aiUsageSummary",
  rpdLimitInput: "aiRpdLimitInput",
  resetUsageBtn: "resetAiUsageBtn",
  saveBtn: "saveAiKeyBtn",
  viewDataBtn: "viewAiDataBtn",
});

export const REVIEW_MODEL_IDS = Object.freeze({
  keyInput: "reviewAiKeyInput",
  keyToggleBtn: "reviewAiKeyToggleBtn",
  modelSelect: "reviewAiModelSelect",
  modelRefreshBtn: "reviewAiModelRefreshBtn",
  customModelRow: "reviewAiCustomModelRow",
  customModelInput: "reviewAiCustomModelInput",
  usageSummary: "reviewAiUsageSummary",
  rpdLimitInput: "reviewAiRpdLimitInput",
  resetUsageBtn: "reviewResetAiUsageBtn",
  saveBtn: "reviewAiSaveBtn",
  viewDataBtn: "reviewAiDataBtn",
});

let onSavedCallback = null;
let focusTimer = null;
let dynamicModelOptions = [...GEMINI_MODEL_OPTIONS];
let sheetController = null;
const modelSelectorsRegistry = new Set();
const boundPreviewSheets = new WeakSet();
const boundPreviewCopyBtns = new WeakSet();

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

/**
 * Build a reusable Gemini API key, model, and usage controller bound to a
 * concrete set of DOM element IDs (shared by `#aiKeySheet` and `#reviewModelPanel`).
 */
export function createGeminiSettingsController(
  ids,
  { onAfterSave = null } = {},
) {
  let fetchingModels = false;
  let modelAbortController = null;

  const renderModelSelector = (selectedModelId) => {
    const selectEl = $(ids.modelSelect);
    const customRow = $(ids.customModelRow);
    const customInput = $(ids.customModelInput);
    if (!selectEl) return;

    const modelId = normalizeGeminiModelId(selectedModelId);
    const inOptions = dynamicModelOptions.some((m) => m.id === modelId);

    const freeOpts = [];
    const paidOpts = [];
    const otherOpts = [];
    for (const opt of dynamicModelOptions) {
      const tier = opt.tier || classifyGeminiModelTier(opt.id);
      const optionHtml = `<option value="${esc(opt.id)}">${esc(opt.label || opt.id)}</option>`;
      if (tier === "paid") paidOpts.push(optionHtml);
      else if (tier === "free") freeOpts.push(optionHtml);
      else otherOpts.push(optionHtml);
    }

    const groups = [];
    if (freeOpts.length > 0) {
      groups.push(`<optgroup label="Free tier">${freeOpts.join("")}</optgroup>`);
    }
    if (paidOpts.length > 0) {
      groups.push(`<optgroup label="Paid tier">${paidOpts.join("")}</optgroup>`);
    }
    if (otherOpts.length > 0) {
      groups.push(`<optgroup label="Other models">${otherOpts.join("")}</optgroup>`);
    }
    groups.push(
      `<option value="${CUSTOM_MODEL_SENTINEL}">Custom model ID…</option>`,
    );

    selectEl.innerHTML = groups.join("");

    if (inOptions) {
      selectEl.value = modelId;
      customRow?.classList.add("hidden");
      if (customInput) customInput.value = "";
    } else {
      selectEl.value = CUSTOM_MODEL_SENTINEL;
      customRow?.classList.remove("hidden");
      if (customInput) customInput.value = modelId;
    }
  };

  const renderUsageSection = () => {
    const container = $(ids.usageSummary);
    if (!container) return;
    const stats = getAiUsageStats();
    const rpdInput = $(ids.rpdLimitInput);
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
  };

  const readSelectedModelFromUI = () => {
    const selectEl = $(ids.modelSelect);
    const customInput = $(ids.customModelInput);
    if (!selectEl) return DEFAULT_GEMINI_MODEL;
    if (selectEl.value === CUSTOM_MODEL_SENTINEL) {
      return String(customInput?.value ?? "").trim();
    }
    return selectEl.value;
  };

  const sync = () => {
    const input = $(ids.keyInput);
    const toggleBtn = $(ids.keyToggleBtn);
    const rpdInput = $(ids.rpdLimitInput);
    const refreshBtn = $(ids.modelRefreshBtn);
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
    if (refreshBtn) {
      refreshBtn.disabled = fetchingModels || !existing;
      refreshBtn.textContent = fetchingModels ? "…" : "Refresh";
    }
    if (rpdInput) {
      rpdInput.value = savedLimit != null ? String(savedLimit) : "";
    }

    renderModelSelector(getSelectedGeminiModel());
    renderUsageSection();
  };

  const abortModelFetch = () => {
    if (modelAbortController) {
      modelAbortController.abort();
      modelAbortController = null;
    }
    fetchingModels = false;
    const refreshBtn = $(ids.modelRefreshBtn);
    if (refreshBtn) {
      const inputVal = String($(ids.keyInput)?.value ?? "").trim();
      refreshBtn.disabled = !hasGeminiApiKey() && !inputVal;
      refreshBtn.textContent = "Refresh";
    }
  };

  const bind = () => {
    const input = $(ids.keyInput);
    const toggleBtn = $(ids.keyToggleBtn);
    const selectEl = $(ids.modelSelect);
    const customRow = $(ids.customModelRow);
    const customInput = $(ids.customModelInput);
    const refreshBtn = $(ids.modelRefreshBtn);
    const rpdInput = $(ids.rpdLimitInput);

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
        $(ids.saveBtn)?.click();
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
        const currentVal =
          readSelectedModelFromUI() || getSelectedGeminiModel();
        const models = await fetchAvailableGeminiModels({
          signal: modelAbortController.signal,
        });
        dynamicModelOptions = models;
        for (const refreshSelector of modelSelectorsRegistry) {
          refreshSelector(currentVal);
        }
        toast(`Loaded ${models.length} models`);
      } catch (err) {
        if (err?.name !== "AbortError") {
          toast(err?.message || "Could not refresh models");
        }
      } finally {
        modelAbortController = null;
        fetchingModels = false;
        if (refreshBtn) {
          refreshBtn.disabled =
            !hasGeminiApiKey() && !String(input?.value ?? "").trim();
          refreshBtn.textContent = "Refresh";
        }
      }
    });

    $(ids.resetUsageBtn)?.addEventListener("click", () => {
      const res = resetAiUsageStats();
      if (!res.ok) {
        toast(res.error);
        return;
      }
      renderUsageSection();
      toast("Usage counters cleared");
    });

    $(ids.saveBtn)?.addEventListener("click", () => {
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

      const modelRes = setSelectedGeminiModel(
        chosenModel || DEFAULT_GEMINI_MODEL,
      );
      if (!modelRes.ok) {
        toast(modelRes.error);
        return;
      }

      const keyRes = setGeminiApiKey(keyVal);
      if (!keyRes.ok) {
        toast(keyRes.error);
        return;
      }

      onAfterSave?.({ hasKey: hasGeminiApiKey(), model: modelRes.model });
    });

    const viewDataBtn = $(ids.viewDataBtn);
    viewDataBtn?.addEventListener("click", () => {
      openAiDataPreviewSheet({ returnFocusEl: viewDataBtn });
    });
    initAiDataPreviewSheet();
  };

  modelSelectorsRegistry.add((preferredId) => {
    const cur = readSelectedModelFromUI() || preferredId || getSelectedGeminiModel();
    renderModelSelector(cur);
  });

  return {
    sync,
    refreshUsage: renderUsageSection,
    abortModelFetch,
    bind,
  };
}

function ensureSheetController() {
  if (!sheetController) {
    sheetController = createGeminiSettingsController(SHEET_IDS, {
      onAfterSave: ({ hasKey, model }) => {
        const cb = onSavedCallback;
        closeTray("aiKeySheet");
        toast(hasKey ? "Gemini settings saved" : "Model & limit saved");
        cb?.({ hasKey, model });
      },
    });
  }
  return sheetController;
}

/** Open the local Gemini API key, model, and usage sheet. */
export function openGeminiApiKeySheet({ onSaved = null } = {}) {
  onSavedCallback = onSaved;
  const controller = ensureSheetController();
  controller.sync();

  openTray("aiKeySheet", {
    onClose: () => {
      clearTimeout(focusTimer);
      focusTimer = null;
      controller.abortModelFetch();
      onSavedCallback = null;
    },
  });

  clearTimeout(focusTimer);
  focusTimer = setTimeout(() => {
    focusTimer = null;
    const input = $(SHEET_IDS.keyInput);
    if (!input || input.closest(".hidden, .tray-occluded")) return;
    input.focus();
  }, 50);
}

/** Build formatted and compact JSON representations of the 7-day AI payload. */
export function getFormattedAiDataPreview(nowMs = Date.now()) {
  const snapshot = getWeeklyReviewSnapshot(nowMs);
  const payload = buildCompactWeeklyPayload(snapshot);
  const compact = JSON.stringify(payload);
  const pretty = JSON.stringify(payload, null, 2);
  return { snapshot, payload, compact, pretty };
}

/** Open `#aiDataPreviewSheet` displaying the exact structured 7-day data sent to Gemini. */
export function openAiDataPreviewSheet({ returnFocusEl = null } = {}) {
  const { snapshot, compact, pretty } = getFormattedAiDataPreview();
  const metaEl = $("aiDataPreviewMeta");
  const preEl = $("aiDataPreviewPre");
  const bytes = new TextEncoder().encode(compact).length;
  const kb = (bytes / 1024).toFixed(1);
  const approxTokens = Math.ceil(bytes / 4);
  const taskCount = snapshot?.items?.length || 0;
  const cardCount = snapshot?.cards?.length || 0;
  const habitCount = snapshot?.habits?.length || 0;

  if (metaEl) {
    metaEl.textContent =
      `${snapshot.startDay} to ${snapshot.endDay} · ` +
      `${taskCount} task group${taskCount === 1 ? "" : "s"} · ` +
      `${cardCount} card${cardCount === 1 ? "" : "s"} · ` +
      `${habitCount} habit${habitCount === 1 ? "" : "s"} · ` +
      `~${approxTokens.toLocaleString()} tokens (${kb} KB sent)`;
  }
  if (preEl) {
    preEl.textContent = pretty;
  }
  openTray("aiDataPreviewSheet", { returnFocusEl });
}

/** Bind close and copy handlers on `#aiDataPreviewSheet` once per DOM instance. */
function initAiDataPreviewSheet() {
  const sheet = $("aiDataPreviewSheet");
  if (sheet && !boundPreviewSheets.has(sheet)) {
    boundPreviewSheets.add(sheet);
    bindTrayClose("aiDataPreviewSheet", "closeAiDataPreviewSheet");
  }
  const copyBtn = $("copyAiDataPreviewBtn");
  if (copyBtn && !boundPreviewCopyBtns.has(copyBtn)) {
    boundPreviewCopyBtns.add(copyBtn);
    copyBtn.addEventListener("click", async () => {
      const text = $("aiDataPreviewPre")?.textContent || "";
      if (!text) return;
      try {
        await navigator.clipboard?.writeText?.(text);
        toast("AI data copied");
      } catch {
        toast("Could not copy AI data");
      }
    });
  }
}

/** Bind interactions on `#aiKeySheet` and `#aiDataPreviewSheet`. */
export function initAiKeySheet() {
  bindTrayClose("aiKeySheet", "closeAiKeySheet");
  initAiDataPreviewSheet();
  ensureSheetController().bind();
}

/** Create and configure the inline `#reviewModelPanel` Gemini settings controller. */
export function createReviewModelSettingsController({
  onSettingsChanged = () => {},
} = {}) {
  const controller = createGeminiSettingsController(REVIEW_MODEL_IDS, {
    onAfterSave: (payload) => {
      controller.sync();
      toast(payload.hasKey ? "Gemini settings saved" : "Model & limit saved");
      onSettingsChanged(payload);
    },
  });
  return controller;
}
