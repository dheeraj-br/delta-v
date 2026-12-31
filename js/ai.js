/**
 * Browser-only Gemini API client (multi-key BYOK stored locally outside backups):
 * - Multiple named API keys with instant switching, edit, and delete
 * - Single clean model selector without tier labels or refresh requests
 * - Local Pacific-day request/token usage & optional RPD budget tracking
 * - Task drafting, natural-language Ask queries, and contextual Task/Subtask suggestions
 */

import {
  AI_API_KEYS_STORAGE_KEY,
  AI_API_KEY_STORAGE_KEY,
  AI_MODEL_STORAGE_KEY,
  AI_QUERY_STORAGE_KEY,
  AI_RPD_LIMIT_STORAGE_KEY,
  AI_SUGGESTIONS_STORAGE_KEY,
  AI_USAGE_STORAGE_KEY,
  DEFAULT_GEMINI_MODEL,
  DESC_MAX,
  NAME_MAX,
} from "./constants.js";
import { generateId, normalizeMultiline, normalizeSingleLine } from "./utils.js";

const GEMINI_INTERACTIONS_URL =
  "https://generativelanguage.googleapis.com/v1/interactions";
const API_KEY_NAME_MAX = 60;

const TASK_DRAFT_SCHEMA = {
  type: "object",
  properties: {
    title: {
      type: "string",
      description: "Concise single-line task title, max 150 characters.",
    },
    description: {
      type: "string",
      description:
        "Clear plain-text task description or brief steps, max 1000 characters. Use empty string if unnecessary.",
    },
  },
  required: ["title", "description"],
};

const TASK_SUGGESTIONS_SCHEMA = {
  type: "object",
  properties: {
    review: {
      type: "string",
      description:
        "Unrestricted review, analysis, and suggestions/advice referencing the user's jsonData (plain text or Markdown).",
    },
    suggestions: {
      type: "array",
      description:
        "Relevant task or subtask suggestions tailored to the user's question and jsonData. Return [] only if no task/subtask cards apply.",
      items: {
        type: "object",
        properties: {
          kind: {
            type: "string",
            enum: ["task", "subtask"],
            description:
              "Use 'subtask' with parentTaskId when suggesting a child step for an existing non-archived task; otherwise 'task'.",
          },
          title: {
            type: "string",
            description: "Actionable single-line task or subtask title, max 150 characters.",
          },
          description: {
            type: "string",
            description:
              "Actionable plain-text description or steps, max 1000 characters. Use empty string if unnecessary.",
          },
          targetScope: {
            type: "string",
            description:
              "Target scope id from activeScopes ('main' or an active workspace id).",
          },
          parentTaskId: {
            type: "string",
            description:
              "Exact 'id' of an existing non-archived parent task in that scope when kind is 'subtask'; otherwise empty string.",
          },
          reason: {
            type: "string",
            description: "Short 1-sentence reason linking this suggestion to what was asked.",
          },
        },
        required: [
          "kind",
          "title",
          "description",
          "targetScope",
          "parentTaskId",
          "reason",
        ],
      },
    },
    emptyMessage: {
      type: "string",
      description:
        "When suggestions is empty: brief 1-sentence message stating no tasks or subtasks apply. Empty string when suggestions is non-empty.",
    },
  },
  required: ["review", "suggestions", "emptyMessage"],
};

/* ── Multiple API Keys & Model Selection ─────────────────────────────────── */

function mirrorLegacyActiveKey(keyStr) {
  try {
    if (keyStr) {
      localStorage.setItem(AI_API_KEY_STORAGE_KEY, keyStr);
    } else {
      localStorage.removeItem(AI_API_KEY_STORAGE_KEY);
    }
  } catch {
    // Ignore mirror failures if storage is unavailable.
  }
}

function readApiKeysState() {
  let rawList = null;
  try {
    rawList = localStorage.getItem(AI_API_KEYS_STORAGE_KEY);
  } catch {
    rawList = null;
  }

  if (rawList) {
    try {
      const parsed = JSON.parse(rawList);
      if (parsed && typeof parsed === "object" && Array.isArray(parsed.keys)) {
        const seenIds = new Set();
        const keys = [];
        for (const item of parsed.keys) {
          if (!item || typeof item !== "object") continue;
          const cleanKey = String(item.key ?? "").trim();
          if (!cleanKey) continue;
          let id = String(item.id ?? "").trim();
          if (!id || seenIds.has(id)) id = generateId();
          seenIds.add(id);
          const cleanName =
            normalizeSingleLine(item.name, API_KEY_NAME_MAX) ||
            `Key ${keys.length + 1}`;
          keys.push({ id, name: cleanName, key: cleanKey });
        }
        const rawActiveId =
          typeof parsed.activeId === "string" ? parsed.activeId.trim() : "";
        const activeId = keys.some((k) => k.id === rawActiveId)
          ? rawActiveId
          : null;
        return { activeId, keys };
      }
    } catch {
      // Fall through to legacy migration if corrupted.
    }
  }

  try {
    const legacyKey = String(
      localStorage.getItem(AI_API_KEY_STORAGE_KEY) || "",
    ).trim();
    if (legacyKey) {
      const migrated = {
        activeId: "default-key",
        keys: [{ id: "default-key", name: "Default", key: legacyKey }],
      };
      localStorage.setItem(AI_API_KEYS_STORAGE_KEY, JSON.stringify(migrated));
      return migrated;
    }
  } catch {
    // Ignore storage errors.
  }

  return { activeId: null, keys: [] };
}

