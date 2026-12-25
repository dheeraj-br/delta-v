/**
 * Main application coordinator: hash routing, list delegation,
 * dedicated detail-page header menu actions, and keyboard shortcuts.
 */

import { getSelectedGeminiModel, hasGeminiApiKey } from "./ai.js";
import {
  AI_API_KEY_STORAGE_KEY,
  AI_MODEL_STORAGE_KEY,
  AI_QUERY_STORAGE_KEY,
  AI_REVIEW_STORAGE_KEY,
  AI_RPD_LIMIT_STORAGE_KEY,
  AI_USAGE_STORAGE_KEY,
  ARCHIVE_ICON,
  COMMENT_MAX,
  DEFAULT_AUTHOR,
  STORAGE_KEYS,
  TASK_STATUS_CYCLE,
  UNARCHIVE_ICON,
} from "./constants.js";
import {
  initCountdownDragManager,
  initDragManager,
  initHabitDragManager,
  initHomeTilesDragManager,
  initWorkspaceDragManager,
} from "./dragManager.js";
import {
  activateCardHistoryView,
  activateCardsFocusView,
  activateCardsOverviewView,
  deactivateCardsView,
  initCardsView,
  refreshCardsView,
} from "./cards.js";
import {
  activateCountdownsView,
  deactivateCountdownsView,
  initCountdownsView,
  refreshCountdownsView,
} from "./countdowns.js";
import {
  activateHabitTrackerView,
  deactivateHabitTrackerView,
  initHabitTrackerView,
  refreshHabitTrackerView,
} from "./habits.js";
import {
  activateMementoView,
  deactivateMementoView,
  initMementoView,
  refreshMementoView,
} from "./memento.js";
import {
  renderArchivedCategoriesList,
  renderArchivedWorkspaceList,
  renderHabitList,
  renderTaskList,
  renderWorkspaceList,
} from "./renderer.js";
import {
  activateReviewView,
  deactivateReviewView,
  initReviewView,
  refreshReviewView,
} from "./review.js";
import {
  activateStatsView,
  deactivateStatsView,
  initStatsView,
  refreshStatsView,
} from "./stats.js";
import { initAiKeySheet, openGeminiApiKeySheet } from "./sheets/aiKeySheet.js";
import {
  initCategoryManager,
  openCategoryManager,
  refreshCategoryManager,
} from "./sheets/categorySheet.js";
import {
  askConfirm,
  initModalSheets,
  openTextPopoutSheet,
  toast,
} from "./sheets/modalSheets.js";
import { initDateTimePicker } from "./sheets/pickerSheet.js";
import {
  closeSubtaskSheet,
  initTaskSheets,
  openAddSubtaskSheet,
  openAddTaskSheet,
  openEditSheet,
  refreshTaskForm,
} from "./sheets/taskSheet.js";
import {
  bindTrayClose,
  closeAllTrays,
  closeTopTray,
  closeTray,
  initViewportKeyboardHandler,
  openTray,
} from "./sheets/trayManager.js";
import {
  initCountdownSheet,
  openAddCountdownSheet,
  openEditCountdownSheet,
} from "./sheets/countdownSheet.js";
import { initCardSheet } from "./sheets/cardSheet.js";
import {
  initHabitSheet,
  openAddHabitSheet,
  openRenameHabitSheet,
} from "./sheets/habitSheet.js";
import {
  initWorkspaceSheet,
  openAddWorkspaceSheet,
  openRenameWorkspaceSheet,
} from "./sheets/workspaceSheet.js";
import {
  addComment,
  cycleSubtaskStatus,
  cycleTaskStatus,
  deleteCategory,
  deleteCountdown,
  deleteHabit,
  deleteItemComment,
  deleteSubtask,
  deleteTask,
  deleteWorkspace,
  exportState,
  getCategoryById,
  getCategoryDetailNeighbors,
  getCountdownById,
  getHabitById,
  getMenuOrder,
  getStorageUsageBytes,
  getSubtaskById,
  getTaskById,
  getTasks,
  getWorkspaceById,
  importState,
  isReorderMode,
  loadState,
  setActiveWorkspace,
  setCategoryArchived,
  setReorderMode,
  setWorkspaceArchived,
  toggleCategoryCollapsed,
  toggleCommentLike,
  toggleSubtaskDone,
  toggleTaskDone,
} from "./store.js";
import {
  $,
  COUNTDOWN_STATE_CLASSES,
  dateLabel,
  esc,
  formatDurationLabel,
  getTaskCountdown,
  getTaskStatusMeta,
  parseLocalInput,
} from "./utils.js";

const SYNC_STORAGE_KEYS = new Set([
  ...STORAGE_KEYS,
  AI_API_KEY_STORAGE_KEY,
  AI_MODEL_STORAGE_KEY,
  AI_RPD_LIMIT_STORAGE_KEY,
  AI_USAGE_STORAGE_KEY,
  AI_REVIEW_STORAGE_KEY,
  AI_QUERY_STORAGE_KEY,
]);

/* ── Route Helpers & Shared Coordinator Guards ───────────────────────────── */

