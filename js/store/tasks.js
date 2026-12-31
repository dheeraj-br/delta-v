/**
 * Tasks, Subtasks, Status cycling, Hierarchy conversions, and Comment/Reply CRUD.
 */

import {
  COMMENT_MAX,
  DEFAULT_AUTHOR,
  DESC_MAX,
  NAME_MAX,
  TASK_STATUS_CYCLE,
} from "../constants.js";
import {
  generateId,
  normalizeMultiline,
  normalizeSingleLine,
  normalizeTaskPriority,
  normalizeTaskStatus,
  parseLocalInput,
  parseTaskPriority,
  parseTaskStatus,
  toLocalInput,
  validateStartEnd,
  validateSubtaskAgainstParent,
} from "../utils.js";
import { checkCategoryCapacity, resolveCategoryInScope } from "./categories.js";
import {
  commitTasksMutation,
  commitTasksMutationForScope,
  ensureUniqueId,
  getActiveScope,
  getMainScope,
  getWorkspacesRef,
  isReorderMode,
  normalizeOptionalTimestamp,
  reorderByIds,
} from "./state.js";

/* ── Task & Subtask Queries ──────────────────────────────────────────────── */

/** Return the in-memory list of all tasks in the active scope. */
export function getTasks() {
  return getActiveScope().tasks;
}

/** Find a main task by ID in the active scope, or return null if missing. */
export function getTaskById(taskId) {
  return getActiveScope().tasks.find((t) => t.id === taskId) || null;
}

/** Look up both a parent task and one of its subtasks by ID in the active scope. */
export function getSubtaskById(taskId, subId) {
  const task = getTaskById(taskId);
  if (!task) return { task: null, sub: null };
  const sub = task.subs.find((s) => s.id === subId) || null;
  return { task, sub };
}

/**
 * Return the adjacent previous and next detail targets within the same category
 * in the active scope, ordered as each task followed immediately by its subtasks.
 * Returns `null` for `prev` or `next` at category boundaries (no wrap-around).
 */
export function getCategoryDetailNeighbors(taskId, subId = null) {
  const targetTask = getTaskById(taskId);
  if (!targetTask) return { prev: null, next: null };

  const targetSubId = subId || null;
  if (targetSubId != null) {
    const hasSub =
      Array.isArray(targetTask.subs) &&
      targetTask.subs.some((s) => s.id === targetSubId);
    if (!hasSub) return { prev: null, next: null };
  }

  const categoryKey = targetTask.categoryId || targetTask.category;
  const items = [];
  for (const task of getActiveScope().tasks) {
    if ((task.categoryId || task.category) !== categoryKey) continue;
    items.push({ taskId: task.id, subId: null, title: task.title });
    if (Array.isArray(task.subs)) {
      for (const sub of task.subs) {
        items.push({ taskId: task.id, subId: sub.id, title: sub.title });
      }
    }
  }

  const idx = items.findIndex(
    (entry) => entry.taskId === taskId && entry.subId === targetSubId,
  );
  if (idx === -1) return { prev: null, next: null };

  return {
    prev: idx > 0 ? items[idx - 1] : null,
    next: idx < items.length - 1 ? items[idx + 1] : null,
  };
}

/* ── Internal Helpers ────────────────────────────────────────────────────── */

function getCategoryTaskSlots(scope, categoryId) {
  const indices = [];
  const items = [];
  for (let i = 0; i < scope.tasks.length; i++) {
    if (scope.tasks[i].categoryId === categoryId) {
      indices.push(i);
      items.push(scope.tasks[i]);
    }
  }
  return { indices, items };
}

function insertTaskAtCategoryIndex(scope, task, categoryRef, targetIndex = null) {
  const resolved = resolveCategoryInScope(scope, categoryRef);
  task.categoryId = resolved.id;
  task.category = resolved.name;
  const { indices } = getCategoryTaskSlots(scope, resolved.id);
  const clamped =
    targetIndex == null
      ? indices.length
      : Math.max(0, Math.min(targetIndex, indices.length));

  if (indices.length === 0) {
    scope.tasks.push(task);
    return;
  }
  if (clamped >= indices.length) {
    scope.tasks.splice(indices[indices.length - 1] + 1, 0, task);
    return;
  }
  scope.tasks.splice(indices[clamped], 0, task);
}