function writeApiKeysState(state) {
  const activeEntry = state.keys.find((k) => k.id === state.activeId) || null;
  const payload = {
    activeId: activeEntry ? activeEntry.id : null,
    keys: state.keys.map((k) => ({ id: k.id, name: k.name, key: k.key })),
  };
  try {
    if (payload.keys.length === 0) {
      localStorage.removeItem(AI_API_KEYS_STORAGE_KEY);
    } else {
      localStorage.setItem(AI_API_KEYS_STORAGE_KEY, JSON.stringify(payload));
    }
    mirrorLegacyActiveKey(activeEntry ? activeEntry.key : "");
    return { ok: true, activeEntry };
  } catch (err) {
    console.error("Failed to save Gemini API keys:", err);
    return { ok: false, error: "Could not save API keys to device storage" };
  }
}

/** Return all locally stored named Gemini API keys. */
export function getGeminiApiKeys() {
  return readApiKeysState().keys.map((k) => ({ ...k }));
}

/** Return the active key ID, or `null` when no key is active. */
export function getActiveGeminiApiKeyId() {
  return readApiKeysState().activeId;
}

/** Return the active `{ id, name, key }` entry, or `null` when unconfigured. */
export function getActiveGeminiApiKeyEntry() {
  const state = readApiKeysState();
  const found = state.keys.find((k) => k.id === state.activeId);
  return found ? { ...found } : null;
}

/** Switch the active Gemini API key by ID (or pass `null` to deactivate). */
export function setActiveGeminiApiKey(id) {
  const state = readApiKeysState();
  if (id == null || id === "") {
    const res = writeApiKeysState({ activeId: null, keys: state.keys });
    return res.ok ? { ok: true, entry: null } : res;
  }
  const target = state.keys.find((k) => k.id === id);
  if (!target) {
    return { ok: false, error: "API key not found" };
  }
  const res = writeApiKeysState({ activeId: target.id, keys: state.keys });
  return res.ok ? { ok: true, entry: { ...target } } : res;
}

/** Add a new named Gemini API key and optionally make it active. */
export function addGeminiApiKey({ name = "", key = "", activate = true } = {}) {
  const cleanKey = String(key ?? "").trim();
  if (!cleanKey) {
    return { ok: false, error: "Paste your Gemini API key first" };
  }
  const state = readApiKeysState();
  const cleanName =
    normalizeSingleLine(name, API_KEY_NAME_MAX) ||
    `Key ${state.keys.length + 1}`;
  const entry = {
    id: generateId(),
    name: cleanName,
    key: cleanKey,
  };
  const nextKeys = [...state.keys, entry];
  const nextActiveId = activate || !state.activeId ? entry.id : state.activeId;
  const res = writeApiKeysState({ activeId: nextActiveId, keys: nextKeys });
  return res.ok ? { ok: true, entry: { ...entry } } : res;
}

/** Update an existing stored Gemini API key's name and/or key value. */
export function updateGeminiApiKey(id, { name, key } = {}) {
  const state = readApiKeysState();
  const idx = state.keys.findIndex((k) => k.id === id);
  if (idx === -1) {
    return { ok: false, error: "API key not found" };
  }
  const current = state.keys[idx];
  const cleanKey =
    key !== undefined ? String(key ?? "").trim() : current.key;
  if (!cleanKey) {
    return { ok: false, error: "API key cannot be empty" };
  }
  const cleanName =
    name !== undefined
      ? normalizeSingleLine(name, API_KEY_NAME_MAX) || current.name
      : current.name;
  const updated = { id: current.id, name: cleanName, key: cleanKey };
  const nextKeys = [...state.keys];
  nextKeys[idx] = updated;
  const res = writeApiKeysState({ activeId: state.activeId, keys: nextKeys });
  return res.ok ? { ok: true, entry: { ...updated } } : res;
}

