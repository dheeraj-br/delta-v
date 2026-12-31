/**
 * Ask AI & Task Suggestion view (`#reviewView`):
 * - Header controls: Back, 7-day Snapshot Info, "Suggest task" toggle, Gemini Key button
 * - Ask mode (default): Google-Search-style prompt bar with structured section cards
 * - Suggest task mode (toggle ON): returns only relevant Task/Subtask suggestions
 *   (`＋ Add` / `Edit & Add`) or states cleanly when no tasks are relevant
 */

import {
  getSelectedGeminiModel,
  hasGeminiApiKey,
  loadCachedReviewQuery,
  loadCachedTaskSuggestions,
  markCachedTaskSuggestionAdded,
  queryWeeklyTasksWithGemini,
  saveCachedReviewQuery,
  saveCachedTaskSuggestions,
  suggestTasksWithGemini,
} from "./ai.js";
import { toast } from "./sheets/modalSheets.js";
import {
  createSubtaskInScope,
  createTaskInScope,
  exportState,
  getWeeklyReviewSnapshot,
} from "./store.js";
import { $, esc } from "./utils.js";

let initialized = false;
let isActive = false;
let isSuggestMode = false;
let isSnapshotOpen = false;
let isRunningQuery = false;
let isRunningSuggest = false;
let queryAbortController = null;
let suggestAbortController = null;
let queryRequestSeq = 0;
let suggestRequestSeq = 0;
let lastQueryError = "";
let lastSuggestError = "";
let cachedQuery = null;
let cachedSuggestions = null;

let callbacks = {
  onBackHome: () => {},
  onOpenAiSettings: () => {},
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

/** Resolve a suggestion's target scope against currently active scopes, falling back to Main list. */
function resolveScopeMeta(scopeId, activeScopes) {
  const found = (activeScopes || []).find((s) => s.id === scopeId);
  if (found) return found;
  return { id: "main", name: "Main list" };
}

/** Format inline `code`, `**bold**`, and `*italic*` safely after XSS escaping. */
function formatInlineMarkdown(rawText) {
  const parts = String(rawText ?? "").split(/(`[^`\n]+`)/g);
  return parts
    .map((part) => {
      if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
        return `<code>${esc(part.slice(1, -1))}</code>`;
      }
      return esc(part)
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s.,;:!?)\]])/g, "$1<em>$2</em>");
    })
    .join("");
}

/** Safely format plain/lightweight-markdown Gemini answer text into XSS-safe HTML. */
export function formatDescriptiveAnswerHTML(rawText) {
  const text = String(rawText ?? "").replace(/\r\n?/g, "\n").trim();
  if (!text) return "";

  const lines = text.split("\n");
  const blocks = [];
  let listType = null;
  let listItems = [];
  let paraLines = [];
  let inCodeBlock = false;
  let codeLines = [];

  const flushPara = () => {
    if (paraLines.length === 0) return;
    blocks.push(`<p>${paraLines.map(formatInlineMarkdown).join("<br>")}</p>`);
    paraLines = [];
  };

  const flushList = () => {
    if (!listType || listItems.length === 0) {
      listType = null;
      listItems = [];
      return;
    }
    const itemsHtml = listItems
      .map((item) => `<li>${formatInlineMarkdown(item)}</li>`)
      .join("");
    blocks.push(`<${listType}>${itemsHtml}</${listType}>`);
    listType = null;
    listItems = [];
  };

  const flushCode = () => {
    blocks.push(`<pre class="review-code-block"><code>${esc(codeLines.join("\n"))}</code></pre>`);
    codeLines = [];
    inCodeBlock = false;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith("```")) {
      flushPara();
      flushList();
      if (inCodeBlock) {
        flushCode();
      } else {
        inCodeBlock = true;
        codeLines = [];
      }
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(rawLine);
      continue;
    }

    if (!trimmed) {
      flushPara();
      flushList();
      continue;
    }

    const headingMatch = /^#{1,4}\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushPara();
      flushList();
      blocks.push(
        `<h4 class="review-answer-h">${formatInlineMarkdown(headingMatch[1])}</h4>`,
      );
      continue;
    }

    const bulletMatch = /^[-*•]\s+(.+)$/.exec(trimmed);
    if (bulletMatch) {
      flushPara();
      if (listType !== "ul") {
        flushList();
        listType = "ul";
      }
      listItems.push(bulletMatch[1]);
      continue;
    }

    const numMatch = /^\d+[.)]\s+(.+)$/.exec(trimmed);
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

  if (inCodeBlock) flushCode();
  flushPara();
  flushList();
  return blocks.join("");
}