function insertSubtaskAtIndex(parent, sub, targetIndex = null) {
  const clamped =
    targetIndex == null
      ? parent.subs.length
      : Math.max(0, Math.min(targetIndex, parent.subs.length));
  parent.subs.splice(clamped, 0, sub);
}

function applyItemStatus(item, status, nowMs = Date.now()) {
  const prevStatus = item.status;
  const canonical = normalizeTaskStatus(status, false);
  const ts = normalizeOptionalTimestamp(nowMs) ?? Date.now();
  item.status = canonical;
  item.done = canonical === "done";
  if (canonical === "doing") {
    if (
      prevStatus !== "doing" ||
      normalizeOptionalTimestamp(item.doingAt) == null
    ) {
      item.doingAt = ts;
    }
    if (normalizeOptionalTimestamp(item.actualStartAt) == null) {
      item.actualStartAt = ts;
    }
  } else {
    delete item.doingAt;
  }
  if (canonical === "done") {
    if (
      prevStatus !== "done" ||
      normalizeOptionalTimestamp(item.completedAt) == null
    ) {
      item.completedAt = ts;
    }
    if (
      prevStatus !== "done" ||
      normalizeOptionalTimestamp(item.actualEndAt) == null
    ) {
      item.actualEndAt = ts;
    }
  } else {
    delete item.completedAt;
    delete item.actualEndAt;
  }
  if (canonical === "todo") {
    delete item.actualStartAt;
    delete item.actualEndAt;
  }
}

function applyItemStatusUpdates(item, updates, nowMs = Date.now()) {
  if (updates.status !== undefined) {
    const parsed = parseTaskStatus(updates.status);
    if (!parsed) return { ok: false, error: "Invalid status" };
    applyItemStatus(item, parsed, nowMs);
  } else if (updates.done !== undefined) {
    applyItemStatus(item, updates.done ? "done" : "todo", nowMs);
  }
  return { ok: true };
}

function applyCommonItemUpdates(
  item,
  updates,
  emptyTitleError,
  nowMs = Date.now(),
) {
  if (updates.title !== undefined) {
    const cleanTitle = normalizeSingleLine(updates.title, NAME_MAX);
    if (!cleanTitle) return { ok: false, error: emptyTitleError };
    item.title = cleanTitle;
  }
  const prevStartDue = item.startDue || "";
  const prevEndDue = item.endDue || "";
  if (updates.startDue !== undefined) item.startDue = updates.startDue || "";
  if (updates.endDue !== undefined) item.endDue = updates.endDue || "";
  if (
    (updates.startDue !== undefined && item.startDue !== prevStartDue) ||
    !item.startDue
  ) {
    delete item.autoPlannedStart;
  }
  if (
    (updates.endDue !== undefined && item.endDue !== prevEndDue) ||
    !item.endDue
  ) {
    delete item.autoPlannedEnd;
  }
  if (
    (updates.startDue !== undefined && item.startDue !== prevStartDue) ||
    (updates.endDue !== undefined && item.endDue !== prevEndDue) ||
    !item.startDue ||
    item.endDue
  ) {
    delete item.autoStartDue;
  }
  if (updates.priority !== undefined) {
    const parsedPriority = parseTaskPriority(updates.priority);
    if (!parsedPriority) return { ok: false, error: "Invalid priority" };
    if (parsedPriority === "none") delete item.priority;
    else item.priority = parsedPriority;
  }
  if (updates.description !== undefined) {
    item.description = normalizeMultiline(updates.description, DESC_MAX);
  }
  return applyItemStatusUpdates(item, updates, updates.nowMs ?? nowMs);
}

function resolveTaskOrSubtask({ taskId, subId = null }) {
  if (subId != null) {
    const { task, sub } = getSubtaskById(taskId, subId);
    if (!task || !sub) {
      return { item: null, parent: null, error: "Subtask no longer exists" };
    }
    return { item: sub, parent: task, error: "" };
  }
  const task = getTaskById(taskId);
  if (!task) return { item: null, parent: null, error: "Task no longer exists" };
  return { item: task, parent: null, error: "" };
}

