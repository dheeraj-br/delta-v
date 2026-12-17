/**
 * Pure HTML/DOM renderer for the main grouped task list and subtasks.
 */

import { getCategoryColor, getTasks } from "./store.js";
import { compareDue, dueTime, esc, rangeLabel } from "./utils.js";

const DESC_TIP_ICON =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8"/><path d="M8 13h5"/></svg>';

/** Build the description popout trigger button for a task or subtask row. */
function descTipBtnHTML(attr, label) {
  return `<button class="desc-tip-btn" type="button" ${attr} title="View description" aria-label="View description for ${esc(label)}">${DESC_TIP_ICON}</button>`;
}

/** Build the HTML markup for a single task and its sorted subtasks. */
function taskHTML(task) {
  const subs = [...task.subs].sort(compareDue);
  const accent = getCategoryColor(task.category);
  const hasDesc = Boolean(task.description);

  const subtasksHTML = subs.length
    ? `<div class="subtasks">${subs
        .map((sub) => {
          const subHasDesc = Boolean(sub.description);
          return `<div class="subtask ${sub.done ? "done" : ""}" data-sub="${esc(sub.id)}">
            <div class="sub-top">
              <input class="check sub-check" type="checkbox" ${sub.done ? "checked" : ""} aria-label="Mark ${esc(sub.title)} complete" />
              <div class="sub-content" role="button" tabindex="0" aria-label="Open ${esc(sub.title)}">
                <div class="sub-title">${esc(sub.title)}</div>
                <div class="sub-meta">
                  <span class="due">${esc(rangeLabel(sub))}</span>
                  ${subHasDesc ? descTipBtnHTML(`data-desc-sub="${esc(sub.id)}"`, sub.title) : ""}
                </div>
              </div>
            </div>
          </div>`;
        })
        .join("")}</div>`
    : "";

  return `<article class="task ${task.done ? "done" : ""}" style="--accent:${esc(accent)}" data-id="${esc(task.id)}">
    <div class="task-main">
      <input class="check task-check" type="checkbox" ${task.done ? "checked" : ""} aria-label="Mark ${esc(task.title)} complete" />
      <div class="task-content" role="button" tabindex="0" aria-label="Open ${esc(task.title)}">
        <div class="task-title">${esc(task.title)}</div>
        <div class="meta">
          <span class="due">${esc(rangeLabel(task))}</span>
          ${hasDesc ? descTipBtnHTML(`data-desc-task="${esc(task.id)}"`, task.title) : ""}
        </div>
      </div>
    </div>
    ${subtasksHTML}
    <button class="add-sub" type="button">＋ Add subtask</button>
  </article>`;
}

/**
 * Render all tasks grouped by category and sorted chronologically by earliest task.
 * Displays an empty-state message when no tasks have been created yet.
 */
export function renderTaskList(container) {
  if (!container) return;
  const tasks = getTasks();

  if (!tasks.length) {
    container.innerHTML =
      '<div class="empty">No tasks yet. Open <strong>⋮</strong> to add your first task.</div>';
    return;
  }

  // Group tasks by their category name while preserving chronological order.
  const byCategory = new Map();
  for (const task of tasks) {
    if (!byCategory.has(task.category)) byCategory.set(task.category, []);
    byCategory.get(task.category).push(task);
  }

  const groups = [...byCategory.entries()]
    .map(([name, items]) => {
      const sorted = [...items].sort(compareDue);
      return {
        name,
        items: sorted,
        earliest: dueTime(sorted[0]),
      };
    })
    .sort((a, b) =>
      a.earliest === b.earliest ? 0 : a.earliest < b.earliest ? -1 : 1,
    );

  container.innerHTML = groups
    .map(
      (group) =>
        `<section class="section" style="--accent:${esc(getCategoryColor(group.name))}">
          <h2 class="section-head">${esc(group.name)}</h2>
          <div class="timeline">${group.items.map(taskHTML).join("")}</div>
        </section>`,
    )
    .join("");
}
