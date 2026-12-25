/**
 * Weekly AI Review & Next Plan view (`#reviewView`):
 * - Inspects Tasks & Subtasks from the rolling last 7 days across main list,
 *   workspaces, and archived items
 * - Supports unlimited Review runs, natural-language Query (with Google Search
 *   + full 7-day context), and `+ Add` / `Edit & Add` on suggested plan ideas.
 */

import {
  buildGoogleSearchUrl,
  formatPromptWithTasksForCopy,
  generateWeeklyReviewWithGemini,
  getSelectedGeminiModel,
  hasGeminiApiKey,
  loadCachedReviewQuery,
  loadCachedWeeklyReview,
  markCachedReviewIdeaAdded,
  queryWeeklyTasksWithGemini,
  saveCachedReviewQuery,
  saveCachedWeeklyReview,
} from "./ai.js";
import { DESC_MAX } from "./constants.js";
import { openGeminiApiKeySheet } from "./sheets/aiKeySheet.js";
import { openTextPopoutSheet, toast } from "./sheets/modalSheets.js";
import {
  createTaskInScope,
  getWeeklyReviewSnapshot,
} from "./store.js";
import { $, esc } from "./utils.js";

let initialized = false;
let isActive = false;
let isSnapshotOpen = false;
let isGeneratingReview = false;
let isRunningQuery = false;
let reviewAbortController = null;
let queryAbortController = null;
let reviewRequestSeq = 0;
let queryRequestSeq = 0;
let lastReviewError = "";
let lastQueryError = "";
let pendingQueryQuestion = "";
let cachedReview = null;
let cachedQuery = null;

let callbacks = {
  onBackHome: () => {},
  onEditAndAddIdea: () => {},
  onDataChanged: () => {},
  onSettingsChanged: () => {},
};

/** Format a `YYYY-MM-DD` date string into a compact label (e.g. `"Dec 25"`). */
function formatShortDay(dayStr) {
  if (!dayStr || !/^\d{4}-\d{2}-\d{2}$/.test(dayStr)) return String(dayStr ?? "");
  const [y, m, d] = dayStr.split("-").map(Number);
  return new Date(y, m - 1, d, 12, 0, 0, 0).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

/** Format a rolling 7-day window range like `"Dec 19 – Dec 25"`. */
export function formatReviewDateRange(startDay, endDay) {
  return `${formatShortDay(startDay)} – ${formatShortDay(endDay)}`;
}

/** Format a local timestamp into a compact `"Dec 25, 2:05 PM"` label. */
function formatGeneratedTime(ms) {
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Resolve an idea's target scope against currently active scopes, falling back to Main list. */
function resolveScopeMeta(scopeId, activeScopes) {
  const found = (activeScopes || []).find((s) => s.id === scopeId);
  if (found) return found;
  return { id: "main", name: "Main list" };
}

/** Safely format plain/lightweight-markdown Gemini answer text into XSS-safe HTML. */
export function formatDescriptiveAnswerHTML(rawText) {
  const text = String(rawText ?? "").replace(/\r\n?/g, "\n").trim();
  if (!text) return "";

  const formatInline = (line) =>
    esc(line).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

  const lines = text.split("\n");
  const blocks = [];
  let listType = null;
  let listItems = [];
  let paraLines = [];

  const flushPara = () => {
    if (paraLines.length === 0) return;
    blocks.push(`<p>${paraLines.map(formatInline).join("<br>")}</p>`);
    paraLines = [];
  };

  const flushList = () => {
    if (!listType || listItems.length === 0) {
      listType = null;
      listItems = [];
      return;
    }
    const itemsHtml = listItems
      .map((item) => `<li>${formatInline(item)}</li>`)
      .join("");
    blocks.push(`<${listType}>${itemsHtml}</${listType}>`);
    listType = null;
    listItems = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushPara();
      flushList();
      continue;
    }

    const headingMatch = /^#{1,4}\s+(.+)$/.exec(line);
    if (headingMatch) {
      flushPara();
      flushList();
      blocks.push(`<h4 class="review-answer-h">${formatInline(headingMatch[1])}</h4>`);
      continue;
    }

    const bulletMatch = /^[-*•]\s+(.+)$/.exec(line);
    if (bulletMatch) {
      flushPara();
      if (listType !== "ul") {
        flushList();
        listType = "ul";
      }
      listItems.push(bulletMatch[1]);
      continue;
    }

    const numMatch = /^\d+[.)]\s+(.+)$/.exec(line);
    if (numMatch) {
      flushPara();
      if (listType !== "ol") {
        flushList();
        listType = "ol";
      }
      listItems.push(numMatch[1]);
      continue;
    }

    flushList();
    paraLines.push(rawLine.trimEnd());
  }

  flushPara();
  flushList();
  return blocks.join("");
}

