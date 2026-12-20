/**
 * Main application coordinator: hash routing, list delegation,
 * dedicated detail-page header menu actions, and keyboard shortcuts.
 */

import {
  CATEGORIES_STORAGE_KEY,
  COLLAPSED_CATS_STORAGE_KEY,
  COMMENT_MAX,
  DEFAULT_AUTHOR,
  REORDER_LAYOUT_STORAGE_KEY,
  TASKS_STORAGE_KEY,
} from "./constants.js";
import { initDragManager } from "./dragManager.js";
import { renderTaskList } from "./renderer.js";
import { initCategoryManager } from "./sheets/categorySheet.js";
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
  addComment,
  deleteItemComment,
  deleteSubtask,
  deleteTask,
  getSubtaskById,
  getTaskById,
  isReorderMode,
  exportState,
  importState,
  loadState,
  setReorderMode,
  toggleCategoryCollapsed,
  toggleCommentLike,
  toggleSubtaskDone,
  toggleTaskDone,
} from "./store.js";
import {
  $,
  dateLabel,
  esc,
  formatDurationLabel,
  parseLocalInput,
} from "./utils.js";

const SYNC_STORAGE_KEYS = new Set([
  TASKS_STORAGE_KEY,
  CATEGORIES_STORAGE_KEY,
  REORDER_LAYOUT_STORAGE_KEY,
  COLLAPSED_CATS_STORAGE_KEY,
]);

/** Safely decode a URL hash segment, returning null on malformed percent-encoding. */
function safeDecodeURIComponent(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** Current active route descriptor (`list` | `task` | `sub`). */
let activeRoute = { type: "list", taskId: null, subId: null };
let deletingItem = false;
let cancelActiveDrag = () => {};
let replyToCommentId = null;
let animateCommentId = null;
let animateLikeId = null;

/** Sync the home menu's "Reorder layout" switch state with the store. */
function syncReorderMenuUI() {
  const btn = $("menuReorderBtn");
  if (btn) btn.setAttribute("aria-checked", String(isReorderMode()));
}

/** Show the approximate UTF-16 storage footprint of the app's localStorage data. */
function syncDataUsageUI() {
  const el = $("dataUsage");
  if (!el) return;
  const keys = [TASKS_STORAGE_KEY, CATEGORIES_STORAGE_KEY, REORDER_LAYOUT_STORAGE_KEY, COLLAPSED_CATS_STORAGE_KEY];
  let bytes = 0;
  for (const key of keys) {
    try {
      const value = localStorage.getItem(key) || "";
      bytes += value.length * 2;
    } catch {
      el.textContent = "Local storage usage unavailable";
      return;
    }
  }
  const used = bytes < 1024 * 1024
    ? `${(bytes / 1024).toFixed(1)} KB`
    : `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  const valueEl = $("dataUsageValue");
  const fillEl = $("dataUsageFill");
  if (valueEl) valueEl.textContent = `${used} / ~5 MB`;
  if (fillEl) fillEl.style.width = `${Math.min(100, (bytes / (5 * 1024 * 1024)) * 100)}%`;
}

function downloadBackup() {
  const blob = new Blob([JSON.stringify(exportState(), null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `delta-v-backup-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Bind the custom, keyboard-accessible workspace picker in the home menu. */
function bindWorkspacePicker() {
  const root = $("workspaceSelectTrigger")?.parentElement;
  const trigger = $("workspaceSelectTrigger");
  const listbox = $("workspaceSelectListbox");
  const value = $("workspaceSelectValue");
  if (!root || !trigger || !listbox || !value) return;

  const options = [...listbox.querySelectorAll('[role="option"]')];
  let selectedIndex = Math.max(0, options.findIndex((option) => option.getAttribute("aria-selected") === "true"));

  function closePicker(restoreFocus = false) {
    listbox.classList.add("hidden");
    trigger.setAttribute("aria-expanded", "false");
    if (restoreFocus) trigger.focus();
  }

  function openPicker(index = selectedIndex) {
    listbox.classList.remove("hidden");
    trigger.setAttribute("aria-expanded", "true");
    options[index]?.focus();
  }

  function selectOption(index) {
    selectedIndex = index;
    options.forEach((option, optionIndex) => {
      option.setAttribute("aria-selected", String(optionIndex === index));
    });
    value.textContent = options[index].textContent.trim();
    closePicker(true);
  }

  trigger.addEventListener("click", () => {
    if (trigger.getAttribute("aria-expanded") === "true") closePicker();
    else openPicker();
  });

  trigger.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const index = event.key === "ArrowDown"
        ? selectedIndex
        : (selectedIndex + options.length - 1) % options.length;
      openPicker(index);
    }
  });

  options.forEach((option, index) => {
    option.addEventListener("click", () => selectOption(index));
    option.addEventListener("keydown", (event) => {
      let nextIndex = index;
      if (event.key === "ArrowDown") nextIndex = (index + 1) % options.length;
      else if (event.key === "ArrowUp") nextIndex = (index + options.length - 1) % options.length;
      else if (event.key === "Home") nextIndex = 0;
      else if (event.key === "End") nextIndex = options.length - 1;
      else if (event.key === "Escape") {
        event.preventDefault();
        closePicker(true);
        return;
      } else if (event.key === "Tab") {
        closePicker();
        return;
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectOption(index);
        return;
      } else return;

      event.preventDefault();
      options[nextIndex].focus();
    });
  });

  document.addEventListener("pointerdown", (event) => {
    if (!root.contains(event.target)) closePicker();
  });
}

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