/** Build structured summary + section cards HTML for Ask results. */
function buildStructuredAskReplyHTML(queryResult) {
  const summaryText = String(queryResult?.summary ?? "").trim();
  const summaryHtml = summaryText
    ? `<p class="review-ask-summary">${formatInlineMarkdown(summaryText)}</p>`
    : "";

  const sections = Array.isArray(queryResult?.sections)
    ? queryResult.sections
    : [];
  const sectionCards = sections
    .map((sec) => {
      const points = Array.isArray(sec?.points) ? sec.points : [];
      const itemsHtml = points
        .map((pt) => {
          const text = typeof pt === "string" ? pt : pt?.text;
          const cleanText = String(text ?? "").trim();
          if (!cleanText) return "";
          const subpoints = Array.isArray(pt?.subpoints)
            ? pt.subpoints.map((s) => String(s ?? "").trim()).filter(Boolean)
            : [];
          const subHtml =
            subpoints.length > 0
              ? `<ul class="review-ask-sublist">${subpoints
                  .map((sub) => `<li>${formatInlineMarkdown(sub)}</li>`)
                  .join("")}</ul>`
              : "";
          return `<li><span>${formatInlineMarkdown(cleanText)}</span>${subHtml}</li>`;
        })
        .filter(Boolean)
        .join("");

      if (!itemsHtml) return "";
      const listTag = sec?.style === "numbered" ? "ol" : "ul";
      const heading = String(sec?.heading ?? "").trim() || "Details";

      return `<section class="stats-card review-ask-section">
        <div class="stats-card-head">
          <div class="stats-card-title-group">
            <span class="stats-status-dot is-ask" aria-hidden="true"></span>
            <h2 class="stats-card-title">${formatInlineMarkdown(heading)}</h2>
          </div>
        </div>
        <div class="review-ask-section-body">
          <${listTag} class="review-ask-list">${itemsHtml}</${listTag}>
        </div>
      </section>`;
    })
    .filter(Boolean)
    .join("");

  const sectionsHtml = sectionCards
    ? `<div class="review-ask-sections">${sectionCards}</div>`
    : "";

  return `${summaryHtml}${sectionsHtml}`;
}

/** Build the Last 7 Days snapshot summary card HTML. */
export function buildReviewSnapshotHTML(
  snapshot,
  lastMeta = null,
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
  const metaTs = lastMeta?.askedAt || lastMeta?.generatedAt;
  const generatedText = metaTs
    ? `Updated ${formatGeneratedTime(metaTs)}`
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
      <p class="review-snapshot-note">Includes tasks &amp; subtasks created or completed in the last 7 days, all items in progress (doing), and scheduled items overlapping the last 7 days across main list, workspaces, and archived items (with full task context).</p>
      <span class="review-meta-time">${esc(metaParts.join(" · "))}</span>
    </div>`;
}

/** Build the Ask reply HTML rendered below the search bar (structured cards or legacy text). */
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
        ? '<div class="review-state-actions"><button class="btn sm primary" type="button" data-review-ui="key">Open Gemini API key</button></div>'
        : ""
    }`;
  }

  if (!queryResult) return "";

  const metaParts = [];
  if (queryResult.model) metaParts.push(queryResult.model);
  if (queryResult.askedAt) metaParts.push(formatGeneratedTime(queryResult.askedAt));

  const hasStructured =
    Boolean(String(queryResult.summary ?? "").trim()) ||
    (Array.isArray(queryResult.sections) && queryResult.sections.length > 0);
  const structuredHtml = hasStructured
    ? buildStructuredAskReplyHTML(queryResult)
    : "";
  const replyInnerHtml =
    structuredHtml || formatDescriptiveAnswerHTML(queryResult.answer);

  return `<div class="review-ask-reply">${replyInnerHtml}</div>
  <div class="review-ask-meta-row">
    <span class="review-meta-time">${esc(metaParts.join(" · "))}</span>
    <button class="btn sm ghost" type="button" data-review-ui="clear-query">Clear</button>
  </div>`;
}