/** Delete a stored Gemini API key by ID, switching active key to the next remaining entry if needed. */
export function deleteGeminiApiKey(id) {
  const state = readApiKeysState();
  const idx = state.keys.findIndex((k) => k.id === id);
  if (idx === -1) {
    return { ok: false, error: "API key not found" };
  }
  const nextKeys = state.keys.filter((k) => k.id !== id);
  const nextActiveId =
    state.activeId === id ? (nextKeys[0]?.id ?? null) : state.activeId;
  const res = writeApiKeysState({ activeId: nextActiveId, keys: nextKeys });
  return res.ok ? { ok: true, activeId: nextActiveId } : res;
}

/** Read the currently active Gemini API key string, or return `""` when unset. */
export function getGeminiApiKey() {
  return getActiveGeminiApiKeyEntry()?.key || "";
}

/** Return true when an active non-empty Gemini API key is configured locally. */
export function hasGeminiApiKey() {
  return Boolean(getGeminiApiKey());
}

/**
 * Convenience setter for the active Gemini API key (keeps compatibility with callers/tests):
 * updates the active key or adds `"Default"` when non-empty; clears active selection when empty.
 */
export function setGeminiApiKey(rawKey) {
  const clean = String(rawKey ?? "").trim();
  const state = readApiKeysState();
  if (!clean) {
    const res = writeApiKeysState({ activeId: null, keys: state.keys });
    return res.ok ? { ok: true, hasKey: false } : res;
  }
  if (state.activeId) {
    const res = updateGeminiApiKey(state.activeId, { key: clean });
    return res.ok ? { ok: true, hasKey: true } : res;
  }
  const defaultExisting = state.keys.find((k) => k.name === "Default");
  if (defaultExisting) {
    const upd = updateGeminiApiKey(defaultExisting.id, { key: clean });
    if (!upd.ok) return upd;
    const act = setActiveGeminiApiKey(defaultExisting.id);
    return act.ok ? { ok: true, hasKey: true } : act;
  }
  const added = addGeminiApiKey({ name: "Default", key: clean, activate: true });
  return added.ok ? { ok: true, hasKey: true } : added;
}

/** Normalize a user-provided or API-returned model identifier. */
export function normalizeGeminiModelId(rawModel) {
  const trimmed = String(rawModel ?? "")
    .trim()
    .replace(/^models\//i, "");
  return trimmed || DEFAULT_GEMINI_MODEL;
}

/** Read the single manually selected Gemini model ID used for all AI tasks. */
export function getSelectedGeminiModel() {
  try {
    const raw = localStorage.getItem(AI_MODEL_STORAGE_KEY);
    return normalizeGeminiModelId(raw);
  } catch {
    return DEFAULT_GEMINI_MODEL;
  }
}

/** Persist the single Gemini model ID used for Describe, Ask, and Suggest task. */
export function setSelectedGeminiModel(rawModel) {
  const model = normalizeGeminiModelId(rawModel);
  try {
    localStorage.setItem(AI_MODEL_STORAGE_KEY, model);
    return { ok: true, model };
  } catch (err) {
    console.error("Failed to save Gemini model selection:", err);
    return { ok: false, error: "Could not save model choice to device storage" };
  }
}

/* ── Usage & Optional Daily RPD Budget Tracking ──────────────────────────── */

/** Return current `YYYY-MM-DD` in `America/Los_Angeles` (matching Gemini's RPD midnight PT reset). */
export function getPacificDayKey(nowMs = Date.now()) {
  const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(ts));
  } catch {
    return new Date(ts - 8 * 3600 * 1000).toISOString().slice(0, 10);
  }
}

/** Read the optional user-entered daily request limit (RPD), or `null` when unset. */
export function getDailyRequestLimit() {
  try {
    const raw = localStorage.getItem(AI_RPD_LIMIT_STORAGE_KEY);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 ? n : null;
  } catch {
    return null;
  }
}

/** Persist or clear the optional user-entered daily request limit (RPD). */
export function setDailyRequestLimit(rawLimit) {
  const trimmed = String(rawLimit ?? "").trim();
  try {
    if (!trimmed) {
      localStorage.removeItem(AI_RPD_LIMIT_STORAGE_KEY);
      return { ok: true, limit: null };
    }
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1) {
      return {
        ok: false,
        error: "Daily request limit must be a whole number >= 1",
      };
    }
    localStorage.setItem(AI_RPD_LIMIT_STORAGE_KEY, String(parsed));
    return { ok: true, limit: parsed };
  } catch (err) {
    console.error("Failed to save daily request limit:", err);
    return { ok: false, error: "Could not save daily limit to device storage" };
  }
}