function applyAutoScheduleOnStatusChange(
  item,
  parent,
  prevStatus,
  nextStatus,
  nowMs,
) {
  if (prevStatus === nextStatus) return;

  const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
  const hasStart = parseLocalInput(item.startDue) != null;
  const hasEnd = parseLocalInput(item.endDue) != null;

  if (nextStatus === "doing" && !hasStart && !hasEnd) {
    const nowStr = toLocalInput(ts);
    const boundsOk = parent
      ? validateSubtaskAgainstParent(parent, nowStr, "").valid
      : true;
    if (boundsOk) {
      item.startDue = nowStr;
      item.autoStartDue = true;
      item.autoPlannedStart = true;
    }
    return;
  }

  if (nextStatus === "done" && !hasEnd && (!hasStart || item.autoStartDue)) {
    const nowStr = toLocalInput(ts);
    const nextStart = hasStart ? item.startDue : "";
    const boundsOk = parent
      ? validateSubtaskAgainstParent(parent, nextStart, nowStr).valid
      : validateStartEnd(nextStart, nowStr).valid;
    if (boundsOk) {
      item.endDue = nowStr;
      item.autoPlannedEnd = true;
      delete item.autoStartDue;
    }
  }
}

function mutateItemStatus({
  taskId,
  subId = null,
  nextStatus = null,
  cycle = false,
  nowMs = Date.now(),
}) {
  return commitTasksMutation(() => {
    const { item, parent, error } = resolveTaskOrSubtask({ taskId, subId });
    if (!item) return { ok: false, error };
    const current = normalizeTaskStatus(item.status, item.done);
    let targetStatus;
    if (cycle) {
      const idx = TASK_STATUS_CYCLE.indexOf(current);
      targetStatus = TASK_STATUS_CYCLE[(idx + 1) % TASK_STATUS_CYCLE.length];
    } else {
      targetStatus = parseTaskStatus(nextStatus);
      if (!targetStatus) return { ok: false, error: "Invalid status" };
    }
    applyItemStatus(item, targetStatus, nowMs);
    applyAutoScheduleOnStatusChange(item, parent, current, targetStatus, nowMs);
    return { ok: true, status: item.status, done: item.done };
  });
}

function createTaskInTargetScope(
  scope,
  {
    title,
    categoryId,
    category,
    startDue,
    endDue,
    priority: rawPriority,
    description,
    status: rawStatus,
    done: rawDone,
    createdAt: rawCreatedAt,
    doingAt: rawDoingAt,
    nowMs = Date.now(),
  },
) {
  const cleanTitle = normalizeSingleLine(title, NAME_MAX);
  if (!cleanTitle) return { ok: false, error: "Enter a task name" };
  const status = normalizeTaskStatus(rawStatus, rawDone);
  const priority = normalizeTaskPriority(rawPriority);
  const createdAt =
    normalizeOptionalTimestamp(rawCreatedAt) ??
    normalizeOptionalTimestamp(nowMs) ??
    Date.now();
  const doingAt =
    status === "doing"
      ? (normalizeOptionalTimestamp(rawDoingAt) ?? createdAt)
      : null;
  let targetCatId = null;

  return commitTasksMutationForScope(
    scope,
    (targetScope) => {
      const targetCat = resolveCategoryInScope(
        targetScope,
        categoryId ?? category,
      );
      const cap = checkCategoryCapacity(targetScope, targetCat, 1);
      if (!cap.ok) return cap;

      const task = {
        id: generateId(),
        title: cleanTitle,
        categoryId: targetCat.id,
        category: targetCat.name,
        startDue: startDue || "",
        endDue: endDue || "",
        ...(priority !== "none" ? { priority } : {}),
        createdAt,
        ...(doingAt != null ? { doingAt, actualStartAt: doingAt } : {}),
        ...(status === "done"
          ? { completedAt: createdAt, actualEndAt: createdAt }
          : {}),
        description: normalizeMultiline(description, DESC_MAX),
        status,
        done: status === "done",
        subs: [],
        comments: [],
      };
      insertTaskAtCategoryIndex(targetScope, task, targetCat.id, null);
      targetCatId = targetCat.id;
      return { ok: true, task };
    },
    () => targetCatId,
  );
}