/** Build the Last 7 Days snapshot summary card HTML. */
export function buildReviewSnapshotHTML(
  snapshot,
  review = null,
  activeModel = getSelectedGeminiModel(),
) {
  const counts = snapshot?.counts || {
    total: 0,
    todo: 0,
    doing: 0,
    done: 0,
    "wont-do": 0,
  };
  const rangeLabel = formatReviewDateRange(snapshot?.startDay, snapshot?.endDay);
  const generatedText = review?.generatedAt
    ? `Updated ${formatGeneratedTime(review.generatedAt)}`
    : "";
  const metaParts = [`Model: ${activeModel}`];
  if (generatedText) metaParts.push(generatedText);

  return `<div class="stats-card-head">
      <div class="stats-card-title-group">
        <span class="stats-status-dot is-daily" aria-hidden="true"></span>
        <h2 class="stats-card-title">Last 7 days</h2>
      </div>
      <span class="review-range-pill">${esc(rangeLabel)}</span>
    </div>
    <div class="review-snapshot-body">
      <div class="review-count-row">
        <span class="review-count-chip"><strong>${counts.total}</strong> total</span>
        <span class="review-count-chip is-done"><strong>${counts.done}</strong> done</span>
        <span class="review-count-chip is-doing"><strong>${counts.doing}</strong> doing</span>
        <span class="review-count-chip is-todo"><strong>${counts.todo}</strong> to-do</span>
        <span class="review-count-chip is-wont"><strong>${counts["wont-do"]}</strong> wont do</span>
      </div>
      <p class="review-snapshot-note">Includes tasks &amp; subtasks created, in progress (doing), or done in the last 7 days across main list, workspaces, and archived items.</p>
      <span class="review-meta-time">${esc(metaParts.join(" · "))}</span>
    </div>`;
}

/** Build the Query Results card HTML positioned above Review Feedback & Next Plan Ideas. */
export function buildReviewQueryHTML(
  queryResult,
  { loading = false, error = "", pendingQuestion = "", hasKey = false } = {},
) {
  if (!loading && !error && !queryResult) return "";

  const headActions = loading
    ? ""
    : `<div class="review-query-head-actions">
        <button class="btn sm ghost" type="button" data-review-ui="query">Ask again</button>
        <button class="btn sm ghost" type="button" data-review-ui="clear-query">Clear</button>
      </div>`;

  const head = `<div class="stats-card-head">
    <div class="stats-card-title-group">
      <span class="stats-status-dot is-query" aria-hidden="true"></span>
      <h2 class="stats-card-title">Query result</h2>
    </div>
    ${headActions}
  </div>`;

  const questionText = loading
    ? pendingQuestion
    : error
      ? pendingQuestion || queryResult?.question || ""
      : queryResult?.question || "";
  const questionHtml = questionText
    ? `<div class="review-query-question"><span class="review-query-q-tag">Q</span><span>${esc(questionText)}</span></div>`
    : "";

  if (loading) {
    return `${head}
    <div class="review-state-box">
      ${questionHtml}
      <p class="review-state-title">Answering your query…</p>
      <p class="review-state-sub">Reviewing your full 7-day task list with Gemini.</p>
    </div>`;
  }

  if (error) {
    return `${head}
    <div class="review-state-box">
      ${questionHtml}
      <p class="review-state-title is-error">Query failed</p>
      <p class="review-state-sub">${esc(error)}</p>
      <div class="review-state-actions">
        <button class="btn sm primary" type="button" data-review-ui="query">Ask again</button>
        ${
          !hasKey
            ? '<button class="btn sm" type="button" data-review-ui="key">Set API key</button>'
            : ""
        }
      </div>
    </div>`;
  }

  const metaParts = [];
  if (queryResult.model) metaParts.push(queryResult.model);
  if (queryResult.askedAt) metaParts.push(formatGeneratedTime(queryResult.askedAt));

  const searches =
    Array.isArray(queryResult.suggestedSearches) &&
    queryResult.suggestedSearches.length > 0
      ? queryResult.suggestedSearches
      : queryResult.question
        ? [queryResult.question]
        : [];

  const searchLinksHtml =
    searches.length > 0
      ? `<div class="review-citations">
          <span class="review-citations-label">Search in browser</span>
          <div class="review-citation-list">
            ${searches
              .map(
                (q) =>
                  `<a class="review-citation-link" href="${esc(buildGoogleSearchUrl(q))}" target="_blank" rel="noopener noreferrer">🔍 ${esc(q)} ↗</a>`,
              )
              .join("")}
          </div>
        </div>`
      : "";

  const externalToolsHtml = `<div class="review-query-footer-actions">
    <button class="btn sm" type="button" data-review-ui="copy-query">Copy with tasks</button>
    <a class="btn sm ghost" href="https://gemini.google.com/app" target="_blank" rel="noopener noreferrer">Open Gemini Web ↗</a>
  </div>`;

  return `${head}
  <div class="review-query-body">
    ${questionHtml}
    <div class="review-query-answer">${formatDescriptiveAnswerHTML(queryResult.answer)}</div>
    ${searchLinksHtml}
    ${externalToolsHtml}
    ${
      metaParts.length > 0
        ? `<span class="review-meta-time">${esc(metaParts.join(" · "))}</span>`
        : ""
    }
  </div>`;
}

