/**
 * Browser-only Gemini API client (BYOK stored locally outside backups) and
 * structured task-drafting + 7-day review helpers.
 */

import {
  AI_API_KEY_STORAGE_KEY,
  AI_REVIEW_STORAGE_KEY,
  DESC_MAX,
  GEMINI_MODELS,
  NAME_MAX,
} from "./constants.js";
import { generateId, normalizeMultiline, normalizeSingleLine } from "./utils.js";

const GEMINI_INTERACTIONS_URL =
  "https://generativelanguage.googleapis.com/v1/interactions";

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
    return serverMsg || "Gemini API key was rejected — check your key in Menu";
  }
  if (status === 429) {
    return "Gemini rate limit reached — wait a moment and try again";
  }
  return serverMsg || `Gemini request failed (HTTP ${status})`;
}

/** Call `POST /v1/interactions` with JSON Schema `response_format` and `store: false`. */
export async function callGeminiStructured({
  model,
  systemInstruction,
  input,
  schema,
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

  let response;
  try {
    response = await fetchImpl(GEMINI_INTERACTIONS_URL, {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        model,
        system_instruction: systemInstruction,
        input,
        store: false,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema,
        },
      }),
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
    throw new Error(buildApiErrorMessage(response.status, data));
  }

  if (data?.status === "failed" || data?.status === "cancelled") {
    const reason = data?.errors?.[0]?.message || `Interaction ${data.status}`;
    throw new Error(reason);
  }

  const rawText = extractInteractionOutputText(data);
  if (!rawText) {
    throw new Error("Gemini returned no text output");
  }

  try {
    return parseStructuredJson(rawText);
  } catch {
    throw new Error("Gemini response was not valid JSON");
  }
}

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
    model: GEMINI_MODELS.FAST,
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
  const compactItems = (snapshot?.items || []).map((item) => ({
    scope: item.scopeName,
    scopeId: item.scopeId,
    archived: Boolean(item.archived),
    category: item.category,
    title: item.title,
    description: item.description ? item.description.slice(0, 300) : "",
    status: item.status,
    includedAsParentContext: !item.matchedSelf,
    createdDay: item.createdDay || undefined,
    completedDay: item.completedDay || undefined,
    startDue: item.startDue || undefined,
    endDue: item.endDue || undefined,
    subtasks: (item.subtasks || []).map((sub) => ({
      title: sub.title,
      description: sub.description ? sub.description.slice(0, 200) : "",
      status: sub.status,
      createdDay: sub.createdDay || undefined,
      completedDay: sub.completedDay || undefined,
      startDue: sub.startDue || undefined,
      endDue: sub.endDue || undefined,
    })),
  }));

  const payload = {
    window: {
      startDay: snapshot.startDay,
      endDay: snapshot.endDay,
    },
    counts: snapshot.counts,
    activeScopes: snapshot.activeScopes,
    items: compactItems,
  };

  const parsed = await callGeminiStructured({
    model: GEMINI_MODELS.GENERAL,
    systemInstruction:
      "You are a concise, practical productivity coach reviewing ONLY the user's Tasks and Subtasks from the last 7 days " +
      "(including active, in-progress/doing, done, won't-do, and archived scopes/categories). " +
      "Do not invent or mention routine cards or habits. " +
      "Return JSON with: " +
      "1) 'summary': 2-4 plain-text sentences reviewing accomplishments, in-progress bottlenecks, and focus. " +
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