/* ── Tasks CRUD ──────────────────────────────────────────────────────────── */

/** Create and persist a new main task in the active scope. */
export function createTask(params) {
  return createTaskInTargetScope(getActiveScope(), params);
}

/** Create and persist a new main task in `"main"` or an active workspace ID. */
export function createTaskInScope(targetScopeId, params) {
  const main = getMainScope();
  const scope =
    targetScopeId && targetScopeId !== "main"
      ? getWorkspacesRef().find((w) => w.id === targetScopeId && !w.archived) ||
        main
      : main;
  return createTaskInTargetScope(scope, params);
}

/** Update and persist an existing main task in the active scope. */
export function updateTask(taskId, updates) {
  let movedToCatId = null;
  return commitTasksMutation(
    (scope) => {
      const task = getTaskById(taskId);
      if (!task) return { ok: false, error: "Task no longer exists" };

      const prevCatId = task.categoryId;

      if (updates.categoryId !== undefined || updates.category !== undefined) {
        const nextCat = resolveCategoryInScope(
          scope,
          updates.categoryId ?? updates.category,
        );
        if (nextCat.id !== prevCatId) {
          const incoming = 1 + (Array.isArray(task.subs) ? task.subs.length : 0);
          const cap = checkCategoryCapacity(scope, nextCat, incoming);
          if (!cap.ok) return cap;
        }
        task.categoryId = nextCat.id;
        task.category = nextCat.name;
      }

      const updateRes = applyCommonItemUpdates(task, updates, "Enter a task name");
      if (!updateRes.ok) return updateRes;

      if (task.categoryId !== prevCatId) {
        scope.tasks = scope.tasks.filter((t) => t.id !== task.id);
        insertTaskAtCategoryIndex(scope, task, task.categoryId, null);
        movedToCatId = task.categoryId;
      }

      return { ok: true };
    },
    () => movedToCatId,
  );
}

/** Delete a main task (and all its nested subtasks) from the active scope. */
export function deleteTask(taskId) {
  return commitTasksMutation((scope) => {
    const prevLen = scope.tasks.length;
    scope.tasks = scope.tasks.filter((t) => t.id !== taskId);
    if (scope.tasks.length === prevLen) {
      return { ok: false, error: "Task was already deleted" };
    }
    return { ok: true };
  });
}

/** Toggle a main task's completion checkbox in place (`done` <-> `todo`). */
export function toggleTaskDone(taskId, done, nowMs = Date.now()) {
  return mutateItemStatus({
    taskId,
    nextStatus: done ? "done" : "todo",
    nowMs,
  });
}

/** Explicitly set and persist a main task's status (`todo` | `doing` | `done` | `wont-do`). */
export function setTaskStatus(taskId, status, nowMs = Date.now()) {
  return mutateItemStatus({ taskId, nextStatus: status, nowMs });
}

/** Cycle a main task's status (`todo` -> `doing` -> `done` -> `wont-do` -> `todo`) and persist. */
export function cycleTaskStatus(taskId, nowMs = Date.now()) {
  return mutateItemStatus({ taskId, cycle: true, nowMs });
}

/** Reorder tasks within a category regardless of timestamps (when reorder layout is on). */
export function reorderTasksInCategory(categoryRef, orderedTaskIds) {
  if (!isReorderMode()) {
    return { ok: false, error: "Turn on reorder layout to rearrange tasks" };
  }
  return commitTasksMutation((scope) => {
    const cat = resolveCategoryInScope(scope, categoryRef);
    const { indices, items } = getCategoryTaskSlots(scope, cat.id);
    const check = reorderByIds(items, orderedTaskIds);
    if (!check.ok) return check;

    for (let i = 0; i < indices.length; i++) {
      scope.tasks[indices[i]] = check.reordered[i];
    }
    return { ok: true };
  });
}