/** Build the Review Feedback card HTML across idle/missing-key/loading/error/ready states. */
export function buildReviewFeedbackHTML(
  review,
  { loading = false, error = "", hasKey = false, totalItems = 0 } = {},
) {
  const head = `<div class="stats-card-head">
    <div class="stats-card-title-group">
      <span class="stats-status-dot is-monthly" aria-hidden="true"></span>
      <h2 class="stats-card-title">Review feedback</h2>
    </div>
  </div>`;

  if (loading) {
    return `${head}
    <div class="review-state-box">
      <p class="review-state-title">Reviewing your last 7 days…</p>
      <p class="review-state-sub">Analyzing tasks &amp; subtasks with Gemini.</p>
    </div>`;
  }

  if (error) {
    return `${head}
    <div class="review-state-box">
      <p class="review-state-title is-error">Could not generate review</p>
      <p class="review-state-sub">${esc(error)}</p>
      <div class="review-state-actions">
        <button class="btn sm primary" type="button" data-review-ui="run">Try again</button>
        ${
          !hasKey
            ? '<button class="btn sm" type="button" data-review-ui="key">Set API key</button>'
            : ""
        }
      </div>
    </div>`;
  }

  if (!review) {
    if (!hasKey) {
      return `${head}
      <div class="review-state-box">
        <p class="review-state-title">Connect your Gemini API key</p>
        <p class="review-state-sub">Your key is stored only in this browser and excluded from backups.</p>
        <div class="review-state-actions">
          <button class="btn sm primary" type="button" data-review-ui="key">Set Gemini API key</button>
        </div>
      </div>`;
    }
    return `${head}
    <div class="review-state-box">
      <p class="review-state-title">${totalItems > 0 ? "Ready to review or query your week" : "No tasks in the last 7 days yet"}</p>
      <p class="review-state-sub">${totalItems > 0 ? "Tap Run review for feedback + next-plan ideas, or tap Query to ask anything about your tasks." : "Add a task, run a review for ideas, or tap Query to ask Gemini anything."}</p>
      <div class="review-state-actions">
        <button class="btn sm primary" type="button" data-review-ui="run">Run review</button>
        <button class="btn sm" type="button" data-review-ui="query">Query tasks</button>
      </div>
    </div>`;
  }

  const highlightsHtml =
    Array.isArray(review.highlights) && review.highlights.length > 0
      ? `<ul class="review-highlights">${review.highlights
          .map((item) => `<li>${esc(item)}</li>`)
          .join("")}</ul>`
      : "";

  return `${head}
  <div class="review-feedback-body">
    <p class="review-summary-text">${esc(review.summary)}</p>
    ${highlightsHtml}
  </div>`;
}

