/**
 * Browser-only Gemini API client (BYOK stored locally outside backups):
 * - Single user-chosen model across Describe, Review, and Query
 * - Local Pacific-day request/token usage & optional RPD budget tracking
 * - Google Search grounded natural-language Query over full 7-day task context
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

const QUERY_RESULT_SCHEMA = {
  type: "object",
  properties: {
    answer: {
      type: "string",
      description:
        "Thorough, descriptive answer using the user's 7-day tasks, descriptions, statuses, timelines, and general knowledge.",
    },
    suggestedSearches: {
      type: "array",
      items: { type: "string" },
      description:
        "1 to 3 concise keyword-focused Google Search queries (<= 120 chars each) so the user can check live web info in their browser.",
    },
  },
  required: ["answer", "suggestedSearches"],
};

/* ── API Key & Single Model Configuration ────────────────────────────────── */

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

/** Read the single manually selected Gemini model ID used for all AI tasks. */
export function getSelectedGeminiModel() {
  try {
    const raw = localStorage.getItem(AI_MODEL_STORAGE_KEY);
    return normalizeGeminiModelId(raw);
  } catch {
    return DEFAULT_GEMINI_MODEL;
  }
}

/** Persist the single Gemini model ID used for Describe, Review, and Query. */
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

/** Fetch selectable text models from `GET /v1/models`, merged with curated defaults. */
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
  const deprecatedOrNonText =
    /(embedding|imagen|veo|lyria|tts|transcribe|genie|decision|robotics|nano-banana|gemini-1\.|gemini-2\.0|gemini-2\.5|gemini-4-argon)/i;

  for (const entry of data?.models || []) {
    const id = normalizeGeminiModelId(entry?.name);
    if (!id || deprecatedOrNonText.test(id)) continue;
    const methods = Array.isArray(entry?.supportedGenerationMethods)
      ? entry.supportedGenerationMethods
      : [];
    if (methods.length > 0 && !methods.includes("generateContent")) continue;
    if (!byId.has(id)) {
      byId.set(id, {
        id,
        label: entry?.displayName ? `${entry.displayName} (${id})` : id,
      });
    }
  }

  return [...byId.values()];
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
    // Fallback to UTC-8 approximation if ICU timezone data is unavailable.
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
      return { ok: false, error: "Daily request limit must be a whole number >= 1" };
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
          lastModel: typeof parsed.lastModel === "string" ? parsed.lastModel : "",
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
export function recordGeminiRateLimit(nowMs = Date.now()) {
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

/** Validate that a citation URL uses `http:` or `https:`. */
function isSafeHttpUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ""));
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** Extract deduplicated Google Search queries and `url_citation` sources from `steps`. */
export function extractGroundingMetadata(interaction) {
  const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
  const searchQueries = [];
  const seenQueries = new Set();
  const citations = [];
  const seenUrls = new Set();

  for (const step of steps) {
    if (!step || typeof step !== "object") continue;

    if (step.type === "google_search_call") {
      const queries = Array.isArray(step.arguments?.queries)
        ? step.arguments.queries
        : [];
      for (const q of queries) {
        const cleanQ = normalizeSingleLine(q, 200);
        if (cleanQ && !seenQueries.has(cleanQ)) {
          seenQueries.add(cleanQ);
          searchQueries.push(cleanQ);
        }
      }
      continue;
    }

    if (step.type === "model_output") {
      for (const block of step.content || []) {
        if (block?.type !== "text") continue;
        for (const ann of block.annotations || []) {
          if (ann?.type !== "url_citation" || !isSafeHttpUrl(ann.url)) continue;
          const cleanUrl = String(ann.url).trim();
          if (seenUrls.has(cleanUrl)) continue;
          seenUrls.add(cleanUrl);
          citations.push({
            url: cleanUrl,
            title: normalizeSingleLine(ann.title || cleanUrl, 160),
          });
        }
      }
    }
  }

  return { searchQueries, citations };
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
    return serverMsg || "Gemini API key was rejected — check your key in Menu";
  }
  if (status === 429) {
    return serverMsg || "Gemini rate limit or quota reached — check usage or wait a moment";
  }
  return serverMsg || `Gemini request failed (HTTP ${status})`;
}