/** Move a task to any category at `targetIndex` (handles same-category reorder too). */
export function moveTask(taskId, targetCategoryRef, targetIndex = null) {
  if (!isReorderMode()) {
    return { ok: false, error: "Turn on reorder layout to move tasks" };
  }
  let targetCatId = null;
  return commitTasksMutation(
    (scope) => {
      const idx = scope.tasks.findIndex((t) => t.id === taskId);
      if (idx === -1) return { ok: false, error: "Task no longer exists" };

      const task = scope.tasks[idx];
      const targetCat = resolveCategoryInScope(scope, targetCategoryRef);
      if (targetCat.id !== task.categoryId) {
        const incoming = 1 + (Array.isArray(task.subs) ? task.subs.length : 0);
        const cap = checkCategoryCapacity(scope, targetCat, incoming);
        if (!cap.ok) return cap;
      }

      scope.tasks.splice(idx, 1);
      insertTaskAtCategoryIndex(scope, task, targetCat.id, targetIndex);
      targetCatId = targetCat.id;
      return { ok: true };
    },
    () => targetCatId,
  );
}

/* ── Subtasks CRUD & Hierarchy Conversions ───────────────────────────────── */

/** Create a subtask inside an explicit scope without depending on `getActiveScope()`. */
function createSubtaskInTargetScope(
  scope,
  parentId,
  {
    title,
    startDue,
    endDue,
    priority: rawPriority,
    description,
    status: rawStatus,
    done: rawDone,
    createdAt: rawCreatedAt,
    doingAt: rawDoingAt,
    nowMs = Date.now(),
  },
) {
  const cleanTitle = normalizeSingleLine(title, NAME_MAX);
  if (!cleanTitle) return { ok: false, error: "Enter a subtask name" };
  const status = normalizeTaskStatus(rawStatus, rawDone);
  const priority = normalizeTaskPriority(rawPriority);
  const createdAt =
    normalizeOptionalTimestamp(rawCreatedAt) ??
    normalizeOptionalTimestamp(nowMs) ??
    Date.now();
  const doingAt =
    status === "doing"
      ? (normalizeOptionalTimestamp(rawDoingAt) ?? createdAt)
      : null;

  return commitTasksMutationForScope(scope, (targetScope) => {
    const parent = targetScope.tasks.find((t) => t.id === parentId);
    if (!parent) return { ok: false, error: "Parent task no longer exists" };

    const parentCat = resolveCategoryInScope(targetScope, parent.categoryId);
    const cap = checkCategoryCapacity(targetScope, parentCat, 1);
    if (!cap.ok) return cap;

    const sub = {
      id: generateId(),
      title: cleanTitle,
      startDue: startDue || "",
      endDue: endDue || "",
      ...(priority !== "none" ? { priority } : {}),
      createdAt,
      ...(doingAt != null ? { doingAt, actualStartAt: doingAt } : {}),
      ...(status === "done"
        ? { completedAt: createdAt, actualEndAt: createdAt }
        : {}),
      description: normalizeMultiline(description, DESC_MAX),
      status,
      done: status === "done",
      comments: [],
    };
    parent.subs.push(sub);
    return { ok: true, sub };
  });
}

/** Create and persist a subtask under a parent task (only when reorder layout is on unless bypassed). */
export function createSubtask(parentId, params) {
  if (!params?.bypassReorderGuard && !isReorderMode()) {
    return { ok: false, error: "Turn on reorder layout to add subtasks" };
  }
  return createSubtaskInTargetScope(getActiveScope(), parentId, params);
}

/** Create and persist a subtask under `parentId` inside `"main"` or an active workspace ID. */
export function createSubtaskInScope(targetScopeId, parentId, params) {
  const scope =
    targetScopeId && targetScopeId !== "main"
      ? getWorkspacesRef().find((w) => w.id === targetScopeId && !w.archived)
      : getMainScope();
  if (!scope) {
    return { ok: false, error: "Target workspace no longer exists" };
  }
  return createSubtaskInTargetScope(scope, parentId, params);
}

/** Update and persist an existing subtask. */
export function updateSubtask(taskId, subId, updates) {
  return commitTasksMutation(() => {
    const { task, sub } = getSubtaskById(taskId, subId);
    if (!task || !sub) return { ok: false, error: "Subtask no longer exists" };
    return applyCommonItemUpdates(sub, updates, "Enter a subtask name");
  });
}