function createEmptyUsageState(pacificDay) {
  return {
    pacificDay,
    todayRequests: 0,
    todayInputTokens: 0,
    todayOutputTokens: 0,
    todayThoughtTokens: 0,
    todayToolTokens: 0,
    todayTotalTokens: 0,
    totalRequests: 0,
    totalTokens: 0,
    lastRequestAt: null,
    lastModel: "",
    lastUsage: null,
    lastRateLimitAt: null,
  };
}

function safeInt(val) {
  return Number.isFinite(val) && val >= 0 ? Math.trunc(val) : 0;
}

/** Read locally recorded Gemini request/token usage, rolling Pacific-day totals automatically. */
export function getAiUsageStats(nowMs = Date.now()) {
  const todayPt = getPacificDayKey(nowMs);
  let state = createEmptyUsageState(todayPt);

  try {
    const raw = localStorage.getItem(AI_USAGE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        const sameDay = parsed.pacificDay === todayPt;
        state = {
          pacificDay: todayPt,
          todayRequests: sameDay ? safeInt(parsed.todayRequests) : 0,
          todayInputTokens: sameDay ? safeInt(parsed.todayInputTokens) : 0,
          todayOutputTokens: sameDay ? safeInt(parsed.todayOutputTokens) : 0,
          todayThoughtTokens: sameDay ? safeInt(parsed.todayThoughtTokens) : 0,
          todayToolTokens: sameDay ? safeInt(parsed.todayToolTokens) : 0,
          todayTotalTokens: sameDay ? safeInt(parsed.todayTotalTokens) : 0,
          totalRequests: safeInt(parsed.totalRequests),
          totalTokens: safeInt(parsed.totalTokens),
          lastRequestAt: Number.isFinite(parsed.lastRequestAt)
            ? parsed.lastRequestAt
            : null,
          lastModel:
            typeof parsed.lastModel === "string" ? parsed.lastModel : "",
          lastUsage:
            parsed.lastUsage && typeof parsed.lastUsage === "object"
              ? {
                  inputTokens: safeInt(parsed.lastUsage.inputTokens),
                  outputTokens: safeInt(parsed.lastUsage.outputTokens),
                  thoughtTokens: safeInt(parsed.lastUsage.thoughtTokens),
                  toolTokens: safeInt(parsed.lastUsage.toolTokens),
                  totalTokens: safeInt(parsed.lastUsage.totalTokens),
                }
              : null,
          lastRateLimitAt: Number.isFinite(parsed.lastRateLimitAt)
            ? parsed.lastRateLimitAt
            : null,
        };
      }
    }
  } catch {
    state = createEmptyUsageState(todayPt);
  }

  const dailyLimit = getDailyRequestLimit();
  const remainingToday =
    dailyLimit != null ? Math.max(0, dailyLimit - state.todayRequests) : null;

  return {
    ...state,
    dailyLimit,
    remainingToday,
  };
}

/** Record token & request counts returned by a completed `v1/interactions` response. */
export function recordGeminiUsage({ model, usage, nowMs = Date.now() }) {
  const ts = Number.isFinite(nowMs) ? Math.trunc(nowMs) : Date.now();
  const current = getAiUsageStats(ts);

  const inputTokens = safeInt(usage?.total_input_tokens);
  const outputTokens = safeInt(usage?.total_output_tokens);
  const thoughtTokens = safeInt(usage?.total_thought_tokens);
  const toolTokens = safeInt(usage?.total_tool_use_tokens);
  const totalTokens =
    safeInt(usage?.total_tokens) ||
    inputTokens + outputTokens + thoughtTokens + toolTokens;

  const next = {
    pacificDay: current.pacificDay,
    todayRequests: current.todayRequests + 1,
    todayInputTokens: current.todayInputTokens + inputTokens,
    todayOutputTokens: current.todayOutputTokens + outputTokens,
    todayThoughtTokens: current.todayThoughtTokens + thoughtTokens,
    todayToolTokens: current.todayToolTokens + toolTokens,
    todayTotalTokens: current.todayTotalTokens + totalTokens,
    totalRequests: current.totalRequests + 1,
    totalTokens: current.totalTokens + totalTokens,
    lastRequestAt: ts,
    lastModel: normalizeGeminiModelId(model),
    lastUsage: {
      inputTokens,
      outputTokens,
      thoughtTokens,
      toolTokens,
      totalTokens,
    },
    lastRateLimitAt: current.lastRateLimitAt,
  };

  try {
    localStorage.setItem(AI_USAGE_STORAGE_KEY, JSON.stringify(next));
  } catch (err) {
    console.error("Failed to record Gemini usage:", err);
  }
  return getAiUsageStats(ts);
}