/** Call `POST /v1/interactions` with the single selected model and `store: false`. */
export async function callGeminiInteraction({
  model = getSelectedGeminiModel(),
  systemInstruction,
  input,
  schema = null,
  tools = null,
  signal,
  fetchImpl = globalThis.fetch,
}) {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    const err = new Error("Add your Gemini API key in Menu → Gemini API key");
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
    ...(Array.isArray(tools) && tools.length > 0 ? { tools } : {}),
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
    ...extractGroundingMetadata(data),
  };
}

/** Call `POST /v1/interactions` and parse a structured JSON response. */
export async function callGeminiStructured(options) {
  const result = await callGeminiInteraction(options);
  try {
    return parseStructuredJson(result.rawText);
  } catch {
    throw new Error("Gemini response was not valid JSON");
  }
}

/* ── Compact Weekly Context Serializer ───────────────────────────────────── */

/** Build the exact compact 7-day payload sent to Gemini Ask & Review calls. */
export function buildCompactWeeklyPayload(snapshot) {
  const compactItems = (snapshot?.items || []).map((item) => {
    const comments = Array.isArray(item.comments) ? item.comments : [];
    const subtasks = (item.subtasks || []).map((sub) => {
      const subComments = Array.isArray(sub.comments) ? sub.comments : [];
      return {
        title: sub.title,
        description: sub.description ? sub.description.slice(0, DESC_MAX) : "",
        status: sub.status,
        createdDay: sub.createdDay || undefined,
        doingDay: sub.doingDay || undefined,
        completedDay: sub.completedDay || undefined,
        startDue: sub.startDue || undefined,
        endDue: sub.endDue || undefined,
        ...(subComments.length > 0 ? { comments: subComments } : {}),
      };
    });
    return {
      scope: item.scopeName,
      scopeId: item.scopeId,
      archived: Boolean(item.archived),
      category: item.category,
      ...(item.categoryLimit != null ? { categoryLimit: item.categoryLimit } : {}),
      title: item.title,
      description: item.description ? item.description.slice(0, DESC_MAX) : "",
      status: item.status,
      includedAsParentContext: !item.matchedSelf,
      createdDay: item.createdDay || undefined,
      doingDay: item.doingDay || undefined,
      completedDay: item.completedDay || undefined,
      startDue: item.startDue || undefined,
      endDue: item.endDue || undefined,
      ...(comments.length > 0 ? { comments } : {}),
      ...(subtasks.length > 0 ? { subtasks } : {}),
    };
  });

  return {
    window: {
      startDay: snapshot?.startDay || "",
      endDay: snapshot?.endDay || "",
    },
    counts: snapshot?.counts || {},
    activeScopes: snapshot?.activeScopes || [],
    items: compactItems,
    cards: Array.isArray(snapshot?.cards) ? snapshot.cards : [],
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
  const cleanPrompt = normalizeMultiline(prompt, 1000);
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
            title: parentTask.title || "",
            description: (parentTask.description || "").slice(0, 400),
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
      `Return JSON with "title" (concise, single-line, max ${NAME_MAX} chars) and "description" ` +
      `(helpful plain-text notes or brief steps, max ${DESC_MAX} chars, or "" if unnecessary). ` +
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
      "Tasks and Subtasks (created or moved to doing/done, including their comments/replies and archived scopes/categories), " +
      "Routine Cards (past 7 days from creation), and Habit Chains (past 7 days). " +
      "Do not invent countdowns or Memento mori data. " +
      "Return JSON with: " +
      "1) 'summary': 2-4 plain-text sentences reviewing accomplishments, in-progress bottlenecks, routine cards, habits, and focus. " +
      "2) 'highlights': 2-5 short plain-text bullet insights. " +
      "3) 'nextPlanIdeas': 3-5 concrete next-step tasks, each with 'title' (<= 150 chars), " +
      "'description' (<= 1000 chars), 'targetScope' (must match an id from activeScopes, fallback 'main'), and 'reason' (1 sentence).",
    input: JSON.stringify(payload),
    schema: WEEKLY_REVIEW_SCHEMA,
    signal,
    fetchImpl,
  });

  const activeScopeIds = new Set(
    (snapshot?.activeScopes || []).map((scope) => scope.id),
  );
  const rawIdeas = Array.isArray(parsed?.nextPlanIdeas)
    ? parsed.nextPlanIdeas.slice(0, 6)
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
        reason: normalizeSingleLine(idea?.reason, 240),
        addedScopeId: null,
      };
    })
    .filter(Boolean);

  return {
    generatedAt: Date.now(),
    startDay: snapshot.startDay,
    endDay: snapshot.endDay,
    counts: { ...snapshot.counts },
    summary: normalizeMultiline(parsed?.summary, 1500),
    highlights: Array.isArray(parsed?.highlights)
      ? parsed.highlights
          .map((h) => normalizeSingleLine(h, 240))
          .filter(Boolean)
          .slice(0, 6)
      : [],
    nextPlanIdeas,
  };
}