/** Delete a subtask from its parent task. */
export function deleteSubtask(taskId, subId) {
  return commitTasksMutation(() => {
    const parent = getTaskById(taskId);
    if (!parent) return { ok: false, error: "Parent task no longer exists" };
    const prevLen = parent.subs.length;
    parent.subs = parent.subs.filter((s) => s.id !== subId);
    if (parent.subs.length === prevLen) {
      return { ok: false, error: "Subtask was already deleted" };
    }
    return { ok: true };
  });
}

/** Toggle a subtask's completion checkbox in place (`done` <-> `todo`). */
export function toggleSubtaskDone(taskId, subId, done, nowMs = Date.now()) {
  return mutateItemStatus({
    taskId,
    subId,
    nextStatus: done ? "done" : "todo",
    nowMs,
  });
}

/** Explicitly set and persist a subtask's status (`todo` | `doing` | `done` | `wont-do`). */
export function setSubtaskStatus(taskId, subId, status, nowMs = Date.now()) {
  return mutateItemStatus({ taskId, subId, nextStatus: status, nowMs });
}

/** Cycle a subtask's status (`todo` -> `doing` -> `done` -> `wont-do` -> `todo`) and persist. */
export function cycleSubtaskStatus(taskId, subId, nowMs = Date.now()) {
  return mutateItemStatus({ taskId, subId, cycle: true, nowMs });
}

/** Reorder subtasks under a parent task regardless of timestamps (when reorder layout is on). */
export function reorderSubtasks(taskId, orderedSubIds) {
  if (!isReorderMode()) {
    return { ok: false, error: "Turn on reorder layout to rearrange subtasks" };
  }
  return commitTasksMutation(() => {
    const parent = getTaskById(taskId);
    if (!parent) return { ok: false, error: "Parent task no longer exists" };

    const check = reorderByIds(parent.subs, orderedSubIds);
    if (!check.ok) return check;

    parent.subs = check.reordered;
    return { ok: true };
  });
}

/** Move a subtask to any task (including tasks with zero subtasks) at `targetIndex`. */
export function moveSubtask(sourceTaskId, subId, targetTaskId, targetIndex = null) {
  if (!isReorderMode()) {
    return { ok: false, error: "Turn on reorder layout to move subtasks" };
  }
  let targetCatId = null;
  return commitTasksMutation(
    (scope) => {
      const source = getTaskById(sourceTaskId);
      const target = getTaskById(targetTaskId);
      if (!source || !target) return { ok: false, error: "Task no longer exists" };

      const subIdx = source.subs.findIndex((s) => s.id === subId);
      if (subIdx === -1) return { ok: false, error: "Subtask no longer exists" };

      const candidate = source.subs[subIdx];
      if (sourceTaskId !== targetTaskId) {
        if (source.categoryId !== target.categoryId) {
          const targetCat = resolveCategoryInScope(scope, target.categoryId);
          const cap = checkCategoryCapacity(scope, targetCat, 1);
          if (!cap.ok) return cap;
        }
        const bounds = validateSubtaskAgainstParent(
          target,
          candidate.startDue,
          candidate.endDue,
        );
        if (!bounds.valid) return { ok: false, error: bounds.message };
      }

      const [sub] = source.subs.splice(subIdx, 1);
      insertSubtaskAtIndex(target, sub, targetIndex);
      targetCatId = target.categoryId;
      return { ok: true };
    },
    () => targetCatId,
  );
}

