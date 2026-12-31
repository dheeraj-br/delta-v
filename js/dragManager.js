/**
 * Unified pointer-based drag-and-drop and keyboard reordering manager.
 * Supports:
 * - Reordering category sections
 * - Free reordering of tasks and subtasks regardless of timestamps
 * - Moving tasks across categories
 * - Moving subtasks across tasks in any category (including empty-subtask tasks)
 * - Converting a task with zero subtasks into a subtask of another task
 * - Promoting a subtask into a main task in any category
 */

import { toast } from "./sheets/modalSheets.js";
import {
  convertTaskToSubtask,
  isReorderMode,
  moveSubtask,
  moveTask,
  promoteSubtaskToTask,
  reorderCategories,
  reorderCountdowns,
  reorderHabits,
  reorderMenuItems,
  reorderRoutineSteps,
  reorderRoutines,
  reorderSubtasks,
  reorderTasksInCategory,
  reorderWorkspaces,
} from "./store.js";

/** Compute the insertion index for `clientY` inside a list of sibling elements. */
function computeInsertIndex(siblings, clientY) {
  for (let i = 0; i < siblings.length; i++) {
    const rect = siblings[i].getBoundingClientRect();
    if (clientY < rect.top + rect.height / 2) return i;
  }
  return siblings.length;
}

/** Compute the insertion index for `(clientX, clientY)` inside a 2D tile grid (supports wide full-row tiles). */
function computeGridInsertIndex(siblings, clientX, clientY) {
  for (let i = 0; i < siblings.length; i++) {
    const tile = siblings[i];
    const rect = tile.getBoundingClientRect();
    if (clientY < rect.top) return i;
    if (clientY <= rect.bottom) {
      if (tile.classList?.contains("home-tile-wide")) {
        return clientY < rect.top + rect.height / 2 ? i : i + 1;
      }
      if (clientX < rect.left + rect.width / 2) {
        return i;
      }
    }
  }
  return siblings.length;
}

/** Return the shared floating drop-indicator element for the current document. */
function getSharedDropIndicator() {
  const existing = document.querySelector?.(".drop-indicator");
  if (existing) return existing;
  const el = document.createElement("div");
  el.className = "drop-indicator";
  el.setAttribute("aria-hidden", "true");
  document.body?.appendChild(el);
  return el;
}

/** Position a single floating drop indicator line above/beside `refEl` or at the end of `container`. */
function placeIndicator(indicatorEl, container, siblings, index) {
  if (!container) {
    indicatorEl.classList.remove("visible");
    return;
  }

  if (container.id === "homeTilesGrid") {
    if (siblings.length === 0) {
      indicatorEl.classList.remove("visible");
      return;
    }
    const isAfterLast = index >= siblings.length;
    const targetEl = isAfterLast ? siblings[siblings.length - 1] : siblings[index];
    const rect = targetEl.getBoundingClientRect();
    if (targetEl.classList?.contains("home-tile-wide")) {
      indicatorEl.style.left = `${rect.left + 6}px`;
      indicatorEl.style.top = `${isAfterLast ? rect.bottom + 3 : rect.top - 6}px`;
      indicatorEl.style.width = `${Math.max(24, rect.width - 12)}px`;
      indicatorEl.style.height = "3px";
    } else {
      indicatorEl.style.left = `${isAfterLast ? rect.right + 3 : rect.left - 6}px`;
      indicatorEl.style.top = `${rect.top + 6}px`;
      indicatorEl.style.width = "3px";
      indicatorEl.style.height = `${Math.max(16, rect.height - 12)}px`;
    }
    indicatorEl.classList.add("visible");
    return;
  }

  // Collapsed timelines are display:none; anchor the indicator under the section header instead.
  const isHiddenTimeline = container.classList.contains("hidden");
  const anchorEl = isHiddenTimeline
    ? container.closest(".section")?.querySelector(".section-head") ||
      container.closest(".section")
    : container;
  if (!anchorEl) {
    indicatorEl.classList.remove("visible");
    return;
  }

  const containerRect = anchorEl.getBoundingClientRect();
  const isEmptyAddSub = anchorEl.classList.contains("add-sub");
  const isCardList =
    container.id === "countdownsList" ||
    container.id === "routinesList" ||
    container.id === "routineQueueList" ||
    container.classList.contains("workspace-list");
  const taskRect = isEmptyAddSub
    ? anchorEl.closest(".task")?.getBoundingClientRect()
    : null;
  const firstCardRect =
    isCardList && siblings[0] ? siblings[0].getBoundingClientRect() : null;

  let top;
  if (isHiddenTimeline) {
    top = containerRect.bottom + 2;
  } else if (isEmptyAddSub) {
    top = containerRect.top - 2;
  } else if (siblings.length === 0) {
    top = containerRect.top + Math.min(12, containerRect.height / 2);
  } else if (isCardList) {
    if (index >= siblings.length) {
      top = siblings[siblings.length - 1].getBoundingClientRect().bottom + 4;
    } else if (index === 0) {
      top = siblings[0].getBoundingClientRect().top - 6;
    } else {
      const prevBottom = siblings[index - 1].getBoundingClientRect().bottom;
      const nextTop = siblings[index].getBoundingClientRect().top;
      top = (prevBottom + nextTop) / 2 - 1;
    }
  } else if (index >= siblings.length) {
    top = siblings[siblings.length - 1].getBoundingClientRect().bottom + 2;
  } else {
    top = siblings[index].getBoundingClientRect().top - 2;
  }

  indicatorEl.style.height = "";
  indicatorEl.style.left = `${firstCardRect ? firstCardRect.left : containerRect.left}px`;
  indicatorEl.style.width = `${
    taskRect
      ? Math.max(containerRect.width, taskRect.right - containerRect.left)
      : firstCardRect
        ? firstCardRect.width
        : containerRect.width
  }px`;
  indicatorEl.style.top = `${top}px`;
  indicatorEl.classList.add("visible");
}

