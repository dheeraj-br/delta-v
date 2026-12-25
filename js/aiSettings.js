/**
 * Dedicated `#aiKeyView` screen controller (local BYOK Gemini API key,
 * Free/Paid grouped model picker, local usage & quota estimator,
 * and structured `#aiDataPreviewSheet` JSON inspector).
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
} from "./ai.js";
import { DEFAULT_GEMINI_MODEL, GEMINI_MODEL_OPTIONS } from "./constants.js";
import { toast } from "./sheets/modalSheets.js";
import { bindTrayClose, openTray } from "./sheets/trayManager.js";
import { getWeeklyReviewSnapshot } from "./store.js";
import { $, esc } from "./utils.js";

const CUSTOM_MODEL_SENTINEL = "__custom__";

const VIEW_IDS = Object.freeze({
  backBtn: "aiKeyBackBtn",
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

let initialized = false;
let isActive = false;
let fetchingModels = false;
let modelAbortController = null;
let dynamicModelOptions = [...GEMINI_MODEL_OPTIONS];
let returnHash = "";
const boundPreviewSheets = new WeakSet();
const boundPreviewCopyBtns = new WeakSet();

let callbacks = {
  onBack: () => {},
  onSettingsChanged: () => {},
};

/** Set the hash destination to return to when tapping `← Back` on `#aiKeyView`. */
export function setAiSettingsReturnHash(hash = "") {
  returnHash = typeof hash === "string" && hash !== "#ai-key" ? hash : "";
}

/** Return the active return hash destination (defaults to Home `""`). */
export function getAiSettingsReturnHash() {
  return returnHash;
}

/** Build pure HTML for the usage & remaining quota readout inside `#aiUsageSummary`. */
export function buildAiUsageSummaryHTML(stats) {
  const s = stats || getAiUsageStats();
  const todayReqs = s.todayRequests || 0;
  const todayTokens = s.todayTotalTokens || 0;
  const totalReqs = s.totalRequests || 0;
  const totalTokens = s.totalTokens || 0;

  const breakdownParts = [];
  if (s.todayInputTokens > 0) {
    breakdownParts.push(`in ${s.todayInputTokens.toLocaleString()}`);
  }
  if (s.todayOutputTokens > 0) {
    breakdownParts.push(`out ${s.todayOutputTokens.toLocaleString()}`);
  }
  if (s.todayThoughtTokens > 0) {
    breakdownParts.push(`thought ${s.todayThoughtTokens.toLocaleString()}`);
  }
  if (s.todayToolTokens > 0) {
    breakdownParts.push(`tool ${s.todayToolTokens.toLocaleString()}`);
  }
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

/** Populate the model `<select>` grouped by Free tier, Paid tier, and Other models. */
function renderModelSelector(selectedModelId) {
  const selectEl = $(VIEW_IDS.modelSelect);
  const customRow = $(VIEW_IDS.customModelRow);
  const customInput = $(VIEW_IDS.customModelInput);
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
    groups.push(
      `<optgroup label="Other models">${otherOpts.join("")}</optgroup>`,
    );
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
}

/** Read whichever model ID is currently selected or typed in the custom model field. */
function readSelectedModelFromUI() {
  const selectEl = $(VIEW_IDS.modelSelect);
  const customInput = $(VIEW_IDS.customModelInput);
  if (!selectEl) return DEFAULT_GEMINI_MODEL;
  if (selectEl.value === CUSTOM_MODEL_SENTINEL) {
    return String(customInput?.value ?? "").trim();
  }
  return selectEl.value;
}

/** Render the local usage & remaining RPD estimate card. */
function renderUsageSection() {
  const container = $(VIEW_IDS.usageSummary);
  if (!container) return;
  const stats = getAiUsageStats();
  const rpdInput = $(VIEW_IDS.rpdLimitInput);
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

/** Sync every input and readout on `#aiKeyView` from current persisted state. */
function syncFormState() {
  const input = $(VIEW_IDS.keyInput);
  const toggleBtn = $(VIEW_IDS.keyToggleBtn);
  const rpdInput = $(VIEW_IDS.rpdLimitInput);
  const refreshBtn = $(VIEW_IDS.modelRefreshBtn);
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
}

/** Cancel any in-flight `GET /v1/models` fetch cleanly. */
function abortModelFetch() {
  if (modelAbortController) {
    modelAbortController.abort();
    modelAbortController = null;
  }
  fetchingModels = false;
  const refreshBtn = $(VIEW_IDS.modelRefreshBtn);
  if (refreshBtn) {
    const inputVal = String($(VIEW_IDS.keyInput)?.value ?? "").trim();
    refreshBtn.disabled = !hasGeminiApiKey() && !inputVal;
    refreshBtn.textContent = "Refresh";
  }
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

/** Bind `#aiKeyView` controls and `#aiDataPreviewSheet` handlers once at startup. */
export function initAiSettingsView({
  onBack = () => {},
  onSettingsChanged = () => {},
} = {}) {
  callbacks = { onBack, onSettingsChanged };
  if (initialized) return;
  initialized = true;

  const input = $(VIEW_IDS.keyInput);
  const toggleBtn = $(VIEW_IDS.keyToggleBtn);
  const selectEl = $(VIEW_IDS.modelSelect);
  const customRow = $(VIEW_IDS.customModelRow);
  const customInput = $(VIEW_IDS.customModelInput);
  const refreshBtn = $(VIEW_IDS.modelRefreshBtn);
  const rpdInput = $(VIEW_IDS.rpdLimitInput);

  $(VIEW_IDS.backBtn)?.addEventListener("click", () => {
    abortModelFetch();
    const dest = returnHash;
    returnHash = "";
    callbacks.onBack(dest);
  });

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
      $(VIEW_IDS.saveBtn)?.click();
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
        refreshBtn.disabled =
          !hasGeminiApiKey() && !String(input?.value ?? "").trim();
        refreshBtn.textContent = "Refresh";
      }
    }
  });

  $(VIEW_IDS.resetUsageBtn)?.addEventListener("click", () => {
    const res = resetAiUsageStats();
    if (!res.ok) {
      toast(res.error);
      return;
    }
    renderUsageSection();
    toast("Usage counters cleared");
  });

  $(VIEW_IDS.saveBtn)?.addEventListener("click", () => {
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

    const hasKey = hasGeminiApiKey();
    toast(hasKey ? "Gemini settings saved" : "Model & limit saved");
    callbacks.onSettingsChanged({ hasKey, model: modelRes.model });
  });

  const viewDataBtn = $(VIEW_IDS.viewDataBtn);
  viewDataBtn?.addEventListener("click", () => {
    openAiDataPreviewSheet({ returnFocusEl: viewDataBtn });
  });
  initAiDataPreviewSheet();
}

/** Activate `#aiKeyView` (`#ai-key`) and refresh all inputs and quota readouts. */
export function activateAiSettingsView() {
  isActive = true;
  syncFormState();
}

/** Deactivate `#aiKeyView` and abort any active model catalog fetch when leaving. */
export function deactivateAiSettingsView() {
  isActive = false;
  abortModelFetch();
}

/** Refresh `#aiKeyView` when currently active (e.g., cross-tab localStorage sync). */
export function refreshAiSettingsView() {
  if (!isActive) return;
  syncFormState();
}
