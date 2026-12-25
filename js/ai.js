/**
 * Browser-only Gemini API client (BYOK stored locally outside backups):
 * - Free-tier-first model list with paid-tier models clearly marked
 * - Local Pacific-day request/token usage & optional RPD budget tracking
 * - Task drafting, 7-day Review, and natural-language Ask queries
 */

import {
  AI_API_KEY_STORAGE_KEY,
  AI_MODEL_STORAGE_KEY,
  AI_QUERY_STORAGE_KEY,
  AI_REVIEW_STORAGE_KEY,
  AI_RPD_LIMIT_STORAGE_KEY,
  AI_USAGE_STORAGE_KEY,
  DEFAULT_GEMINI_MODEL,
  DESC_MAX,
  GEMINI_MODEL_OPTIONS,
  NAME_MAX,
} from "./constants.js";
import { generateId, normalizeMultiline, normalizeSingleLine } from "./utils.js";

const GEMINI_INTERACTIONS_URL =
  "https://generativelanguage.googleapis.com/v1/interactions";
const GEMINI_MODELS_URL =
  "https://generativelanguage.googleapis.com/v1/models?pageSize=100";

const CURATED_MODEL_MAP = new Map(
  GEMINI_MODEL_OPTIONS.map((opt) => [opt.id, opt]),
);

const EXCLUDED_MODEL_PATTERN =
  /(embedding|imagen|veo|lyria|tts|transcribe|genie|decision|robotics|nano-banana|-image\b|live|gemini-1\.|gemini-2\.0|gemini-2\.5|gemini-3\.5-flash$|gemini-3\.7-flash|gemini-3-pro-preview|gemini-4-argon)/i;
const PAID_MODEL_PATTERN =
  /(^gemini-4-(?:carbon|neon)$|-pro(?:-|$))/i;
const FREE_MODEL_PATTERN =
  /(^gemini-helium$|^gemini-4-hydrogen$|^gemma-4-|-flash(?:-|$))/i;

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

const WEEKLY_REVIEW_SCHEMA = {
  type: "object",
  properties: {
    summary: {
      type: "string",
      description:
        "Concise 2-4 sentence review of progress, bottlenecks, and momentum over the last 7 days.",
    },
    highlights: {
      type: "array",
      items: { type: "string" },
      description:
        "2-5 brief observations covering finished wins, items stuck in doing, and patterns across scopes.",
    },
    nextPlanIdeas: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: "Actionable next task title, max 150 characters.",
          },
          description: {
            type: "string",
            description:
              "Actionable plain-text description or steps, max 1000 characters.",
          },
          targetScope: {
            type: "string",
            description:
              "Target scope id from activeScopes ('main' or an active workspace id).",
          },
          reason: {
            type: "string",
            description: "Short 1-sentence reason linking this idea to the review.",
          },
        },
        required: ["title", "description", "targetScope", "reason"],
      },
    },
  },
  required: ["summary", "highlights", "nextPlanIdeas"],
};

const ASK_RESULT_SCHEMA = {
  type: "object",
  properties: {
    summary: {
      type: "string",
      description:
        "Direct 1-3 sentence takeaway answering the user's question clearly up front.",
    },
    sections: {
      type: "array",
      description:
        "1-5 logical sections organizing the full answer. Use 1 focused section for simple questions, or 2-5 for broader questions.",
      items: {
        type: "object",
        properties: {
          heading: {
            type: "string",
            description:
              "Short descriptive section heading (e.g., 'Completed wins', 'Blocked items', 'Next steps').",
          },
          style: {
            type: "string",
            enum: ["bullets", "numbered"],
            description:
              "Use 'numbered' for ordered steps or prioritized actions; otherwise 'bullets'.",
          },
          points: {
            type: "array",
            description: "Concrete, detailed points for this section.",
            items: {
              type: "object",
              properties: {
                text: {
                  type: "string",
                  description:
                    "Clear point referencing specific tasks, scopes, dates, statuses, comments, routine cards, or habits when relevant. Use **bold** for key task/topic lead-ins and `code` for statuses or short tags.",
                },
                subpoints: {
                  type: "array",
                  description:
                    "Optional nested detail bullets for subtasks, comment notes, dates, or breakdown steps. Empty array if unnecessary.",
                  items: { type: "string" },
                },
              },
              required: ["text", "subpoints"],
            },
          },
        },
        required: ["heading", "style", "points"],
      },
    },
  },
  required: ["summary", "sections"],
};

