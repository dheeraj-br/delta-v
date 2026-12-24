/**
 * Pure HTML/DOM renderer for the main grouped task list and subtasks.
 */

import { DRAG_HANDLE_ICON } from "./constants.js";
import {
  getCategories,
  getCategoryColor,
  getHabits,
  getTasks,
  getWorkspaces,
  isCategoryCollapsed,
  isReorderMode,
} from "./store.js";
import {
  COUNTDOWN_STATE_CLASSES,
  esc,
  getTaskCountdown,
  getTaskStatusMeta,
} from "./utils.js";

const CHEVRON_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';

/**
 * Build the leading control for a task or subtask row:
 * - Normal mode: interactive completion checkbox.
 * - Reorder layout mode: grip handle on every item.
 */
function leadingControlHTML({ kind, item, locked }) {
  const checkClass = kind === "task" ? "task-check" : "sub-check";
  const isDone = getTaskStatusMeta(item?.status, item?.done).key === "done";
  if (locked) {
    return `<input class="check ${checkClass}" type="checkbox" ${isDone ? "checked" : ""} aria-label="Mark ${esc(item.title)} complete" />`;
  }
  const handleClass =
    kind === "task" ? "task-drag-handle" : "sub-drag-handle";
  return `<button class="drag-handle ${handleClass}" type="button" aria-keyshortcuts="ArrowUp ArrowDown" aria-label="Move or reorder ${esc(item.title)}">${DRAG_HANDLE_ICON}</button>`;
}

/** Build the footer row showing the status dot, note/comment dot, and countdown/date text. */
function timeFooterHTML(item, nowMs = Date.now()) {
  const hasDesc = Boolean(item?.description);
  const hasComments = Array.isArray(item?.comments) && item.comments.length > 0;
  const hasNote = hasDesc || hasComments;
  const indicatorLabel =
    hasDesc && hasComments
      ? "Has description and comments"
      : hasDesc
        ? "Has description"
        : hasComments
          ? "Has comments"
          : "No description or comments";
  const noteDotHTML = `<span class="item-note-dot ${hasNote ? "has-note" : "no-note"}" role="img" title="${indicatorLabel}" aria-label="${indicatorLabel}"></span>`;
  const countdown = getTaskCountdown(item, nowMs);
  const meta = getTaskStatusMeta(item?.status, item?.done);
  const stateClass = COUNTDOWN_STATE_CLASSES[countdown.state];
  const dueClassAttr = stateClass ? `due ${stateClass}` : "due";

  const statusDotHTML = `<span class="task-status-dot is-${esc(meta.key)}" role="img" title="${esc(`Status: ${meta.label}`)}" aria-label="${esc(`Status: ${meta.label}`)}"></span>`;
  return `${statusDotHTML}${noteDotHTML}<span class="${dueClassAttr}">${esc(countdown.label)}</span>`;
}

/** Build the HTML markup for a single task and its subtasks. */
function taskHTML(task, locked, nowMs = Date.now()) {
  const subs = Array.isArray(task.subs) ? task.subs : [];
  const accent = getCategoryColor(task.categoryId || task.category);
  const hasSubs = subs.length > 0;
  const taskMeta = getTaskStatusMeta(task?.status, task?.done);

  const subRowsHTML = subs
    .map((sub) => {
      const subMeta = getTaskStatusMeta(sub?.status, sub?.done);
      return `<div class="subtask ${subMeta.key === "done" ? "done" : ""}" data-sub="${esc(sub.id)}" data-status="${esc(subMeta.key)}">
        <div class="sub-top">
          ${leadingControlHTML({ kind: "sub", item: sub, locked })}
          <div class="sub-content" role="button" tabindex="0" aria-label="Open ${esc(sub.title)}">
            <div class="sub-title">${esc(sub.title)}</div>
            <div class="sub-time">${timeFooterHTML(sub, nowMs)}</div>
          </div>
        </div>
      </div>`;
    })
    .join("");

  const subtasksHTML = hasSubs
    ? `<div class="subtasks" data-parent-id="${esc(task.id)}">${subRowsHTML}</div>`
    : "";

  const addSubBtnHTML = locked
    ? ""
    : '<button class="add-sub" type="button">＋ Add subtask</button>';

  return `<article class="task ${taskMeta.key === "done" ? "done" : ""}" style="--accent:${esc(accent)}" data-id="${esc(task.id)}" data-has-subs="${hasSubs ? "true" : "false"}" data-status="${esc(taskMeta.key)}">
    <div class="task-main">
      ${leadingControlHTML({ kind: "task", item: task, locked })}
      <div class="task-content" role="button" tabindex="0" aria-label="Open ${esc(task.title)}">
        <div class="task-title">${esc(task.title)}</div>
        <div class="task-time">${timeFooterHTML(task, nowMs)}</div>
      </div>
    </div>
    ${subtasksHTML}
    ${addSubBtnHTML}
  </article>`;
}