/** Convert a main task with zero subtasks into a subtask of `targetTaskId`. */
export function convertTaskToSubtask(taskId, targetTaskId, targetIndex = null) {
  if (!isReorderMode()) {
    return { ok: false, error: "Turn on reorder layout to move tasks" };
  }
  if (taskId === targetTaskId) {
    return { ok: false, error: "Cannot move a task inside itself" };
  }

  let targetCatId = null;
  return commitTasksMutation(
    (scope) => {
      const taskIdx = scope.tasks.findIndex((t) => t.id === taskId);
      const target = getTaskById(targetTaskId);
      if (taskIdx === -1 || !target) return { ok: false, error: "Task no longer exists" };

      const task = scope.tasks[taskIdx];
      if (Array.isArray(task.subs) && task.subs.length > 0) {
        return {
          ok: false,
          error: "Only tasks without subtasks can become a subtask",
        };
      }

      if (task.categoryId !== target.categoryId) {
        const targetCat = resolveCategoryInScope(scope, target.categoryId);
        const cap = checkCategoryCapacity(scope, targetCat, 1);
        if (!cap.ok) return cap;
      }

      const bounds = validateSubtaskAgainstParent(
        target,
        task.startDue,
        task.endDue,
      );
      if (!bounds.valid) return { ok: false, error: bounds.message };

      scope.tasks.splice(taskIdx, 1);
      const subId = ensureUniqueId(
        task.id,
        new Set(target.subs.map((s) => s.id)),
      );
      const subStatus = normalizeTaskStatus(task.status, task.done);
      const subPriority = normalizeTaskPriority(task.priority);
      const sub = {
        id: subId,
        title: task.title,
        startDue: task.startDue || "",
        endDue: task.endDue || "",
        ...(subPriority !== "none" ? { priority: subPriority } : {}),
        ...(task.autoStartDue && task.startDue && !task.endDue
          ? { autoStartDue: true }
          : {}),
        ...(task.autoPlannedStart && task.startDue
          ? { autoPlannedStart: true }
          : {}),
        ...(task.autoPlannedEnd && task.endDue
          ? { autoPlannedEnd: true }
          : {}),
        ...(task.createdAt != null ? { createdAt: task.createdAt } : {}),
        ...(subStatus === "doing" && task.doingAt != null
          ? { doingAt: task.doingAt }
          : {}),
        ...(subStatus === "done" && task.completedAt != null
          ? { completedAt: task.completedAt }
          : {}),
        ...(task.actualStartAt != null
          ? { actualStartAt: task.actualStartAt }
          : {}),
        ...(subStatus === "done" && task.actualEndAt != null
          ? { actualEndAt: task.actualEndAt }
          : {}),
        description: task.description || "",
        status: subStatus,
        done: subStatus === "done",
        comments: Array.isArray(task.comments) ? task.comments : [],
      };
      insertSubtaskAtIndex(target, sub, targetIndex);
      targetCatId = target.categoryId;
      return { ok: true };
    },
    () => targetCatId,
  );
}

/** Convert a subtask into a main task in `targetCategoryRef` at `targetIndex`. */
export function promoteSubtaskToTask(
  sourceTaskId,
  subId,
  targetCategoryRef,
  targetIndex = null,
) {
  if (!isReorderMode()) {
    return { ok: false, error: "Turn on reorder layout to move subtasks" };
  }
  let targetCatId = null;
  return commitTasksMutation(
    (scope) => {
      const source = getTaskById(sourceTaskId);
      if (!source) return { ok: false, error: "Parent task no longer exists" };

      const subIdx = source.subs.findIndex((s) => s.id === subId);
      if (subIdx === -1) return { ok: false, error: "Subtask no longer exists" };

      const targetCat = resolveCategoryInScope(
        scope,
        targetCategoryRef || source.categoryId,
      );
      if (targetCat.id !== source.categoryId) {
        const cap = checkCategoryCapacity(scope, targetCat, 1);
        if (!cap.ok) return cap;
      }

      const [sub] = source.subs.splice(subIdx, 1);
      const promotedId = ensureUniqueId(
        sub.id,
        new Set(scope.tasks.map((t) => t.id)),
      );
      const taskStatus = normalizeTaskStatus(sub.status, sub.done);
      const taskPriority = normalizeTaskPriority(sub.priority);
      const task = {
        id: promotedId,
        title: sub.title,
        categoryId: targetCat.id,
        category: targetCat.name,
        startDue: sub.startDue || "",
        endDue: sub.endDue || "",
        ...(taskPriority !== "none" ? { priority: taskPriority } : {}),
        ...(sub.autoStartDue && sub.startDue && !sub.endDue
          ? { autoStartDue: true }
          : {}),
        ...(sub.autoPlannedStart && sub.startDue
          ? { autoPlannedStart: true }
          : {}),
        ...(sub.autoPlannedEnd && sub.endDue
          ? { autoPlannedEnd: true }
          : {}),
        ...(sub.createdAt != null ? { createdAt: sub.createdAt } : {}),
        ...(taskStatus === "doing" && sub.doingAt != null
          ? { doingAt: sub.doingAt }
          : {}),
        ...(taskStatus === "done" && sub.completedAt != null
          ? { completedAt: sub.completedAt }
          : {}),
        ...(sub.actualStartAt != null
          ? { actualStartAt: sub.actualStartAt }
          : {}),
        ...(taskStatus === "done" && sub.actualEndAt != null
          ? { actualEndAt: sub.actualEndAt }
          : {}),
        description: sub.description || "",
        status: taskStatus,
        done: taskStatus === "done",
        subs: [],
        comments: Array.isArray(sub.comments) ? sub.comments : [],
      };
      insertTaskAtCategoryIndex(scope, task, targetCat.id, targetIndex);
      targetCatId = targetCat.id;
      return { ok: true };
    },
    () => targetCatId,
  );
}

