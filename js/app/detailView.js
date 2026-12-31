/**
 * Inner task/subtask detail view: collapsible description, due range readout,
 * header status cycler, category prev/next nav, and nested comments UI.
 */

import {
  COMMENT_MAX,
  DEFAULT_AUTHOR,
  TASK_STATUS_CYCLE,
} from "../constants.js";
import { openTextPopoutSheet, toast } from "../sheets/modalSheets.js";
import { openEditSheet } from "../sheets/taskSheet.js";
import {
  bindTrayClose,
  closeTray,
  isTrayOpen,
  openTray,
} from "../sheets/trayManager.js";
import {
  addComment,
  cycleSubtaskStatus,
  cycleTaskStatus,
  deleteItemComment,
  deleteSubtask,
  deleteTask,
  getCategoryDetailNeighbors,
  getSubtaskById,
  getTaskById,
  toggleCommentLike,
} from "../store.js";
import {
  $,
  dateLabel,
  esc,
  formatDurationLabel,
  getScrollBehavior,
  getTaskStatusMeta,
  normalizeTaskPriority,
  normalizeTaskStatus,
  parseLocalInput,
  toLocalInput,
} from "../utils.js";
import {
  bindMenuTrayButton,
  getActiveDetailItem,
  getActiveDetailTarget,
  getActiveRoute,
  getListRouteHash,
  getSubDetailHash,
  getTaskDetailHash,
  isDeleteLocked,
  isTaskDetailRoute,
  withDeleteLock,
} from "./helpers.js";

let replyToCommentId = null;
let animateCommentId = null;
let animateLikeId = null;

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
  trigger?.scrollIntoView({ block: "nearest", behavior: getScrollBehavior() });
}

/** Exit inline reply mode back to top-level comment composer. */
export function cancelReply() {
  replyToCommentId = null;
  $("replyContext")?.classList.add("hidden");
  syncComposerUI();
}

/** Return true if a reply draft target is currently active. */
export function hasActiveReply() {
  return Boolean(replyToCommentId);
}

/** Clear reply mode when switching detail items or exiting to list. */
export function resetDetailComposer() {
  cancelReply();
}

