/**
 * Pure HTML/DOM renderer for the main grouped task list and subtasks.
 */

import {
  getCategoryColor,
  getTasks,
  isCategoryCollapsed,
  isLayoutLocked,
} from "./store.js";
import {
  dueTime,
  effectiveTaskDueTime,
  esc,
  isSubtaskTimestampLocked,
  isTaskTimestampLocked,
  normalizeInterleavedOrder,
  rangeLabel,
} from "./utils.js";

const DRAG_HANDLE_ICON =
  '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="3" r="1.45"/><circle cx="10.5" cy="3" r="1.45"/><circle cx="5.5" cy="8" r="1.45"/><circle cx="10.5" cy="8" r="1.45"/><circle cx="5.5" cy="13" r="1.45"/><circle cx="10.5" cy="13" r="1.45"/></svg>';

const CHEVRON_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';

/**
 * Build the leading control for a task or subtask row:
 * - Locked mode: interactive completion checkbox.
 * - Unlocked (rearrange) mode: grip handle on movable items with siblings,
 *   disabled checkbox on timestamped or solo items.
 */
function leadingControlHTML({
  kind,
  item,
  locked,
  movable,
  timestampLocked = false,
}) {
  const checkClass = kind === "task" ? "task-check" : "sub-check";
  if (locked) {
    return `<input class="check ${checkClass}" type="checkbox" ${item.done ? "checked" : ""} aria-label="Mark ${esc(item.title)} complete" />`;
  }
  if (movable) {
    const handleClass =
      kind === "task" ? "task-drag-handle" : "sub-drag-handle";
    return `<button class="drag-handle ${handleClass}" type="button" aria-label="Reorder ${esc(item.title)}">${DRAG_HANDLE_ICON}</button>`;
  }
  const disabledReason = timestampLocked
    ? "locked by timestamp"
    : "cannot reorder single item";
  return `<input class="check ${checkClass}" type="checkbox" ${item.done ? "checked" : ""} disabled aria-label="${esc(item.title)} ${disabledReason}" />`;
}

/** Build the footer row showing an optional blue indicator dot before the timestamp. */
function timeFooterHTML(item) {
  const hasDesc = Boolean(item?.description);
  const hasComments = Array.isArray(item?.comments) && item.comments.length > 0;
  const indicatorLabel =
    hasDesc && hasComments
      ? "Has description and comments"
      : hasDesc
        ? "Has description"
        : "Has comments";
  const dotHTML =
    hasDesc || hasComments
      ? `<span class="desc-dot" title="${indicatorLabel}" aria-label="${indicatorLabel}"></span>`
      : "";
  return `${dotHTML}<span class="due">${esc(rangeLabel(item))}</span>`;
}

/** Build the HTML markup for a single task and its subtasks. */
function taskHTML(task, locked, categoryTaskCount) {
  const subs = normalizeInterleavedOrder(task.subs, dueTime);
  const accent = getCategoryColor(task.category);
  const taskTimestampLocked = isTaskTimestampLocked(task);
  // A task is draggable only when unlocked, unscheduled, and not the sole task in its category.
  const taskMovable = !taskTimestampLocked && categoryTaskCount > 1;

  const subtasksHTML = subs.length
    ? `<div class="subtasks">${subs
        .map((sub) => {
          const subTimestampLocked = isSubtaskTimestampLocked(sub);
          // A subtask is draggable only when unlocked, unscheduled, and has sibling subtasks.
          const subMovable = !subTimestampLocked && subs.length > 1;
          return `<div class="subtask ${sub.done ? "done" : ""}" data-sub="${esc(sub.id)}" data-movable="${subMovable ? "true" : "false"}">
            <div class="sub-top">
              ${leadingControlHTML({ kind: "sub", item: sub, locked, movable: subMovable, timestampLocked: subTimestampLocked })}
              <div class="sub-content" role="button" tabindex="0" aria-label="Open ${esc(sub.title)}">
                <div class="sub-title">${esc(sub.title)}</div>
                <div class="sub-time">${timeFooterHTML(sub)}</div>
              </div>
            </div>
          </div>`;
        })
        .join("")}</div>`
    : "";

  const addSubBtnHTML = locked
    ? ""
    : '<button class="add-sub" type="button">＋ Add subtask</button>';

  return `<article class="task ${task.done ? "done" : ""}" style="--accent:${esc(accent)}" data-id="${esc(task.id)}" data-movable="${taskMovable ? "true" : "false"}">
    <div class="task-main">
      ${leadingControlHTML({ kind: "task", item: task, locked, movable: taskMovable, timestampLocked: taskTimestampLocked })}
      <div class="task-content" role="button" tabindex="0" aria-label="Open ${esc(task.title)}">
        <div class="task-title">${esc(task.title)}</div>
        <div class="task-time">${timeFooterHTML(task)}</div>
      </div>
    </div>
    ${subtasksHTML}
    ${addSubBtnHTML}
  </article>`;
}

/**
 * Render all tasks grouped by category and sorted chronologically by earliest task.
 * Preserves collapsed states, interleaved custom order, and lock-mode controls.
 */
export function renderTaskList(container) {
  if (!container) return;
  const tasks = getTasks();
  const locked = isLayoutLocked();
  container.classList.toggle("layout-unlocked", !locked);

  if (!tasks.length) {
    container.innerHTML =
      '<div class="empty">No tasks yet. Open <strong>⋮</strong> to add your first task.</div>';
    return;
  }

  // Group tasks by category while normalizing timestamped items chronologically.
  const byCategory = new Map();
  for (const task of tasks) {
    if (!byCategory.has(task.category)) byCategory.set(task.category, []);
    byCategory.get(task.category).push(task);
  }

  // Normalize each category, find its earliest scheduled task, and sort category sections chronologically.
  const groups = [...byCategory.entries()]
    .map(([name, items]) => {
      const normalized = normalizeInterleavedOrder(items, effectiveTaskDueTime);
      let earliest = Infinity;
      for (const item of normalized) {
        const t = effectiveTaskDueTime(item);
        if (t < earliest) earliest = t;
      }
      return {
        name,
        items: normalized,
        earliest,
      };
    })
    .sort((a, b) =>
      a.earliest === b.earliest ? 0 : a.earliest < b.earliest ? -1 : 1,
    );

  container.innerHTML = groups
    .map((group) => {
      const collapsed = isCategoryCollapsed(group.name);
      return `<section class="section ${collapsed ? "collapsed" : ""}" style="--accent:${esc(getCategoryColor(group.name))}" data-category="${esc(group.name)}">
        <h2 class="section-head">
          <button
            class="section-toggle"
            type="button"
            aria-expanded="${collapsed ? "false" : "true"}"
            aria-label="${collapsed ? `Expand ${esc(group.name)}` : `Collapse ${esc(group.name)}`}"
          >
            <span class="section-chevron" aria-hidden="true">${CHEVRON_ICON}</span>
            <span class="section-name">${esc(group.name)}</span>
            <span class="section-line" aria-hidden="true"></span>
            <span class="section-count">${group.items.length}</span>
          </button>
        </h2>
        <div class="timeline ${collapsed ? "hidden" : ""}">${group.items.map((t) => taskHTML(t, locked, group.items.length)).join("")}</div>
      </section>`;
    })
    .join("");
}
