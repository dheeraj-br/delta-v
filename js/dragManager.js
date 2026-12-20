/**
 * Unified pointer-based drag-and-drop and keyboard reordering manager.
 * Supports:
 * - Free reordering of tasks and subtasks regardless of timestamps
 * - Moving tasks across categories
 * - Moving subtasks across tasks in any category (including empty-subtask tasks)
 * - Converting a task with zero subtasks into a subtask of another task
 * - Promoting a subtask into a main task in any category
 */

import { toast } from "./sheets/modalSheets.js";
import {
  convertTaskToSubtask,
  isLayoutLocked,
  moveSubtask,
  moveTask,
  promoteSubtaskToTask,
  reorderCategories,
  reorderSubtasks,
  reorderTasksInCategory,
} from "./store.js";

/** Compute the insertion index for `clientY` inside a list of sibling elements. */
function computeInsertIndex(siblings, clientY) {
  for (let i = 0; i < siblings.length; i++) {
    const rect = siblings[i].getBoundingClientRect();
    if (clientY < rect.top + rect.height / 2) return i;
  }
  return siblings.length;
}

/** Position a single floating drop indicator line above `refEl` or at the end of `container`. */
function placeIndicator(indicatorEl, container, siblings, index) {
  if (!container) {
    indicatorEl.classList.remove("visible");
    return;
  }
  const containerRect = container.getBoundingClientRect();
  let top;
  if (siblings.length === 0) {
    top = containerRect.top + Math.min(12, containerRect.height / 2);
  } else if (index >= siblings.length) {
    top = siblings[siblings.length - 1].getBoundingClientRect().bottom + 2;
  } else {
    top = siblings[index].getBoundingClientRect().top - 2;
  }

  indicatorEl.style.left = `${containerRect.left}px`;
  indicatorEl.style.width = `${containerRect.width}px`;
  indicatorEl.style.top = `${top}px`;
  indicatorEl.classList.add("visible");
}

/**
 * Determine the drop intent from the current pointer coordinates.
 * Returns one of:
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

  // 2) Check if hovering over a task's main card area when dragging a subtask
  //    or a zero-subtask task (makes dropping onto an empty task effortless).
  if (canBecomeSub) {
    const taskCard = el.closest(".task");
    if (taskCard && taskCard !== drag.itemEl) {
      const targetTaskId = taskCard.dataset.id;
      const subList = taskCard.querySelector(":scope > .subtasks");
      if (targetTaskId && subList) {
        const rect = taskCard.getBoundingClientRect();
        // Inside the lower/inner half of the card (or right inside a zero-subtask card)
        // targets its subtasks list.
        const isTaskDrag = drag.kind === "task";
        const inNestZone =
          !isTaskDrag || (clientX > rect.left + 28 && clientY > rect.top + 10);
        if (inNestZone && el.closest(".task-main, .subtasks, .add-sub")) {
          const siblings = [
            ...subList.querySelectorAll(":scope > .subtask"),
          ].filter((node) => !(drag.kind === "sub" && node === drag.itemEl));
          const subIdx = isTaskDrag
            ? siblings.length
            : computeInsertIndex(siblings, clientY);
          // For subtasks hovering over another task's header, drop at top of its subtasks.
          if (drag.kind === "sub" && targetTaskId !== drag.sourceTaskId) {
            return {
              mode: "sub",
              targetTaskId,
              container: subList,
              siblings,
              index: el.closest(".task-main") ? 0 : subIdx,
            };
          }
          // For zero-subtask tasks hovering the right/inner area of another task, nest it.
          if (drag.kind === "task" && el.closest(".subtasks, .add-sub")) {
            return {
              mode: "sub",
              targetTaskId,
              container: subList,
              siblings,
              index: siblings.length,
            };
          }
        }
      }
    }
  }

  // 3) Otherwise, target the enclosing category section / timeline.
  const section = el.closest(".section");
  if (!section) return null;
  const targetCategory = section.dataset.category;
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
    const names = drop.siblings.map((el) => el.dataset.category);
    names.splice(drop.index, 0, drag.itemId);
    return reorderCategories(names);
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
 * Initialize unified drag-and-drop on `listEl`.
 * Returns `{ cancelActiveDrag, handleKeyboardReorder }`.
 */