/** Build the Next Plan Ideas list HTML with `+ Add` and `Edit & Add` buttons per idea. */
export function buildReviewPlanHTML(review, activeScopes = []) {
  const ideas = Array.isArray(review?.nextPlanIdeas) ? review.nextPlanIdeas : [];
  if (ideas.length === 0) {
    return "";
  }

  const cardsHtml = ideas
    .map((idea) => {
      const target = resolveScopeMeta(idea.targetScope, activeScopes);
      const isAdded = Boolean(idea.addedScopeId);
      const addedScope = isAdded
        ? resolveScopeMeta(idea.addedScopeId, activeScopes)
        : null;
      const descHtml = idea.description
        ? `<p class="review-idea-desc">${esc(idea.description)}</p>`
        : "";
      const reasonHtml = idea.reason
        ? `<p class="review-idea-reason">${esc(idea.reason)}</p>`
        : "";

      const actionsHtml = isAdded
        ? `<span class="review-idea-added">Added to ${esc(addedScope.name)}</span>`
        : `<button class="btn sm primary" type="button" data-review-action="add" data-idea-id="${esc(idea.id)}">＋ Add</button>
           <button class="btn sm" type="button" data-review-action="edit-add" data-idea-id="${esc(idea.id)}">Edit &amp; Add</button>`;

      return `<article class="review-idea-card${isAdded ? " is-added" : ""}">
        <div class="review-idea-head">
          <h3 class="review-idea-title">${esc(idea.title)}</h3>
          <span class="review-scope-pill">${esc(target.name)}</span>
        </div>
        ${descHtml}
        ${reasonHtml}
        <div class="review-idea-actions">
          ${actionsHtml}
        </div>
      </article>`;
    })
    .join("");

  return `<div class="review-plan-head">
      <h2 class="stats-card-title">Next plan ideas</h2>
    </div>
    <div class="review-idea-list">${cardsHtml}</div>`;
}

/** Re-render all sections inside `#reviewView`. */
function renderReview() {
  if (!isActive) return;

  const snapshot = getWeeklyReviewSnapshot();
  const hasKey = hasGeminiApiKey();
  const selectedModel = getSelectedGeminiModel();

  const runBtn = $("reviewRunBtn");
  if (runBtn) {
    runBtn.disabled = isGeneratingReview;
    runBtn.textContent = isGeneratingReview
      ? "Reviewing…"
      : cachedReview
        ? "Re-run"
        : "Run review";
  }

  const queryBtn = $("reviewQueryBtn");
  if (queryBtn) {
    queryBtn.disabled = isRunningQuery;
    queryBtn.textContent = isRunningQuery ? "Querying…" : "Query";
  }

  const keyBtn = $("reviewKeyBtn");
  if (keyBtn) {
    keyBtn.textContent = hasKey ? "AI key" : "Set key";
  }

  const infoBtn = $("reviewInfoBtn");
  if (infoBtn) {
    infoBtn.classList.toggle("is-active", isSnapshotOpen);
    infoBtn.setAttribute("aria-expanded", String(isSnapshotOpen));
  }

  const snapshotEl = $("reviewSnapshotCard");
  if (snapshotEl) {
    snapshotEl.classList.toggle("hidden", !isSnapshotOpen);
    snapshotEl.innerHTML = isSnapshotOpen
      ? buildReviewSnapshotHTML(snapshot, cachedReview, selectedModel)
      : "";
  }

  const queryCardEl = $("reviewQueryCard");
  if (queryCardEl) {
    const queryHtml = buildReviewQueryHTML(cachedQuery, {
      loading: isRunningQuery,
      error: lastQueryError,
      pendingQuestion: pendingQueryQuestion,
      hasKey,
    });
    queryCardEl.innerHTML = queryHtml;
    queryCardEl.classList.toggle("hidden", !queryHtml);
  }

  const feedbackEl = $("reviewFeedbackCard");
  if (feedbackEl) {
    feedbackEl.innerHTML = buildReviewFeedbackHTML(cachedReview, {
      loading: isGeneratingReview,
      error: lastReviewError,
      hasKey,
      totalItems: snapshot.counts.total,
    });
  }

  const planEl = $("reviewPlanSection");
  if (planEl) {
    const planHtml =
      isGeneratingReview || !cachedReview
        ? ""
        : buildReviewPlanHTML(cachedReview, snapshot.activeScopes);
    planEl.innerHTML = planHtml;
    planEl.classList.toggle("hidden", !planHtml);
  }
}