/** Build a Google Search URL for opening externally in the user's browser. */
export function buildGoogleSearchUrl(rawQuery) {
  const clean = normalizeSingleLine(rawQuery, 200);
  if (!clean) return "https://www.google.com/";
  return `https://www.google.com/search?q=${encodeURIComponent(clean)}`;
}

/** Format a question + compact 7-day task context for pasting into Gemini Web. */
export function formatPromptWithTasksForCopy({ question, snapshot }) {
  const cleanQ = normalizeMultiline(question, 1000);
  const compact = buildCompactWeeklyPayload(snapshot || {});
  const lines = [
    `Question: ${cleanQ}`,
    "",
    `Last 7 days (${compact.window.startDay} to ${compact.window.endDay}):`,
  ];
  if (compact.items.length === 0) {
    lines.push("- (No matching tasks or subtasks in the last 7 days)");
  } else {
    for (const item of compact.items) {
      const descPart = item.description ? ` — ${item.description}` : "";
      lines.push(
        `- [${item.status}] ${item.title} (${item.scope} / ${item.category})${descPart}`,
      );
      for (const sub of item.subtasks || []) {
        const subDesc = sub.description ? ` — ${sub.description}` : "";
        lines.push(`  * [${sub.status}] ${sub.title}${subDesc}`);
      }
    }
  }
  return lines.join("\n");
}

/**
 * Ask a free-form natural-language question with full 7-day Tasks & Subtasks context
 * (Free-tier compatible — no paid `google_search` tool). Returns a descriptive answer
 * plus focused Google Search queries to open in the user's browser.
 */
export async function queryWeeklyTasksWithGemini({
  question,
  snapshot,
  signal,
  fetchImpl,
}) {
  const cleanQuestion = normalizeMultiline(question, 1000);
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
      "Tasks and Subtasks (created or moved to doing/done, across main list, workspaces, archived scopes/categories, with comments/replies), " +
      "Routine Cards (past 7 days from creation), and Habit Chains (past 7 days). " +
      "Return JSON with: " +
      "1) 'answer': a thorough, descriptive answer in clear, well-separated paragraphs referencing their specific tasks, comments, routine cards, habits, statuses, and timelines where relevant " +
      "(use lightweight formatting such as paragraphs, **bold**, or brief lists only when genuinely helpful) without arbitrary brevity. " +
      "2) 'suggestedSearches': 1 to 3 concise, keyword-focused Google Search queries (<= 120 chars each) tailored to this question and relevant tasks " +
      "so the user can open live web results in their browser if needed.",
    input: JSON.stringify(payload),
    schema: QUERY_RESULT_SCHEMA,
    signal,
    fetchImpl,
  });

  const answer = normalizeMultiline(parsed?.answer, 12000);
  if (!answer) {
    throw new Error("Gemini returned an empty answer");
  }

  const seen = new Set();
  const suggestedSearches = [];
  for (const rawQ of Array.isArray(parsed?.suggestedSearches)
    ? parsed.suggestedSearches
    : []) {
    const cleanQ = normalizeSingleLine(rawQ, 120);
    if (cleanQ && !seen.has(cleanQ.toLowerCase())) {
      seen.add(cleanQ.toLowerCase());
      suggestedSearches.push(cleanQ);
      if (suggestedSearches.length >= 4) break;
    }
  }

  return {
    id: generateId(),
    askedAt: Date.now(),
    question: cleanQuestion,
    model: activeModel,
    answer,
    suggestedSearches,
  };
}

/* ── Local Caches (Weekly Review & Latest Query Result) ──────────────────── */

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

/** Load the latest locally cached natural-language Query result, or `null` if absent. */
export function loadCachedReviewQuery() {
  try {
    const raw = localStorage.getItem(AI_QUERY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || typeof parsed.answer !== "string") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Persist or clear the latest natural-language Query result locally. */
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