export function initDragManager(listEl, onRender) {
  let activeDrag = null;
  let lastHighlight = null;

  const indicatorEl = document.createElement("div");
  indicatorEl.className = "drop-indicator";
  indicatorEl.setAttribute("aria-hidden", "true");
  document.body.appendChild(indicatorEl);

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

  function updateDrag(clientX, clientY) {
    if (!activeDrag) return;
    activeDrag.lastClientX = clientX;
    activeDrag.lastClientY = clientY;

    const dy = clientY - activeDrag.startY;
    const dx = clientX - activeDrag.startX;
    activeDrag.itemEl.style.transform = `translate(${dx}px, ${dy}px)`;

    const drop = resolveDropTarget(activeDrag, clientX, clientY, listEl);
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
  }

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
        activeDrag.startY -= scrolled;
        updateDrag(activeDrag.lastClientX, activeDrag.lastClientY);
      }
    }

    activeDrag.rafId = requestAnimationFrame(stepAutoScroll);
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

    if (!commit || isLayoutLocked() || !drag.currentDrop) {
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
    if (isLayoutLocked()) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;

    const handle = e.target.closest(".drag-handle");
    if (!handle) return;

    const isCategory = handle.classList.contains("category-drag-handle");
    const isSub = !isCategory && handle.classList.contains("sub-drag-handle");
    const itemEl = handle.closest(
      isCategory ? ".section" : isSub ? ".subtask" : ".task",
    );
    if (!itemEl) return;

    const itemId = isCategory
      ? itemEl.dataset.category
      : isSub
        ? itemEl.dataset.sub
        : itemEl.dataset.id;
    const sourceTaskId = isSub ? itemEl.closest(".task")?.dataset.id : null;
    const sourceCategory =
      !isCategory && !isSub
        ? itemEl.closest(".section")?.dataset.category
        : null;
    if (!itemId || (isSub && !sourceTaskId) || (!isCategory && !isSub && !sourceCategory)) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    try {
      handle.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic events lacking active pointer capture.
    }

    itemEl.classList.add("dragging");
    document.body.classList.add("is-dragging");

    activeDrag = {
      pointerId: e.pointerId,
      kind: isCategory ? "category" : isSub ? "sub" : "task",
      itemEl,
      itemId,
      sourceTaskId,
      sourceCategory,
      hasSubs: !isCategory && !isSub && itemEl.dataset.hasSubs === "true",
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
    activeDrag.rafId = requestAnimationFrame(stepAutoScroll);
  });

  /** Move a category, task, or subtask up/down by one slot via keyboard arrow keys. */
  function handleKeyboardReorder(handle, dir) {
    if (isLayoutLocked()) return;
    if (handle.classList.contains("category-drag-handle")) {
      const sectionEl = handle.closest(".section");
      if (!sectionEl) return;
      const sections = [...listEl.querySelectorAll(":scope > .section")];
      const names = sections.map((el) => el.dataset.category);
      const name = sectionEl.dataset.category;
      const idx = names.indexOf(name);
      const nextIdx = idx + dir;
      if (idx === -1 || nextIdx < 0 || nextIdx >= names.length) return;
      [names[idx], names[nextIdx]] = [names[nextIdx], names[idx]];
      const res = reorderCategories(names);
      if (!res.ok) {
        toast(res.error);
        return;
      }
      onRender();
      listEl
        .querySelector(
          `.section[data-category="${CSS.escape(name)}"] .category-drag-handle`,
        )
        ?.focus();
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
    const idx = ids.indexOf(itemId);
    const nextIdx = idx + dir;
    if (idx === -1 || nextIdx < 0 || nextIdx >= ids.length) return;

    [ids[idx], ids[nextIdx]] = [ids[nextIdx], ids[idx]];

    const taskId = isSub ? itemEl.closest(".task")?.dataset.id : null;
    const category = !isSub
      ? itemEl.closest(".section")?.dataset.category
      : null;

    const res = isSub
      ? reorderSubtasks(taskId, ids)
      : reorderTasksInCategory(category, ids);

    if (!res.ok) {
      toast(res.error);
      return;
    }

    onRender();
    const selector = isSub
      ? `.task[data-id="${CSS.escape(taskId)}"] .subtask[data-sub="${CSS.escape(itemId)}"] .sub-drag-handle`
      : `.task[data-id="${CSS.escape(itemId)}"] .task-drag-handle`;
    listEl.querySelector(selector)?.focus();
  }

  return {
    cancelActiveDrag: () => finishDrag(false),
    handleKeyboardReorder,
  };
}