/** Cancel any active Gemini review fetch cleanly. */
function cancelReviewRequest() {
  reviewRequestSeq += 1;
  if (reviewAbortController) {
    reviewAbortController.abort();
    reviewAbortController = null;
  }
  isGeneratingReview = false;
}

/** Cancel any active Gemini natural-language query fetch cleanly. */
function cancelQueryRequest() {
  queryRequestSeq += 1;
  if (queryAbortController) {
    queryAbortController.abort();
    queryAbortController = null;
  }
  isRunningQuery = false;
}

/** Run (or re-run) a Gemini review over the rolling 7-day Tasks & Subtasks snapshot. */
async function triggerReviewRun() {
  if (isGeneratingReview) return;
  if (!hasGeminiApiKey()) {
    openGeminiApiKeySheet({
      onSaved: ({ hasKey }) => {
        callbacks.onSettingsChanged();
        renderReview();
        if (hasKey && isActive) void triggerReviewRun();
      },
    });
    return;
  }

  cancelReviewRequest();
  const reqSeq = ++reviewRequestSeq;
  const controller = new AbortController();
  reviewAbortController = controller;
  isGeneratingReview = true;
  lastReviewError = "";
  renderReview();

  try {
    const snapshot = getWeeklyReviewSnapshot();
    const review = await generateWeeklyReviewWithGemini({
      snapshot,
      signal: controller.signal,
    });
    if (reqSeq !== reviewRequestSeq) return;
    cachedReview = review;
    saveCachedWeeklyReview(review);
    callbacks.onSettingsChanged();
    toast("Review ready");
  } catch (err) {
    if (err?.name === "AbortError" || reqSeq !== reviewRequestSeq) return;
    lastReviewError = err?.message || "Could not generate review";
  } finally {
    if (reqSeq === reviewRequestSeq) {
      reviewAbortController = null;
      isGeneratingReview = false;
      renderReview();
    }
  }
}

/** Open the natural-language Query input popout and submit against 7-day tasks + web search. */
function openQueryPrompt() {
  if (isRunningQuery) return;
  if (!hasGeminiApiKey()) {
    openGeminiApiKeySheet({
      onSaved: ({ hasKey }) => {
        callbacks.onSettingsChanged();
        renderReview();
        if (hasKey && isActive) openQueryPrompt();
      },
    });
    return;
  }

  openTextPopoutSheet({
    title: "Query last 7 days",
    label: "Ask anything about your tasks",
    value: lastQueryError ? pendingQueryQuestion : "",
    placeholder:
      "e.g. Which in-progress task is riskiest, or how should I break down task X?",
    max: DESC_MAX,
    multiline: true,
    required: true,
    emptyMsg: "Enter a question first",
    doneLabel: "Ask",
    onApply: (question) => {
      void runTaskQuery(question);
    },
  });
}

/** Execute a free-form Query against Gemini with full 7-day context + Google Search. */
async function runTaskQuery(question) {
  cancelQueryRequest();
  const reqSeq = ++queryRequestSeq;
  const controller = new AbortController();
  queryAbortController = controller;
  isRunningQuery = true;
  lastQueryError = "";
  pendingQueryQuestion = question;
  renderReview();

  try {
    const snapshot = getWeeklyReviewSnapshot();
    const queryResult = await queryWeeklyTasksWithGemini({
      question,
      snapshot,
      signal: controller.signal,
    });
    if (reqSeq !== queryRequestSeq) return;
    cachedQuery = queryResult;
    pendingQueryQuestion = "";
    saveCachedReviewQuery(queryResult);
    callbacks.onSettingsChanged();
    toast("Query answered");
  } catch (err) {
    if (err?.name === "AbortError" || reqSeq !== queryRequestSeq) return;
    lastQueryError = err?.message || "Could not answer query";
  } finally {
    if (reqSeq === queryRequestSeq) {
      queryAbortController = null;
      isRunningQuery = false;
      renderReview();
    }
  }
}