/** Resolve active task/subtask coordinates for detail-page mutations. */
function getActiveDetailTarget() {
  if (activeRoute.type === "task" && activeRoute.taskId) {
    return { taskId: activeRoute.taskId, subId: null };
  }
  if (activeRoute.type === "sub" && activeRoute.taskId && activeRoute.subId) {
    return { taskId: activeRoute.taskId, subId: activeRoute.subId };
  }
  return null;
}

/** Resolve the currently viewed task or subtask object from the store. */
function getActiveDetailItem() {
  if (activeRoute.type === "task") {
    return getTaskById(activeRoute.taskId);
  }
  if (activeRoute.type === "sub") {
    return getSubtaskById(activeRoute.taskId, activeRoute.subId).sub;
  }
  return null;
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
function likeButtonHTML({ id, parentId = null, liked, labelKind }) {
  const parentAttr = parentId ? `data-parent-id="${esc(parentId)}"` : "";
  const popClass = id === animateLikeId ? "just-liked" : "";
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

/** Render the hairline comment stream and reply threads on the inner detail view. */
function renderDetailComments(item) {
  const header = $("detailCommentsHeader");
  const list = $("detailCommentsList");
  if (!header || !list) return;

  const comments = item?.comments || [];
  const total = getCommentCount(item);
  header.textContent = `COMMENTS · ${total}`;

  if (comments.length === 0) {
    list.innerHTML = "";
    animateCommentId = null;
    animateLikeId = null;
    return;
  }

  list.innerHTML = comments
    .map((c) => {
      const repliesHtml = (c.replies || [])
        .map(
          (r) => `<div class="comment-reply ${r.id === animateCommentId ? "comment-animate-in" : ""}" data-reply-id="${esc(r.id)}">
            <div class="comment-reply-author">${esc(r.author || DEFAULT_AUTHOR)}</div>
            <p class="comment-reply-body">${esc(r.body)}</p>
            <div class="comment-reply-actions">
              ${likeButtonHTML({ id: r.id, parentId: c.id, liked: Boolean(r.liked), labelKind: "reply" })}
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

      return `<article class="comment-item ${c.id === animateCommentId ? "comment-animate-in" : ""}" data-comment-id="${esc(c.id)}">
        <div class="comment-author">${esc(c.author || DEFAULT_AUTHOR)}</div>
        <p class="comment-body">${esc(c.body)}</p>
        <div class="comment-actions">
          ${likeButtonHTML({ id: c.id, liked: Boolean(c.liked), labelKind: "comment" })}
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
function renderDetailTime(timeEl, item) {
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

/** Render the main list view and validate/refresh the active detail route if open. */
function renderApp() {
  syncReorderMenuUI();
  renderTaskList($("list"));

  // If the currently viewed task/subtask was deleted, return cleanly to list;
  // otherwise refresh its detail view in place (e.g. after editing).
  if (activeRoute.type === "task") {
    const task = getTaskById(activeRoute.taskId);
    if (!task) navigate("");
    else renderDetailContent(task);
  } else if (activeRoute.type === "sub") {
    const { task, sub } = getSubtaskById(activeRoute.taskId, activeRoute.subId);
    if (!task || !sub) navigate("");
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

/** Synchronize DOM views (`#listView` vs `#detailView`) with `location.hash`. */
function syncRoute() {
  cancelActiveDrag();
  closeAllTrays();
  $("menuBtn").setAttribute("aria-expanded", "false");
  $("detailMenuBtn").setAttribute("aria-expanded", "false");

  const hash = location.hash;

  if (hash.startsWith("#sub=")) {
    const parts = hash.slice(5).split("/");
    if (parts.length === 2) {
      const taskId = safeDecodeURIComponent(parts[0]);
      const subId = safeDecodeURIComponent(parts[1]);
      if (taskId != null && subId != null) {
        const { task, sub } = getSubtaskById(taskId, subId);
        if (task && sub) {
          activeRoute = { type: "sub", taskId, subId };
          $("listView").classList.add("hidden");
          $("detailView").classList.remove("hidden");
          $("detailEditBtn").textContent = "Edit subtask";
          $("detailDeleteBtn").textContent = "Delete subtask";
          renderDetailContent(sub, { resetCollapse: true, resetComposer: true });
          window.scrollTo(0, 0);
          return;
        }
      }
    }
  } else if (hash.startsWith("#task=")) {
    const taskId = safeDecodeURIComponent(hash.slice(6));
    const task = taskId != null ? getTaskById(taskId) : null;
    if (task) {
      activeRoute = { type: "task", taskId, subId: null };
      $("listView").classList.add("hidden");
      $("detailView").classList.remove("hidden");
      $("detailEditBtn").textContent = "Edit task";
      $("detailDeleteBtn").textContent = "Delete task";
      renderDetailContent(task, { resetCollapse: true, resetComposer: true });
      window.scrollTo(0, 0);
      return;
    }
  }

  // Fallback for root hash or stale/missing task/subtask references.
  if (hash && hash !== "#") {
    history.replaceState(null, "", "#");
  }
  activeRoute = { type: "list", taskId: null, subId: null };
  renderDetailContent(null, { resetCollapse: true, resetComposer: true });
  $("detailView").classList.add("hidden");
  $("listView").classList.remove("hidden");
  syncReorderMenuUI();
  renderTaskList($("list"));
}

/** Bind main-list ellipsis menu and inner-page header menu handlers. */
function bindMenus() {
  bindWorkspacePicker();

  // Main list ellipsis menu (Add task & Reorder layout toggle).
  $("menuBtn").addEventListener("click", () => {
    syncReorderMenuUI();
    syncDataUsageUI();
    $("menuBtn").setAttribute("aria-expanded", "true");
    openTray("appMenuSheet", {
      onClose: () => $("menuBtn").setAttribute("aria-expanded", "false"),
    });
  });

  bindTrayClose("appMenuSheet", "closeAppMenuSheet");

  $("menuAddBtn").addEventListener("click", () => {
    closeTray("appMenuSheet");
    openAddTaskSheet();
  });

  $("menuReorderBtn").addEventListener("click", () => {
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
    syncReorderMenuUI();
    renderTaskList($("list"));
  });

  $("menuExportBtn").addEventListener("click", () => {
    downloadBackup();
    toast("Backup exported");
  });

  const backupInput = $("backupFileInput");
  $("menuImportBtn").addEventListener("click", () => backupInput.click());
  backupInput.addEventListener("change", async () => {
    const file = backupInput.files?.[0];
    backupInput.value = "";
    if (!file) return;
    closeTray("appMenuSheet");
    let backup;
    try {
      backup = JSON.parse(await file.text());
    } catch {
      toast("Could not read backup JSON");
      return;
    }
    const confirmed = await askConfirm("Importing this backup will replace the current app data. Continue?", "Import");
    if (!confirmed) return;
    const result = importState(backup);
    if (!result.ok) {
      toast(result.error);
      return;
    }
    cancelActiveDrag();
    if (!isReorderMode()) closeSubtaskSheet();
    renderApp();
    toast("Backup imported");
  });

  // Inner detail page Back button and ellipsis menu.
  $("backBtn").addEventListener("click", () => navigate(""));

  $("detailMenuBtn").addEventListener("click", () => {
    if (activeRoute.type === "list") return;
    $("detailMenuBtn").setAttribute("aria-expanded", "true");
    openTray("detailMenuSheet", {
      onClose: () => $("detailMenuBtn").setAttribute("aria-expanded", "false"),
    });
  });

  bindTrayClose("detailMenuSheet", "closeDetailMenuSheet");

  // Detail menu: plain-text Edit action.
  $("detailEditBtn").addEventListener("click", () => {
    const targetRoute = { ...activeRoute };
    closeTray("detailMenuSheet");

    if (targetRoute.type === "sub") {
      openEditSheet({
        kind: "sub",
        taskId: targetRoute.taskId,
        subId: targetRoute.subId,
      });
    } else if (targetRoute.type === "task") {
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
    closeTray("detailMenuSheet");

    let spec = null;
    if (targetRoute.type === "sub") {
      const { task, sub } = getSubtaskById(
        targetRoute.taskId,
        targetRoute.subId,
      );
      if (!task || !sub) {
        navigate("");
        return;
      }
      spec = {
        prompt: `Delete “${sub.title}”?`,
        okLabel: "Delete subtask",
        successMsg: "Subtask deleted",
        run: () => deleteSubtask(targetRoute.taskId, targetRoute.subId),
      };
    } else if (targetRoute.type === "task") {
      const task = getTaskById(targetRoute.taskId);
      if (!task) {
        navigate("");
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

    let confirmed = false;
    deletingItem = true;
    try {
      confirmed = await askConfirm(spec.prompt, spec.okLabel);
    } finally {
      deletingItem = false;
    }
    if (!confirmed) return;

    const res = spec.run();
    if (!res.ok) {
      toast(res.error);
      return;
    }
    toast(spec.successMsg);
    navigate("");
  });
}

/** Bind delegated click, keyboard, collapse, and checkbox events on the task list. */
function bindTaskListEvents() {
  const listEl = $("list");
  const dragManager = initDragManager(listEl, () => renderTaskList(listEl));
  cancelActiveDrag = dragManager.cancelActiveDrag;

  listEl.addEventListener("click", (e) => {
    // Category collapse/expand toggle.
    const sectionToggle = e.target.closest(".section-toggle");
    if (sectionToggle) {
      const section = sectionToggle.closest(".section");
      const categoryName = section?.dataset.category;
      if (categoryName) {
        const res = toggleCategoryCollapsed(categoryName);
        if (!res.ok) toast(res.error);
        renderTaskList(listEl);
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
        navigate(
          `#sub=${encodeURIComponent(task.id)}/${encodeURIComponent(subRow.dataset.sub)}`,
        );
      }
      return;
    }

    // Tapping a task row navigates to its dedicated inner page.
    if (e.target.closest(".task-content")) {
      navigate(`#task=${encodeURIComponent(task.id)}`);
    }
  });

  // Keyboard activation for task/subtask rows & arrow-key reordering on handles.
  listEl.addEventListener("keydown", (e) => {
    const dragHandle = e.target.closest(".drag-handle");
    if (dragHandle && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      dragManager.handleKeyboardReorder(
        dragHandle,
        e.key === "ArrowUp" ? -1 : 1,
      );
      return;
    }

    if (e.key !== "Enter" && e.key !== " ") return;
    if (e.target.closest(".drag-handle, .section-toggle")) return;
    const target = e.target.closest(".task-content, .sub-content");
    if (!target) return;
    e.preventDefault();
    target.click();
  });

  // Checkbox toggle strikes through tasks & subtasks in place (when reorder layout is off).
  listEl.addEventListener("change", (e) => {
    if (isReorderMode()) return;
    const article = e.target.closest(".task");
    if (!article) return;
    const taskId = article.dataset.id;

    if (e.target.classList.contains("task-check")) {
      const res = toggleTaskDone(taskId, e.target.checked);
      if (!res.ok) toast(res.error);
      renderTaskList(listEl);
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
      renderTaskList(listEl);
    }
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

      let confirmed = false;
      deletingItem = true;
      try {
        confirmed = await askConfirm(confirmMessage, okLabel);
      } finally {
        deletingItem = false;
      }
      if (!confirmed) return;

      // Guard against route changes while waiting on the confirmation dialog.
      const currentTarget = getActiveDetailTarget();
      if (
        !currentTarget ||
        currentTarget.taskId !== target.taskId ||
        currentTarget.subId !== target.subId
      ) {
        return;
      }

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
    }
  });
}

/** Bootstrap the application once the DOM is ready. */
export function startApp() {
  loadState();
  syncReorderMenuUI();
  initViewportKeyboardHandler();
  initModalSheets();
  initDateTimePicker();
  initCategoryManager();
  initTaskSheets(renderApp);
  bindMenus();
  bindTaskListEvents();
  bindDetailComments();

  // Inner detail page collapsible description toggle & viewport resize sync.
  $("detailDescToggle").addEventListener("click", toggleDetailDescription);
  $("detailDescText").addEventListener("click", () => {
    if (window.getSelection?.().toString()) return;
    toggleDetailDescription();
  });
  window.addEventListener("resize", () => {
    if (activeRoute.type !== "list") syncDetailDescToggle();
  });

  // Escape key cancels active drag, closes the topmost tray, or exits reply mode.
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      cancelActiveDrag();
      if (!closeTopTray() && activeRoute.type !== "list" && replyToCommentId) {
        cancelReply();
      }
    }
  });

  window.addEventListener("storage", (e) => {
    if (e.key !== null && !SYNC_STORAGE_KEYS.has(e.key)) return;
    cancelActiveDrag();
    loadState();
    if (!isReorderMode()) closeSubtaskSheet();
    renderApp();
  });

  window.addEventListener("hashchange", syncRoute);
  syncRoute();
}