/** Resolve the nearest category section when the pointer rests in the vertical margin between sections. */
function findNearestSection(listEl, clientY) {
  const sections = [...listEl.querySelectorAll(":scope > .section")];
  let best = null;
  let bestDist = 28;
  for (const sec of sections) {
    const rect = sec.getBoundingClientRect();
    const dist =
      clientY < rect.top
        ? rect.top - clientY
        : clientY > rect.bottom
          ? clientY - rect.bottom
          : 0;
    if (dist < bestDist) {
      bestDist = dist;
      best = sec;
    }
  }
  return best;
}

/**
 * Determine the drop intent from the current pointer coordinates.
 * Returns one of:
 * - `{ mode: "category", container, siblings, index }`
 * - `{ mode: "sub", targetTaskId, container, index, siblings }`
 * - `{ mode: "task", targetCategory, container, index, siblings }`
 * - `null` (no valid target)
 */
function resolveDropTarget(drag, clientX, clientY, listEl) {
  // 0) Category reordering stays strictly among sibling .section elements.
  if (drag.kind === "category") {
    const siblings = [...listEl.querySelectorAll(":scope > .section")].filter(
      (node) => node !== drag.itemEl,
    );
    return {
      mode: "category",
      container: listEl,
      siblings,
      index: computeInsertIndex(siblings, clientY),
    };
  }

  // Temporarily look through the dragged element & indicator.
  const el = document.elementFromPoint(clientX, clientY);
  if (!el) return null;

  const canBecomeSub = drag.kind === "sub" || !drag.hasSubs;

  // 1) Check if hovering directly inside another task's .subtasks drop zone.
  if (canBecomeSub) {
    const subList = el.closest(".subtasks");
    if (subList) {
      const targetTaskId = subList.dataset.parentId;
      if (targetTaskId && (drag.kind === "sub" || targetTaskId !== drag.itemId)) {
        const siblings = [...subList.querySelectorAll(":scope > .subtask")].filter(
          (node) => !(drag.kind === "sub" && node === drag.itemEl),
        );
        return {
          mode: "sub",
          targetTaskId,
          container: subList,
          siblings,
          index: computeInsertIndex(siblings, clientY),
        };
      }
    }
  }

  // 2) Check adjacent task drop zones:
  //    - Subtasks hovering over another task's header insert at the top of its subtasks.
  //    - Zero-subtask tasks hovering over a task's .add-sub area append to its subtasks.
  if (canBecomeSub) {
    const taskCard = el.closest(".task");
    if (taskCard && taskCard !== drag.itemEl) {
      const targetTaskId = taskCard.dataset.id;
      const subList = taskCard.querySelector(":scope > .subtasks");
      const addSubBtn = taskCard.querySelector(":scope > .add-sub");
      const dropContainer = subList || addSubBtn;
      if (targetTaskId && dropContainer) {
        if (
          drag.kind === "sub" &&
          targetTaskId !== drag.sourceTaskId &&
          el.closest(".task-main, .add-sub")
        ) {
          const siblings = subList
            ? [...subList.querySelectorAll(":scope > .subtask")].filter(
                (node) => node !== drag.itemEl,
              )
            : [];
          return {
            mode: "sub",
            targetTaskId,
            container: dropContainer,
            siblings,
            index: el.closest(".task-main") ? 0 : siblings.length,
          };
        }
        if (drag.kind === "task" && el.closest(".add-sub")) {
          const siblings = subList
            ? [...subList.querySelectorAll(":scope > .subtask")]
            : [];
          return {
            mode: "sub",
            targetTaskId,
            container: dropContainer,
            siblings,
            index: siblings.length,
          };
        }
      }
    }
  }

  // 3) Otherwise, target the enclosing category section (or nearest section across margins).
  const section = el.closest(".section") || findNearestSection(listEl, clientY);
  if (!section) return null;
  const targetCategory = section.dataset.categoryId || section.dataset.category;
  const timeline = section.querySelector(":scope > .timeline");
  if (!targetCategory || !timeline) return null;

  const siblings = [...timeline.querySelectorAll(":scope > .task")].filter(
    (node) => !(drag.kind === "task" && node === drag.itemEl),
  );
  const index = timeline.classList.contains("hidden")
    ? 0
    : computeInsertIndex(siblings, clientY);

  return {
    mode: "task",
    targetCategory,
    container: timeline,
    siblings,
    index,
  };
}

