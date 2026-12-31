/**
 * Dedicated `#aiKeyView` screen controller:
 * - Multi-key dropdown (add named keys, switch active key, inline edit & delete with confirm)
 * - Clean model selector without tier tags or refresh button
 * - Minimal usage & RPD quota tracker + full-screen `#aiDataPreviewSheet` JSON viewer
 */

import {
  addGeminiApiKey,
  buildCompactWeeklyPayload,
  deleteGeminiApiKey,
  getActiveGeminiApiKeyEntry,
  getActiveGeminiApiKeyId,
  getAiUsageStats,
  getDailyRequestLimit,
  getGeminiApiKeys,
  getSelectedGeminiModel,
  hasGeminiApiKey,
  normalizeGeminiModelId,
  resetAiUsageStats,
  setActiveGeminiApiKey,
  setDailyRequestLimit,
  setSelectedGeminiModel,
  updateGeminiApiKey,
} from "./ai.js";
import { DEFAULT_GEMINI_MODEL, GEMINI_MODEL_OPTIONS } from "./constants.js";
import { askConfirm, toast } from "./sheets/modalSheets.js";
import { bindTrayClose, openTray } from "./sheets/trayManager.js";
import { getWeeklyReviewSnapshot } from "./store.js";
import { $, esc } from "./utils.js";

const CUSTOM_MODEL_SENTINEL = "__custom__";

const VIEW_IDS = Object.freeze({
  backBtn: "aiKeyBackBtn",
  saveBtn: "saveAiKeyBtn",
  dropdown: "aiKeyDropdown",
  dropdownBtn: "aiKeyDropdownBtn",
  dropdownLabel: "aiKeyDropdownLabel",
  dropdownPanel: "aiKeyDropdownPanel",
  optionsList: "aiKeyOptionsList",
  newNameInput: "aiKeyNewNameInput",
  newKeyInput: "aiKeyNewInput",
  newKeyToggleBtn: "aiKeyNewToggleBtn",
  addKeyBtn: "aiKeyAddBtn",
  modelSelect: "aiModelSelect",
  customModelRow: "aiCustomModelRow",
  customModelInput: "aiCustomModelInput",
  usageInfoBtn: "aiUsageInfoBtn",
  usageInfoNote: "aiUsageInfoNote",
  usageSummary: "aiUsageSummary",
  rpdLimitInput: "aiRpdLimitInput",
  resetUsageBtn: "resetAiUsageBtn",
  viewDataBtn: "viewAiDataBtn",
});

let initialized = false;
let isActive = false;
let isDropdownOpen = false;
let isUsageInfoOpen = false;
let editingKeyId = null;
let editingRevealSecret = false;
let isDeletingKey = false;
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

/** Mask an API key for compact display inside saved key options. */
function maskApiKey(rawKey) {
  const key = String(rawKey ?? "").trim();
  if (!key) return "";
  if (key.length <= 10) return "••••";
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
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
  }

  let lastCallHtml = "";
  if (s.lastRequestAt && s.lastModel) {
    const timeStr = new Date(s.lastRequestAt).toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
    const lastTok = s.lastUsage?.totalTokens ?? 0;
    lastCallHtml = `<p class="ai-usage-note">Last: ${esc(s.lastModel)} · ${lastTok.toLocaleString()} tok (${esc(timeStr)})</p>`;
  }

  const rateLimitHtml = s.lastRateLimitAt
    ? `<p class="ai-usage-note is-warn">429 rate limit hit at ${esc(
        new Date(s.lastRateLimitAt).toLocaleTimeString(undefined, {
          hour: "numeric",
          minute: "2-digit",
        }),
      )}</p>`
    : "";

  return `<div class="ai-usage-stats-grid">
      <div class="ai-usage-stat">
        <div class="ai-usage-stat-head">
          <span class="ai-usage-label">Today</span>
          <span class="ai-usage-sub">${esc(s.pacificDay)} · PT</span>
        </div>
        <strong class="ai-usage-val">${todayReqs.toLocaleString()} req · ${todayTokens.toLocaleString()} tok</strong>
        ${breakdownHtml}
      </div>
      <div class="ai-usage-stat">
        <div class="ai-usage-stat-head">
          <span class="ai-usage-label">All-time</span>
          <span class="ai-usage-sub">Browser</span>
        </div>
        <strong class="ai-usage-val">${totalReqs.toLocaleString()} req · ${totalTokens.toLocaleString()} tok</strong>
      </div>
    </div>
    ${quotaHtml}
    ${lastCallHtml}
    ${rateLimitHtml}`;
}