/* ── API Key & Model Selection ───────────────────────────────────────────── */

/** Read the locally stored Gemini API key, or return `""` when unset. */
export function getGeminiApiKey() {
  try {
    return String(localStorage.getItem(AI_API_KEY_STORAGE_KEY) || "").trim();
  } catch {
    return "";
  }
}

/** Return true when a non-empty Gemini API key is configured locally. */
export function hasGeminiApiKey() {
  return Boolean(getGeminiApiKey());
}

/** Persist or clear the local Gemini API key outside exportState() backups. */
export function setGeminiApiKey(rawKey) {
  const clean = String(rawKey ?? "").trim();
  try {
    if (!clean) {
      localStorage.removeItem(AI_API_KEY_STORAGE_KEY);
      return { ok: true, hasKey: false };
    }
    localStorage.setItem(AI_API_KEY_STORAGE_KEY, clean);
    return { ok: true, hasKey: true };
  } catch (err) {
    console.error("Failed to save Gemini API key:", err);
    return { ok: false, error: "Could not save API key to device storage" };
  }
}

/** Normalize a user-provided or API-returned model identifier. */
export function normalizeGeminiModelId(rawModel) {
  const trimmed = String(rawModel ?? "")
    .trim()
    .replace(/^models\//i, "");
  return trimmed || DEFAULT_GEMINI_MODEL;
}

/** Classify a Gemini model ID into `"free"`, `"paid"`, or `"other"`. */
export function classifyGeminiModelTier(rawModel) {
  const id = normalizeGeminiModelId(rawModel);
  if (CURATED_MODEL_MAP.has(id)) {
    return CURATED_MODEL_MAP.get(id).tier;
  }
  if (PAID_MODEL_PATTERN.test(id)) return "paid";
  if (FREE_MODEL_PATTERN.test(id)) return "free";
  return "other";
}

/** Format a display label for a dynamically fetched Gemini model with tier clarity. */
function formatDynamicModelLabel(id, displayName) {
  const tier = classifyGeminiModelTier(id);
  const base = displayName ? `${displayName} (${id})` : id;
  if (tier === "paid") return `${base} [Paid tier]`;
  if (tier === "free") return `${base} (Free)`;
  return base;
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

/** Persist the single Gemini model ID used for Describe, Review, and Ask. */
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

/** Fetch selectable text models from `GET /v1/models`, grouped Free-first with Paid marked. */
export async function fetchAvailableGeminiModels({
  signal,
  fetchImpl = globalThis.fetch,
} = {}) {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    const err = new Error("Add your Gemini API key first to refresh models");
    err.code = "MISSING_KEY";
    throw err;
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("Network fetch is unavailable in this environment");
  }

  let response;
  try {
    response = await fetchImpl(GEMINI_MODELS_URL, {
      method: "GET",
      signal,
      headers: {
        "x-goog-api-key": apiKey,
      },
    });
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    throw new Error("Could not fetch models from Gemini API");
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    throw new Error(buildApiErrorMessage(response.status, data));
  }

  const byId = new Map(GEMINI_MODEL_OPTIONS.map((m) => [m.id, { ...m }]));

  for (const entry of data?.models || []) {
    const id = normalizeGeminiModelId(entry?.name);
    if (!id || EXCLUDED_MODEL_PATTERN.test(id)) continue;
    const methods = Array.isArray(entry?.supportedGenerationMethods)
      ? entry.supportedGenerationMethods
      : [];
    if (methods.length > 0 && !methods.includes("generateContent")) continue;
    if (!byId.has(id)) {
      byId.set(id, {
        id,
        label: formatDynamicModelLabel(id, entry?.displayName),
        tier: classifyGeminiModelTier(id),
      });
    }
  }

  const tierOrder = { free: 0, paid: 1, other: 2 };
  return [...byId.values()].sort(
    (a, b) => (tierOrder[a.tier] ?? 2) - (tierOrder[b.tier] ?? 2),
  );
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
      serverMsg || "Gemini API key was rejected — check your key in Review → Model"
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
    const err = new Error("Add your Gemini API key in Home → Gemini API key");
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

/** Build the non-redundant 7-day payload sent to Gemini Ask & Review calls. */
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

  const compactCards = Array.isArray(snapshot?.cards)
    ? snapshot.cards.map(({ todayDone: _omitted, ...card }) => card)
    : [];

  return {
    window: {
      startDay: snapshot?.startDay || "",
      endDay: snapshot?.endDay || "",
    },
    counts: snapshot?.counts || {},
    activeScopes: snapshot?.activeScopes || [],
    items: compactItems,
    cards: compactCards,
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

/** Generate 7-day Tasks & Subtasks review feedback and actionable next-plan ideas. */
export async function generateWeeklyReviewWithGemini({
  snapshot,
  signal,
  fetchImpl,
}) {
  const payload = buildCompactWeeklyPayload(snapshot);

  const parsed = await callGeminiStructured({
    systemInstruction:
      "You are a concise, practical productivity coach reviewing the user's last 7 days across " +
      "Tasks and Subtasks (created or completed in the last 7 days, all items currently in progress 'doing', and scheduled or multi-week items overlapping the last 7 days — across main list, workspaces, and archived scopes/categories — sent with full parent, subtask, comment/reply, and YYYY-MM-DDTHH:mm timestamp context; 'inWindow' indicates items that matched the window directly vs full-context parent/sibling items), " +
      "Routine Cards (all new & existing cards, past 7 days from creation), and Habit Chains (all new & existing habits, past 7 days). " +
      "Do not invent countdowns or Memento mori data. " +
      "Return JSON with: " +
      "1) 'summary': 2-4 plain-text sentences reviewing accomplishments, in-progress bottlenecks, routine cards, habits, and focus. " +
      "2) 'highlights': 2-5 short plain-text bullet insights. " +
      "3) 'nextPlanIdeas': 3-5 concrete next-step tasks, each with 'title' (complete, non-truncated, <= 150 chars), " +
      "'description' (complete, non-truncated, <= 1000 chars), 'targetScope' (must match an id from activeScopes, fallback 'main'), and 'reason' (1 sentence).",
    input: JSON.stringify(payload),
    schema: WEEKLY_REVIEW_SCHEMA,
    signal,
    fetchImpl,
  });

  const activeScopeIds = new Set(
    (snapshot?.activeScopes || []).map((scope) => scope.id),
  );
  const rawIdeas = Array.isArray(parsed?.nextPlanIdeas)
    ? parsed.nextPlanIdeas
    : [];

  const nextPlanIdeas = rawIdeas
    .map((idea) => {
      const title = normalizeSingleLine(idea?.title, NAME_MAX);
      if (!title) return null;
      const targetScope = activeScopeIds.has(idea?.targetScope)
        ? idea.targetScope
        : "main";
      return {
        id: generateId(),
        title,
        description: normalizeMultiline(idea?.description, DESC_MAX),
        targetScope,
        reason: normalizeSingleLine(idea?.reason, Infinity),
        addedScopeId: null,
      };
    })
    .filter(Boolean);

  return {
    generatedAt: Date.now(),
    startDay: snapshot.startDay,
    endDay: snapshot.endDay,
    counts: { ...snapshot.counts },
    summary: normalizeMultiline(parsed?.summary, Infinity),
    highlights: Array.isArray(parsed?.highlights)
      ? parsed.highlights
          .map((h) => normalizeSingleLine(h, Infinity))
          .filter(Boolean)
      : [],
    nextPlanIdeas,
  };
}

/** Normalize structured Gemini Ask sections without truncating returned content. */
function normalizeAskSections(rawSections) {
  if (!Array.isArray(rawSections)) return [];
  const sections = [];
  for (const sec of rawSections) {
    const heading = normalizeSingleLine(sec?.heading, Infinity);
    const rawPoints = Array.isArray(sec?.points) ? sec.points : [];
    const points = [];
    for (const pt of rawPoints) {
      const text =
        typeof pt === "string"
          ? normalizeMultiline(pt, Infinity)
          : normalizeMultiline(pt?.text, Infinity);
      if (!text) continue;
      const subpoints = Array.isArray(pt?.subpoints)
        ? pt.subpoints
            .map((sub) => normalizeMultiline(sub, Infinity))
            .filter(Boolean)
        : [];
      points.push(subpoints.length > 0 ? { text, subpoints } : { text });
    }
    if (points.length === 0) continue;
    sections.push({
      heading: heading || "Details",
      style: sec?.style === "numbered" ? "numbered" : "bullets",
      points,
    });
  }
  return sections;
}

/**
 * Ask a free-form natural-language question with full 7-day context
 * (Free-tier compatible — no paid grounding tools). Returns structured summary & sections.
 */
export async function queryWeeklyTasksWithGemini({
  question,
  snapshot,
  signal,
  fetchImpl,
}) {
  const cleanQuestion = String(question ?? "").trim();
  if (!cleanQuestion) {
    throw new Error("Enter a question to ask Gemini");
  }

  const payload = {
    question: cleanQuestion,
    last7DaysTasks: buildCompactWeeklyPayload(snapshot),
  };

  const activeModel = getSelectedGeminiModel();
  const parsed = await callGeminiStructured({
    model: activeModel,
    systemInstruction:
      "You are the user's knowledgeable assistant with full context of their last 7 days: " +
      "Tasks and Subtasks (created or completed in the last 7 days, all items currently in progress 'doing', and scheduled or multi-week items overlapping the last 7 days — across main list, workspaces, and archived scopes/categories — sent with full parent, subtask, comment/reply, and YYYY-MM-DDTHH:mm timestamp context; 'inWindow' distinguishes matched items from context-only parent/sibling items), " +
      "Routine Cards (all new & existing cards, past 7 days from creation), and Habit Chains (all new & existing habits, past 7 days). " +
      "Never write a wall of text. Return JSON with: " +
      "1) 'summary': a direct 1-3 sentence takeaway answering the question clearly up front. " +
      "2) 'sections': 1-5 logical sections (use 1 focused section for simple questions; 2-5 for broader questions). " +
      "Each section has a short 'heading', 'style' ('numbered' for ordered or prioritized steps, 'bullets' otherwise), and 'points' array. " +
      "Each point has 'text' (specific, thorough detail referencing exact task titles, workspaces/scopes, statuses, dates/times, comments, routine cards, or habits where relevant; use **bold** lead-ins and `code` tags cleanly) and 'subpoints' (nested details for subtasks, comments, or steps, or [] if unnecessary).",
    input: JSON.stringify(payload),
    schema: ASK_RESULT_SCHEMA,
    signal,
    fetchImpl,
  });

  const summary = normalizeMultiline(parsed?.summary, Infinity);
  const sections = normalizeAskSections(parsed?.sections);
  const legacyAnswer =
    !summary && sections.length === 0
      ? normalizeMultiline(parsed?.answer, Infinity)
      : "";
  if (!summary && sections.length === 0 && !legacyAnswer) {
    throw new Error("Gemini returned an empty answer");
  }

  return {
    id: generateId(),
    askedAt: Date.now(),
    question: cleanQuestion,
    model: activeModel,
    ...(summary ? { summary } : {}),
    ...(sections.length > 0 ? { sections } : {}),
    ...(legacyAnswer ? { answer: legacyAnswer } : {}),
  };
}

/* ── Local Caches (Weekly Review & Latest Ask Result) ────────────────────── */

/** Load the most recent locally cached weekly review, or `null` if unavailable. */
export function loadCachedWeeklyReview() {
  try {
    const raw = localStorage.getItem(AI_REVIEW_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || typeof parsed.summary !== "string") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Persist the latest weekly review locally so reopening `#review` preserves it. */
export function saveCachedWeeklyReview(review) {
  try {
    if (!review) {
      localStorage.removeItem(AI_REVIEW_STORAGE_KEY);
      return { ok: true };
    }
    localStorage.setItem(AI_REVIEW_STORAGE_KEY, JSON.stringify(review));
    return { ok: true };
  } catch (err) {
    console.error("Failed to cache weekly review:", err);
    return { ok: false, error: "Could not save review to device storage" };
  }
}

/** Mark a cached review plan idea as added under `scopeId`. */
export function markCachedReviewIdeaAdded(ideaId, scopeId) {
  const cached = loadCachedWeeklyReview();
  if (!cached || !Array.isArray(cached.nextPlanIdeas)) return null;
  const target = cached.nextPlanIdeas.find((idea) => idea.id === ideaId);
  if (!target) return cached;
  target.addedScopeId = scopeId || "main";
  saveCachedWeeklyReview(cached);
  return cached;
}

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