/** Record the timestamp of a `429 RESOURCE_EXHAUSTED` response. */
function recordGeminiRateLimit(nowMs = Date.now()) {
  const ts = Number.isFinite(nowMs) ? Math.trunc(nowMs) : Date.now();
  const current = getAiUsageStats(ts);
  const next = {
    pacificDay: current.pacificDay,
    todayRequests: current.todayRequests,
    todayInputTokens: current.todayInputTokens,
    todayOutputTokens: current.todayOutputTokens,
    todayThoughtTokens: current.todayThoughtTokens,
    todayToolTokens: current.todayToolTokens,
    todayTotalTokens: current.todayTotalTokens,
    totalRequests: current.totalRequests,
    totalTokens: current.totalTokens,
    lastRequestAt: current.lastRequestAt,
    lastModel: current.lastModel,
    lastUsage: current.lastUsage,
    lastRateLimitAt: ts,
  };
  try {
    localStorage.setItem(AI_USAGE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage failures when recording telemetry.
  }
}

/** Clear locally recorded request/token usage counters. */
export function resetAiUsageStats() {
  try {
    localStorage.removeItem(AI_USAGE_STORAGE_KEY);
    return { ok: true };
  } catch (err) {
    console.error("Failed to reset Gemini usage stats:", err);
    return { ok: false, error: "Could not clear usage stats" };
  }
}

/* ── Interactions API Extraction & Request Helpers ───────────────────────── */

/** Extract the trailing `model_output` text string from a raw Interactions REST response. */
export function extractInteractionOutputText(interaction) {
  const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (!step || step.type !== "model_output") continue;
    const parts = Array.isArray(step.content) ? step.content : [];
    const text = parts
      .filter((item) => item?.type === "text" && typeof item.text === "string")
      .map((item) => item.text)
      .join("");
    if (text) return text;
  }
  return "";
}

/** Parse structured JSON text, tolerating accidental markdown code fences. */
function parseStructuredJson(rawText) {
  const trimmed = String(rawText ?? "").trim();
  if (!trimmed) {
    throw new Error("Gemini returned an empty response");
  }
  const cleaned = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  return JSON.parse(cleaned);
}

/** Build a readable error message from a failed Gemini API response. */
function buildApiErrorMessage(status, payload) {
  const serverMsg =
    payload?.error?.message || payload?.message || payload?.errors?.[0]?.message;
  if (status === 401 || status === 403) {
    return (
      serverMsg || "Gemini API key was rejected — check your key settings"
    );
  }
  if (status === 429) {
    return (
      serverMsg ||
      "Gemini rate limit or quota reached — check usage or wait a moment"
    );
  }
  return serverMsg || `Gemini request failed (HTTP ${status})`;
}