/** Sync the collapsible description preview toggle based on whether text exceeds 4 lines. */
export function syncDetailDescToggle() {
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

  // Temporarily apply the 4-line clamp to measure overflow without losing expanded state.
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

/** Validate an optional positive epoch millisecond timestamp. */
function validTimestampMs(raw) {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0
    ? Math.trunc(raw)
    : null;
}

/** Resolve actual start and end millisecond timestamps recorded for an item. */
function getItemActualTimestamps(item) {
  const status = normalizeTaskStatus(item?.status, item?.done);
  const startMs =
    validTimestampMs(item?.actualStartAt) ??
    (status === "doing" ? validTimestampMs(item?.doingAt) : null);
  const endMs =
    validTimestampMs(item?.actualEndAt) ??
    (status === "done" ? validTimestampMs(item?.completedAt) : null);
  return { startMs, endMs };
}

/** Build the Planned vs. Actual time comparison markup for `#timeCompareSheet`. */
export function buildTimeCompareHTML(item) {
  const rawStartMs = parseLocalInput(item?.startDue);
  const rawEndMs = parseLocalInput(item?.endDue);
  const hasPlannedStart = rawStartMs != null && !item?.autoPlannedStart;
  const hasPlannedEnd = rawEndMs != null && !item?.autoPlannedEnd;
  const plannedStartLabel = hasPlannedStart
    ? dateLabel(item.startDue)
    : "not planned";
  const plannedEndLabel = hasPlannedEnd
    ? dateLabel(item.endDue)
    : "not planned";
  const plannedDuration =
    hasPlannedStart && hasPlannedEnd
      ? formatDurationLabel(rawStartMs, rawEndMs)
      : "";

  const { startMs: actualStartMs, endMs: actualEndMs } =
    getItemActualTimestamps(item);
  const actualStartLabel =
    actualStartMs != null
      ? dateLabel(toLocalInput(actualStartMs))
      : "Not recorded";
  const actualEndLabel =
    actualEndMs != null
      ? dateLabel(toLocalInput(actualEndMs))
      : "Not recorded";
  const actualDuration =
    actualStartMs != null && actualEndMs != null
      ? formatDurationLabel(actualStartMs, actualEndMs)
      : "";

  return `
    <div class="time-compare-group">
      <div class="time-compare-head">
        <span class="time-compare-heading">Planned</span>
        ${plannedDuration ? `<span class="detail-time-duration">${esc(plannedDuration)}</span>` : ""}
      </div>
      <div class="time-compare-row">
        <span class="time-compare-label">Start</span>
        <span class="time-compare-val ${hasPlannedStart ? "" : "is-empty"}">${esc(plannedStartLabel)}</span>
      </div>
      <div class="time-compare-row">
        <span class="time-compare-label">End</span>
        <span class="time-compare-val ${hasPlannedEnd ? "" : "is-empty"}">${esc(plannedEndLabel)}</span>
      </div>
    </div>
    <div class="time-compare-group">
      <div class="time-compare-head">
        <span class="time-compare-heading">Actual</span>
        ${actualDuration ? `<span class="detail-time-duration">${esc(actualDuration)}</span>` : ""}
      </div>
      <div class="time-compare-row">
        <span class="time-compare-label">Start</span>
        <span class="time-compare-val ${actualStartMs != null ? "" : "is-empty"}">${esc(actualStartLabel)}</span>
      </div>
      <div class="time-compare-row">
        <span class="time-compare-label">End</span>
        <span class="time-compare-val ${actualEndMs != null ? "" : "is-empty"}">${esc(actualEndLabel)}</span>
      </div>
    </div>
  `;
}

/** Render the detail page timestamp block (start+end timeline, single start/end, or hidden). */
export function renderDetailTime(timeEl, item) {
  if (!timeEl) return;
  const s = item?.startDue || "";
  const e = item?.endDue || "";
  const { startMs: actualStartMs, endMs: actualEndMs } =
    getItemActualTimestamps(item);

  if (!s && !e && actualStartMs == null && actualEndMs == null) {
    timeEl.innerHTML = "";
    timeEl.classList.add("hidden");
    return;
  }

  timeEl.classList.remove("hidden");
  let contentHTML = "";

  if (s && e) {
    const startMs = parseLocalInput(s);
    const endMs = parseLocalInput(e);
    const duration =
      startMs != null && endMs != null
        ? `<span class="detail-time-duration">${esc(formatDurationLabel(startMs, endMs))}</span>`
        : "";
    contentHTML = `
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
  } else if (s || e) {
    const label = s ? "FROM" : "TO";
    const value = dateLabel(s || e);
    contentHTML = `
      <div class="detail-time-single">
        <span class="detail-time-label">${label}</span>
        <span class="detail-time-value">${esc(value)}</span>
      </div>
    `;
  } else if (actualStartMs != null && actualEndMs != null) {
    contentHTML = `
      <div class="detail-time-range">
        <div class="detail-time-track" aria-hidden="true">
          <span class="detail-time-dot is-start"></span>
          <span class="detail-time-line"></span>
          <span class="detail-time-dot is-end"></span>
        </div>
        <div class="detail-time-rows">
          <div class="detail-time-row">
            <span class="detail-time-label">FROM</span>
            <span class="detail-time-value">${esc(dateLabel(toLocalInput(actualStartMs)))}</span>
          </div>
          <div class="detail-time-row">
            <span class="detail-time-label">TO</span>
            <span class="detail-time-value">${esc(dateLabel(toLocalInput(actualEndMs)))}</span>
          </div>
        </div>
        <span class="detail-time-duration">${esc(formatDurationLabel(actualStartMs, actualEndMs))}</span>
      </div>
    `;
  } else {
    const label = actualStartMs != null ? "FROM" : "TO";
    const value = dateLabel(
      toLocalInput(actualStartMs != null ? actualStartMs : actualEndMs),
    );
    contentHTML = `
      <div class="detail-time-single">
        <span class="detail-time-label">${label}</span>
        <span class="detail-time-value">${esc(value)}</span>
      </div>
    `;
  }

  timeEl.innerHTML = `<button class="detail-time-trigger" type="button" id="detailTimeTrigger" aria-label="View planned vs actual time">${contentHTML}</button>`;

  if (typeof document !== "undefined" && isTrayOpen("timeCompareSheet")) {
    const bodyEl = $("timeCompareBody");
    if (bodyEl) bodyEl.innerHTML = buildTimeCompareHTML(item);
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
export function renderDetailContent(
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
    delete titleEl.dataset.priority;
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
  titleEl.dataset.priority = normalizeTaskPriority(item.priority);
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

/** Bind header actions, collapsible description, and comment stream interactions on `#detailView`. */
export function bindDetailViewEvents({ navigate, onTasksUpdated }) {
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
    onTasksUpdated();
  });

  bindMenuTrayButton("detailMenuBtn", "detailMenuSheet", {
    guard: isTaskDetailRoute,
  });
  bindTrayClose("detailMenuSheet", "closeDetailMenuSheet");

  $("detailEditBtn").addEventListener("click", () => {
    const targetRoute = { ...getActiveRoute() };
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

  $("detailDeleteBtn").addEventListener("click", async () => {
    if (isDeleteLocked()) return;
    const targetRoute = { ...getActiveRoute() };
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
      () => {
        const cur = getActiveRoute();
        return (
          cur.type === targetRoute.type &&
          cur.taskId === targetRoute.taskId &&
          cur.subId === targetRoute.subId &&
          cur.workspaceId === targetRoute.workspaceId
        );
      },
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

  $("detailDescToggle").addEventListener("click", toggleDetailDescription);
  $("detailDescText").addEventListener("click", () => {
    if (window.getSelection?.().toString()) return;
    toggleDetailDescription();
  });

  bindTrayClose("timeCompareSheet", "closeTimeCompareSheet");
  $("detailTime")?.addEventListener("click", (e) => {
    if (!e.target.closest?.("#detailTimeTrigger")) return;
    const item = getActiveDetailItem();
    if (!item) return;
    const bodyEl = $("timeCompareBody");
    if (bodyEl) bodyEl.innerHTML = buildTimeCompareHTML(item);
    openTray("timeCompareSheet", {
      returnFocusEl: $("detailTimeTrigger"),
    });
  });

  $("cancelReplyBtn").addEventListener("click", cancelReply);

  $("composerTriggerBtn").addEventListener("click", () => {
    const isReply = Boolean(replyToCommentId);
    const replyTargetName = $("replyContextName")?.textContent || DEFAULT_AUTHOR;
    const activeItem = getActiveDetailItem();
    const statusKey = getTaskStatusMeta(
      activeItem?.status,
      activeItem?.done,
    ).key;
    const suggestItems =
      statusKey === "wont-do"
        ? ["not needed", "failed"]
        : statusKey === "done"
          ? ["fully done", "partially done"]
          : [];

    openTextPopoutSheet({
      title: isReply ? "Reply" : "Comment",
      label: isReply ? `Reply to ${replyTargetName}` : "Comment",
      value: "",
      placeholder: isReply ? "Write a reply…" : "Add a comment…",
      max: COMMENT_MAX,
      multiline: true,
      required: false,
      suggestions: {
        enabled: suggestItems.length > 0,
        items: suggestItems,
      },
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
      if (isDeleteLocked()) return;
      const item = getActiveDetailItem();
      if (!item) return;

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

      const targetWorkspaceId = getActiveRoute().workspaceId;
      await withDeleteLock(
        confirmMessage,
        okLabel,
        () => {
          const currentTarget = getActiveDetailTarget();
          return (
            Boolean(currentTarget) &&
            currentTarget.taskId === target.taskId &&
            currentTarget.subId === target.subId &&
            getActiveRoute().workspaceId === targetWorkspaceId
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