/** Commit the resolved drop target to the store. */
function commitDrop(drag, drop) {
  if (!drop) return { ok: true, changed: false };

  if (drag.kind === "category") {
    const ids = drop.siblings.map(
      (el) => el.dataset.categoryId || el.dataset.category,
    );
    ids.splice(drop.index, 0, drag.itemId);
    return reorderCategories(ids);
  }

  if (drag.kind === "task") {
    if (drop.mode === "sub") {
      return convertTaskToSubtask(drag.itemId, drop.targetTaskId, drop.index);
    }
    return moveTask(drag.itemId, drop.targetCategory, drop.index);
  }

  // drag.kind === "sub"
  if (drop.mode === "sub") {
    return moveSubtask(
      drag.sourceTaskId,
      drag.itemId,
      drop.targetTaskId,
      drop.index,
    );
  }
  return promoteSubtaskToTask(
    drag.sourceTaskId,
    drag.itemId,
    drop.targetCategory,
    drop.index,
  );
}

/**
 * Create a pointer drag-and-drop controller for a reorderable list container.
 * Shared by the task list manager as well as countdown, workspace, and habit card lists.
 */
function createDragController({
  listEl,
  canDrag,
  resolveDragTrigger = null,
  extractDrag,
  resolveDrop,
  commitDrop,
  onRender,
}) {
  let activeDrag = null;
  let lastHighlight = null;

  const indicatorEl = getSharedDropIndicator();

  function clearHighlight() {
    if (lastHighlight) {
      lastHighlight.classList.remove("drop-target-active");
      lastHighlight = null;
    }
    indicatorEl.classList.remove("visible");
  }

  function stopAutoScroll() {
    if (activeDrag?.rafId) {
      cancelAnimationFrame(activeDrag.rafId);
      activeDrag.rafId = null;
    }
  }

  function getScrollContainer() {
    const sheet = listEl.closest?.(".sheet");
    if (sheet && sheet.scrollHeight > sheet.clientHeight) {
      return sheet;
    }
    return null;
  }

  function autoScrollDelta(clientY) {
    const scrollEl = getScrollContainer();
    if (scrollEl) {
      const rect = scrollEl.getBoundingClientRect();
      const margin = 48;
      if (clientY < rect.top + margin) {
        return -Math.ceil(((rect.top + margin - clientY) / margin) * 10);
      }
      if (clientY > rect.bottom - margin) {
        return Math.ceil(((clientY - (rect.bottom - margin)) / margin) * 10);
      }
      return 0;
    }

    const margin = 64;
    if (clientY < margin) {
      return -Math.ceil(((margin - clientY) / margin) * 10);
    }
    if (clientY > window.innerHeight - margin) {
      return Math.ceil(((clientY - (window.innerHeight - margin)) / margin) * 10);
    }
    return 0;
  }

  function ensureAutoScroll() {
    if (!activeDrag || activeDrag.rafId != null) return;
    if (autoScrollDelta(activeDrag.lastClientY) !== 0) {
      activeDrag.rafId = requestAnimationFrame(stepAutoScroll);
    }
  }

  function updateDrag(clientX, clientY) {
    if (!activeDrag) return;
    activeDrag.lastClientX = clientX;
    activeDrag.lastClientY = clientY;

    const dy = clientY - activeDrag.startY;
    const dx = clientX - activeDrag.startX;
    activeDrag.itemEl.style.transform = `translate(${dx}px, ${dy}px)`;

    const drop = resolveDrop(activeDrag, clientX, clientY, listEl);
    activeDrag.currentDrop = drop;

    if (lastHighlight && lastHighlight !== drop?.container) {
      lastHighlight.classList.remove("drop-target-active");
      lastHighlight = null;
    }

    if (drop) {
      drop.container.classList.add("drop-target-active");
      lastHighlight = drop.container;
      placeIndicator(indicatorEl, drop.container, drop.siblings, drop.index);
    } else {
      indicatorEl.classList.remove("visible");
    }

    ensureAutoScroll();
  }

  function stepAutoScroll() {
    if (!activeDrag) return;
    activeDrag.rafId = null;
    const delta = autoScrollDelta(activeDrag.lastClientY);
    if (delta === 0) return;

    const scrollEl = getScrollContainer();
    if (scrollEl) {
      const prevScrollTop = scrollEl.scrollTop;
      scrollEl.scrollTop += delta;
      const scrolled = scrollEl.scrollTop - prevScrollTop;
      if (scrolled !== 0) {
        activeDrag.startY -= scrolled;
        updateDrag(activeDrag.lastClientX, activeDrag.lastClientY);
      }
      return;
    }

    const prevScrollY = window.scrollY;
    window.scrollBy(0, delta);
    const scrolled = window.scrollY - prevScrollY;
    if (scrolled !== 0) {
      activeDrag.startY -= scrolled;
      updateDrag(activeDrag.lastClientX, activeDrag.lastClientY);
    }
  }

  function onPointerMove(e) {
    if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
    e.preventDefault();
    updateDrag(e.clientX, e.clientY);
  }

  function finishDrag(commit) {
    if (!activeDrag) return;
    const drag = activeDrag;
    stopAutoScroll();
    activeDrag = null;
    clearHighlight();

    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    window.removeEventListener("blur", onWindowBlur);

    drag.itemEl.classList.remove("dragging");
    drag.itemEl.style.transform = "";
    document.body.classList.remove("is-dragging");

    if (!commit || !canDrag() || !drag.currentDrop) {
      onRender();
      return;
    }

    const res = commitDrop(drag, drag.currentDrop);
    if (!res.ok) toast(res.error);
    onRender();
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

  listEl.addEventListener("pointerdown", (e) => {
    if (activeDrag || !canDrag()) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (!(e.target instanceof Element)) return;

    const handle = resolveDragTrigger
      ? resolveDragTrigger(e)
      : e.target.closest(".drag-handle");
    if (!handle) return;

    const spec = extractDrag(handle);
    if (!spec) return;

    e.preventDefault();
    e.stopPropagation();

    try {
      handle.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic events lacking active pointer capture.
    }

    spec.itemEl.classList.add("dragging");
    document.body.classList.add("is-dragging");

    activeDrag = {
      pointerId: e.pointerId,
      ...spec,
      startX: e.clientX,
      startY: e.clientY,
      lastClientX: e.clientX,
      lastClientY: e.clientY,
      currentDrop: null,
      rafId: null,
    };

    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("blur", onWindowBlur);
    ensureAutoScroll();
  });

  return {
    cancelActiveDrag: () => finishDrag(false),
  };
}

/** Swap `ids[idx]` and `ids[nextIdx]`, commit via `onCommit`, re-render, and restore focus. */
function swapIdsAtAndCommit({
  ids,
  idx,
  nextIdx,
  onCommit,
  onRender,
  findFocusTarget,
}) {
  if (idx === -1 || nextIdx < 0 || nextIdx >= ids.length || idx === nextIdx) {
    return;
  }

  const reordered = [...ids];
  [reordered[idx], reordered[nextIdx]] = [reordered[nextIdx], reordered[idx]];

  const res = onCommit(reordered);
  if (!res.ok) {
    toast(res.error);
    return;
  }

  onRender();
  findFocusTarget()?.focus();
}

/** Swap `activeId` with its neighbor in `dir` (-1 or 1), persist, re-render, and restore focus. */
function swapAdjacentIdAndCommit({
  ids,
  activeId,
  dir,
  onCommit,
  onRender,
  findFocusTarget,
}) {
  const idx = ids.indexOf(activeId);
  swapIdsAtAndCommit({
    ids,
    idx,
    nextIdx: idx + dir,
    onCommit,
    onRender,
    findFocusTarget,
  });
}

/** Find the target tile index in an adjacent visual row for 2D grid ArrowUp/ArrowDown navigation. */
function findGridVerticalTargetIdx(siblings, cardEl, stepY) {
  const activeIdx = siblings.indexOf(cardEl);
  if (activeIdx === -1) return -1;

  const activeRect = cardEl.getBoundingClientRect?.();
  if (!activeRect || activeRect.height <= 0) {
    const fallbackIdx = activeIdx + stepY;
    return fallbackIdx >= 0 && fallbackIdx < siblings.length ? fallbackIdx : -1;
  }

  const activeCenterX = activeRect.left + activeRect.width / 2;
  let bestRowDist = Infinity;
  let bestXDist = Infinity;
  let bestIdx = -1;

  for (let i = 0; i < siblings.length; i++) {
    if (i === activeIdx) continue;
    const rect = siblings[i].getBoundingClientRect?.();
    if (!rect || rect.height <= 0) continue;

    const rowDist =
      stepY < 0 ? activeRect.top - rect.bottom : rect.top - activeRect.bottom;
    if (rowDist < -4) continue;

    const xDist = Math.abs(rect.left + rect.width / 2 - activeCenterX);
    if (
      rowDist < bestRowDist - 4 ||
      (Math.abs(rowDist - bestRowDist) <= 4 && xDist < bestXDist)
    ) {
      bestRowDist = rowDist;
      bestXDist = xDist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Initialize unified drag-and-drop on `listEl`.
 * Returns `{ cancelActiveDrag, handleKeyboardReorder }`.
 */
export function initDragManager(listEl, onRender) {
  const { cancelActiveDrag } = createDragController({
    listEl,
    canDrag: isReorderMode,
    extractDrag: (handle) => {
      const isCategory = handle.classList.contains("category-drag-handle");
      const isSub = !isCategory && handle.classList.contains("sub-drag-handle");
      const itemEl = handle.closest(
        isCategory ? ".section" : isSub ? ".subtask" : ".task",
      );
      if (!itemEl) return null;

      const itemId = isCategory
        ? itemEl.dataset.categoryId || itemEl.dataset.category
        : isSub
          ? itemEl.dataset.sub
          : itemEl.dataset.id;
      const sourceTaskId = isSub ? itemEl.closest(".task")?.dataset.id : null;
      const sectionEl = itemEl.closest(".section");
      const hasSourceCategory =
        isCategory ||
        isSub ||
        Boolean(sectionEl?.dataset.categoryId || sectionEl?.dataset.category);
      if (!itemId || (isSub && !sourceTaskId) || !hasSourceCategory) {
        return null;
      }

      return {
        kind: isCategory ? "category" : isSub ? "sub" : "task",
        itemEl,
        itemId,
        sourceTaskId,
        hasSubs: !isCategory && !isSub && itemEl.dataset.hasSubs === "true",
      };
    },
    resolveDrop: resolveDropTarget,
    commitDrop,
    onRender,
  });

  /** Move a category, task, or subtask up/down by one slot via keyboard arrow keys. */
  function handleKeyboardReorder(handle, dir) {
    if (!isReorderMode()) return;
    if (handle.classList.contains("category-drag-handle")) {
      const sectionEl = handle.closest(".section");
      if (!sectionEl) return;
      const sections = [...listEl.querySelectorAll(":scope > .section")];
      const ids = sections.map((el) => el.dataset.categoryId || el.dataset.category);
      const id = sectionEl.dataset.categoryId || sectionEl.dataset.category;
      swapAdjacentIdAndCommit({
        ids,
        activeId: id,
        dir,
        onCommit: reorderCategories,
        onRender,
        findFocusTarget: () =>
          listEl.querySelector(
            `.section[data-category-id="${CSS.escape(id)}"] .category-drag-handle`,
          ),
      });
      return;
    }

    const isSub = handle.classList.contains("sub-drag-handle");
    const itemEl = handle.closest(isSub ? ".subtask" : ".task");
    if (!itemEl) return;

    const container = itemEl.closest(isSub ? ".subtasks" : ".timeline");
    if (!container) return;

    const itemSelector = isSub ? ":scope > .subtask" : ":scope > .task";
    const idAttr = isSub ? "sub" : "id";
    const siblings = [...container.querySelectorAll(itemSelector)];
    const ids = siblings.map((el) => el.dataset[idAttr]);
    const itemId = itemEl.dataset[idAttr];

    const taskId = isSub ? itemEl.closest(".task")?.dataset.id : null;
    const sectionEl = !isSub ? itemEl.closest(".section") : null;
    const category = sectionEl
      ? sectionEl.dataset.categoryId || sectionEl.dataset.category
      : null;

    swapAdjacentIdAndCommit({
      ids,
      activeId: itemId,
      dir,
      onCommit: (nextIds) =>
        isSub ? reorderSubtasks(taskId, nextIds) : reorderTasksInCategory(category, nextIds),
      onRender,
      findFocusTarget: () => {
        const selector = isSub
          ? `.task[data-id="${CSS.escape(taskId)}"] .subtask[data-sub="${CSS.escape(itemId)}"] .sub-drag-handle`
          : `.task[data-id="${CSS.escape(itemId)}"] .task-drag-handle`;
        return listEl.querySelector(selector);
      },
    });
  }

  return {
    cancelActiveDrag,
    handleKeyboardReorder,
  };
}

/**
 * Initialize pointer drag-and-drop and keyboard reordering for a flat vertical card list.
 * Returns `{ cancelActiveDrag, handleKeyboardReorder }`.
 */
function createCardListDragManager(
  listEl,
  onRender,
  {
    kind,
    cardClass,
    handleClass,
    datasetKey,
    dataAttr,
    onReorder,
    canDrag = () => true,
    isGrid = false,
  },
) {
  const cardSelector = `.${cardClass}`;
  const { cancelActiveDrag } = createDragController({
    listEl,
    canDrag,
    resolveDragTrigger: isGrid
      ? (e) =>
          e.target.closest(`.${handleClass}`) ||
          (e.pointerType === "mouse" ? e.target.closest(cardSelector) : null)
      : null,
    extractDrag: (handle) => {
      if (!isGrid && !handle.classList.contains(handleClass)) return null;
      const cardEl = handle.closest(cardSelector);
      const itemId = cardEl?.dataset[datasetKey];
      if (!cardEl || !itemId) return null;
      return {
        kind,
        itemEl: cardEl,
        itemId,
      };
    },
    resolveDrop: (drag, clientX, clientY, container) => {
      const siblings = [
        ...container.querySelectorAll(`:scope > ${cardSelector}`),
      ].filter((node) => node !== drag.itemEl);
      return {
        container,
        siblings,
        index: isGrid
          ? computeGridInsertIndex(siblings, clientX, clientY)
          : computeInsertIndex(siblings, clientY),
      };
    },
    commitDrop: (drag, drop) => {
      const ids = drop.siblings
        .map((el) => el.dataset[datasetKey])
        .filter(Boolean);
      ids.splice(drop.index, 0, drag.itemId);
      return onReorder(ids);
    },
    onRender,
  });

  /** Move a card via keyboard arrow keys (`-1`/`1` or Arrow key name for 2D grids). */
  function handleKeyboardReorder(handle, keyOrDir) {
    if (!canDrag() || !handle.classList.contains(handleClass)) return;
    const cardEl = handle.closest(cardSelector);
    if (!cardEl) return;

    const siblings = [...listEl.querySelectorAll(`:scope > ${cardSelector}`)];
    const ids = siblings.map((el) => el.dataset[datasetKey]).filter(Boolean);
    const id = cardEl.dataset[datasetKey];
    const idx = ids.indexOf(id);
    if (idx === -1) return;

    const focusSelf = () =>
      listEl.querySelector(
        `${cardSelector}[${dataAttr}="${CSS.escape(id)}"] .${handleClass}`,
      );

    if (isGrid && (keyOrDir === "ArrowUp" || keyOrDir === "ArrowDown")) {
      const nextIdx = findGridVerticalTargetIdx(
        siblings,
        cardEl,
        keyOrDir === "ArrowUp" ? -1 : 1,
      );
      swapIdsAtAndCommit({
        ids,
        idx,
        nextIdx,
        onCommit: onReorder,
        onRender,
        findFocusTarget: focusSelf,
      });
      return;
    }

    const dir =
      keyOrDir === "ArrowLeft" || keyOrDir === "ArrowUp"
        ? -1
        : keyOrDir === "ArrowRight" || keyOrDir === "ArrowDown"
          ? 1
          : keyOrDir;

    swapAdjacentIdAndCommit({
      ids,
      activeId: id,
      dir,
      onCommit: onReorder,
      onRender,
      findFocusTarget: focusSelf,
    });
  }

  return {
    cancelActiveDrag,
    handleKeyboardReorder,
  };
}

/** Initialize pointer drag-and-drop and keyboard reordering for `#countdownsList`. */
export function initCountdownDragManager(listEl, onRender) {
  return createCardListDragManager(listEl, onRender, {
    kind: "countdown",
    cardClass: "countdown-card",
    handleClass: "countdown-drag-handle",
    datasetKey: "countdownId",
    dataAttr: "data-countdown-id",
    onReorder: reorderCountdowns,
  });
}

/** Initialize pointer drag-and-drop and keyboard reordering for `#workspacesList`. */
export function initWorkspaceDragManager(listEl, onRender) {
  return createCardListDragManager(listEl, onRender, {
    kind: "workspace",
    cardClass: "workspace-card",
    handleClass: "workspace-drag-handle",
    datasetKey: "workspaceId",
    dataAttr: "data-workspace-id",
    onReorder: reorderWorkspaces,
  });
}

/** Initialize pointer drag-and-drop and keyboard reordering for `#habitsList`. */
export function initHabitDragManager(listEl, onRender) {
  return createCardListDragManager(listEl, onRender, {
    kind: "habit",
    cardClass: "habit-card",
    handleClass: "habit-drag-handle",
    datasetKey: "habitId",
    dataAttr: "data-habit-id",
    onReorder: reorderHabits,
  });
}

/** Initialize pointer drag-and-drop and keyboard reordering for `#routinesList`. */
export function initRoutineDragManager(listEl, onRender) {
  return createCardListDragManager(listEl, onRender, {
    kind: "routine",
    cardClass: "routine-home-card",
    handleClass: "routine-drag-handle",
    datasetKey: "routineId",
    dataAttr: "data-routine-id",
    onReorder: reorderRoutines,
  });
}

/** Initialize pointer drag-and-drop and keyboard reordering for `#routineQueueList`. */
export function initRoutineStepDragManager(listEl, getRoutineId, onRender) {
  return createCardListDragManager(listEl, onRender, {
    kind: "routine-step",
    cardClass: "routine-queue-item",
    handleClass: "routine-step-drag-handle",
    datasetKey: "stepId",
    dataAttr: "data-step-id",
    onReorder: (orderedStepIds) => {
      const routineId = typeof getRoutineId === "function" ? getRoutineId() : null;
      if (!routineId) return { ok: false, error: "Routine no longer exists" };
      return reorderRoutineSteps(routineId, orderedStepIds);
    },
    canDrag: () => Boolean(typeof getRoutineId === "function" && getRoutineId()),
  });
}

/** Initialize pointer drag-and-drop and keyboard reordering for `#homeTilesGrid`. */
export function initHomeTilesDragManager(gridEl, onRender, canDrag = () => true) {
  return createCardListDragManager(gridEl, onRender, {
    kind: "home-tile",
    cardClass: "home-tile",
    handleClass: "tile-drag-handle",
    datasetKey: "menuId",
    dataAttr: "data-menu-id",
    onReorder: reorderMenuItems,
    canDrag,
    isGrid: true,
  });
}