/** Build HTML for the saved API keys list inside `#aiKeyOptionsList`. */
export function buildApiKeyOptionsHTML(
  keys = getGeminiApiKeys(),
  activeId = getActiveGeminiApiKeyId(),
  { editId = null, revealEditSecret = false } = {},
) {
  if (!Array.isArray(keys) || keys.length === 0) {
    return "";
  }

  return keys
    .map((entry) => {
      const isSelected = entry.id === activeId;
      const isEditing = entry.id === editId;

      if (isEditing) {
        return `<div class="ai-key-option is-editing${isSelected ? " is-active" : ""}" data-key-id="${esc(entry.id)}">
          <div class="ai-key-edit-form">
            <input
              class="ai-field-input"
              type="text"
              data-edit-field="name"
              autocomplete="off"
              spellcheck="false"
              maxlength="60"
              value="${esc(entry.name)}"
              placeholder="Key name"
              aria-label="Edit API key name"
            />
            <div class="ai-key-secret-row">
              <input
                class="ai-field-input"
                type="${revealEditSecret ? "text" : "password"}"
                data-edit-field="key"
                autocomplete="off"
                spellcheck="false"
                value="${esc(entry.key)}"
                placeholder="Paste Google AI Studio key..."
                aria-label="Edit API key value"
              />
              <button
                class="ai-secret-toggle"
                type="button"
                data-key-action="toggle-edit-secret"
                aria-pressed="${revealEditSecret ? "true" : "false"}"
              >${revealEditSecret ? "Hide" : "Show"}</button>
            </div>
            <div class="ai-key-edit-actions">
              <button
                class="ai-key-del-btn"
                type="button"
                data-key-action="delete"
                data-key-id="${esc(entry.id)}"
              >Delete</button>
              <div class="ai-key-edit-right">
                <button
                  class="ai-key-cancel-btn"
                  type="button"
                  data-key-action="cancel-edit"
                >Cancel</button>
                <button
                  class="ai-pill-save-btn"
                  type="button"
                  data-key-action="save-edit"
                  data-key-id="${esc(entry.id)}"
                >Save</button>
              </div>
            </div>
          </div>
        </div>`;
      }

      return `<div class="ai-key-option${isSelected ? " is-active" : ""}" data-key-id="${esc(entry.id)}">
        <button
          class="ai-key-option-main"
          type="button"
          data-key-action="select"
          data-key-id="${esc(entry.id)}"
          aria-pressed="${isSelected ? "true" : "false"}"
        >
          <span class="ai-key-option-dot" aria-hidden="true"></span>
          <span class="ai-key-option-text">
            <span class="ai-key-option-name">${esc(entry.name)}</span>
            <span class="ai-key-option-mask">${esc(maskApiKey(entry.key))}</span>
          </span>
        </button>
        <div class="ai-key-option-actions">
          <button
            class="ai-key-del-btn"
            type="button"
            data-key-action="delete"
            data-key-id="${esc(entry.id)}"
          >Delete</button>
          <button
            class="ai-key-edit-btn"
            type="button"
            data-key-action="edit"
            data-key-id="${esc(entry.id)}"
          >Edit</button>
        </div>
      </div>`;
    })
    .join("");
}

/** Render the API key dropdown trigger label, expanded panel state, and options list. */
function renderKeyDropdown() {
  const dropdown = $(VIEW_IDS.dropdown);
  const triggerBtn = $(VIEW_IDS.dropdownBtn);
  const labelEl = $(VIEW_IDS.dropdownLabel);
  const panelEl = $(VIEW_IDS.dropdownPanel);
  const optionsEl = $(VIEW_IDS.optionsList);

  const keys = getGeminiApiKeys();
  const activeEntry = getActiveGeminiApiKeyEntry();
  if (editingKeyId && !keys.some((k) => k.id === editingKeyId)) {
    editingKeyId = null;
    editingRevealSecret = false;
  }

  if (labelEl) {
    if (activeEntry) {
      labelEl.textContent = activeEntry.name;
      labelEl.classList.remove("is-empty");
    } else if (keys.length > 0) {
      labelEl.textContent = "Select API key";
      labelEl.classList.add("is-empty");
    } else {
      labelEl.textContent = "Not configured";
      labelEl.classList.add("is-empty");
    }
  }

  dropdown?.classList.toggle("is-open", isDropdownOpen);
  if (triggerBtn) {
    triggerBtn.setAttribute("aria-expanded", String(isDropdownOpen));
  }
  panelEl?.classList.toggle("hidden", !isDropdownOpen);

  if (optionsEl) {
    const html = buildApiKeyOptionsHTML(keys, activeEntry?.id ?? null, {
      editId: editingKeyId,
      revealEditSecret: editingRevealSecret,
    });
    optionsEl.innerHTML = html;
    optionsEl.classList.toggle("hidden", !html);
  }
}