/** Call `POST /v1/interactions` with the single selected model and `store: false`. */
async function callGeminiInteraction({
  model = getSelectedGeminiModel(),
  systemInstruction,
  input,
  schema = null,
  signal,
  fetchImpl = globalThis.fetch,
}) {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    const err = new Error("Add your Gemini API key first");
    err.code = "MISSING_KEY";
    throw err;
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("Network fetch is unavailable in this environment");
  }

  const activeModel = normalizeGeminiModelId(model);
  const body = {
    model: activeModel,
    system_instruction: systemInstruction,
    input,
    store: false,
    ...(schema
      ? {
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema,
          },
        }
      : {}),
  };

  let response;
  try {
    response = await fetchImpl(GEMINI_INTERACTIONS_URL, {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    throw new Error(
      "Could not reach Gemini API from this browser — check connection or CORS",
    );
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    if (response.status === 429) {
      recordGeminiRateLimit();
    }
    throw new Error(buildApiErrorMessage(response.status, data));
  }

  if (data?.status === "failed" || data?.status === "cancelled") {
    const reason = data?.errors?.[0]?.message || `Interaction ${data.status}`;
    throw new Error(reason);
  }

  recordGeminiUsage({ model: activeModel, usage: data?.usage });

  const rawText = extractInteractionOutputText(data);
  if (!rawText) {
    throw new Error("Gemini returned no text output");
  }

  return {
    model: activeModel,
    rawText,
    interaction: data,
  };
}

/** Call `POST /v1/interactions` and parse a structured JSON response. */
async function callGeminiStructured(options) {
  const result = await callGeminiInteraction(options);
  try {
    return parseStructuredJson(result.rawText);
  } catch {
    throw new Error("Gemini response was not valid JSON");
  }
}

/* ── Compact Weekly Context Serializer ───────────────────────────────────── */

/** Build shared non-truncated fields for a task or subtask inside the AI payload. */
function buildCompactTimelineFields(entry) {
  const comments = Array.isArray(entry.comments) ? entry.comments : [];
  const createdAt = entry.createdAt || entry.createdDay || undefined;
  const doingAt = entry.doingAt || entry.doingDay || undefined;
  const completedAt = entry.completedAt || entry.completedDay || undefined;
  return {
    ...(entry.id ? { id: entry.id } : {}),
    title: String(entry.title ?? ""),
    description: String(entry.description ?? ""),
    status: entry.status,
    inWindow:
      entry.matchedSelf !== undefined ? Boolean(entry.matchedSelf) : true,
    createdAt,
    doingAt,
    completedAt,
    startDue: entry.startDue || undefined,
    endDue: entry.endDue || undefined,
    ...(comments.length > 0 ? { comments } : {}),
  };
}

/** Build the non-redundant 7-day payload sent to Gemini Ask & Suggest calls. */
export function buildCompactWeeklyPayload(snapshot) {
  const compactItems = (snapshot?.items || []).map((item) => {
    const subtasks = (item.subtasks || []).map((sub) =>
      buildCompactTimelineFields(sub),
    );
    return {
      scope: item.scopeName,
      scopeId: item.scopeId,
      archived: Boolean(item.archived),
      category: item.category,
      ...(item.categoryLimit != null ? { categoryLimit: item.categoryLimit } : {}),
      ...buildCompactTimelineFields(item),
      ...(subtasks.length > 0 ? { subtasks } : {}),
    };
  });

  const compactRoutines = Array.isArray(snapshot?.routines)
    ? snapshot.routines
    : [];

  return {
    window: {
      startDay: snapshot?.startDay || "",
      endDay: snapshot?.endDay || "",
    },
    counts: snapshot?.counts || {},
    activeScopes: snapshot?.activeScopes || [],
    items: compactItems,
    routines: compactRoutines,
    habits: Array.isArray(snapshot?.habits) ? snapshot.habits : [],
  };
}

/* ── High-Level AI Actions (Single Selected Model) ───────────────────────── */

/** Generate a task or subtask `{ title, description }` draft from a free-text prompt. */
export async function draftTaskWithGemini({
  prompt,
  isSubtask = false,
  scopeName = "Main list",
  parentTask = null,
  signal,
  fetchImpl,
}) {
  const cleanPrompt = String(prompt ?? "").trim();
  if (!cleanPrompt) {
    throw new Error("Describe what you want to do first");
  }

  const kind = isSubtask ? "subtask" : "task";
  const context = {
    kind,
    scope: scopeName || "Main list",
    ...(isSubtask && parentTask
      ? {
          parentTask: {
            title: String(parentTask.title ?? ""),
            description: String(parentTask.description ?? ""),
            startDue: parentTask.startDue || "",
            endDue: parentTask.endDue || "",
          },
        }
      : {}),
    userDescription: cleanPrompt,
  };

  const parsed = await callGeminiStructured({
    systemInstruction:
      `Turn the user's description into one clear, actionable ${kind} for a personal todo app. ` +
      `Return JSON with "title" (complete, single-line, <= ${NAME_MAX} chars so it is never cut off) and "description" ` +
      `(complete plain-text notes or brief steps, <= ${DESC_MAX} chars so it is never cut off, or "" if unnecessary). ` +
      "Do not invent dates, deadlines, or categories.",
    input: JSON.stringify(context),
    schema: TASK_DRAFT_SCHEMA,
    signal,
    fetchImpl,
  });

  const title =
    normalizeSingleLine(parsed?.title, NAME_MAX) ||
    normalizeSingleLine(cleanPrompt, NAME_MAX);
  const description = normalizeMultiline(parsed?.description, DESC_MAX);

  return { title, description };
}

/** Extract active scope descriptors and parent-task targets from full app JSON or compact snapshot fallback. */
function extractSuggestContext(contextJson, snapshot) {
  if (contextJson && Array.isArray(contextJson.tasks)) {
    const activeScopes = [{ id: "main", name: "Main list" }];
    const activeTasks = [];

    const mainArchivedCats = new Set(
      (contextJson.categories || [])
        .filter((c) => Boolean(c?.archived))
        .map((c) => c.id),
    );
    for (const task of contextJson.tasks) {
      if (!task?.id) continue;
      const catKey = task.categoryId || task.category;
      if (mainArchivedCats.has(catKey)) continue;
      activeTasks.push({
        id: task.id,
        title: String(task.title ?? ""),
        scopeId: "main",
      });
    }

    for (const ws of contextJson.workspaces || []) {
      if (!ws?.id || ws.archived) continue;
      activeScopes.push({ id: ws.id, name: String(ws.name ?? "") });
      const wsArchivedCats = new Set(
        (ws.categories || [])
          .filter((c) => Boolean(c?.archived))
          .map((c) => c.id),
      );
      for (const task of ws.tasks || []) {
        if (!task?.id) continue;
        const catKey = task.categoryId || task.category;
        if (wsArchivedCats.has(catKey)) continue;
        activeTasks.push({
          id: task.id,
          title: String(task.title ?? ""),
          scopeId: ws.id,
        });
      }
    }

    return { activeScopes, activeTasks };
  }

  const activeScopes = Array.isArray(snapshot?.activeScopes)
    ? snapshot.activeScopes
    : [{ id: "main", name: "Main list" }];
  const activeScopeIds = new Set(activeScopes.map((scope) => scope.id));
  const activeTasks = (snapshot?.items || [])
    .filter(
      (item) =>
        item &&
        !item.archived &&
        activeScopeIds.has(item.scopeId) &&
        item.id,
    )
    .map((item) => ({
      id: item.id,
      title: String(item.title ?? ""),
      scopeId: item.scopeId,
    }));

  return { activeScopes, activeTasks };
}

/** Provide a review, general suggestions, and concrete Task/Subtask suggestions referencing the full app JSON. */
export async function suggestTasksWithGemini({
  question,
  jsonData = null,
  snapshot = null,
  signal,
  fetchImpl,
}) {
  const cleanQuestion = String(question ?? "").trim();
  if (!cleanQuestion) {
    throw new Error("Enter a question first");
  }

  const contextJson = jsonData ?? buildCompactWeeklyPayload(snapshot);
  const { activeScopes, activeTasks } = extractSuggestContext(
    contextJson,
    snapshot,
  );

  const payload = {
    question: cleanQuestion,
    currentDate: new Date().toISOString().slice(0, 10),
    activeScopes,
    activeTasks,
    jsonData: contextJson,
  };

  const activeModel = getSelectedGeminiModel();
  const parsed = await callGeminiStructured({
    model: activeModel,
    systemInstruction:
      "You are an unrestricted AI assistant and productivity reviewer for the Delta-V app. " +
      "The JSON object in 'jsonData' is the user's complete app data context (tasks, subtasks, categories, workspaces, routines, habit chains, countdowns, statuses, priorities, dates, comments, and history). " +
      "Keep 'jsonData' as your reference so you know all of the user's tasks and context, and return JSON with: " +
      "1) 'review': an unrestricted, helpful review, insights, and practical suggestions/advice based on 'jsonData' and the user's prompt (plain text or clean Markdown). " +
      "2) 'suggestions': concrete task or subtask additions referencing 'jsonData' (set kind='subtask' with parentTaskId matching an existing task id from 'activeTasks'/'jsonData' and matching targetScope when adding a step under an existing task; otherwise kind='task' with targetScope from 'activeScopes' fallback 'main' and parentTaskId=''; keep title <= 150 chars, description <= 1000 chars, and reason to 1 short sentence). Return [] only if no new tasks or subtasks apply. " +
      "3) 'emptyMessage': brief message if suggestions is empty, otherwise empty string.",
    input: JSON.stringify(payload),
    schema: TASK_SUGGESTIONS_SCHEMA,
    signal,
    fetchImpl,
  });

  const activeScopeIds = new Set(activeScopes.map((scope) => scope.id));
  const activeTasksById = new Map(activeTasks.map((item) => [item.id, item]));
  const activeTasksByTitle = new Map(
    activeTasks.map((item) => [
      String(item.title ?? "").trim().toLowerCase(),
      item,
    ]),
  );

  const rawSuggestions = Array.isArray(parsed?.suggestions)
    ? parsed.suggestions
    : [];

  const suggestions = rawSuggestions
    .map((entry) => {
      const title = normalizeSingleLine(entry?.title, NAME_MAX);
      if (!title) return null;

      let kind = entry?.kind === "subtask" ? "subtask" : "task";
      let parentTask = null;
      if (kind === "subtask") {
        const ref = String(entry?.parentTaskId ?? "").trim();
        if (ref) {
          parentTask =
            activeTasksById.get(ref) ||
            activeTasksByTitle.get(ref.toLowerCase()) ||
            null;
        }
        if (!parentTask) {
          kind = "task";
        }
      }

      const targetScope = parentTask
        ? parentTask.scopeId
        : activeScopeIds.has(entry?.targetScope)
          ? entry.targetScope
          : "main";

      return {
        id: generateId(),
        kind,
        title,
        description: normalizeMultiline(entry?.description, DESC_MAX),
        targetScope,
        parentTaskId: parentTask ? parentTask.id : "",
        parentTaskTitle: parentTask ? parentTask.title : "",
        reason: normalizeSingleLine(entry?.reason, Infinity),
        addedScopeId: null,
        addedParentId: null,
        addedParentTitle: "",
      };
    })
    .filter(Boolean);

  const review = normalizeMultiline(parsed?.review, Infinity);
  const emptyMessage =
    suggestions.length === 0
      ? normalizeSingleLine(parsed?.emptyMessage, Infinity) ||
        (review ? "" : "No tasks or subtasks are relevant to your question.")
      : "";

  return {
    id: generateId(),
    askedAt: Date.now(),
    question: cleanQuestion,
    model: activeModel,
    ...(review ? { review } : {}),
    suggestions,
    emptyMessage,
  };
}

/**
 * Send the full app JSON context and user prompt directly to Gemini and return
 * an unrestricted response (plain text or Markdown).
 */
export async function queryWeeklyTasksWithGemini({
  question,
  jsonData = null,
  snapshot = null,
  signal,
  fetchImpl,
}) {
  const cleanQuestion = String(question ?? "").trim();
  if (!cleanQuestion) {
    throw new Error("Enter a question to ask Gemini");
  }

  const contextJson = jsonData ?? buildCompactWeeklyPayload(snapshot);
  const payload = {
    question: cleanQuestion,
    currentDate: new Date().toISOString().slice(0, 10),
    jsonData: contextJson,
  };

  const activeModel = getSelectedGeminiModel();
  const result = await callGeminiInteraction({
    model: activeModel,
    systemInstruction:
      "You are an unrestricted AI assistant integrated into the user's Delta-V app. " +
      "The JSON object in 'jsonData' is the user's complete app data context (tasks, subtasks, categories, workspaces, routines, habit chains, countdowns, statuses, priorities, dates, comments, and history). " +
      "Always keep 'jsonData' as your reference context when anything relates to the user's tasks, projects, routines, habits, countdowns, or schedule. " +
      "You can answer any possible question or request completely unrestricted in topic, length, or style, using clean plain text or Markdown.",
    input: JSON.stringify(payload),
    signal,
    fetchImpl,
  });

  const answer = normalizeMultiline(result.rawText, Infinity);
  if (!answer) {
    throw new Error("Gemini returned an empty answer");
  }

  return {
    id: generateId(),
    askedAt: Date.now(),
    question: cleanQuestion,
    model: activeModel,
    answer,
  };
}

/* ── Local Caches (Latest Ask Result & Task Suggestions) ─────────────────── */

/** Load the latest locally cached natural-language Ask result, or `null` if absent. */
export function loadCachedReviewQuery() {
  try {
    const raw = localStorage.getItem(AI_QUERY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    const hasStructured =
      (typeof parsed.summary === "string" && parsed.summary.trim().length > 0) ||
      (Array.isArray(parsed.sections) && parsed.sections.length > 0);
    const hasLegacyAnswer =
      typeof parsed.answer === "string" && parsed.answer.trim().length > 0;
    if (!hasStructured && !hasLegacyAnswer) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Persist or clear the latest natural-language Ask result locally. */
export function saveCachedReviewQuery(queryResult) {
  try {
    if (!queryResult) {
      localStorage.removeItem(AI_QUERY_STORAGE_KEY);
      return { ok: true };
    }
    localStorage.setItem(AI_QUERY_STORAGE_KEY, JSON.stringify(queryResult));
    return { ok: true };
  } catch (err) {
    console.error("Failed to cache review query:", err);
    return { ok: false, error: "Could not save query result to device storage" };
  }
}

/** Load the latest locally cached Suggest-task result, or `null` if absent. */
export function loadCachedTaskSuggestions() {
  try {
    const raw = localStorage.getItem(AI_SUGGESTIONS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.suggestions)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Persist or clear the latest Suggest-task result locally. */
export function saveCachedTaskSuggestions(result) {
  try {
    if (!result) {
      localStorage.removeItem(AI_SUGGESTIONS_STORAGE_KEY);
      return { ok: true };
    }
    localStorage.setItem(AI_SUGGESTIONS_STORAGE_KEY, JSON.stringify(result));
    return { ok: true };
  } catch (err) {
    console.error("Failed to cache task suggestions:", err);
    return { ok: false, error: "Could not save suggestions to device storage" };
  }
}

/** Mark a cached task/subtask suggestion as added in `scopeId` (and optional `parentTaskId`). */
export function markCachedTaskSuggestionAdded(
  suggestionId,
  { scopeId = "main", parentTaskId = "", parentTaskTitle = "" } = {},
) {
  const cached = loadCachedTaskSuggestions();
  if (!cached || !Array.isArray(cached.suggestions)) return null;
  const target = cached.suggestions.find((item) => item.id === suggestionId);
  if (!target) return cached;
  target.addedScopeId = scopeId || "main";
  target.addedParentId = parentTaskId || null;
  target.addedParentTitle = parentTaskTitle || "";
  saveCachedTaskSuggestions(cached);
  return cached;
}