/** Safely decode a URL hash segment, returning null on malformed percent-encoding. */
function safeDecodeURIComponent(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** Build a normalized route descriptor with all fields present. */
function makeRoute({
  type = "list",
  taskId = null,
  subId = null,
  workspaceId = null,
  habitId = null,
  cardId = null,
} = {}) {
  return { type, taskId, subId, workspaceId, habitId, cardId };
}

/** Current active route descriptor (`home` | `list` | `task` | `sub` | `stats` | `workspaces` | `ws` | `ws-task` | `ws-sub` | `habits` | `habit` | `countdowns` | `memento` | `cards` | `cards-focus` | `card-history`). */
let activeRoute = makeRoute({ type: "home" });

const MENU_TRIGGER_IDS = [
  "detailMenuBtn",
  "habitDetailMenuBtn",
  "mementoMenuBtn",
  "cardsFocusMenuBtn",
];

/** Collapse `aria-expanded` across every header/menu dialog trigger. */
function resetMenuExpanded() {
  for (const id of MENU_TRIGGER_IDS) {
    $(id)?.setAttribute("aria-expanded", "false");
  }
}

/** Bind a menu trigger button to open a tray while keeping `aria-expanded` synced. */
function bindMenuTrayButton(
  btnId,
  trayId,
  { guard = null, beforeOpen = null, afterClose = null, returnFocusEl = null } = {},
) {
  const btn = $(btnId);
  if (!btn) return;
  btn.addEventListener("click", () => {
    if (guard && !guard()) return;
    beforeOpen?.();
    btn.setAttribute("aria-expanded", "true");
    openTray(trayId, {
      ...(returnFocusEl ? { returnFocusEl } : {}),
      onClose: () => {
        btn.setAttribute("aria-expanded", "false");
        afterClose?.();
      },
    });
  });
}
let selectedCountdownId = null;
let deletingItem = false;
let importingBackup = false;
let homeReorderMode = false;
let cancelTaskDrag = () => {};
let cancelWorkspaceDrag = () => {};
let cancelHabitDrag = () => {};
let cancelCountdownDrag = () => {};
let cancelHomeTileDrag = () => {};
const cancelActiveDrag = () => {
  cancelTaskDrag();
  cancelWorkspaceDrag();
  cancelHabitDrag();
  cancelCountdownDrag();
  cancelHomeTileDrag();
};
let replyToCommentId = null;
let animateCommentId = null;
let animateLikeId = null;

/** Guard confirmation flows against concurrent triggers and stale route transitions. */
async function withDeleteLock(
  confirmMessage,
  okLabel,
  isStillValid,
  onConfirm,
  confirmOptions = undefined,
) {
  if (deletingItem) return;
  let confirmed = false;
  deletingItem = true;
  try {
    confirmed = await askConfirm(confirmMessage, okLabel, confirmOptions);
  } finally {
    deletingItem = false;
  }
  if (!confirmed || !isStillValid()) return;
  onConfirm();
}

/* ── Global UI Sync & Backup ─────────────────────────────────────────────── */

/** Sync the header "Reorder layout" icon toggle state with the store. */
function syncReorderUI() {
  const btn = $("listReorderBtn");
  if (!btn) return;
  const active = isReorderMode();
  btn.classList.toggle("is-active", active);
  btn.setAttribute("aria-pressed", String(active));
}

/** Sync `#homeReorderBtn` toggle and `.tile-drag-handle` visibility on `#homeView`. */
function syncHomeReorderUI() {
  const btn = $("homeReorderBtn");
  if (btn) {
    btn.classList.toggle("is-active", homeReorderMode);
    btn.setAttribute("aria-pressed", String(homeReorderMode));
  }
  const gridEl = $("homeTilesGrid");
  if (!gridEl) return;
  gridEl.classList.toggle("is-reordering", homeReorderMode);
  for (const handle of gridEl.querySelectorAll(".tile-drag-handle")) {
    handle.classList.toggle("hidden", !homeReorderMode);
  }
}

/** Apply the persisted tile order to `#homeTilesGrid` and sync drag handle state. */
function renderHomeTileOrder() {
  const gridEl = $("homeTilesGrid");
  if (!gridEl) return;
  const tiles = [...gridEl.querySelectorAll(":scope > .home-tile[data-menu-id]")];
  const byId = new Map(tiles.map((tile) => [tile.dataset.menuId, tile]));
  const ordered = [];
  for (const id of getMenuOrder()) {
    const tile = byId.get(id);
    if (tile) {
      ordered.push(tile);
      byId.delete(id);
    }
  }
  for (const tile of byId.values()) {
    ordered.push(tile);
  }
  gridEl.append(...ordered);
  syncHomeReorderUI();
}

/** Update the Gemini API key status badge on `#homeView`. */
function syncAiKeyMenuBadge() {
  const badge = $("menuAiKeyStatus");
  if (!badge) return;
  const configured = hasGeminiApiKey();
  badge.textContent = configured ? getSelectedGeminiModel() : "Not set";
  badge.classList.toggle("is-set", configured);
}

/** Show the approximate UTF-16 storage footprint of the app's localStorage data. */
function syncDataUsageUI() {
  const valueEl = $("dataUsageValue");
  const fillEl = $("dataUsageFill");
  if (!valueEl || !fillEl) return;

  const usage = getStorageUsageBytes();
  if (!usage.ok) {
    valueEl.textContent = "Unavailable";
    fillEl.style.width = "0%";
    return;
  }

  const { bytes } = usage;
  const used =
    bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  valueEl.textContent = `${used} / ~5 MB`;
  fillEl.style.width = `${Math.min(100, (bytes / (5 * 1024 * 1024)) * 100)}%`;
}

/** Trigger a browser download containing a JSON backup of all app data. */
function downloadBackup() {
  const blob = new Blob([JSON.stringify(exportState(), null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `delta-v-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ── Detail View Rendering, Comments & Live List Refresh ─────────────────── */

/** Sync the collapsible description preview toggle based on whether text exceeds 4 lines. */
function syncDetailDescToggle() {
  const wrapEl = $("detailDesc");
  const textEl = $("detailDescText");
  const toggleBtn = $("detailDescToggle");
  if (
    !wrapEl ||
    !textEl ||
    !toggleBtn ||
    $("detailView").classList.contains("hidden")
  ) {
    return;
  }

  if (!textEl.textContent) {
    wrapEl.dataset.collapsible = "false";
    wrapEl.classList.add("is-collapsed");
    toggleBtn.classList.add("hidden");
    toggleBtn.setAttribute("aria-expanded", "false");
    return;
  }

  // Temporarily apply the 4-line clamp to measure overflow without losing the user's expanded state.
  const wasCollapsed = wrapEl.classList.contains("is-collapsed");
  wrapEl.classList.add("is-collapsed");
  const overflows = textEl.scrollHeight > textEl.clientHeight + 1;

  wrapEl.dataset.collapsible = overflows ? "true" : "false";
  if (!overflows) {
    toggleBtn.classList.add("hidden");
    toggleBtn.setAttribute("aria-expanded", "false");
    return;
  }

  const expanded = !wasCollapsed;
  wrapEl.classList.toggle("is-collapsed", !expanded);
  toggleBtn.classList.remove("hidden");
  toggleBtn.setAttribute("aria-expanded", String(expanded));
  toggleBtn.textContent = expanded ? "Show less" : "Show more";
}

/** Toggle the inner detail description between 4-line collapsed preview and full text. */
function toggleDetailDescription() {
  const wrapEl = $("detailDesc");
  const toggleBtn = $("detailDescToggle");
  if (!wrapEl || !toggleBtn || wrapEl.dataset.collapsible !== "true") return;

  const nextCollapsed = !wrapEl.classList.contains("is-collapsed");
  wrapEl.classList.toggle("is-collapsed", nextCollapsed);
  toggleBtn.setAttribute("aria-expanded", String(!nextCollapsed));
  toggleBtn.textContent = nextCollapsed ? "Show more" : "Show less";
}

/** Return true when viewing a task or subtask detail route (main or workspace). */
function isTaskDetailRoute() {
  return (
    activeRoute.type === "task" ||
    activeRoute.type === "sub" ||
    activeRoute.type === "ws-task" ||
    activeRoute.type === "ws-sub"
  );
}

/** Return true when viewing a subtask detail route (main or workspace). */
function isSubDetailRoute() {
  return activeRoute.type === "sub" || activeRoute.type === "ws-sub";
}

/** Return the list-view hash matching the active scope (`#todo`, `#archived-categories`, or `#ws=...`). */
function getListRouteHash() {
  if (activeRoute.workspaceId) {
    return `#ws=${encodeURIComponent(activeRoute.workspaceId)}`;
  }
  if (isTaskDetailRoute() && activeRoute.taskId) {
    const task = getTaskById(activeRoute.taskId);
    const cat = task ? getCategoryById(task.categoryId) : null;
    if (cat?.archived) return "#archived-categories";
  }
  return "#todo";
}

/** Build the detail-view hash for a task in the active scope. */
function getTaskDetailHash(taskId) {
  return activeRoute.workspaceId
    ? `#ws-task=${encodeURIComponent(activeRoute.workspaceId)}/${encodeURIComponent(taskId)}`
    : `#task=${encodeURIComponent(taskId)}`;
}

/** Build the detail-view hash for a subtask in the active scope. */
function getSubDetailHash(taskId, subId) {
  return activeRoute.workspaceId
    ? `#ws-sub=${encodeURIComponent(activeRoute.workspaceId)}/${encodeURIComponent(taskId)}/${encodeURIComponent(subId)}`
    : `#sub=${encodeURIComponent(taskId)}/${encodeURIComponent(subId)}`;
}

/** Resolve active task/subtask coordinates for detail-page mutations. */
function getActiveDetailTarget() {
  if (!isTaskDetailRoute() || !activeRoute.taskId) return null;
  return {
    taskId: activeRoute.taskId,
    subId: isSubDetailRoute() ? activeRoute.subId : null,
  };
}

/** Resolve the currently viewed task or subtask object from the store. */
function getActiveDetailItem() {
  if (!isTaskDetailRoute()) return null;
  if (isSubDetailRoute()) {
    return getSubtaskById(activeRoute.taskId, activeRoute.subId).sub;
  }
  return getTaskById(activeRoute.taskId);
}

/** Count top-level comments plus nested replies for an item. */
function getCommentCount(item) {
  return (item?.comments || []).reduce(
    (sum, c) => sum + 1 + (c.replies ? c.replies.length : 0),
    0,
  );
}

/** Build the heart SVG icon for comment/reply like buttons. */
function heartIconSVG(liked) {
  return `<svg class="heart-icon" width="15" height="15" viewBox="0 0 24 24" fill="${liked ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>`;
}

/** Build the heart-shaped like toggle button for a comment or reply. */
function likeButtonHTML({
  id,
  parentId = null,
  liked,
  labelKind,
  activeLikeId = animateLikeId,
}) {
  const parentAttr = parentId ? `data-parent-id="${esc(parentId)}"` : "";
  const popClass = id === activeLikeId ? "just-liked" : "";
  return `<button
    type="button"
    class="comment-action-btn comment-like-btn ${liked ? "is-liked" : ""} ${popClass}"
    data-action="like"
    data-comment-id="${esc(id)}"
    ${parentAttr}
    aria-pressed="${liked ? "true" : "false"}"
    aria-label="${liked ? `Unlike ${labelKind}` : `Like ${labelKind}`}"
  >${heartIconSVG(liked)}</button>`;
}

/** Build the HTML markup for top-level comments and nested replies, newest first. */
export function buildDetailCommentsHTML(
  comments = [],
  { newCommentId = null, likedId = null } = {},
) {
  if (!Array.isArray(comments) || comments.length === 0) return "";

  // Render newest comments and replies first while keeping storage chronological.
  return [...comments]
    .reverse()
    .map((c) => {
      const repliesHtml = [...(c.replies || [])]
        .reverse()
        .map(
          (r) => `<div class="comment-reply ${r.id === newCommentId ? "comment-animate-in" : ""}" data-reply-id="${esc(r.id)}">
            <div class="comment-reply-author">${esc(r.author || DEFAULT_AUTHOR)}</div>
            <p class="comment-reply-body">${esc(r.body)}</p>
            <div class="comment-reply-actions">
              ${likeButtonHTML({ id: r.id, parentId: c.id, liked: Boolean(r.liked), labelKind: "reply", activeLikeId: likedId })}
              <button
                type="button"
                class="comment-action-btn comment-delete-btn"
                data-action="delete"
                data-comment-id="${esc(r.id)}"
                data-parent-id="${esc(c.id)}"
              >Delete</button>
            </div>
          </div>`,
        )
        .join("");

      return `<article class="comment-item ${c.id === newCommentId ? "comment-animate-in" : ""}" data-comment-id="${esc(c.id)}">
        <div class="comment-author">${esc(c.author || DEFAULT_AUTHOR)}</div>
        <p class="comment-body">${esc(c.body)}</p>
        <div class="comment-actions">
          ${likeButtonHTML({ id: c.id, liked: Boolean(c.liked), labelKind: "comment", activeLikeId: likedId })}
          <button
            type="button"
            class="comment-action-btn"
            data-action="reply"
            data-comment-id="${esc(c.id)}"
          >Reply</button>
          <button
            type="button"
            class="comment-action-btn comment-delete-btn"
            data-action="delete"
            data-comment-id="${esc(c.id)}"
          >Delete</button>
        </div>
        ${repliesHtml}
      </article>`;
    })
    .join("");
}

/** Render the hairline comment stream and reply threads on the inner detail view. */
function renderDetailComments(item) {
  const header = $("detailCommentsHeader");
  const list = $("detailCommentsList");
  if (!header || !list) return;

  const comments = item?.comments || [];
  if (replyToCommentId && !comments.some((c) => c.id === replyToCommentId)) {
    cancelReply();
  }
  const total = getCommentCount(item);
  header.textContent = `COMMENTS · ${total}`;

  if (comments.length === 0) {
    list.innerHTML = "";
    animateCommentId = null;
    animateLikeId = null;
    return;
  }

  list.innerHTML = buildDetailCommentsHTML(comments, {
    newCommentId: animateCommentId,
    likedId: animateLikeId,
  });

  // Reset one-shot entrance/like animations after rendering the current frame.
  animateCommentId = null;
  animateLikeId = null;
}

/** Sync the comment composer placeholder and accessibility label. */
function syncComposerUI() {
  const previewEl = $("composerPreview");
  const triggerBtn = $("composerTriggerBtn");
  if (!previewEl || !triggerBtn) return;

  const isReply = Boolean(replyToCommentId);
  triggerBtn.setAttribute(
    "aria-label",
    isReply ? "Write a reply" : "Add a comment",
  );
  previewEl.textContent = isReply
    ? "Tap to write a reply…"
    : "Tap to add a comment…";
  previewEl.classList.add("empty-val");
}

/** Enter inline reply mode targeting a specific top-level comment. */
function startReply(commentId) {
  const item = getActiveDetailItem();
  const target = item?.comments?.find((c) => c.id === commentId);
  if (!target) return;

  replyToCommentId = commentId;
  $("replyContextName").textContent = target.author || DEFAULT_AUTHOR;
  $("replyContext").classList.remove("hidden");
  syncComposerUI();

  const trigger = $("composerTriggerBtn");
  trigger?.focus();
  trigger?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

/** Exit inline reply mode back to top-level comment composer. */
function cancelReply() {
  replyToCommentId = null;
  $("replyContext")?.classList.add("hidden");
  syncComposerUI();
}

/** Clear reply mode when switching detail items or exiting to list. */
function resetDetailComposer() {
  cancelReply();
}

/** Render the detail page timestamp block (start+end timeline, single start/end, or hidden). */
export function renderDetailTime(timeEl, item) {
  if (!timeEl) return;
  const s = item?.startDue || "";
  const e = item?.endDue || "";

  if (!s && !e) {
    timeEl.innerHTML = "";
    timeEl.classList.add("hidden");
    return;
  }

  timeEl.classList.remove("hidden");

  if (s && e) {
    const startMs = parseLocalInput(s);
    const endMs = parseLocalInput(e);
    const duration =
      startMs != null && endMs != null
        ? `<span class="detail-time-duration">${esc(formatDurationLabel(startMs, endMs))}</span>`
        : "";
    timeEl.innerHTML = `
      <div class="detail-time-range">
        <div class="detail-time-track" aria-hidden="true">
          <span class="detail-time-dot is-start"></span>
          <span class="detail-time-line"></span>
          <span class="detail-time-dot is-end"></span>
        </div>
        <div class="detail-time-rows">
          <div class="detail-time-row">
            <span class="detail-time-label">FROM</span>
            <span class="detail-time-value">${esc(dateLabel(s))}</span>
          </div>
          <div class="detail-time-row">
            <span class="detail-time-label">TO</span>
            <span class="detail-time-value">${esc(dateLabel(e))}</span>
          </div>
        </div>
        ${duration}
      </div>
    `;
    return;
  }

  const label = s ? "FROM" : "TO";
  const value = dateLabel(s || e);
  timeEl.innerHTML = `
    <div class="detail-time-single">
      <span class="detail-time-label">${label}</span>
      <span class="detail-time-value">${esc(value)}</span>
    </div>
  `;
}

let listCountdownTimerId = null;

/** Return true when the main, workspace, or archived-categories task list is visible in the foreground. */
function isListViewActive() {
  return (
    (activeRoute.type === "list" ||
      activeRoute.type === "ws" ||
      activeRoute.type === "archived-categories") &&
    (typeof document === "undefined" || !document.hidden)
  );
}

/** Cancel the active minute-aligned list countdown refresh timeout. */
function stopListCountdownTick() {
  if (listCountdownTimerId !== null) {
    clearTimeout(listCountdownTimerId);
    listCountdownTimerId = null;
  }
}

/** Schedule the next task list countdown label refresh shortly after the minute boundary. */
function scheduleListCountdownTick() {
  stopListCountdownTick();
  if (typeof setTimeout !== "function" || !isListViewActive()) return;

  const delayMs = Math.max(50, 60000 - (Date.now() % 60000) + 25);
  listCountdownTimerId = setTimeout(() => {
    listCountdownTimerId = null;
    if (!isListViewActive()) return;
    if (!document.body?.classList?.contains("is-dragging")) {
      refreshTaskListCountdowns(Date.now());
    }
    scheduleListCountdownTick();
  }, delayMs);
  listCountdownTimerId.unref?.();
}

/** Immediately sync visible list countdown labels and restart the minute ticker if active. */
function syncRealtimeListRefresh() {
  if (!isListViewActive()) {
    stopListCountdownTick();
    return;
  }
  refreshTaskListCountdowns(Date.now());
  scheduleListCountdownTick();
}

/** Apply a task or subtask's current countdown text and semantic class to a `.due` element. */
function applyCountdownToElement(dueEl, item, nowMs = Date.now()) {
  const countdown = getTaskCountdown(item, nowMs);
  if (dueEl.textContent !== countdown.label) {
    dueEl.textContent = countdown.label;
  }
  const activeClass = COUNTDOWN_STATE_CLASSES[countdown.state] || null;
  for (const cls of Object.values(COUNTDOWN_STATE_CLASSES)) {
    dueEl.classList.toggle(cls, cls === activeClass);
  }
}

/** Refresh countdown labels inside a task list container without disturbing focus or drags. */
function refreshContainerCountdowns(containerEl, nowMs = Date.now()) {
  if (!containerEl) return;
  const taskEls = containerEl.querySelectorAll(".task[data-id]");
  for (const taskEl of taskEls) {
    const task = getTaskById(taskEl.dataset.id);
    if (!task) continue;
    const dueEl = taskEl.querySelector(":scope > .task-main .due");
    if (dueEl) applyCountdownToElement(dueEl, task, nowMs);

    const subEls = taskEl.querySelectorAll(":scope > .subtasks > .subtask[data-sub]");
    for (const subEl of subEls) {
      const { sub } = getSubtaskById(task.id, subEl.dataset.sub);
      if (!sub) continue;
      const subDueEl = subEl.querySelector(".sub-time .due");
      if (subDueEl) applyCountdownToElement(subDueEl, sub, nowMs);
    }
  }
}

/** Refresh list countdown labels in place without disturbing focus, scroll, or drags. */
function refreshTaskListCountdowns(nowMs = Date.now()) {
  if (!$("listView")?.classList.contains("hidden")) {
    refreshContainerCountdowns($("list"), nowMs);
  }
  if (!$("archivedCategoriesView")?.classList.contains("hidden")) {
    refreshContainerCountdowns($("archivedCategoriesList"), nowMs);
  }
}

/** Sync the detail view header status badge button with the active task or subtask. */
export function renderDetailStatus(item) {
  const btn = $("detailStatusBtn");
  const labelEl = $("detailStatusLabel");
  if (!btn || !labelEl) return;

  const meta = getTaskStatusMeta(item?.status, item?.done);
  for (const statusKey of TASK_STATUS_CYCLE) {
    btn.classList.toggle(`is-${statusKey}`, statusKey === meta.key);
  }
  btn.style.setProperty("--status-color", meta.color);
  labelEl.textContent = meta.label;
  btn.dataset.status = meta.key;
  btn.setAttribute("aria-label", `Status: ${meta.label}. Tap to change status`);
  btn.setAttribute("title", `Status: ${meta.label}`);
}

/** Show or hide the header Previous/Next detail controls for `target` within its category. */
export function renderDetailNavButtons(target = getActiveDetailTarget()) {
  const navGroup = $("detailNavGroup");
  const prevBtn = $("detailPrevBtn");
  const nextBtn = $("detailNextBtn");
  if (!prevBtn || !nextBtn) return;

  const { prev, next } =
    target && target.taskId
      ? getCategoryDetailNeighbors(target.taskId, target.subId)
      : { prev: null, next: null };

  const hasAnyNeighbor = Boolean(prev || next);
  navGroup?.classList.toggle("hidden", !hasAnyNeighbor);

  const applyNavState = (btn, neighbor, direction) => {
    if (!neighbor) {
      btn.disabled = true;
      btn.removeAttribute("data-nav-task-id");
      btn.removeAttribute("data-nav-sub-id");
      btn.setAttribute("aria-label", `${direction} item in category`);
      btn.removeAttribute("title");
      return;
    }

    btn.disabled = false;
    btn.setAttribute("data-nav-task-id", neighbor.taskId);
    if (neighbor.subId) {
      btn.setAttribute("data-nav-sub-id", neighbor.subId);
    } else {
      btn.removeAttribute("data-nav-sub-id");
    }
    const label = `${direction}: ${neighbor.title}`;
    btn.setAttribute("aria-label", label);
    btn.setAttribute("title", label);
  };

  applyNavState(prevBtn, prev, "Previous");
  applyNavState(nextBtn, next, "Next");
}

/** Render the title, description, timestamp, and comments on the inner detail view. */
function renderDetailContent(
  item,
  { resetCollapse = false, resetComposer = false } = {},
) {
  const bodyEl = $("detailBody");
  const titleEl = $("detailTitle");
  const wrapEl = $("detailDesc");
  const textEl = $("detailDescText");
  const timeEl = $("detailTime");

  if (resetComposer) {
    resetDetailComposer();
  }

  if (!item) {
    renderDetailStatus(null);
    renderDetailNavButtons(null);
    titleEl.textContent = "";
    textEl.textContent = "";
    if (timeEl) {
      timeEl.innerHTML = "";
      timeEl.classList.add("hidden");
    }
    wrapEl.classList.add("hidden", "is-collapsed");
    bodyEl.classList.add("hidden");
    syncDetailDescToggle();
    renderDetailComments(null);
    return;
  }

  renderDetailStatus(item);
  renderDetailNavButtons(getActiveDetailTarget());
  const desc = item.description || "";
  titleEl.textContent = item.title || "";
  textEl.textContent = desc;
  renderDetailTime(timeEl, item);
  wrapEl.classList.toggle("hidden", !desc);
  bodyEl.classList.remove("hidden");

  if (resetCollapse || !desc) {
    wrapEl.classList.add("is-collapsed");
  }

  syncDetailDescToggle();
  if (desc) {
    requestAnimationFrame(() => syncDetailDescToggle());
  }

  renderDetailComments(item);
}

/* ── View Visibility & Hash Router ───────────────────────────────────────── */

/** Show only the requested top-level view section. */
function showView(viewId) {
  for (const id of [
    "homeView",
    "listView",
    "detailView",
    "archivedCategoriesView",
    "workspacesView",
    "archivedWorkspacesView",
    "habitsView",
    "habitDetailView",
    "countdownsView",
    "mementoView",
    "statsView",
    "reviewView",
    "cardsView",
    "cardHistoryView",
  ]) {
    $(id)?.classList.toggle("hidden", id !== viewId);
  }
  if (viewId === "listView" || viewId === "archivedCategoriesView") {
    scheduleListCountdownTick();
  } else {
    stopListCountdownTick();
  }
}

/** Sync list header title and workspace action buttons (`To-do list` vs open workspace). */
function syncListScopeUI() {
  const inWorkspace = activeRoute.type === "ws";
  const ws =
    inWorkspace && activeRoute.workspaceId
      ? getWorkspaceById(activeRoute.workspaceId)
      : null;
  const isArchivedWs = Boolean(ws?.archived);

  const titleEl = $("listTitle");
  if (titleEl) {
    titleEl.textContent = inWorkspace ? ws?.name || "Workspace" : "To-do list";
  }
  $("wsRenameBtn")?.classList.toggle("hidden", !inWorkspace);
  $("wsArchiveBtn")?.classList.toggle("hidden", !inWorkspace);
  $("wsDeleteBtn")?.classList.toggle("hidden", !inWorkspace);

  const archiveBtn = $("wsArchiveBtn");
  if (archiveBtn && inWorkspace) {
    archiveBtn.innerHTML = isArchivedWs ? UNARCHIVE_ICON : ARCHIVE_ICON;
    archiveBtn.classList.toggle("is-active", isArchivedWs);
    archiveBtn.setAttribute(
      "aria-label",
      isArchivedWs ? "Unarchive workspace" : "Archive workspace",
    );
    archiveBtn.setAttribute(
      "title",
      isArchivedWs ? "Unarchive workspace" : "Archive workspace",
    );
  }
}

/** Render all views and validate/refresh the active route in place. */
function renderApp() {
  syncListScopeUI();
  syncReorderUI();
  renderHomeTileOrder();
  syncAiKeyMenuBadge();
  syncDataUsageUI();
  renderTaskList($("list"));
  renderArchivedCategoriesList($("archivedCategoriesList"));
  renderWorkspaceList($("workspacesList"));
  renderArchivedWorkspaceList($("archivedWorkspacesList"));
  renderHabitList($("habitsList"));
  refreshHabitTrackerView();
  refreshCountdownsView();
  refreshMementoView();
  refreshStatsView();
  refreshReviewView();
  refreshCardsView();
  refreshTaskForm();
  refreshCategoryManager();

  // If the currently viewed task/subtask/workspace/habit was deleted, return cleanly to its list;
  // otherwise refresh its detail view in place (e.g. after editing).
  if (activeRoute.workspaceId && !getWorkspaceById(activeRoute.workspaceId)) {
    navigate("#workspaces");
    return;
  }
  if (activeRoute.type === "habit") {
    if (!activeRoute.habitId || !getHabitById(activeRoute.habitId)) {
      navigate("#habits");
      return;
    }
  }
  if (activeRoute.type === "task" || activeRoute.type === "ws-task") {
    const task = getTaskById(activeRoute.taskId);
    if (!task) navigate(getListRouteHash());
    else renderDetailContent(task);
  } else if (activeRoute.type === "sub" || activeRoute.type === "ws-sub") {
    const { task, sub } = getSubtaskById(activeRoute.taskId, activeRoute.subId);
    if (!task || !sub) navigate(getListRouteHash());
    else renderDetailContent(sub);
  }
}

/** Update the URL hash and synchronize views. */
function navigate(hash) {
  if (location.hash !== hash) {
    location.hash = hash;
  } else {
    syncRoute();
  }
}

/** Activate `#detailView` for a task or subtask in either main or workspace scope. */
function openDetailView(item, { isSub }) {
  showView("detailView");
  $("detailEditBtn").textContent = isSub ? "Edit subtask" : "Edit task";
  $("detailDeleteBtn").textContent = isSub ? "Delete subtask" : "Delete task";
  renderDetailContent(item, { resetCollapse: true, resetComposer: true });
  window.scrollTo(0, 0);
}

/** Activate a main-scope top-level view and reset any active task detail state. */
function enterMainRoute(routeSpec, viewId) {
  setActiveWorkspace(null);
  activeRoute = makeRoute(routeSpec);
  renderDetailContent(null, { resetCollapse: true, resetComposer: true });
  showView(viewId);
  window.scrollTo(0, 0);
}

/** Activate `#archivedCategoriesView` and reset scope to main. */
function openArchivedCategoriesView() {
  enterMainRoute({ type: "archived-categories" }, "archivedCategoriesView");
  renderArchivedCategoriesList($("archivedCategoriesList"));
}

/** Activate `#workspacesView` and reset scope to main. */
function openWorkspacesListView() {
  enterMainRoute({ type: "workspaces" }, "workspacesView");
  renderWorkspaceList($("workspacesList"));
}

/** Activate `#archivedWorkspacesView` and reset scope to main. */
function openArchivedWorkspacesView() {
  enterMainRoute({ type: "archived-workspaces" }, "archivedWorkspacesView");
  renderArchivedWorkspaceList($("archivedWorkspacesList"));
}

/** Activate `#habitsView` and reset scope to main. */
function openHabitsListView() {
  deactivateHabitTrackerView();
  enterMainRoute({ type: "habits" }, "habitsView");
  renderHabitList($("habitsList"));
}

/** Activate `#cardsView` in overview mode and reset scope to main. */
function openCardsOverviewView() {
  enterMainRoute({ type: "cards" }, "cardsView");
  activateCardsOverviewView();
}

/** Activate `#homeView` tile launcher at the root route. */
function openHomeView() {
  setActiveWorkspace(null);
  activeRoute = makeRoute({ type: "home" });
  renderDetailContent(null, { resetCollapse: true, resetComposer: true });
  renderHomeTileOrder();
  syncAiKeyMenuBadge();
  syncDataUsageUI();
  showView("homeView");
  window.scrollTo(0, 0);
}

/** Activate `#listView` for the main To-do list (`#todo`). */
function openTodoListView() {
  setActiveWorkspace(null);
  activeRoute = makeRoute({ type: "list" });
  renderDetailContent(null, { resetCollapse: true, resetComposer: true });
  syncListScopeUI();
  syncReorderUI();
  renderTaskList($("list"));
  showView("listView");
  window.scrollTo(0, 0);
}

/** Synchronize DOM views with `location.hash`. */
function syncRoute() {
  cancelActiveDrag();
  closeAllTrays();
  resetMenuExpanded();

  const hash = location.hash;

  if (!hash.startsWith("#habit=")) {
    deactivateHabitTrackerView();
  }
  if (hash !== "#countdowns") {
    deactivateCountdownsView();
  }
  if (hash !== "#memento-mori") {
    deactivateMementoView();
  }
  if (hash !== "#stats") {
    deactivateStatsView();
  }
  if (hash !== "" && hash !== "#") {
    if (homeReorderMode) {
      homeReorderMode = false;
      cancelHomeTileDrag();
      syncHomeReorderUI();
    }
  }
  if (hash !== "#review") {
    deactivateReviewView();
  }
  if (!hash.startsWith("#cards") && !hash.startsWith("#card-history=")) {
    deactivateCardsView();
  }

  if (hash === "#review") {
    enterMainRoute({ type: "review" }, "reviewView");
    activateReviewView();
    return;
  }

  if (hash === "#cards") {
    openCardsOverviewView();
    return;
  }

  if (hash.startsWith("#card-history=")) {
    setActiveWorkspace(null);
    const cardId = safeDecodeURIComponent(hash.slice(14));
    if (cardId && activateCardHistoryView(cardId)) {
      enterMainRoute({ type: "card-history", cardId }, "cardHistoryView");
      return;
    }
    history.replaceState(null, "", "#cards");
    openCardsOverviewView();
    return;
  }

  if (hash.startsWith("#cards-focus=")) {
    setActiveWorkspace(null);
    const cardId = safeDecodeURIComponent(hash.slice(13));
    if (cardId && activateCardsFocusView(cardId)) {
      enterMainRoute({ type: "cards-focus", cardId }, "cardsView");
      return;
    }
    history.replaceState(null, "", "#cards");
    openCardsOverviewView();
    return;
  }

  if (hash === "#stats") {
    enterMainRoute({ type: "stats" }, "statsView");
    activateStatsView();
    return;
  }

  if (hash.startsWith("#ws-stats=")) {
    const workspaceId = safeDecodeURIComponent(hash.slice(10));
    const workspace = workspaceId != null ? getWorkspaceById(workspaceId) : null;
    if (workspace) {
      history.replaceState(null, "", `#ws=${encodeURIComponent(workspace.id)}`);
      syncRoute();
      return;
    }
    setActiveWorkspace(null);
    history.replaceState(null, "", "#");
  }

  if (hash === "#memento-mori") {
    enterMainRoute({ type: "memento" }, "mementoView");
    activateMementoView();
    return;
  }

  if (hash === "#countdowns") {
    enterMainRoute({ type: "countdowns" }, "countdownsView");
    activateCountdownsView();
    return;
  }

  if (hash === "#habits") {
    openHabitsListView();
    return;
  }

  if (hash.startsWith("#habit=")) {
    setActiveWorkspace(null);
    const habitId = safeDecodeURIComponent(hash.slice(7));
    const habit = habitId != null ? getHabitById(habitId) : null;
    if (habit) {
      enterMainRoute({ type: "habit", habitId }, "habitDetailView");
      activateHabitTrackerView(habitId);
      return;
    }
    history.replaceState(null, "", "#habits");
    openHabitsListView();
    return;
  }

  if (hash === "#archived-categories") {
    openArchivedCategoriesView();
    return;
  }

  if (hash === "#workspaces") {
    openWorkspacesListView();
    return;
  }

  if (hash === "#archived-workspaces") {
    openArchivedWorkspacesView();
    return;
  }

  if (hash.startsWith("#workspace=")) {
    const workspaceId = safeDecodeURIComponent(hash.slice(11));
    const workspace = workspaceId != null ? getWorkspaceById(workspaceId) : null;
    if (workspace) {
      history.replaceState(null, "", `#ws=${encodeURIComponent(workspace.id)}`);
      syncRoute();
      return;
    }
    setActiveWorkspace(null);
    history.replaceState(null, "", "#workspaces");
    openWorkspacesListView();
    return;
  }

  if (hash.startsWith("#ws=")) {
    const workspaceId = safeDecodeURIComponent(hash.slice(4));
    if (workspaceId && setActiveWorkspace(workspaceId)) {
      activeRoute = makeRoute({ type: "ws", workspaceId });
      renderDetailContent(null, { resetCollapse: true, resetComposer: true });
      syncListScopeUI();
      syncReorderUI();
      renderTaskList($("list"));
      showView("listView");
      window.scrollTo(0, 0);
      return;
    }
    history.replaceState(null, "", "#workspaces");
    openWorkspacesListView();
    return;
  }

  if (hash.startsWith("#ws-sub=")) {
    const parts = hash.slice(8).split("/");
    if (parts.length === 3) {
      const workspaceId = safeDecodeURIComponent(parts[0]);
      const taskId = safeDecodeURIComponent(parts[1]);
      const subId = safeDecodeURIComponent(parts[2]);
      if (workspaceId && taskId != null && subId != null && setActiveWorkspace(workspaceId)) {
        const { task, sub } = getSubtaskById(taskId, subId);
        if (task && sub) {
          activeRoute = makeRoute({ type: "ws-sub", taskId, subId, workspaceId });
          openDetailView(sub, { isSub: true });
          return;
        }
        history.replaceState(null, "", `#ws=${encodeURIComponent(workspaceId)}`);
        syncRoute();
        return;
      }
    }
    history.replaceState(null, "", "#workspaces");
    openWorkspacesListView();
    return;
  }

  if (hash.startsWith("#ws-task=")) {
    const parts = hash.slice(9).split("/");
    if (parts.length === 2) {
      const workspaceId = safeDecodeURIComponent(parts[0]);
      const taskId = safeDecodeURIComponent(parts[1]);
      if (workspaceId && taskId != null && setActiveWorkspace(workspaceId)) {
        const task = getTaskById(taskId);
        if (task) {
          activeRoute = makeRoute({ type: "ws-task", taskId, workspaceId });
          openDetailView(task, { isSub: false });
          return;
        }
        history.replaceState(null, "", `#ws=${encodeURIComponent(workspaceId)}`);
        syncRoute();
        return;
      }
    }
    history.replaceState(null, "", "#workspaces");
    openWorkspacesListView();
    return;
  }

  setActiveWorkspace(null);

  if (hash === "#todo") {
    openTodoListView();
    return;
  }

  if (hash.startsWith("#sub=")) {
    const parts = hash.slice(5).split("/");
    if (parts.length === 2) {
      const taskId = safeDecodeURIComponent(parts[0]);
      const subId = safeDecodeURIComponent(parts[1]);
      if (taskId != null && subId != null) {
        const { task, sub } = getSubtaskById(taskId, subId);
        if (task && sub) {
          activeRoute = makeRoute({ type: "sub", taskId, subId });
          openDetailView(sub, { isSub: true });
          return;
        }
      }
    }
    history.replaceState(null, "", "#todo");
    openTodoListView();
    return;
  } else if (hash.startsWith("#task=")) {
    const taskId = safeDecodeURIComponent(hash.slice(6));
    const task = taskId != null ? getTaskById(taskId) : null;
    if (task) {
      activeRoute = makeRoute({ type: "task", taskId });
      openDetailView(task, { isSub: false });
      return;
    }
    history.replaceState(null, "", "#todo");
    openTodoListView();
    return;
  }

  // Fallback for root or unknown hashes renders `#homeView`.
  if (hash && hash !== "#") {
    history.replaceState(null, "", "#");
  }
  openHomeView();
}

/* ── Home Tiles & View Navigation Bindings ───────────────────────────────── */

/** Bind Home tile launcher, tile rearrange mode, list header actions, and view Back handlers. */
function bindMenus() {
  // List header Back button returns to Home from `#todo` or Workspaces from `#ws=...`.
  $("listBackBtn").addEventListener("click", () => {
    if (activeRoute.workspaceId) {
      const ws = getWorkspaceById(activeRoute.workspaceId);
      navigate(ws?.archived ? "#archived-workspaces" : "#workspaces");
      return;
    }
    navigate("");
  });

  $("listAddBtn").addEventListener("click", () => {
    openAddTaskSheet();
  });

  $("listReorderBtn").addEventListener("click", () => {
    const nextEnabled = !isReorderMode();
    const res = setReorderMode(nextEnabled);
    if (!res.ok) {
      toast(res.error);
      return;
    }
    if (!nextEnabled) {
      cancelActiveDrag();
      closeSubtaskSheet();
    }
    syncReorderUI();
    renderTaskList($("list"));
  });

  $("homeReorderBtn")?.addEventListener("click", () => {
    homeReorderMode = !homeReorderMode;
    if (!homeReorderMode) {
      cancelHomeTileDrag();
    }
    syncHomeReorderUI();
  });

  const homeTilesGridEl = $("homeTilesGrid");
  if (homeTilesGridEl) {
    const homeDragManager = initHomeTilesDragManager(
      homeTilesGridEl,
      renderHomeTileOrder,
      () => homeReorderMode,
    );
    cancelHomeTileDrag = homeDragManager.cancelActiveDrag;
    bindCardListKeyboardReorder(
      homeTilesGridEl,
      ".tile-drag-handle",
      homeDragManager,
    );
  }

  $("menuTodoBtn")?.addEventListener("click", () => {
    if (homeReorderMode) return;
    navigate("#todo");
  });

  $("menuCardsBtn")?.addEventListener("click", () => {
    if (homeReorderMode) return;
    navigate("#cards");
  });

  $("menuStatsBtn")?.addEventListener("click", () => {
    if (homeReorderMode) return;
    navigate("#stats");
  });

  $("menuReviewBtn")?.addEventListener("click", () => {
    if (homeReorderMode) return;
    navigate("#review");
  });

  $("menuAiKeyBtn")?.addEventListener("click", () => {
    if (homeReorderMode) return;
    openGeminiApiKeySheet({
      onSaved: () => {
        syncAiKeyMenuBadge();
        syncDataUsageUI();
        refreshReviewView();
      },
    });
  });

  $("statsBackBtn").addEventListener("click", () => {
    navigate("");
  });

  $("menuWorkspacesBtn")?.addEventListener("click", () => {
    if (homeReorderMode) return;
    navigate("#workspaces");
  });

  $("menuHabitChainsBtn")?.addEventListener("click", () => {
    if (homeReorderMode) return;
    navigate("#habits");
  });

  $("menuCountdownsBtn")?.addEventListener("click", () => {
    if (homeReorderMode) return;
    navigate("#countdowns");
  });

  $("menuMementoBtn")?.addEventListener("click", () => {
    if (homeReorderMode) return;
    navigate("#memento-mori");
  });

  $("menuArchivedCategoriesBtn")?.addEventListener("click", () => {
    if (homeReorderMode) return;
    navigate("#archived-categories");
  });

  $("menuExportBtn")?.addEventListener("click", () => {
    if (homeReorderMode) return;
    downloadBackup();
    toast("Backup exported");
  });

  const backupInput = $("backupFileInput");
  $("menuImportBtn")?.addEventListener("click", () => {
    if (homeReorderMode) return;
    backupInput?.click();
  });

  $("menuStorageBtn")?.addEventListener("click", () => {
    if (homeReorderMode) return;
    const val = $("dataUsageValue")?.textContent || "";
    if (val && val !== "Unavailable") {
      toast(`App data: ${val}`);
    }
  });

  backupInput?.addEventListener("change", async () => {
    const file = backupInput.files?.[0];
    backupInput.value = "";
    if (!file || importingBackup) return;
    importingBackup = true;
    try {
      let backup;
      try {
        backup = JSON.parse(await file.text());
      } catch {
        toast("Could not read backup JSON");
        return;
      }
      const confirmed = await askConfirm(
        "Importing this backup will replace the current app data. Continue?",
        "Import",
      );
      if (!confirmed) return;
      const result = importState(backup);
      if (!result.ok) {
        toast(result.error);
        return;
      }
      cancelActiveDrag();
      resetDetailComposer();
      if (!isReorderMode()) closeSubtaskSheet();
      renderApp();
      toast("Backup imported");
    } finally {
      importingBackup = false;
    }
  });

  // Inner detail page Back button, status badge cycler, prev/next nav, and ellipsis menu.
  $("backBtn").addEventListener("click", () => navigate(getListRouteHash()));

  const navigateDetailNeighbor = (direction) => {
    const target = getActiveDetailTarget();
    if (!target) return;
    const neighbors = getCategoryDetailNeighbors(target.taskId, target.subId);
    const dest = direction === "prev" ? neighbors.prev : neighbors.next;
    if (!dest) return;
    const hash = dest.subId
      ? getSubDetailHash(dest.taskId, dest.subId)
      : getTaskDetailHash(dest.taskId);
    navigate(hash);
  };

  $("detailPrevBtn")?.addEventListener("click", () =>
    navigateDetailNeighbor("prev"),
  );
  $("detailNextBtn")?.addEventListener("click", () =>
    navigateDetailNeighbor("next"),
  );

  $("detailStatusBtn")?.addEventListener("click", () => {
    const target = getActiveDetailTarget();
    if (!target) return;
    const res = target.subId
      ? cycleSubtaskStatus(target.taskId, target.subId)
      : cycleTaskStatus(target.taskId);
    if (!res.ok) {
      toast(res.error);
      return;
    }
    const item = getActiveDetailItem();
    if (item) {
      renderDetailStatus(item);
      renderDetailTime($("detailTime"), item);
    }
    renderTaskList($("list"));
    renderArchivedCategoriesList($("archivedCategoriesList"));
  });

  bindMenuTrayButton("detailMenuBtn", "detailMenuSheet", {
    guard: isTaskDetailRoute,
  });

  bindTrayClose("detailMenuSheet", "closeDetailMenuSheet");

  // Detail menu: plain-text Edit action.
  $("detailEditBtn").addEventListener("click", () => {
    const targetRoute = { ...activeRoute };
    closeTray("detailMenuSheet");

    if (targetRoute.type === "sub" || targetRoute.type === "ws-sub") {
      openEditSheet({
        kind: "sub",
        taskId: targetRoute.taskId,
        subId: targetRoute.subId,
      });
    } else if (targetRoute.type === "task" || targetRoute.type === "ws-task") {
      openEditSheet({
        kind: "task",
        taskId: targetRoute.taskId,
      });
    }
  });

  // Detail menu: plain-text Delete action with confirmation + double-tap guard.
  $("detailDeleteBtn").addEventListener("click", async () => {
    if (deletingItem) return;
    const targetRoute = { ...activeRoute };
    const returnHash = getListRouteHash();
    closeTray("detailMenuSheet");

    const isSub = targetRoute.type === "sub" || targetRoute.type === "ws-sub";
    const isTask = targetRoute.type === "task" || targetRoute.type === "ws-task";
    let spec = null;
    if (isSub) {
      const { task, sub } = getSubtaskById(
        targetRoute.taskId,
        targetRoute.subId,
      );
      if (!task || !sub) {
        navigate(returnHash);
        return;
      }
      spec = {
        prompt: `Delete “${sub.title}”?`,
        okLabel: "Delete subtask",
        successMsg: "Subtask deleted",
        run: () => deleteSubtask(targetRoute.taskId, targetRoute.subId),
      };
    } else if (isTask) {
      const task = getTaskById(targetRoute.taskId);
      if (!task) {
        navigate(returnHash);
        return;
      }
      spec = {
        prompt: `Delete “${task.title}” and its subtasks?`,
        okLabel: "Delete task",
        successMsg: "Task deleted",
        run: () => deleteTask(targetRoute.taskId),
      };
    }
    if (!spec) return;

    await withDeleteLock(
      spec.prompt,
      spec.okLabel,
      () =>
        activeRoute.type === targetRoute.type &&
        activeRoute.taskId === targetRoute.taskId &&
        activeRoute.subId === targetRoute.subId &&
        activeRoute.workspaceId === targetRoute.workspaceId,
      () => {
        const res = spec.run();
        if (!res.ok) {
          toast(res.error);
          return;
        }
        toast(spec.successMsg);
        navigate(returnHash);
      },
    );
  });
}

/** Bind ArrowUp/ArrowDown/ArrowLeft/ArrowRight keyboard reordering on a card/tile container. */
function bindCardListKeyboardReorder(listEl, handleSelector, dragManager) {
  listEl?.addEventListener("keydown", (e) => {
    const dragHandle = e.target.closest(handleSelector);
    if (
      dragHandle &&
      (e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight")
    ) {
      e.preventDefault();
      dragManager.handleKeyboardReorder(
        dragHandle,
        e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 1,
      );
    }
  });
}

/** Bind workspaces list navigation, archived view, add/reorder, and workspace header archive/rename/delete actions. */
function bindWorkspaceEvents() {
  const listEl = $("workspacesList");
  const archivedListEl = $("archivedWorkspacesList");
  const workspaceDragManager = initWorkspaceDragManager(listEl, () =>
    renderWorkspaceList(listEl),
  );
  cancelWorkspaceDrag = workspaceDragManager.cancelActiveDrag;

  $("workspacesBackBtn").addEventListener("click", () => navigate(""));

  $("workspacesArchivedBtn").addEventListener("click", () => {
    navigate("#archived-workspaces");
  });

  $("archivedWorkspacesBackBtn").addEventListener("click", () => {
    navigate("#workspaces");
  });

  $("workspacesAddBtn").addEventListener("click", () => {
    openAddWorkspaceSheet();
  });

  listEl.addEventListener("click", (e) => {
    const openBtn = e.target.closest(".workspace-card-open");
    const card = openBtn?.closest(".workspace-card");
    const workspaceId = card?.dataset.workspaceId;
    if (workspaceId) {
      navigate(`#ws=${encodeURIComponent(workspaceId)}`);
    }
  });

  archivedListEl?.addEventListener("click", async (e) => {
    const unarchiveBtn = e.target.closest("[data-workspace-unarchive]");
    if (unarchiveBtn) {
      const workspaceId = unarchiveBtn.dataset.workspaceUnarchive;
      const res = setWorkspaceArchived(workspaceId, false);
      if (!res.ok) {
        toast(res.error);
        return;
      }
      toast("Workspace unarchived");
      renderApp();
      return;
    }

    const deleteBtn = e.target.closest("[data-workspace-delete]");
    if (deleteBtn) {
      const workspaceId = deleteBtn.dataset.workspaceDelete;
      const workspace = getWorkspaceById(workspaceId);
      if (!workspace) {
        renderApp();
        return;
      }
      await withDeleteLock(
        `Delete workspace “${workspace.name}”?`,
        "Delete workspace",
        () => activeRoute.type === "archived-workspaces",
        () => {
          const res = deleteWorkspace(workspaceId);
          if (!res.ok) {
            toast(res.error);
            return;
          }
          toast("Workspace deleted");
          renderApp();
        },
      );
      return;
    }

    const openBtn = e.target.closest(".workspace-card-open");
    const card = openBtn?.closest(".workspace-card");
    const workspaceId = card?.dataset.workspaceId;
    if (workspaceId) {
      navigate(`#ws=${encodeURIComponent(workspaceId)}`);
    }
  });

  bindCardListKeyboardReorder(
    listEl,
    ".workspace-drag-handle",
    workspaceDragManager,
  );

  $("wsRenameBtn").addEventListener("click", () => {
    if (activeRoute.type !== "ws" || !activeRoute.workspaceId) return;
    openRenameWorkspaceSheet(activeRoute.workspaceId);
  });

  $("wsArchiveBtn").addEventListener("click", async () => {
    if (activeRoute.type !== "ws" || !activeRoute.workspaceId) return;
    const workspaceId = activeRoute.workspaceId;
    const workspace = getWorkspaceById(workspaceId);
    if (!workspace) {
      navigate("#workspaces");
      return;
    }

    if (workspace.archived) {
      const res = setWorkspaceArchived(workspaceId, false);
      if (!res.ok) {
        toast(res.error);
        return;
      }
      toast("Workspace unarchived");
      renderApp();
      return;
    }

    await withDeleteLock(
      `Archive workspace “${workspace.name}”?`,
      "Archive",
      () => activeRoute.type === "ws" && activeRoute.workspaceId === workspaceId,
      () => {
        const res = setWorkspaceArchived(workspaceId, true);
        if (!res.ok) {
          toast(res.error);
          return;
        }
        toast("Workspace archived");
        navigate("#workspaces");
      },
      { variant: "primary" },
    );
  });

  $("wsDeleteBtn").addEventListener("click", async () => {
    if (activeRoute.type !== "ws" || !activeRoute.workspaceId) return;
    const workspaceId = activeRoute.workspaceId;
    const workspace = getWorkspaceById(workspaceId);
    if (!workspace) {
      navigate("#workspaces");
      return;
    }
    const returnHash = workspace.archived ? "#archived-workspaces" : "#workspaces";

    await withDeleteLock(
      `Delete workspace “${workspace.name}”?`,
      "Delete workspace",
      () => activeRoute.type === "ws" && activeRoute.workspaceId === workspaceId,
      () => {
        const res = deleteWorkspace(workspaceId);
        if (!res.ok) {
          toast(res.error);
          return;
        }
        toast("Workspace deleted");
        navigate(returnHash);
      },
    );
  });
}

/** Bind habit chains list navigation, add action, card reordering, tracker card navigation, and rename/delete actions. */
function bindHabitEvents() {
  const listEl = $("habitsList");
  const habitDragManager = initHabitDragManager(listEl, () =>
    renderHabitList(listEl),
  );
  cancelHabitDrag = habitDragManager.cancelActiveDrag;

  $("habitsBackBtn").addEventListener("click", () => navigate(""));

  $("habitsAddBtn").addEventListener("click", () => {
    openAddHabitSheet();
  });

  listEl.addEventListener("click", (e) => {
    const openBtn = e.target.closest(".workspace-card-open");
    const card = openBtn?.closest(".habit-card");
    const habitId = card?.dataset.habitId;
    if (habitId) {
      navigate(`#habit=${encodeURIComponent(habitId)}`);
    }
  });

  bindCardListKeyboardReorder(
    listEl,
    ".habit-drag-handle",
    habitDragManager,
  );

  $("habitDetailBackBtn").addEventListener("click", () => {
    navigate("#habits");
  });

  bindMenuTrayButton("habitDetailMenuBtn", "habitDetailMenuSheet", {
    guard: () => activeRoute.type === "habit" && Boolean(activeRoute.habitId),
  });

  bindTrayClose("habitDetailMenuSheet", "closeHabitDetailMenuSheet");

  $("habitRenameBtn").addEventListener("click", () => {
    if (activeRoute.type !== "habit" || !activeRoute.habitId) return;
    const habitId = activeRoute.habitId;
    closeTray("habitDetailMenuSheet");
    openRenameHabitSheet(habitId);
  });

  $("habitDeleteBtn").addEventListener("click", async () => {
    if (activeRoute.type !== "habit" || !activeRoute.habitId) return;
    const habitId = activeRoute.habitId;
    const habit = getHabitById(habitId);
    closeTray("habitDetailMenuSheet");
    if (!habit) {
      navigate("#habits");
      return;
    }

    await withDeleteLock(
      `Delete habit chain “${habit.name}”?`,
      "Delete habit chain",
      () => activeRoute.type === "habit" && activeRoute.habitId === habitId,
      () => {
        const res = deleteHabit(habitId);
        if (!res.ok) {
          toast(res.error);
          return;
        }
        toast("Habit chain deleted");
        navigate("#habits");
      },
    );
  });
}

/** Bind countdowns page navigation, header menu, card tap action sheet, and delete flow. */
function bindCountdownEvents() {
  const listEl = $("countdownsList");
  const countdownDragManager = initCountdownDragManager(
    listEl,
    refreshCountdownsView,
  );
  cancelCountdownDrag = countdownDragManager.cancelActiveDrag;

  $("countdownsBackBtn").addEventListener("click", () => navigate(""));

  bindTrayClose("countdownActionsSheet", "closeCountdownActionsSheet");

  $("countdownsAddBtn").addEventListener("click", () => {
    openAddCountdownSheet();
  });

  const openActionsForCard = (card, menuBtn) => {
    const countdownId = card?.dataset.countdownId;
    const countdown = countdownId ? getCountdownById(countdownId) : null;
    if (!countdown) return;
    selectedCountdownId = countdownId;
    const titleEl = $("countdownActionsTitle");
    if (titleEl) titleEl.textContent = countdown.title;
    menuBtn?.setAttribute("aria-expanded", "true");
    openTray("countdownActionsSheet", {
      returnFocusEl: menuBtn || null,
      onClose: () => {
        selectedCountdownId = null;
        menuBtn?.setAttribute("aria-expanded", "false");
      },
    });
  };

  listEl.addEventListener("click", (e) => {
    const menuBtn = e.target.closest(".countdown-card-menu-btn");
    if (!menuBtn) return;
    const card = menuBtn.closest(".countdown-card");
    if (card) openActionsForCard(card, menuBtn);
  });

  bindCardListKeyboardReorder(
    listEl,
    ".countdown-drag-handle",
    countdownDragManager,
  );

  $("countdownEditBtn").addEventListener("click", () => {
    const countdownId = selectedCountdownId;
    closeTray("countdownActionsSheet");
    if (countdownId) openEditCountdownSheet(countdownId);
  });

  $("countdownDeleteBtn").addEventListener("click", async () => {
    if (!selectedCountdownId) return;
    const countdownId = selectedCountdownId;
    const countdown = getCountdownById(countdownId);
    closeTray("countdownActionsSheet");
    if (!countdown) {
      renderApp();
      return;
    }

    await withDeleteLock(
      `Delete countdown “${countdown.title}”?`,
      "Delete countdown",
      () => activeRoute.type === "countdowns",
      () => {
        const res = deleteCountdown(countdownId);
        if (!res.ok) {
          toast(res.error);
          renderApp();
          return;
        }
        selectedCountdownId = null;
        toast("Countdown deleted");
        renderApp();
      },
    );
  });
}

/** Bind shared click, keyboard, collapse, and checkbox events on a task container. */
function bindTaskContainerEvents(
  containerEl,
  { onRender, dragManager = null, allowCheckWhenReorder = false },
) {
  if (!containerEl) return;

  containerEl.addEventListener("click", (e) => {
    // Category collapse/expand toggle.
    const sectionToggle = e.target.closest(".section-toggle");
    if (sectionToggle) {
      const section = sectionToggle.closest(".section");
      const categoryRef =
        section?.dataset.categoryId || section?.dataset.category;
      if (categoryRef) {
        const res = toggleCategoryCollapsed(categoryRef);
        if (!res.ok) toast(res.error);
        onRender();
      }
      return;
    }

    const article = e.target.closest(".task");
    if (!article) return;
    const task = getTaskById(article.dataset.id);
    if (!task) return;

    // Ignore clicks on checkboxes and drag handles.
    if (e.target.closest(".check, .drag-handle")) return;

    // "+ Add subtask" button opens the Add Subtask tray (only when reorder layout is on).
    if (e.target.closest(".add-sub")) {
      if (!isReorderMode()) {
        toast("Turn on reorder layout to add subtasks");
        return;
      }
      openAddSubtaskSheet(task.id);
      return;
    }

    // Tapping a subtask row navigates to its dedicated inner page.
    const subContent = e.target.closest(".sub-content");
    if (subContent) {
      const subRow = subContent.closest(".subtask");
      if (subRow) {
        navigate(getSubDetailHash(task.id, subRow.dataset.sub));
      }
      return;
    }

    // Tapping a task row navigates to its dedicated inner page.
    if (e.target.closest(".task-content")) {
      navigate(getTaskDetailHash(task.id));
    }
  });

  // Keyboard activation for task/subtask rows & arrow-key reordering on handles.
  containerEl.addEventListener("keydown", (e) => {
    if (dragManager) {
      const dragHandle = e.target.closest(".drag-handle");
      if (dragHandle && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        dragManager.handleKeyboardReorder(
          dragHandle,
          e.key === "ArrowUp" ? -1 : 1,
        );
        return;
      }
    }

    if (e.key !== "Enter" && e.key !== " ") return;
    if (e.target.closest(".drag-handle, .section-toggle")) return;
    const target = e.target.closest(".task-content, .sub-content");
    if (!target) return;
    e.preventDefault();
    target.click();
  });

  // Checkbox toggle strikes through tasks & subtasks in place.
  containerEl.addEventListener("change", (e) => {
    if (!allowCheckWhenReorder && isReorderMode()) return;
    const article = e.target.closest(".task");
    if (!article) return;
    const taskId = article.dataset.id;

    if (e.target.classList.contains("task-check")) {
      const res = toggleTaskDone(taskId, e.target.checked);
      if (!res.ok) toast(res.error);
      onRender();
      return;
    }

    if (e.target.classList.contains("sub-check")) {
      const subRow = e.target.closest(".subtask");
      if (!subRow) return;
      const res = toggleSubtaskDone(
        taskId,
        subRow.dataset.sub,
        e.target.checked,
      );
      if (!res.ok) toast(res.error);
      onRender();
    }
  });
}

/** Bind delegated click, keyboard, collapse, and checkbox events on the task list. */
function bindTaskListEvents() {
  const listEl = $("list");
  const dragManager = initDragManager(listEl, () => renderTaskList(listEl));
  cancelTaskDrag = dragManager.cancelActiveDrag;

  bindTaskContainerEvents(listEl, {
    onRender: () => renderTaskList(listEl),
    dragManager,
  });
}

/** Bind Archived Categories header, unarchive/delete category controls, and interactive tasks. */
function bindArchivedCategoryEvents() {
  const listEl = $("archivedCategoriesList");

  $("archivedCategoriesBackBtn")?.addEventListener("click", () => navigate(""));

  $("archivedCategoriesManageBtn")?.addEventListener("click", () => {
    openCategoryManager({
      onChanged: () => renderApp(),
    });
  });

  listEl?.addEventListener("click", async (e) => {
    const unarchiveBtn = e.target.closest("[data-cat-unarchive]");
    if (unarchiveBtn) {
      const catId = unarchiveBtn.dataset.catUnarchive;
      const res = setCategoryArchived(catId, false);
      if (!res.ok) {
        toast(res.error);
        return;
      }
      toast("Category unarchived");
      renderApp();
      return;
    }

    const deleteBtn = e.target.closest("[data-cat-del]");
    if (deleteBtn) {
      const catId = deleteBtn.dataset.catDel;
      const cat = getCategoryById(catId);
      if (!cat) {
        renderApp();
        return;
      }
      const usedCount = getTasks().filter(
        (t) => (t.categoryId || t.category) === catId,
      ).length;
      const msg =
        usedCount > 0
          ? `Delete “${cat.name}”? ${usedCount} ${usedCount === 1 ? "task" : "tasks"} will move to “Uncategorized”.`
          : `Delete category “${cat.name}”?`;

      await withDeleteLock(
        msg,
        "Delete",
        () => activeRoute.type === "archived-categories",
        () => {
          const res = deleteCategory(catId);
          if (!res.ok) {
            toast(res.error);
            return;
          }
          toast("Category deleted");
          renderApp();
        },
      );
    }
  });

  bindTaskContainerEvents(listEl, {
    onRender: () => {
      renderArchivedCategoriesList(listEl);
      renderTaskList($("list"));
    },
    allowCheckWhenReorder: true,
  });
}

/** Bind comment submission, popout drafting, reply targeting, heart likes, and deletion on the detail view. */
function bindDetailComments() {
  $("cancelReplyBtn").addEventListener("click", cancelReply);

  $("composerTriggerBtn").addEventListener("click", () => {
    const isReply = Boolean(replyToCommentId);
    const replyTargetName = $("replyContextName")?.textContent || DEFAULT_AUTHOR;
    openTextPopoutSheet({
      title: isReply ? "Reply" : "Comment",
      label: isReply ? `Reply to ${replyTargetName}` : "Comment",
      value: "",
      placeholder: isReply ? "Write a reply…" : "Add a comment…",
      max: COMMENT_MAX,
      multiline: true,
      required: false,
      onApply: (val) => {
        const text = val.trim();
        if (!text) {
          syncComposerUI();
          return;
        }

        const target = getActiveDetailTarget();
        if (!target) return;

        const res = addComment({
          ...target,
          body: text,
          parentCommentId: replyToCommentId,
        });
        if (!res.ok) {
          toast(res.error);
          return;
        }

        animateCommentId = res.comment.id;
        cancelReply();
        renderDetailComments(getActiveDetailItem());
        toast(isReply ? "Reply posted" : "Comment posted");
      },
    });
  });

  $("detailCommentsList").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;

    const { action, commentId, parentId } = btn.dataset;
    const target = getActiveDetailTarget();
    if (!target || !commentId) return;

    if (action === "like") {
      const res = toggleCommentLike({
        ...target,
        commentId,
        parentCommentId: parentId || null,
      });
      if (!res.ok) {
        toast(res.error);
        return;
      }
      if (res.liked) animateLikeId = commentId;
      renderDetailComments(getActiveDetailItem());
      return;
    }

    if (action === "reply") {
      startReply(commentId);
      return;
    }

    if (action === "delete") {
      if (deletingItem) return;
      const item = getActiveDetailItem();
      if (!item) return;

      // Tailor the confirmation prompt based on whether this is a reply or a comment with replies.
      let confirmMessage = "Delete this comment?";
      let okLabel = "Delete comment";
      if (parentId) {
        const parent = item.comments?.find((c) => c.id === parentId);
        const reply = parent?.replies?.find((r) => r.id === commentId);
        if (!reply) return;
        confirmMessage = "Delete this reply?";
        okLabel = "Delete reply";
      } else {
        const comment = item.comments?.find((c) => c.id === commentId);
        if (!comment) return;
        if (comment.replies?.length > 0) {
          confirmMessage = "Delete this comment and its replies?";
        }
      }

      const targetWorkspaceId = activeRoute.workspaceId;
      await withDeleteLock(
        confirmMessage,
        okLabel,
        () => {
          // Guard against route changes while waiting on the confirmation dialog.
          const currentTarget = getActiveDetailTarget();
          return (
            Boolean(currentTarget) &&
            currentTarget.taskId === target.taskId &&
            currentTarget.subId === target.subId &&
            activeRoute.workspaceId === targetWorkspaceId
          );
        },
        () => {
          const res = deleteItemComment({
            ...target,
            commentId,
            parentCommentId: parentId || null,
          });
          if (!res.ok) {
            toast(res.error);
            return;
          }
          if (!parentId && replyToCommentId === commentId) {
            cancelReply();
          }
          renderDetailComments(getActiveDetailItem());
          toast(parentId ? "Reply deleted" : "Comment deleted");
        },
      );
    }
  });
}

/* ── Application Bootstrap ───────────────────────────────────────────────── */

/** Bootstrap the application once the DOM is ready. */
export function startApp() {
  loadState();
  syncReorderUI();
  renderHomeTileOrder();
  initViewportKeyboardHandler();
  initModalSheets();
  initAiKeySheet();
  initDateTimePicker();
  initCategoryManager();
  initTaskSheets(renderApp);
  initWorkspaceSheet(renderApp);
  initHabitSheet(renderApp);
  initCountdownSheet(renderApp);
  initCardSheet(() => {
    refreshCardsView();
    refreshStatsView();
  });
  initHabitTrackerView();
  initCountdownsView();
  initMementoView({ onBackHome: () => navigate("") });
  initStatsView();
  initReviewView({
    onBackHome: () => navigate(""),
    onEditAndAddIdea: ({ title, description, targetScope, onIdeaAdded }) => {
      const useWorkspace =
        Boolean(targetScope) &&
        targetScope !== "main" &&
        setActiveWorkspace(targetScope);
      if (!useWorkspace) {
        setActiveWorkspace(null);
      }
      openAddTaskSheet({
        title,
        description,
        onCreated: () => {
          onIdeaAdded?.(useWorkspace ? targetScope : "main");
        },
        onClose: () => {
          if (activeRoute.type === "review") {
            setActiveWorkspace(null);
          }
        },
      });
    },
    onDataChanged: renderApp,
    onSettingsChanged: syncAiKeyMenuBadge,
  });
  initCardsView({
    onNavigate: navigate,
    onCardsChanged: () => refreshStatsView(),
  });
  bindMenus();
  bindWorkspaceEvents();
  bindHabitEvents();
  bindCountdownEvents();
  bindTaskListEvents();
  bindArchivedCategoryEvents();
  bindDetailComments();

  // Inner detail page collapsible description toggle & viewport resize sync.
  $("detailDescToggle").addEventListener("click", toggleDetailDescription);
  $("detailDescText").addEventListener("click", () => {
    if (window.getSelection?.().toString()) return;
    toggleDetailDescription();
  });
  window.addEventListener("resize", () => {
    if (isTaskDetailRoute()) {
      syncDetailDescToggle();
    }
  });

  // Escape key cancels active drag, closes the topmost tray, or exits reply mode.
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      cancelActiveDrag();
      if (closeTopTray()) {
        e.preventDefault();
        return;
      }
      if (isTaskDetailRoute() && replyToCommentId) {
        cancelReply();
      }
    }
  });

  window.addEventListener("storage", (e) => {
    if (e.key !== null && !SYNC_STORAGE_KEYS.has(e.key)) return;
    cancelActiveDrag();
    loadState();
    if (activeRoute.workspaceId && !setActiveWorkspace(activeRoute.workspaceId)) {
      if (!isReorderMode()) closeSubtaskSheet();
      navigate("#workspaces");
      return;
    }
    if (!isReorderMode()) closeSubtaskSheet();
    renderApp();
  });

  window.addEventListener("hashchange", syncRoute);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopListCountdownTick();
      return;
    }
    syncRealtimeListRefresh();
  });
  window.addEventListener("focus", syncRealtimeListRefresh);
  window.addEventListener("pageshow", syncRealtimeListRefresh);
  syncRoute();
}
