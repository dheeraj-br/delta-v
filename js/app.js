/**
 * Main application coordinator: hash routing, list delegation,
 * dedicated detail-page header menu actions, and keyboard shortcuts.
 */

import { COMMENT_MAX } from "./constants.js";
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
  isLayoutLocked,
  loadState,
  reorderSubtasks,
  reorderTasksInCategory,
  setLayoutLocked,
  toggleCategoryCollapsed,
  toggleCommentLike,
  toggleSubtaskDone,
  toggleTaskDone,
} from "./store.js";
import { $, dateLabel, esc, parseLocalInput } from "./utils.js";

/** Current active route descriptor (`list` | `task` | `sub`). */
let activeRoute = { type: "list", taskId: null, subId: null };
let deletingItem = false;
let cancelActiveDrag = () => {};
let replyToCommentId = null;
let commentDraft = "";
let animateCommentId = null;
let animateLikeId = null;

/** Sync the home menu's "Lock layout" switch state with the store. */
function syncLockMenuUI() {
  const btn = $("menuLockBtn");
  if (btn) btn.setAttribute("aria-checked", String(isLayoutLocked()));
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
            <div class="comment-reply-author">${esc(r.author || "You")}</div>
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
        <div class="comment-author">${esc(c.author || "You")}</div>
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

/** Sync the comment composer preview box and placeholder. */
function syncComposerUI() {
  const previewEl = $("composerPreview");
  const triggerBtn = $("composerTriggerBtn");
  if (!previewEl || !triggerBtn) return;

  const isReply = Boolean(replyToCommentId);
  const placeholder = isReply
    ? "Tap to write a reply…"
    : "Tap to add a comment…";
  triggerBtn.setAttribute(
    "aria-label",
    isReply ? "Write a reply" : "Add a comment",
  );

  if (commentDraft.trim()) {
    previewEl.textContent = commentDraft;
    previewEl.classList.remove("empty-val");
  } else {
    previewEl.textContent = placeholder;
    previewEl.classList.add("empty-val");
  }
}

/** Enter inline reply mode targeting a specific top-level comment. */
function startReply(commentId) {
  const item = getActiveDetailItem();
  const target = item?.comments?.find((c) => c.id === commentId);
  if (!target) return;

  replyToCommentId = commentId;
  $("replyContextName").textContent = target.author || "You";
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

/** Clear reply mode and draft text when switching detail items or exiting to list. */
function resetDetailComposer() {
  commentDraft = "";
  cancelReply();
}

/** Format a duration pill label between two epoch millisecond timestamps. */
function formatDurationLabel(startMs, endMs) {
  const diffMs = Math.max(0, endMs - startMs);
  const totalDays = Math.round(diffMs / 86400000);
  if (totalDays >= 1) return `${totalDays} ${totalDays === 1 ? "day" : "days"}`;
  const totalHours = Math.round(diffMs / 3600000);
  if (totalHours >= 1) return `${totalHours} ${totalHours === 1 ? "hr" : "hrs"}`;
  const totalMins = Math.round(diffMs / 60000);
  return `${totalMins} ${totalMins === 1 ? "min" : "mins"}`;
}

/** Render the detail page timestamp block (start+end timeline, start-only, or hidden). */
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
  syncLockMenuUI();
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
      const taskId = decodeURIComponent(parts[0]);
      const subId = decodeURIComponent(parts[1]);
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
  } else if (hash.startsWith("#task=")) {
    const taskId = decodeURIComponent(hash.slice(6));
    const task = getTaskById(taskId);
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
  syncLockMenuUI();
  renderTaskList($("list"));
}

/** Bind main-list ellipsis menu and inner-page header menu handlers. */
function bindMenus() {
  // Main list ellipsis menu (Add task & Lock layout toggle).
  $("menuBtn").addEventListener("click", () => {
    syncLockMenuUI();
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

  $("menuLockBtn").addEventListener("click", () => {
    const nextLocked = !isLayoutLocked();
    const res = setLayoutLocked(nextLocked);
    if (!res.ok) {
      toast(res.error);
      return;
    }
    if (nextLocked) {
      cancelActiveDrag();
      closeSubtaskSheet();
    }
    syncLockMenuUI();
    renderTaskList($("list"));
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

    deletingItem = true;
    const confirmed = await askConfirm(spec.prompt, spec.okLabel);
    deletingItem = false;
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

/** Resolve reorder coordinates and sibling list from a task or subtask drag handle. */
function resolveReorderTarget(handle) {
  const isSub = handle.classList.contains("sub-drag-handle");
  const itemEl = handle.closest(isSub ? ".subtask" : ".task");
  if (!itemEl || itemEl.dataset.movable !== "true") return null;

  const container = itemEl.closest(isSub ? ".subtasks" : ".timeline");
  if (!container) return null;

  const itemSelector = isSub ? ":scope > .subtask" : ":scope > .task";
  const siblings = [...container.querySelectorAll(itemSelector)];
  if (siblings.length < 2) return null;

  const idAttr = isSub ? "sub" : "id";
  const taskId = isSub ? itemEl.closest(".task")?.dataset.id : null;
  const category = !isSub
    ? itemEl.closest(".section")?.dataset.category
    : null;
  if (isSub && !taskId) return null;
  if (!isSub && !category) return null;

  return {
    isSub,
    itemEl,
    container,
    itemSelector,
    idAttr,
    siblings,
    taskId,
    category,
  };
}

/** Bind pointer-based drag-and-drop reordering for unscheduled tasks and subtasks. */
function bindDragReorder(listEl) {
  let activeDrag = null;

  function stopAutoScroll() {
    if (activeDrag?.rafId) {
      cancelAnimationFrame(activeDrag.rafId);
      activeDrag.rafId = null;
    }
  }

  // Reposition the dragged element in the DOM as the pointer crosses sibling midpoints.
  function updateDragPosition(clientY) {
    if (!activeDrag) return;
    const { itemEl, container, itemSelector } = activeDrag;

    const others = [...container.querySelectorAll(itemSelector)].filter(
      (el) => el !== itemEl,
    );

    let targetBefore = null;
    for (const sib of others) {
      const rect = sib.getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) {
        targetBefore = sib;
        break;
      }
    }

    const currentNext = itemEl.nextElementSibling;
    const needsMove = targetBefore
      ? currentNext !== targetBefore
      : currentNext !== null;

    if (needsMove) {
      // Measure layout shift caused by insertBefore so the dragged card stays glued to the pointer.
      itemEl.style.transform = "";
      const baseBefore = itemEl.getBoundingClientRect().top;
      container.insertBefore(itemEl, targetBefore);
      const baseAfter = itemEl.getBoundingClientRect().top;
      activeDrag.anchorY += baseAfter - baseBefore;
    }

    itemEl.style.transform = `translateY(${clientY - activeDrag.anchorY}px)`;
  }

  // Smoothly scroll the viewport when dragging near the top or bottom screen edge.
  function stepAutoScroll() {
    if (!activeDrag) return;
    const margin = 64;
    const y = activeDrag.lastClientY;
    let delta = 0;

    if (y < margin) {
      delta = -Math.ceil(((margin - y) / margin) * 10);
    } else if (y > window.innerHeight - margin) {
      delta = Math.ceil(((y - (window.innerHeight - margin)) / margin) * 10);
    }

    if (delta !== 0) {
      const prevScrollY = window.scrollY;
      window.scrollBy(0, delta);
      const scrolled = window.scrollY - prevScrollY;
      if (scrolled !== 0) {
        activeDrag.anchorY -= scrolled;
        updateDragPosition(activeDrag.lastClientY);
      }
    }

    activeDrag.rafId = requestAnimationFrame(stepAutoScroll);
  }

  function onPointerMove(e) {
    if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
    e.preventDefault();
    activeDrag.lastClientY = e.clientY;
    updateDragPosition(e.clientY);
  }

  // Tear down listeners/drag styling and either revert DOM or persist the new order.
  function finishDrag(commit) {
    if (!activeDrag) return;
    const drag = activeDrag;
    stopAutoScroll();
    activeDrag = null;

    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    window.removeEventListener("blur", onWindowBlur);

    drag.itemEl.classList.remove("dragging");
    drag.itemEl.style.transform = "";
    document.body.classList.remove("is-dragging");

    if (!commit || isLayoutLocked()) {
      renderTaskList(listEl);
      return;
    }

    const orderedIds = [
      ...drag.container.querySelectorAll(drag.itemSelector),
    ].map((el) => el.dataset[drag.idAttr]);

    const changed = orderedIds.some((id, idx) => id !== drag.initialOrder[idx]);
    if (!changed) return;

    const res = drag.isSub
      ? reorderSubtasks(drag.taskId, orderedIds)
      : reorderTasksInCategory(drag.category, orderedIds);

    if (!res.ok) toast(res.error);
    renderTaskList(listEl);
  }

  function onPointerUp(e) {
    if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
    finishDrag(true);
  }

  function onPointerCancel(e) {
    if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
    finishDrag(false);
  }

  function onWindowBlur() {
    finishDrag(false);
  }

  cancelActiveDrag = () => finishDrag(false);

  listEl.addEventListener("pointerdown", (e) => {
    if (isLayoutLocked()) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;

    const handle = e.target.closest(".drag-handle");
    if (!handle) return;

    const ctx = resolveReorderTarget(handle);
    if (!ctx) return;

    e.preventDefault();
    e.stopPropagation();

    const initialOrder = ctx.siblings.map((el) => el.dataset[ctx.idAttr]);

    try {
      handle.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic events that lack active pointer capture.
    }

    ctx.itemEl.classList.add("dragging");
    document.body.classList.add("is-dragging");

    activeDrag = {
      pointerId: e.pointerId,
      ...ctx,
      initialOrder,
      anchorY: e.clientY,
      lastClientY: e.clientY,
      rafId: null,
    };

    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("blur", onWindowBlur);
    activeDrag.rafId = requestAnimationFrame(stepAutoScroll);
  });
}

/** Move a movable task or subtask up/down by one slot via keyboard arrow keys. */
function handleKeyboardReorder(listEl, handle, dir) {
  if (isLayoutLocked()) return;
  const ctx = resolveReorderTarget(handle);
  if (!ctx) return;

  const ids = ctx.siblings.map((el) => el.dataset[ctx.idAttr]);
  const itemId = ctx.itemEl.dataset[ctx.idAttr];
  const idx = ids.indexOf(itemId);
  const nextIdx = idx + dir;
  if (idx === -1 || nextIdx < 0 || nextIdx >= ids.length) return;

  [ids[idx], ids[nextIdx]] = [ids[nextIdx], ids[idx]];

  const res = ctx.isSub
    ? reorderSubtasks(ctx.taskId, ids)
    : reorderTasksInCategory(ctx.category, ids);

  if (!res.ok) {
    toast(res.error);
    return;
  }

  // Re-render and restore focus to the moved handle so arrow keys keep working smoothly.
  renderTaskList(listEl);
  const selector = ctx.isSub
    ? `.task[data-id="${CSS.escape(ctx.taskId)}"] .subtask[data-sub="${CSS.escape(itemId)}"] .sub-drag-handle`
    : `.task[data-id="${CSS.escape(itemId)}"] .task-drag-handle`;
  listEl.querySelector(selector)?.focus();
}

/** Bind delegated click, keyboard, collapse, and checkbox events on the task list. */
function bindTaskListEvents() {
  const listEl = $("list");
  bindDragReorder(listEl);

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

    // "+ Add subtask" button opens the Add Subtask tray (only when unlocked).
    if (e.target.closest(".add-sub")) {
      if (isLayoutLocked()) {
        toast("Unlock layout to add subtasks");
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
      handleKeyboardReorder(listEl, dragHandle, e.key === "ArrowUp" ? -1 : 1);
      return;
    }

    if (e.key !== "Enter" && e.key !== " ") return;
    if (e.target.closest(".drag-handle, .section-toggle")) return;
    const target = e.target.closest(".task-content, .sub-content");
    if (!target) return;
    e.preventDefault();
    target.click();
  });

  // Checkbox toggle strikes through tasks & subtasks in place (locked mode only).
  listEl.addEventListener("change", (e) => {
    if (!isLayoutLocked()) return;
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
    const replyTargetName = $("replyContextName")?.textContent || "You";
    openTextPopoutSheet({
      title: isReply ? "Reply" : "Comment",
      label: isReply ? `Reply to ${replyTargetName}` : "Comment",
      value: commentDraft,
      placeholder: isReply ? "Write a reply…" : "Add a comment…",
      max: COMMENT_MAX,
      multiline: true,
      required: false,
      onApply: (val) => {
        const text = val.trim();
        if (!text) {
          commentDraft = "";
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
        commentDraft = "";
        cancelReply();
        renderDetailComments(getActiveDetailItem());
        toast("Comment posted");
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

      deletingItem = true;
      const confirmed = await askConfirm(confirmMessage, okLabel);
      deletingItem = false;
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
  syncLockMenuUI();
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

  window.addEventListener("hashchange", syncRoute);
  syncRoute();
}
