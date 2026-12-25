/**
 * Weekly AI Review view (`#reviewView`) with three dedicated header screens:
 * - Ask: Google-Search-style prompt bar with paragraph reply below
 * - Review: 7-day Review feedback + Next plan ideas (`+ Add` / `Edit & Add`)
 * - Model: Inline Gemini API key, model selector, and local usage/quota view
 */

import {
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
import { createReviewModelSettingsController } from "./sheets/aiKeySheet.js";
import { toast } from "./sheets/modalSheets.js";
import {
  createTaskInScope,
  getWeeklyReviewSnapshot,
} from "./store.js";
import { $, esc } from "./utils.js";

const REVIEW_TABS = Object.freeze({
  ask: { btnId: "reviewAskTabBtn", panelId: "reviewAskPanel" },
  review: { btnId: "reviewTabBtn", panelId: "reviewReviewPanel" },
  model: { btnId: "reviewModelTabBtn", panelId: "reviewModelPanel" },
});

let initialized = false;
let isActive = false;
let activeTab = "review";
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
let modelSettings = null;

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

/** Build the Ask reply HTML rendered in paragraphs below the search bar. */
export function buildAskResultHTML(
  queryResult,
  { loading = false, error = "", hasKey = false } = {},
) {
  if (loading) {
    return '<p class="review-ask-status">Searching your tasks…</p>';
  }

  if (error) {
    return `<p class="review-ask-error">${esc(error)}</p>
    ${
      !hasKey
        ? '<div class="review-state-actions"><button class="btn sm primary" type="button" data-review-ui="model">Open Model</button></div>'
        : ""
    }`;
  }

  if (!queryResult) return "";

  const metaParts = [];
  if (queryResult.model) metaParts.push(queryResult.model);
  if (queryResult.askedAt) metaParts.push(formatGeneratedTime(queryResult.askedAt));

  return `<div class="review-ask-reply">${formatDescriptiveAnswerHTML(queryResult.answer)}</div>
  <div class="review-ask-meta-row">
    <span class="review-meta-time">${esc(metaParts.join(" · "))}</span>
    <button class="btn sm ghost" type="button" data-review-ui="clear-query">Clear</button>
  </div>`;
}

/** Build the Review Feedback card HTML across idle/missing-key/loading/error/ready states. */
export function buildReviewFeedbackHTML(
  review,
  { loading = false, error = "", hasKey = false, totalItems = 0 } = {},
) {
  const actionBtn = loading
    ? '<button class="btn sm primary" type="button" disabled>Reviewing…</button>'
    : review && !error
      ? '<button class="btn sm primary" type="button" data-review-ui="run">Re-run</button>'
      : "";

  const head = `<div class="stats-card-head">
    <div class="stats-card-title-group">
      <span class="stats-status-dot is-monthly" aria-hidden="true"></span>
      <h2 class="stats-card-title">Review feedback</h2>
    </div>
    ${actionBtn}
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

/** Sync search bar clear/submit state inside `#reviewAskPanel`. */
function syncAskInputControls() {
  const inputEl = $("reviewAskInput");
  const clearBtn = $("reviewAskClearBtn");
  const submitBtn = $("reviewAskSubmitBtn");
  const hasValue = Boolean(String(inputEl?.value ?? "").length);

  clearBtn?.classList.toggle("hidden", !hasValue);
  if (submitBtn) {
    submitBtn.disabled = isRunningQuery;
  }
}

/** Switch `#reviewView` between `"ask"`, `"review"`, and `"model"` screens. */
function setActiveTab(nextTab, { focus = false } = {}) {
  if (!REVIEW_TABS[nextTab]) return;
  activeTab = nextTab;
  renderReview();

  if (!focus) return;
  if (nextTab === "ask" && !cachedQuery && !isRunningQuery && !lastQueryError) {
    $("reviewAskInput")?.focus?.();
  } else if (nextTab === "model" && !hasGeminiApiKey()) {
    $("reviewAiKeyInput")?.focus?.();
  }
}

/** Re-render header tabs, active screen panel, and section contents inside `#reviewView`. */
function renderReview() {
  if (!isActive) return;

  const snapshot = getWeeklyReviewSnapshot();
  const hasKey = hasGeminiApiKey();
  const selectedModel = getSelectedGeminiModel();

  for (const [tabKey, cfg] of Object.entries(REVIEW_TABS)) {
    const selected = tabKey === activeTab;
    const btn = $(cfg.btnId);
    if (btn) {
      btn.classList.toggle("is-active", selected);
      btn.setAttribute("aria-selected", String(selected));
    }
    $(cfg.panelId)?.classList.toggle("hidden", !selected);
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

  // Ask screen
  const askPanelEl = $("reviewAskPanel");
  const askResultEl = $("reviewAskResult");
  const askHtml = buildAskResultHTML(cachedQuery, {
    loading: isRunningQuery,
    error: lastQueryError,
    hasKey,
  });
  if (askResultEl) {
    askResultEl.innerHTML = askHtml;
    askResultEl.classList.toggle("hidden", !askHtml);
  }
  askPanelEl?.classList.toggle("is-empty", !askHtml);
  syncAskInputControls();

  // Review screen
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

  // Model screen usage counters stay aligned after AI runs
  if (activeTab === "model") {
    modelSettings?.refreshUsage();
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

/** Cancel any active Gemini Ask fetch cleanly. */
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
    toast("Add your Gemini API key first");
    setActiveTab("model", { focus: true });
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
      modelSettings?.refreshUsage();
      renderReview();
    }
  }
}

/** Submit the current `#reviewAskInput` search query on the Ask screen. */
function submitAskQuery() {
  if (isRunningQuery) return;
  const inputEl = $("reviewAskInput");
  const question = String(inputEl?.value ?? "").trim();
  if (!question) {
    toast("Enter a question first");
    inputEl?.focus?.();
    return;
  }
  if (!hasGeminiApiKey()) {
    lastQueryError =
      "Connect your Gemini API key in Model to ask about your tasks.";
    renderReview();
    return;
  }
  void runTaskQuery(question);
}

/** Execute a free-form Ask query against Gemini with full 7-day task context. */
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
  } catch (err) {
    if (err?.name === "AbortError" || reqSeq !== queryRequestSeq) return;
    lastQueryError = err?.message || "Could not answer question";
  } finally {
    if (reqSeq === queryRequestSeq) {
      queryAbortController = null;
      isRunningQuery = false;
      modelSettings?.refreshUsage();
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

  modelSettings = createReviewModelSettingsController({
    onSettingsChanged: () => {
      lastReviewError = "";
      lastQueryError = "";
      callbacks.onSettingsChanged();
      renderReview();
    },
  });
  modelSettings.bind();

  $("reviewBackBtn")?.addEventListener("click", () => {
    cancelReviewRequest();
    cancelQueryRequest();
    modelSettings?.abortModelFetch();
    callbacks.onBackHome();
  });

  $("reviewInfoBtn")?.addEventListener("click", () => {
    isSnapshotOpen = !isSnapshotOpen;
    renderReview();
  });

  for (const [tabKey, cfg] of Object.entries(REVIEW_TABS)) {
    $(cfg.btnId)?.addEventListener("click", () => {
      setActiveTab(tabKey, { focus: true });
    });
  }

  $("reviewAskForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    submitAskQuery();
  });

  $("reviewAskInput")?.addEventListener("input", () => {
    syncAskInputControls();
  });

  $("reviewAskClearBtn")?.addEventListener("click", () => {
    const inputEl = $("reviewAskInput");
    if (inputEl) {
      inputEl.value = "";
      inputEl.focus?.();
    }
    syncAskInputControls();
  });

  $("reviewAskSubmitBtn")?.addEventListener("click", () => {
    submitAskQuery();
  });

  $("reviewBody")?.addEventListener("click", (e) => {
    const uiTrigger = e.target.closest("[data-review-ui]");
    if (uiTrigger) {
      const action = uiTrigger.getAttribute("data-review-ui");
      if (action === "run") {
        void triggerReviewRun();
      } else if (action === "query" || action === "ask") {
        setActiveTab("ask", { focus: true });
      } else if (action === "key" || action === "model") {
        setActiveTab("model", { focus: true });
      } else if (action === "clear-query") {
        cancelQueryRequest();
        cachedQuery = null;
        lastQueryError = "";
        pendingQueryQuestion = "";
        saveCachedReviewQuery(null);
        const inputEl = $("reviewAskInput");
        if (inputEl) inputEl.value = "";
        renderReview();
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

/** Activate `#reviewView` and display the Review screen by default. */
export function activateReviewView() {
  isActive = true;
  activeTab = "review";
  isSnapshotOpen = false;
  lastReviewError = "";
  lastQueryError = "";
  cachedReview = loadCachedWeeklyReview();
  cachedQuery = loadCachedReviewQuery();
  const inputEl = $("reviewAskInput");
  if (inputEl) {
    inputEl.value = cachedQuery?.question || "";
  }
  modelSettings?.sync();
  renderReview();
}

/** Deactivate `#reviewView` and abort any active Gemini calls when navigating away. */
export function deactivateReviewView() {
  isActive = false;
  isSnapshotOpen = false;
  cancelReviewRequest();
  cancelQueryRequest();
  modelSettings?.abortModelFetch();
}

/** Refresh `#reviewView` if currently visible (e.g., after adding a task or storage sync). */
export function refreshReviewView() {
  if (!isActive) return;
  cachedReview = loadCachedWeeklyReview();
  cachedQuery = loadCachedReviewQuery();
  modelSettings?.sync();
  renderReview();
}