/**
 * Render all tasks grouped by category in stable category order,
 * preserving the user's exact manual task and subtask ordering.
 */
export function renderTaskList(container, nowMs = Date.now()) {
  if (!container) return;
  const tasks = getTasks();
  const categories = getCategories();
  const locked = !isReorderMode();
  container.classList.toggle("reorder-mode", !locked);

  if (!tasks.length) {
    container.innerHTML =
      '<div class="empty">No tasks yet. Tap <strong>+</strong> to add your first task.</div>';
    return;
  }

  const byCategoryId = new Map();
  for (const task of tasks) {
    const key = task.categoryId || task.category;
    if (!byCategoryId.has(key)) byCategoryId.set(key, []);
    byCategoryId.get(key).push(task);
  }

  // Keep category order stable based on defined categories (with any unexpected IDs appended).
  const orderedCategories = [];
  const seenKeys = new Set();
  for (const cat of categories) {
    if (byCategoryId.has(cat.id)) {
      orderedCategories.push(cat);
      seenKeys.add(cat.id);
    }
  }
  for (const key of byCategoryId.keys()) {
    if (!seenKeys.has(key)) {
      orderedCategories.push({
        id: key,
        name: byCategoryId.get(key)[0]?.category || key,
        color: getCategoryColor(key),
        limit: null,
      });
    }
  }

  container.innerHTML = orderedCategories
    .map((cat) => {
      const items = byCategoryId.get(cat.id);
      const totalItems = items.reduce(
        (sum, t) => sum + 1 + (Array.isArray(t.subs) ? t.subs.length : 0),
        0,
      );
      const countText =
        cat.limit != null ? `${totalItems} / ${cat.limit}` : String(totalItems);
      const atLimit = cat.limit != null && totalItems >= cat.limit;
      const collapsed = isCategoryCollapsed(cat.id);
      const catHandleHTML = locked
        ? ""
        : `<button class="drag-handle category-drag-handle" type="button" aria-keyshortcuts="ArrowUp ArrowDown" aria-label="Reorder category ${esc(cat.name)}">${DRAG_HANDLE_ICON}</button>`;
      return `<section class="section ${collapsed ? "collapsed" : ""}" style="--accent:${esc(cat.color)}" data-category="${esc(cat.name)}" data-category-id="${esc(cat.id)}">
        <h2 class="section-head">
          ${catHandleHTML}
          <button
            class="section-toggle"
            type="button"
            aria-expanded="${collapsed ? "false" : "true"}"
            aria-label="${collapsed ? `Expand ${esc(cat.name)}` : `Collapse ${esc(cat.name)}`}"
          >
            <span class="section-chevron" aria-hidden="true">${CHEVRON_ICON}</span>
            <span class="section-name">${esc(cat.name)}</span>
            <span class="section-line" aria-hidden="true"></span>
            <span class="section-count${atLimit ? " is-at-limit" : ""}">${esc(countText)}</span>
          </button>
        </h2>
        <div class="timeline ${collapsed ? "hidden" : ""}" data-category="${esc(cat.name)}" data-category-id="${esc(cat.id)}">${items.map((t) => taskHTML(t, locked, nowMs)).join("")}</div>
      </section>`;
    })
    .join("");
}

/** Build markup for a flat reorderable card list (workspaces or habit chains). */
function renderReorderableCardList(
  container,
  items,
  { emptyMessage, cardClass, dataAttr, titleClass, handleClass },
) {
  if (!container) return;

  if (!items.length) {
    container.innerHTML = `<div class="empty">${emptyMessage}</div>`;
    return;
  }

  container.innerHTML = items
    .map(
      (item) => `<article class="${cardClass}" ${dataAttr}="${esc(item.id)}">
        <button class="workspace-card-open" type="button">
          <div class="${titleClass}">${esc(item.name)}</div>
        </button>
        <button
          class="drag-handle card-drag-handle ${handleClass}"
          type="button"
          aria-keyshortcuts="ArrowUp ArrowDown"
          aria-label="${esc(`Reorder ${item.name}`)}"
        >${DRAG_HANDLE_ICON}</button>
      </article>`,
    )
    .join("");
}

/** Render the list of workspaces as reorderable cards. */
export function renderWorkspaceList(container) {
  renderReorderableCardList(container, getWorkspaces(), {
    emptyMessage:
      "No workspaces yet. Tap <strong>+</strong> to add your first workspace.",
    cardClass: "workspace-card",
    dataAttr: "data-workspace-id",
    titleClass: "workspace-title",
    handleClass: "workspace-drag-handle",
  });
}

/** Render the list of habit chains as reorderable cards matching workspaces. */
export function renderHabitList(container) {
  renderReorderableCardList(container, getHabits(), {
    emptyMessage:
      "No habit chains yet. Tap <strong>+</strong> to add your first habit chain.",
    cardClass: "workspace-card habit-card",
    dataAttr: "data-habit-id",
    titleClass: "workspace-title habit-title",
    handleClass: "habit-drag-handle",
  });
}