/** Populate the model `<select>` with clean model names only. */
function renderModelSelector(selectedModelId) {
  const selectEl = $(VIEW_IDS.modelSelect);
  const customRow = $(VIEW_IDS.customModelRow);
  const customInput = $(VIEW_IDS.customModelInput);
  if (!selectEl) return;

  const modelId = normalizeGeminiModelId(selectedModelId);
  const inOptions = GEMINI_MODEL_OPTIONS.some((m) => m.id === modelId);

  const optionsHtml = GEMINI_MODEL_OPTIONS.map(
    (opt) => `<option value="${esc(opt.id)}">${esc(opt.label)}</option>`,
  );
  optionsHtml.push(
    `<option value="${CUSTOM_MODEL_SENTINEL}">Custom model ID…</option>`,
  );

  selectEl.innerHTML = optionsHtml.join("");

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

/** Render the local usage & remaining RPD estimate section. */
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

/** Sync usage info toggle state. */
function renderUsageInfoToggle() {
  const infoBtn = $(VIEW_IDS.usageInfoBtn);
  const infoNote = $(VIEW_IDS.usageInfoNote);
  infoBtn?.classList.toggle("is-active", isUsageInfoOpen);
  infoBtn?.setAttribute("aria-expanded", String(isUsageInfoOpen));
  infoNote?.classList.toggle("hidden", !isUsageInfoOpen);
}

/** Sync every input and readout on `#aiKeyView` from current persisted state. */
function syncFormState() {
  const newNameInput = $(VIEW_IDS.newNameInput);
  const newKeyInput = $(VIEW_IDS.newKeyInput);
  const newKeyToggleBtn = $(VIEW_IDS.newKeyToggleBtn);
  const rpdInput = $(VIEW_IDS.rpdLimitInput);
  const savedLimit = getDailyRequestLimit();

  if (newNameInput) newNameInput.value = "";
  if (newKeyInput) {
    newKeyInput.type = "password";
    newKeyInput.value = "";
  }
  if (newKeyToggleBtn) {
    newKeyToggleBtn.textContent = "Show";
    newKeyToggleBtn.setAttribute("aria-pressed", "false");
  }
  if (rpdInput) {
    rpdInput.value = savedLimit != null ? String(savedLimit) : "";
  }

  renderKeyDropdown();
  renderModelSelector(getSelectedGeminiModel());
  renderUsageInfoToggle();
  renderUsageSection();
}

/** Build formatted and compact JSON representations of the 7-day AI payload. */
export function getFormattedAiDataPreview(nowMs = Date.now()) {
  const snapshot = getWeeklyReviewSnapshot(nowMs);
  const payload = buildCompactWeeklyPayload(snapshot);
  const compact = JSON.stringify(payload);
  const pretty = JSON.stringify(payload, null, 2);
  return { snapshot, payload, compact, pretty };
}

/** Open full-screen edge-to-edge `#aiDataPreviewSheet` showing the structured JSON payload. */
export function openAiDataPreviewSheet({ returnFocusEl = null } = {}) {
  const { pretty } = getFormattedAiDataPreview();
  const preEl = $("aiDataPreviewPre");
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

/** Handle adding a new key from the dropdown's inline inputs. */
function handleAddNewKey({ closeDropdownOnSave = true } = {}) {
  const nameInput = $(VIEW_IDS.newNameInput);
  const keyInput = $(VIEW_IDS.newKeyInput);
  const toggleBtn = $(VIEW_IDS.newKeyToggleBtn);

  const nameVal = String(nameInput?.value ?? "").trim();
  const keyVal = String(keyInput?.value ?? "").trim();
  const res = addGeminiApiKey({ name: nameVal, key: keyVal, activate: true });
  if (!res.ok) {
    toast(res.error);
    keyInput?.focus?.();
    return false;
  }

  if (nameInput) nameInput.value = "";
  if (keyInput) {
    keyInput.value = "";
    keyInput.type = "password";
  }
  if (toggleBtn) {
    toggleBtn.textContent = "Show";
    toggleBtn.setAttribute("aria-pressed", "false");
  }
  if (closeDropdownOnSave) {
    isDropdownOpen = false;
  }
  renderKeyDropdown();
  callbacks.onSettingsChanged({
    hasKey: hasGeminiApiKey(),
    model: getSelectedGeminiModel(),
  });
  toast(`Added ${res.entry.name}`);
  return true;
}

/** Bind `#aiKeyView` controls and `#aiDataPreviewSheet` handlers once at startup. */
export function initAiSettingsView({
  onBack = () => {},
  onSettingsChanged = () => {},
} = {}) {
  callbacks = { onBack, onSettingsChanged };
  if (initialized) return;
  initialized = true;

  const newNameInput = $(VIEW_IDS.newNameInput);
  const newKeyInput = $(VIEW_IDS.newKeyInput);
  const newKeyToggleBtn = $(VIEW_IDS.newKeyToggleBtn);
  const optionsListEl = $(VIEW_IDS.optionsList);
  const selectEl = $(VIEW_IDS.modelSelect);
  const customRow = $(VIEW_IDS.customModelRow);
  const customInput = $(VIEW_IDS.customModelInput);
  const rpdInput = $(VIEW_IDS.rpdLimitInput);

  $(VIEW_IDS.backBtn)?.addEventListener("click", () => {
    const dest = returnHash;
    returnHash = "";
    callbacks.onBack(dest);
  });

  $(VIEW_IDS.dropdownBtn)?.addEventListener("click", () => {
    isDropdownOpen = !isDropdownOpen;
    if (!isDropdownOpen) {
      editingKeyId = null;
      editingRevealSecret = false;
    }
    renderKeyDropdown();
  });

  newKeyToggleBtn?.addEventListener("click", () => {
    if (!newKeyInput) return;
    const nextReveal = newKeyInput.type === "password";
    newKeyInput.type = nextReveal ? "text" : "password";
    newKeyToggleBtn.textContent = nextReveal ? "Hide" : "Show";
    newKeyToggleBtn.setAttribute("aria-pressed", nextReveal ? "true" : "false");
  });

  $(VIEW_IDS.addKeyBtn)?.addEventListener("click", () => {
    handleAddNewKey();
  });

  newNameInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      newKeyInput?.focus?.();
    }
  });

  newKeyInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleAddNewKey();
    }
  });

  optionsListEl?.addEventListener("click", async (e) => {
    const actionEl = e.target?.closest?.("[data-key-action]");
    if (!actionEl) return;
    const action = actionEl.getAttribute("data-key-action");
    const keyId = actionEl.getAttribute("data-key-id");

    if (action === "select" && keyId) {
      const res = setActiveGeminiApiKey(keyId);
      if (!res.ok) {
        toast(res.error);
        return;
      }
      editingKeyId = null;
      editingRevealSecret = false;
      isDropdownOpen = false;
      renderKeyDropdown();
      callbacks.onSettingsChanged({
        hasKey: hasGeminiApiKey(),
        model: getSelectedGeminiModel(),
      });
      toast(`Using ${res.entry.name}`);
      return;
    }

    if (action === "edit" && keyId) {
      editingKeyId = keyId;
      editingRevealSecret = false;
      renderKeyDropdown();
      const optionEl = optionsListEl.querySelector?.(
        `[data-key-id="${keyId}"]`,
      );
      optionEl?.querySelector?.('[data-edit-field="name"]')?.focus?.();
      return;
    }

    if (action === "cancel-edit") {
      editingKeyId = null;
      editingRevealSecret = false;
      renderKeyDropdown();
      return;
    }

    if (action === "toggle-edit-secret") {
      editingRevealSecret = !editingRevealSecret;
      const optionEl = actionEl.closest?.("[data-key-id]");
      const secretInput = optionEl?.querySelector?.('[data-edit-field="key"]');
      if (secretInput) {
        secretInput.type = editingRevealSecret ? "text" : "password";
      }
      actionEl.textContent = editingRevealSecret ? "Hide" : "Show";
      actionEl.setAttribute(
        "aria-pressed",
        editingRevealSecret ? "true" : "false",
      );
      return;
    }

    if (action === "save-edit" && keyId) {
      const optionEl = actionEl.closest?.("[data-key-id]");
      const nameField = optionEl?.querySelector?.('[data-edit-field="name"]');
      const keyField = optionEl?.querySelector?.('[data-edit-field="key"]');
      const nextName = String(nameField?.value ?? "").trim();
      const nextKey = String(keyField?.value ?? "").trim();
      const res = updateGeminiApiKey(keyId, { name: nextName, key: nextKey });
      if (!res.ok) {
        toast(res.error);
        keyField?.focus?.();
        return;
      }
      editingKeyId = null;
      editingRevealSecret = false;
      renderKeyDropdown();
      callbacks.onSettingsChanged({
        hasKey: hasGeminiApiKey(),
        model: getSelectedGeminiModel(),
      });
      toast("API key updated");
      return;
    }

    if (action === "delete" && keyId) {
      if (isDeletingKey) return;
      const target = getGeminiApiKeys().find((k) => k.id === keyId);
      if (!target) {
        renderKeyDropdown();
        return;
      }
      isDeletingKey = true;
      let confirmed = false;
      try {
        confirmed = await askConfirm(
          `Delete API key "${target.name}"?`,
          "Delete",
        );
      } finally {
        isDeletingKey = false;
      }
      if (!confirmed || !isActive) return;

      const res = deleteGeminiApiKey(keyId);
      if (!res.ok) {
        toast(res.error);
        return;
      }
      if (editingKeyId === keyId) {
        editingKeyId = null;
        editingRevealSecret = false;
      }
      if (getGeminiApiKeys().length === 0) {
        isDropdownOpen = true;
      }
      renderKeyDropdown();
      callbacks.onSettingsChanged({
        hasKey: hasGeminiApiKey(),
        model: getSelectedGeminiModel(),
      });
      toast("API key deleted");
    }
  });

  selectEl?.addEventListener("change", () => {
    const isCustom = selectEl.value === CUSTOM_MODEL_SENTINEL;
    customRow?.classList.toggle("hidden", !isCustom);
    if (isCustom) {
      customInput?.focus?.();
    }
  });

  $(VIEW_IDS.usageInfoBtn)?.addEventListener("click", () => {
    isUsageInfoOpen = !isUsageInfoOpen;
    renderUsageInfoToggle();
  });

  rpdInput?.addEventListener("input", () => {
    renderUsageSection();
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
    const chosenModel = readSelectedModelFromUI();
    if (selectEl?.value === CUSTOM_MODEL_SENTINEL && !chosenModel) {
      toast("Enter a model ID or choose one from the list");
      customInput?.focus?.();
      return;
    }

    const limitRes = setDailyRequestLimit(rpdInput?.value ?? "");
    if (!limitRes.ok) {
      toast(limitRes.error);
      rpdInput?.focus?.();
      return;
    }

    // Also commit pending inline edit or newly typed key if user tapped top-right Save directly.
    if (editingKeyId) {
      const optionEl = optionsListEl?.querySelector?.(
        `[data-key-id="${editingKeyId}"]`,
      );
      const nameField = optionEl?.querySelector?.('[data-edit-field="name"]');
      const keyField = optionEl?.querySelector?.('[data-edit-field="key"]');
      if (keyField) {
        const upd = updateGeminiApiKey(editingKeyId, {
          name: String(nameField?.value ?? "").trim(),
          key: String(keyField.value ?? "").trim(),
        });
        if (!upd.ok) {
          toast(upd.error);
          keyField.focus?.();
          return;
        }
        editingKeyId = null;
        editingRevealSecret = false;
      }
    }

    const typedNewKey = String(newKeyInput?.value ?? "").trim();
    if (typedNewKey) {
      if (!handleAddNewKey({ closeDropdownOnSave: true })) return;
    }

    const modelRes = setSelectedGeminiModel(
      chosenModel || DEFAULT_GEMINI_MODEL,
    );
    if (!modelRes.ok) {
      toast(modelRes.error);
      return;
    }

    renderKeyDropdown();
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
  editingKeyId = null;
  editingRevealSecret = false;
  isUsageInfoOpen = false;
  isDropdownOpen = getGeminiApiKeys().length === 0;
  syncFormState();
}

/** Deactivate `#aiKeyView` when navigating away. */
export function deactivateAiSettingsView() {
  isActive = false;
  editingKeyId = null;
  editingRevealSecret = false;
  isUsageInfoOpen = false;
}

/** Refresh `#aiKeyView` when currently active (e.g., cross-tab localStorage sync). */
export function refreshAiSettingsView() {
  if (!isActive) return;
  syncFormState();
}