/* ── Comments & Replies CRUD ─────────────────────────────────────────────── */

function resolveCommentTarget({ taskId, subId = null }) {
  const { item, error } = resolveTaskOrSubtask({ taskId, subId });
  if (!item) return { item: null, error };
  if (!Array.isArray(item.comments)) item.comments = [];
  return { item, error: "" };
}

/** Add a top-level comment or reply on a task or subtask and persist. */
export function addComment({
  taskId,
  subId = null,
  body,
  parentCommentId = null,
}) {
  return commitTasksMutation(() => {
    const { item, error } = resolveCommentTarget({ taskId, subId });
    if (!item) return { ok: false, error };

    const cleanBody = normalizeMultiline(body, COMMENT_MAX);
    if (!cleanBody) return { ok: false, error: "Enter a comment" };

    const entry = {
      id: generateId(),
      author: DEFAULT_AUTHOR,
      body: cleanBody,
      liked: false,
    };

    if (parentCommentId) {
      const parent = item.comments.find((c) => c.id === parentCommentId);
      if (!parent) return { ok: false, error: "Comment no longer exists" };
      if (!Array.isArray(parent.replies)) parent.replies = [];
      parent.replies.push(entry);
      return { ok: true, comment: entry };
    }

    const comment = { ...entry, replies: [] };
    item.comments.push(comment);
    return { ok: true, comment };
  });
}

/** Toggle the heart-like state of a comment or reply on a task or subtask. */
export function toggleCommentLike({
  taskId,
  subId = null,
  commentId,
  parentCommentId = null,
}) {
  return commitTasksMutation(() => {
    const { item, error } = resolveCommentTarget({ taskId, subId });
    if (!item) return { ok: false, error };

    let target = null;
    if (parentCommentId) {
      const parent = item.comments.find((c) => c.id === parentCommentId);
      target = parent?.replies?.find((r) => r.id === commentId) || null;
    } else {
      target = item.comments.find((c) => c.id === commentId) || null;
    }

    if (!target) return { ok: false, error: "Comment no longer exists" };

    target.liked = !target.liked;
    return { ok: true, liked: target.liked };
  });
}

/** Delete a top-level comment or reply from a task or subtask. */
export function deleteItemComment({
  taskId,
  subId = null,
  commentId,
  parentCommentId = null,
}) {
  return commitTasksMutation(() => {
    const { item, error } = resolveCommentTarget({ taskId, subId });
    if (!item) return { ok: false, error };

    if (parentCommentId) {
      const parent = item.comments.find((c) => c.id === parentCommentId);
      if (!parent || !Array.isArray(parent.replies)) {
        return { ok: false, error: "Comment was already deleted" };
      }
      const prevLen = parent.replies.length;
      parent.replies = parent.replies.filter((r) => r.id !== commentId);
      if (parent.replies.length === prevLen) {
        return { ok: false, error: "Reply was already deleted" };
      }
    } else {
      const prevLen = item.comments.length;
      item.comments = item.comments.filter((c) => c.id !== commentId);
      if (item.comments.length === prevLen) {
        return { ok: false, error: "Comment was already deleted" };
      }
    }

    return { ok: true };
  });
}
