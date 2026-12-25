/**
 * Weekly AI Review & Next Plan view (`#reviewView`):
 * inspects Tasks & Subtasks from the rolling last 7 days across main list,
 * workspaces, and archived items, and lets users add or edit-and-add ideas.
 */

import {
  generateWeeklyReviewWithGemini,
  hasGeminiApiKey,
  loadCachedWeeklyReview,
  markCachedReviewIdeaAdded,
  saveCachedWeeklyReview,
} from "./ai.js";
import { openGeminiApiKeySheet } from "./sheets/aiKeySheet.js";
import { toast } from "./sheets/modalSheets.js";
import {
  createTaskInScope,
  getWeeklyReviewSnapshot,
} from "./store.js";
import { $, esc } from "./utils.js";

let initialized = false;
let isActive = false;
let isGenerating = false;
let reviewAbortController = null;
let reviewRequestSeq = 0;
let lastError = "";
let cachedReview = null;

let callbacks = {
  onBackHome: () => {},
  onEditAndAddIdea: () => {},
  onDataChanged: () => {},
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

/** Format a local timestamp into a compact `"Today 2:05 PM"` or `"Dec 25, 2:05 PM"` label. */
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

/** Build the Last 7 Days snapshot summary card HTML. */
export function buildReviewSnapshotHTML(snapshot, review = null) {
  const counts = snapshot?.counts || {
    total: 0,
    todo: 0,
    doing: 0,
    done: 0,
    "wont-do": 0,
  };
  const rangeLabel = formatReviewDateRange(snapshot?.startDay, snapshot?.endDay);
  const generatedText = review?.generatedAt
    ? `<span class="review-meta-time">Updated ${esc(formatGeneratedTime(review.generatedAt))}</span>`
    : "";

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
      ${generatedText}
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
      <p class="review-state-title">${totalItems > 0 ? "Ready to review your week" : "No tasks in the last 7 days yet"}</p>
      <p class="review-state-sub">${totalItems > 0 ? "Tap Run review to get feedback and next-plan task ideas. You can re-run anytime." : "Add a task or run a review anyway for fresh planning ideas."}</p>
      <div class="review-state-actions">
        <button class="btn sm primary" type="button" data-review-ui="run">Run review</button>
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

  const runBtn = $("reviewRunBtn");
  if (runBtn) {
    runBtn.disabled = isGenerating;
    runBtn.textContent = isGenerating
      ? "Reviewing…"
      : cachedReview
        ? "Re-run"
        : "Run review";
  }

  const keyBtn = $("reviewKeyBtn");
  if (keyBtn) {
    keyBtn.textContent = hasKey ? "API key" : "Set key";
  }

  const snapshotEl = $("reviewSnapshotCard");
  if (snapshotEl) {
    snapshotEl.innerHTML = buildReviewSnapshotHTML(snapshot, cachedReview);
  }

  const feedbackEl = $("reviewFeedbackCard");
  if (feedbackEl) {
    feedbackEl.innerHTML = buildReviewFeedbackHTML(cachedReview, {
      loading: isGenerating,
      error: lastError,
      hasKey,
      totalItems: snapshot.counts.total,
    });
  }

  const planEl = $("reviewPlanSection");
  if (planEl) {
    const planHtml =
      isGenerating || !cachedReview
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
  isGenerating = false;
}

/** Run (or re-run) a Gemini review over the rolling 7-day Tasks & Subtasks snapshot. */
async function triggerReviewRun() {
  if (isGenerating) return;
  if (!hasGeminiApiKey()) {
    openGeminiApiKeySheet({
      onSaved: ({ hasKey }) => {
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
  isGenerating = true;
  lastError = "";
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
    toast("Review ready");
  } catch (err) {
    if (err?.name === "AbortError" || reqSeq !== reviewRequestSeq) return;
    lastError = err?.message || "Could not generate review";
  } finally {
    if (reqSeq === reviewRequestSeq) {
      reviewAbortController = null;
      isGenerating = false;
      renderReview();
    }
  }
}

/** Initialize `#reviewView` listeners once at startup. */
export function initReviewView({
  onBackHome = () => {},
  onEditAndAddIdea = () => {},
  onDataChanged = () => {},
} = {}) {
  if (initialized) return;
  initialized = true;
  callbacks = { onBackHome, onEditAndAddIdea, onDataChanged };

  $("reviewBackBtn")?.addEventListener("click", () => {
    cancelReviewRequest();
    callbacks.onBackHome();
  });

  $("reviewKeyBtn")?.addEventListener("click", () => {
    openGeminiApiKeySheet({
      onSaved: () => {
        renderReview();
      },
    });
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
      } else if (action === "key") {
        openGeminiApiKeySheet({
          onSaved: () => {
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

/** Activate `#reviewView` and display live 7-day counts plus any cached review. */
export function activateReviewView() {
  isActive = true;
  lastError = "";
  cachedReview = loadCachedWeeklyReview();
  renderReview();
}

/** Deactivate `#reviewView` and abort any active Gemini call when navigating away. */
export function deactivateReviewView() {
  isActive = false;
  cancelReviewRequest();
}

/** Refresh `#reviewView` if currently visible (e.g., after adding a task or storage sync). */
export function refreshReviewView() {
  if (!isActive) return;
  cachedReview = loadCachedWeeklyReview();
  renderReview();
}