/** Initialize `#reviewView` listeners once at startup. */
export function initReviewView({
  onBackHome = () => {},
  onEditAndAddIdea = () => {},
  onDataChanged = () => {},
  onSettingsChanged = () => {},
} = {}) {
  if (initialized) return;
  initialized = true;
  callbacks = { onBackHome, onEditAndAddIdea, onDataChanged, onSettingsChanged };

  $("reviewBackBtn")?.addEventListener("click", () => {
    cancelReviewRequest();
    cancelQueryRequest();
    callbacks.onBackHome();
  });

  $("reviewInfoBtn")?.addEventListener("click", () => {
    isSnapshotOpen = !isSnapshotOpen;
    renderReview();
  });

  $("reviewKeyBtn")?.addEventListener("click", () => {
    openGeminiApiKeySheet({
      onSaved: () => {
        callbacks.onSettingsChanged();
        renderReview();
      },
    });
  });

  $("reviewQueryBtn")?.addEventListener("click", () => {
    openQueryPrompt();
  });

  $("reviewRunBtn")?.addEventListener("click", () => {
    void triggerReviewRun();
  });

  $("reviewBody")?.addEventListener("click", (e) => {
    const uiTrigger = e.target.closest("[data-review-ui]");
    if (uiTrigger) {
      const action = uiTrigger.getAttribute("data-review-ui");
      if (action === "run") {
        void triggerReviewRun();
      } else if (action === "query") {
        openQueryPrompt();
      } else if (action === "copy-query") {
        if (!cachedQuery) return;
        const snapshot = getWeeklyReviewSnapshot();
        const textToCopy = formatPromptWithTasksForCopy({
          question: cachedQuery.question,
          snapshot,
        });
        if (navigator?.clipboard?.writeText) {
          navigator.clipboard
            .writeText(textToCopy)
            .then(() => toast("Copied question + 7-day tasks"))
            .catch(() => toast("Could not access clipboard"));
        } else {
          toast("Clipboard unavailable in this browser");
        }
      } else if (action === "clear-query") {
        cancelQueryRequest();
        cachedQuery = null;
        lastQueryError = "";
        pendingQueryQuestion = "";
        saveCachedReviewQuery(null);
        renderReview();
      } else if (action === "key") {
        openGeminiApiKeySheet({
          onSaved: () => {
            callbacks.onSettingsChanged();
            renderReview();
          },
        });
      }
      return;
    }

    const ideaBtn = e.target.closest("[data-review-action]");
    if (!ideaBtn || !cachedReview) return;
    const action = ideaBtn.getAttribute("data-review-action");
    const ideaId = ideaBtn.getAttribute("data-idea-id");
    const idea = cachedReview.nextPlanIdeas?.find((item) => item.id === ideaId);
    if (!idea || idea.addedScopeId) return;

    const snapshot = getWeeklyReviewSnapshot();
    const target = resolveScopeMeta(idea.targetScope, snapshot.activeScopes);

    if (action === "add") {
      const res = createTaskInScope(target.id, {
        title: idea.title,
        description: idea.description,
      });
      if (!res.ok) {
        toast(res.error);
        return;
      }
      cachedReview =
        markCachedReviewIdeaAdded(idea.id, target.id) || cachedReview;
      renderReview();
      callbacks.onDataChanged();
      toast(`Added to ${target.name}`);
      return;
    }

    if (action === "edit-add") {
      callbacks.onEditAndAddIdea({
        ideaId: idea.id,
        title: idea.title,
        description: idea.description,
        targetScope: target.id,
        onIdeaAdded: (usedScopeId) => {
          cachedReview =
            markCachedReviewIdeaAdded(idea.id, usedScopeId || target.id) ||
            cachedReview;
          renderReview();
        },
      });
    }
  });
}

/** Activate `#reviewView` and display cached query/review (keeping Last 7 days tucked under `ⓘ`). */
export function activateReviewView() {
  isActive = true;
  isSnapshotOpen = false;
  lastReviewError = "";
  lastQueryError = "";
  cachedReview = loadCachedWeeklyReview();
  cachedQuery = loadCachedReviewQuery();
  renderReview();
}

/** Deactivate `#reviewView` and abort any active Gemini calls when navigating away. */
export function deactivateReviewView() {
  isActive = false;
  isSnapshotOpen = false;
  cancelReviewRequest();
  cancelQueryRequest();
}

/** Refresh `#reviewView` if currently visible (e.g., after adding a task or storage sync). */
export function refreshReviewView() {
  if (!isActive) return;
  cachedReview = loadCachedWeeklyReview();
  cachedQuery = loadCachedReviewQuery();
  renderReview();
}