/** Build the Suggest-task HTML (only suggested tasks/subtasks or a no-relevant-tasks message). */
export function buildTaskSuggestionsHTML(
  suggestResult,
  activeScopes = [],
  { loading = false, error = "", hasKey = false } = {},
) {
  if (loading) {
    return '<p class="review-ask-status">Suggesting relevant tasks…</p>';
  }

  if (error) {
    return `<p class="review-ask-error">${esc(error)}</p>
    ${
      !hasKey
        ? '<div class="review-state-actions"><button class="btn sm primary" type="button" data-review-ui="key">Open Gemini API key</button></div>'
        : ""
    }`;
  }

  if (!suggestResult) return "";

  const suggestions = Array.isArray(suggestResult.suggestions)
    ? suggestResult.suggestions
    : [];
  const reviewHtml = suggestResult.review
    ? `<div class="review-ask-reply review-suggest-review">${formatDescriptiveAnswerHTML(suggestResult.review)}</div>`
    : "";
  const metaParts = [];
  if (suggestResult.model) metaParts.push(suggestResult.model);
  if (suggestResult.askedAt) metaParts.push(formatGeneratedTime(suggestResult.askedAt));
  const metaFooter = `<div class="review-ask-meta-row">
    <span class="review-meta-time">${esc(metaParts.join(" · "))}</span>
    <button class="btn sm ghost" type="button" data-review-ui="clear-suggestions">Clear</button>
  </div>`;

  if (suggestions.length === 0) {
    const emptyMsg =
      String(suggestResult.emptyMessage ?? "").trim() ||
      (reviewHtml ? "" : "No tasks or subtasks are relevant to your question.");
    const emptyHtml = emptyMsg
      ? `<p class="review-ask-status">${esc(emptyMsg)}</p>`
      : "";
    return `${reviewHtml}${emptyHtml}${metaFooter}`;
  }

  const cardsHtml = suggestions
    .map((idea) => {
      const target = resolveScopeMeta(idea.targetScope, activeScopes);
      const isSubtask = idea.kind === "subtask" && Boolean(idea.parentTaskId);
      const pillLabel =
        isSubtask && idea.parentTaskTitle
          ? `Subtask · ${idea.parentTaskTitle}`
          : target.name;
      const isAdded = Boolean(idea.addedScopeId);
      const addedScope = isAdded
        ? resolveScopeMeta(idea.addedScopeId, activeScopes)
        : null;
      const addedText = isAdded
        ? idea.addedParentTitle
          ? `Added to ${idea.addedParentTitle}`
          : `Added to ${addedScope.name}`
        : "";
      const descHtml = idea.description
        ? `<p class="review-idea-desc">${esc(idea.description)}</p>`
        : "";
      const reasonHtml = idea.reason
        ? `<p class="review-idea-reason">${esc(idea.reason)}</p>`
        : "";

      const actionsHtml = isAdded
        ? `<span class="review-idea-added">${esc(addedText)}</span>`
        : `<button class="btn sm primary" type="button" data-review-action="add" data-idea-id="${esc(idea.id)}">＋ Add</button>
           <button class="btn sm" type="button" data-review-action="edit-add" data-idea-id="${esc(idea.id)}">Edit &amp; Add</button>`;

      return `<article class="review-idea-card${isAdded ? " is-added" : ""}">
        <div class="review-idea-head">
          <h3 class="review-idea-title">${esc(idea.title)}</h3>
          <span class="review-scope-pill">${esc(pillLabel)}</span>
        </div>
        ${descHtml}
        ${reasonHtml}
        <div class="review-idea-actions">
          ${actionsHtml}
        </div>
      </article>`;
    })
    .join("");

  return `${reviewHtml}<div class="review-idea-list">${cardsHtml}</div>${metaFooter}`;
}

/** Sync search bar placeholder, clear, and submit button states. */
function syncAskInputControls() {
  const inputEl = $("reviewAskInput");
  const clearBtn = $("reviewAskClearBtn");
  const submitBtn = $("reviewAskSubmitBtn");
  const hasValue = Boolean(String(inputEl?.value ?? "").length);
  const busy = isSuggestMode ? isRunningSuggest : isRunningQuery;

  if (inputEl) {
    inputEl.placeholder = isSuggestMode
      ? "ask for task suggestions"
      : "ask about your tasks";
  }
  clearBtn?.classList.toggle("hidden", !hasValue);
  if (submitBtn) {
    submitBtn.disabled = busy;
  }
}

/** Re-render header controls, snapshot card, and Ask or Suggest-task output inside `#reviewView`. */
function renderReview() {
  if (!isActive) return;

  const snapshot = getWeeklyReviewSnapshot();
  const hasKey = hasGeminiApiKey();
  const selectedModel = getSelectedGeminiModel();

  const suggestBtn = $("reviewSuggestToggleBtn");
  if (suggestBtn) {
    suggestBtn.classList.toggle("is-active", isSuggestMode);
    suggestBtn.setAttribute("aria-pressed", String(isSuggestMode));
  }

  const keyBtn = $("reviewAiKeyBtn");
  if (keyBtn) {
    keyBtn.classList.toggle("has-key", hasKey);
    keyBtn.setAttribute(
      "title",
      hasKey ? `Gemini API key (${selectedModel})` : "Set Gemini API key",
    );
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
      ? buildReviewSnapshotHTML(
          snapshot,
          isSuggestMode ? cachedSuggestions : cachedQuery,
          selectedModel,
        )
      : "";
  }

  const askPanelEl = $("reviewAskPanel");
  const askResultEl = $("reviewAskResult");
  const planEl = $("reviewPlanSection");

  if (isSuggestMode) {
    if (askResultEl) {
      askResultEl.innerHTML = "";
      askResultEl.classList.add("hidden");
    }
    const planHtml = buildTaskSuggestionsHTML(
      cachedSuggestions,
      snapshot.activeScopes,
      {
        loading: isRunningSuggest,
        error: lastSuggestError,
        hasKey,
      },
    );
    if (planEl) {
      planEl.innerHTML = planHtml;
      planEl.classList.toggle("hidden", !planHtml);
    }
    askPanelEl?.classList.toggle("is-empty", !planHtml);
  } else {
    if (planEl) {
      planEl.innerHTML = "";
      planEl.classList.add("hidden");
    }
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
  }

  syncAskInputControls();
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

/** Cancel any active Gemini Suggest-task fetch cleanly. */
function cancelSuggestRequest() {
  suggestRequestSeq += 1;
  if (suggestAbortController) {
    suggestAbortController.abort();
    suggestAbortController = null;
  }
  isRunningSuggest = false;
}

/** Submit the current `#reviewAskInput` question in either Ask or Suggest-task mode. */
function submitAskForm() {
  const busy = isSuggestMode ? isRunningSuggest : isRunningQuery;
  if (busy) return;
  const inputEl = $("reviewAskInput");
  const question = String(inputEl?.value ?? "").trim();
  if (!question) {
    toast("Enter a question first");
    inputEl?.focus?.();
    return;
  }
  if (!hasGeminiApiKey()) {
    if (isSuggestMode) {
      lastSuggestError =
        "Connect your Gemini API key to get task suggestions.";
    } else {
      lastQueryError =
        "Connect your Gemini API key to ask about your tasks.";
    }
    renderReview();
    return;
  }

  if (isSuggestMode) {
    void runTaskSuggestions(question);
  } else {
    void runTaskQuery(question);
  }
}

/** Execute an unrestricted AI Ask query passing complete app JSON context. */
async function runTaskQuery(question) {
  cancelQueryRequest();
  const reqSeq = ++queryRequestSeq;
  const controller = new AbortController();
  queryAbortController = controller;
  isRunningQuery = true;
  lastQueryError = "";
  renderReview();

  try {
    const jsonData = exportState();
    const snapshot = getWeeklyReviewSnapshot();
    const queryResult = await queryWeeklyTasksWithGemini({
      question,
      jsonData,
      snapshot,
      signal: controller.signal,
    });
    if (reqSeq !== queryRequestSeq) return;
    cachedQuery = queryResult;
    saveCachedReviewQuery(queryResult);
  } catch (err) {
    if (err?.name === "AbortError" || reqSeq !== queryRequestSeq) return;
    lastQueryError = err?.message || "Could not answer question";
  } finally {
    if (reqSeq === queryRequestSeq) {
      queryAbortController = null;
      isRunningQuery = false;
      renderReview();
    }
  }
}

/** Execute a review + task/subtask suggestion request passing complete app JSON context. */
async function runTaskSuggestions(question) {
  cancelSuggestRequest();
  const reqSeq = ++suggestRequestSeq;
  const controller = new AbortController();
  suggestAbortController = controller;
  isRunningSuggest = true;
  lastSuggestError = "";
  renderReview();

  try {
    const jsonData = exportState();
    const snapshot = getWeeklyReviewSnapshot();
    const result = await suggestTasksWithGemini({
      question,
      jsonData,
      snapshot,
      signal: controller.signal,
    });
    if (reqSeq !== suggestRequestSeq) return;
    cachedSuggestions = result;
    saveCachedTaskSuggestions(result);
  } catch (err) {
    if (err?.name === "AbortError" || reqSeq !== suggestRequestSeq) return;
    lastSuggestError = err?.message || "Could not suggest tasks";
  } finally {
    if (reqSeq === suggestRequestSeq) {
      suggestAbortController = null;
      isRunningSuggest = false;
      renderReview();
    }
  }
}

/** Initialize `#reviewView` listeners once at startup. */
export function initReviewView({
  onBackHome = () => {},
  onOpenAiSettings = () => {},
  onEditAndAddIdea = () => {},
  onDataChanged = () => {},
} = {}) {
  if (initialized) return;
  initialized = true;
  callbacks = { onBackHome, onOpenAiSettings, onEditAndAddIdea, onDataChanged };

  $("reviewBackBtn")?.addEventListener("click", () => {
    cancelQueryRequest();
    cancelSuggestRequest();
    callbacks.onBackHome();
  });

  $("reviewInfoBtn")?.addEventListener("click", () => {
    isSnapshotOpen = !isSnapshotOpen;
    renderReview();
  });

  $("reviewAiKeyBtn")?.addEventListener("click", () => {
    callbacks.onOpenAiSettings();
  });

  $("reviewSuggestToggleBtn")?.addEventListener("click", () => {
    isSuggestMode = !isSuggestMode;
    if (!isSuggestMode) {
      cancelSuggestRequest();
      lastSuggestError = "";
      renderReview();
      return;
    }

    const inputEl = $("reviewAskInput");
    const typedQuestion = String(inputEl?.value ?? "").trim();
    const question =
      typedQuestion || String(cachedQuery?.question ?? "").trim();

    if (!question) {
      renderReview();
      inputEl?.focus?.();
      return;
    }

    if (inputEl && !typedQuestion) {
      inputEl.value = question;
    }

    if (!hasGeminiApiKey()) {
      lastSuggestError =
        "Connect your Gemini API key to get task suggestions.";
      renderReview();
      return;
    }

    if (
      !isRunningSuggest &&
      (cachedSuggestions?.question !== question || lastSuggestError)
    ) {
      void runTaskSuggestions(question);
    } else {
      renderReview();
    }
  });

  $("reviewAskForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    submitAskForm();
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
    submitAskForm();
  });

  $("reviewBody")?.addEventListener("click", (e) => {
    const uiTrigger = e.target.closest("[data-review-ui]");
    if (uiTrigger) {
      const action = uiTrigger.getAttribute("data-review-ui");
      if (action === "key" || action === "model") {
        callbacks.onOpenAiSettings();
      } else if (action === "clear-query") {
        cancelQueryRequest();
        cachedQuery = null;
        lastQueryError = "";
        saveCachedReviewQuery(null);
        const inputEl = $("reviewAskInput");
        if (inputEl) inputEl.value = "";
        renderReview();
      } else if (action === "clear-suggestions") {
        cancelSuggestRequest();
        cachedSuggestions = null;
        lastSuggestError = "";
        saveCachedTaskSuggestions(null);
        const inputEl = $("reviewAskInput");
        if (inputEl) inputEl.value = "";
        renderReview();
      }
      return;
    }

    const ideaBtn = e.target.closest("[data-review-action]");
    if (!ideaBtn || !cachedSuggestions) return;
    const action = ideaBtn.getAttribute("data-review-action");
    const ideaId = ideaBtn.getAttribute("data-idea-id");
    const idea = cachedSuggestions.suggestions?.find(
      (item) => item.id === ideaId,
    );
    if (!idea || idea.addedScopeId) return;

    const snapshot = getWeeklyReviewSnapshot();
    const target = resolveScopeMeta(idea.targetScope, snapshot.activeScopes);
    const isSubtask = idea.kind === "subtask" && Boolean(idea.parentTaskId);

    if (action === "add") {
      const res = isSubtask
        ? createSubtaskInScope(target.id, idea.parentTaskId, {
            title: idea.title,
            description: idea.description,
          })
        : createTaskInScope(target.id, {
            title: idea.title,
            description: idea.description,
          });
      if (!res.ok) {
        toast(res.error);
        return;
      }
      cachedSuggestions =
        markCachedTaskSuggestionAdded(idea.id, {
          scopeId: target.id,
          parentTaskId: isSubtask ? idea.parentTaskId : "",
          parentTaskTitle: isSubtask ? idea.parentTaskTitle : "",
        }) || cachedSuggestions;
      renderReview();
      callbacks.onDataChanged();
      toast(
        isSubtask && idea.parentTaskTitle
          ? `Added to ${idea.parentTaskTitle}`
          : `Added to ${target.name}`,
      );
      return;
    }

    if (action === "edit-add") {
      callbacks.onEditAndAddIdea({
        ideaId: idea.id,
        kind: isSubtask ? "subtask" : "task",
        parentTaskId: isSubtask ? idea.parentTaskId : "",
        parentTaskTitle: isSubtask ? idea.parentTaskTitle : "",
        title: idea.title,
        description: idea.description,
        targetScope: target.id,
        onIdeaAdded: (usedScopeId) => {
          cachedSuggestions =
            markCachedTaskSuggestionAdded(idea.id, {
              scopeId: usedScopeId || target.id,
              parentTaskId: isSubtask ? idea.parentTaskId : "",
              parentTaskTitle: isSubtask ? idea.parentTaskTitle : "",
            }) || cachedSuggestions;
          renderReview();
        },
      });
    }
  });
}

/** Activate `#reviewView` in default Ask mode. */
export function activateReviewView() {
  isActive = true;
  isSuggestMode = false;
  isSnapshotOpen = false;
  lastQueryError = "";
  lastSuggestError = "";
  cachedQuery = loadCachedReviewQuery();
  cachedSuggestions = loadCachedTaskSuggestions();
  const inputEl = $("reviewAskInput");
  if (inputEl) {
    inputEl.value = cachedQuery?.question || "";
  }
  renderReview();
}

/** Deactivate `#reviewView` and abort any active Gemini calls when navigating away. */
export function deactivateReviewView() {
  isActive = false;
  isSnapshotOpen = false;
  cancelQueryRequest();
  cancelSuggestRequest();
}

/** Refresh `#reviewView` if currently visible (e.g., after adding a task or storage sync). */
export function refreshReviewView() {
  if (!isActive) return;
  cachedQuery = loadCachedReviewQuery();
  cachedSuggestions = loadCachedTaskSuggestions();
  renderReview();
}
