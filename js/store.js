/**
 * State & persistence layer backed by localStorage.
 * Starts completely empty (no sample tasks); safely normalizes corrupt data
 * and handles category fallback to "Uncategorized".
 */

import {
  CAT_MAX,
  CATEGORIES_STORAGE_KEY,
  COLLAPSED_CATS_STORAGE_KEY,
  COMMENT_MAX,
  DESC_MAX,
  LAYOUT_LOCKED_STORAGE_KEY,
  NAME_MAX,
  TASKS_STORAGE_KEY,
  UNCATEGORIZED_COLOR,
  UNCATEGORIZED_NAME,
} from "./constants.js";
import {
  dueTime,
  effectiveTaskDueTime,
  generateId,
  isSubtaskTimestampLocked,
  isTaskTimestampLocked,
  normalizeInterleavedOrder,
  normalizeMultiline,
  normalizeSingleLine,
  parseLocalInput,
} from "./utils.js";

/** In-memory application state synchronized with localStorage. */
let tasks = [];
let categories = [];
let layoutLocked = true;
let collapsedCategories = new Set();

/** Check whether a category name matches the reserved fallback category. */
export function isReservedCategory(name) {
  return String(name ?? "").trim().toLowerCase() === UNCATEGORIZED_NAME.toLowerCase();
}

/** Validate and normalize a hex color string, falling back to neutral gray. */
function normalizeColor(hex) {
  return /^#[0-9a-fA-F]{6}$/.test(String(hex ?? ""))
    ? String(hex)
    : UNCATEGORIZED_COLOR;
}

/** Normalize a raw reply object loaded from storage. */
function normalizeReply(raw) {
  if (!raw || typeof raw !== "object") return null;
  const body = normalizeMultiline(raw.body, COMMENT_MAX);
  if (!body) return null;

  return {
    id: typeof raw.id === "string" && raw.id ? raw.id : generateId(),
    author: normalizeSingleLine(raw.author, NAME_MAX) || "You",
    body,
    liked: Boolean(raw.liked),
  };
}

/** Normalize a raw comment object (with optional replies) loaded from storage. */
function normalizeComment(raw) {
  if (!raw || typeof raw !== "object") return null;
  const body = normalizeMultiline(raw.body, COMMENT_MAX);
  if (!body) return null;

  const replies = Array.isArray(raw.replies)
    ? raw.replies.map(normalizeReply).filter(Boolean)
    : [];

  return {
    id: typeof raw.id === "string" && raw.id ? raw.id : generateId(),
    author: normalizeSingleLine(raw.author, NAME_MAX) || "You",
    body,
    liked: Boolean(raw.liked),
    replies,
  };
}

/** Normalize a comment list loaded from storage. */
function normalizeComments(rawList) {
  return Array.isArray(rawList)
    ? rawList.map(normalizeComment).filter(Boolean)
    : [];
}

/** Normalize a raw subtask object loaded from storage. */
function normalizeSubtask(raw) {
  if (!raw || typeof raw !== "object") return null;
  const title = normalizeSingleLine(raw.title, NAME_MAX);
  if (!title) return null;

  const startDue = parseLocalInput(raw.startDue) != null ? raw.startDue : "";
  const endDue = parseLocalInput(raw.endDue) != null ? raw.endDue : "";

  return {
    id: typeof raw.id === "string" && raw.id ? raw.id : generateId(),
    title,
    startDue,
    endDue,
    description: normalizeMultiline(raw.description, DESC_MAX),
    done: Boolean(raw.done),
    comments: normalizeComments(raw.comments),
  };
}

/** Normalize a raw task object loaded from storage. */
function normalizeTask(raw) {
  if (!raw || typeof raw !== "object") return null;
  const title = normalizeSingleLine(raw.title, NAME_MAX);
  if (!title) return null;

  const startDue = parseLocalInput(raw.startDue) != null ? raw.startDue : "";
  const endDue = parseLocalInput(raw.endDue) != null ? raw.endDue : "";
  const category =
    normalizeSingleLine(raw.category, CAT_MAX) || UNCATEGORIZED_NAME;
  const subs = Array.isArray(raw.subs)
    ? raw.subs.map(normalizeSubtask).filter(Boolean)
    : [];

  return {
    id: typeof raw.id === "string" && raw.id ? raw.id : generateId(),
    title,
    category,
    startDue,
    endDue,
    description: normalizeMultiline(raw.description, DESC_MAX),
    done: Boolean(raw.done),
    subs,
    comments: normalizeComments(raw.comments),
  };
}

/** Ensure the reserved "Uncategorized" entry is present and deduplicated. */
function normalizeCategories(rawList) {
  const seen = new Set();
  const result = [];

  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const name = normalizeSingleLine(item.name, CAT_MAX);
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({
        name: isReservedCategory(name) ? UNCATEGORIZED_NAME : name,
        color: isReservedCategory(name)
          ? UNCATEGORIZED_COLOR
          : normalizeColor(item.color),
      });
    }
  }

  // Always keep "Uncategorized" as the safe fallback category at the start.
  if (!seen.has(UNCATEGORIZED_NAME.toLowerCase())) {
    result.unshift({ name: UNCATEGORIZED_NAME, color: UNCATEGORIZED_COLOR });
  }

  return result;
}

/** Write a serialized entry to localStorage with quota/security error protection. */
function persistItem(key, value, label, errorMessage) {
  try {
    localStorage.setItem(key, value);
    return { ok: true };
  } catch (err) {
    console.error(`Failed to save ${label} to localStorage:`, err);
    return { ok: false, error: errorMessage };
  }
}

/** Persist tasks to localStorage. */
function persistTasks() {
  return persistItem(
    TASKS_STORAGE_KEY,
    JSON.stringify(tasks),
    "tasks",
    "Could not save changes to device storage",
  );
}

/** Persist categories to localStorage. */
function persistCategories() {
  return persistItem(
    CATEGORIES_STORAGE_KEY,
    JSON.stringify(categories),
    "categories",
    "Could not save categories to device storage",
  );
}

/** Persist layout lock state to localStorage. */
function persistLayoutLocked() {
  return persistItem(
    LAYOUT_LOCKED_STORAGE_KEY,
    String(layoutLocked),
    "layout lock setting",
    "Could not save layout lock setting",
  );
}

/** Persist collapsed category names to localStorage. */
function persistCollapsedCategories() {
  return persistItem(
    COLLAPSED_CATS_STORAGE_KEY,
    JSON.stringify([...collapsedCategories]),
    "collapsed categories",
    "Could not save category view state",
  );
}

/** Return the indices and task references in `tasks` belonging to `category`. */
function getCategoryTaskSlots(category) {
  const indices = [];
  const items = [];
  for (let i = 0; i < tasks.length; i++) {
    if (tasks[i].category === category) {
      indices.push(i);
      items.push(tasks[i]);
    }
  }
  return { indices, items };
}

/** Normalize chronological order for timestamped tasks in `category` while keeping unscheduled slots. */
function normalizeCategoryTasks(category) {
  const { indices, items } = getCategoryTaskSlots(category);
  const normalized = normalizeInterleavedOrder(items, effectiveTaskDueTime);
  let changed = false;
  for (let i = 0; i < indices.length; i++) {
    if (tasks[indices[i]] !== normalized[i]) {
      tasks[indices[i]] = normalized[i];
      changed = true;
    }
  }
  return changed;
}

/**
 * Insert `item` into `list`:
 * - Unscheduled items append at the end.
 * - Timestamped items insert chronologically among existing timestamped items
 *   (or at the top if no timestamped items exist yet).
 */
function insertIntoOrderedList(list, item, getTime) {
  const next = [...list];
  const t = getTime(item);
  if (t === Infinity) {
    // Unscheduled items always append at the end of the list.
    next.push(item);
    return next;
  }

  // Locate the insertion slot among existing scheduled items without disturbing unscheduled gaps.
  let firstLaterIdx = -1;
  let lastLockedIdx = -1;
  for (let i = 0; i < next.length; i++) {
    const curTime = getTime(next[i]);
    if (curTime < Infinity) {
      lastLockedIdx = i;
      if (firstLaterIdx === -1 && curTime > t) {
        firstLaterIdx = i;
      }
    }
  }

  if (lastLockedIdx === -1) {
    // No scheduled items yet: place the first scheduled item at the top.
    next.unshift(item);
  } else if (firstLaterIdx !== -1) {
    // Insert right before the first scheduled item that occurs later.
    next.splice(firstLaterIdx, 0, item);
  } else {
    // Latest scheduled item so far: insert immediately after the last scheduled item.
    next.splice(lastLockedIdx + 1, 0, item);
  }
  return next;
}

/** Insert a main task into `tasks` respecting its category's interleaved order. */
function insertTaskIntoCategory(task) {
  const { items } = getCategoryTaskSlots(task.category);
  const t = effectiveTaskDueTime(task);
  if (t === Infinity || items.length === 0) {
    tasks.push(task);
    return;
  }

  // Determine the relative slot inside this category, then splice before its next sibling in `tasks`.
  const nextItems = insertIntoOrderedList(items, task, effectiveTaskDueTime);
  const pos = nextItems.indexOf(task);
  if (pos >= items.length) {
    tasks.push(task);
    return;
  }
  const anchorIdx = tasks.indexOf(items[pos]);
  if (anchorIdx === -1) {
    tasks.push(task);
  } else {
    tasks.splice(anchorIdx, 0, task);
  }
}

/** Reposition or re-normalize a task within its category when its timestamp lock state changes. */
function syncTaskOrderAfterTimestampChange(task, prevLocked) {
  const nextLocked = isTaskTimestampLocked(task);
  if (!prevLocked && nextLocked) {
    // Newly scheduled task moves out of its unscheduled slot into chronological position.
    tasks = tasks.filter((t) => t.id !== task.id);
    insertTaskIntoCategory(task);
  } else if (nextLocked) {
    // Already scheduled task re-sorts across existing scheduled slots in the category.
    normalizeCategoryTasks(task.category);
  }
}

/** Verify timestamped items keep their exact relative chronological sequence. */
function hasSameLockedSequence(beforeList, afterList, getTime) {
  const lockedBefore = beforeList.filter((item) => getTime(item) < Infinity);
  const lockedAfter = afterList.filter((item) => getTime(item) < Infinity);
  if (lockedBefore.length !== lockedAfter.length) return false;
  return lockedBefore.every((item, idx) => item.id === lockedAfter[idx].id);
}

/**
 * Validate a proposed ID ordering against `items` and rewrite via `onApply(reordered)`.
 * Ensures a 1-to-1 match and that timestamped items stay in chronological order.
 */
function reorderWithLockCheck(items, orderedIds, getTime) {
  if (!Array.isArray(orderedIds) || orderedIds.length !== items.length) {
    return { ok: false, error: "Invalid item order" };
  }
  const byId = new Map(items.map((item) => [item.id, item]));
  const seen = new Set();
  const reordered = [];

  for (const id of orderedIds) {
    if (seen.has(id) || !byId.has(id)) {
      return { ok: false, error: "Invalid item order" };
    }
    seen.add(id);
    reordered.push(byId.get(id));
  }

  if (!hasSameLockedSequence(items, reordered, getTime)) {
    return { ok: false, error: "Timestamped items must keep chronological order" };
  }

  return { ok: true, reordered };
}

/**
 * Load tasks, categories, lock state, and collapsed sections from localStorage.
 * Recovers gracefully from malformed JSON and never injects sample tasks.
 */
export function loadState() {
  try {
    const rawTasks = JSON.parse(localStorage.getItem(TASKS_STORAGE_KEY));
    tasks = Array.isArray(rawTasks)
      ? rawTasks.map(normalizeTask).filter(Boolean)
      : [];
  } catch {
    tasks = [];
  }

  try {
    const rawCats = JSON.parse(localStorage.getItem(CATEGORIES_STORAGE_KEY));
    categories = normalizeCategories(rawCats);
  } catch {
    categories = normalizeCategories([]);
  }

  // Ensure any task referencing a removed category still maps cleanly.
  const catNames = new Set(categories.map((c) => c.name));
  let tasksChanged = false;
  for (const t of tasks) {
    if (!catNames.has(t.category)) {
      t.category = UNCATEGORIZED_NAME;
      tasksChanged = true;
    }
    const normalizedSubs = normalizeInterleavedOrder(t.subs, dueTime);
    if (normalizedSubs.some((sub, i) => sub !== t.subs[i])) {
      t.subs = normalizedSubs;
      tasksChanged = true;
    }
  }

  const seenCats = new Set();
  for (const t of tasks) {
    if (!seenCats.has(t.category)) {
      seenCats.add(t.category);
      if (normalizeCategoryTasks(t.category)) {
        tasksChanged = true;
      }
    }
  }
  if (tasksChanged) persistTasks();

  // Default Lock layout to ON on a fresh browser session.
  try {
    layoutLocked = localStorage.getItem(LAYOUT_LOCKED_STORAGE_KEY) !== "false";
  } catch {
    layoutLocked = true;
  }

  try {
    const rawCollapsed = JSON.parse(
      localStorage.getItem(COLLAPSED_CATS_STORAGE_KEY),
    );
    collapsedCategories = new Set(
      Array.isArray(rawCollapsed)
        ? rawCollapsed.filter((name) => typeof name === "string" && catNames.has(name))
        : [],
    );
  } catch {
    collapsedCategories = new Set();
  }
}

/** Return whether drag-reordering and subtask creation are currently locked. */
export function isLayoutLocked() {
  return layoutLocked;
}

/** Set and persist the layout lock state. */
export function setLayoutLocked(locked) {
  layoutLocked = Boolean(locked);
  return persistLayoutLocked();
}

/** Return whether a category section is currently collapsed in the list view. */
export function isCategoryCollapsed(categoryName) {
  return collapsedCategories.has(categoryName);
}

/** Toggle and persist the collapsed state for a category section. */
export function toggleCategoryCollapsed(categoryName) {
  if (collapsedCategories.has(categoryName)) {
    collapsedCategories.delete(categoryName);
  } else {
    collapsedCategories.add(categoryName);
  }
  return persistCollapsedCategories();
}

/** Ensure a category section is expanded (used when adding or moving a task into it). */
function expandCategory(categoryName) {
  if (!collapsedCategories.has(categoryName)) return { ok: true };
  collapsedCategories.delete(categoryName);
  return persistCollapsedCategories();
}

/** Return the in-memory list of all tasks. */
export function getTasks() {
  return tasks;
}

/** Return the in-memory list of all categories (including "Uncategorized"). */
export function getCategories() {
  return categories;
}

/** Find a main task by ID, or return null if missing. */
export function getTaskById(taskId) {
  return tasks.find((t) => t.id === taskId) || null;
}

/** Look up both a parent task and one of its subtasks by ID. */
export function getSubtaskById(taskId, subId) {
  const task = getTaskById(taskId);
  if (!task) return { task: null, sub: null };
  const sub = task.subs.find((s) => s.id === subId) || null;
  return { task, sub };
}

/** Resolve the accent hex color for a category name. */
export function getCategoryColor(categoryName) {
  const found = categories.find((c) => c.name === categoryName);
  return found ? found.color : UNCATEGORIZED_COLOR;
}

/** Create and persist a new main task. */
export function createTask({ title, category, startDue, endDue, description }) {
  const safeCat = categories.some((c) => c.name === category)
    ? category
    : UNCATEGORIZED_NAME;
  const task = {
    id: generateId(),
    title: normalizeSingleLine(title, NAME_MAX),
    category: safeCat,
    startDue: startDue || "",
    endDue: endDue || "",
    description: normalizeMultiline(description, DESC_MAX),
    done: false,
    subs: [],
    comments: [],
  };
  insertTaskIntoCategory(task);
  expandCategory(safeCat);
  const res = persistTasks();
  return { ...res, task };
}

/** Update and persist an existing main task. */
export function updateTask(taskId, updates) {
  const task = getTaskById(taskId);
  if (!task) return { ok: false, error: "Task no longer exists" };

  const prevCat = task.category;
  const prevLocked = isTaskTimestampLocked(task);

  if (updates.title !== undefined) {
    task.title = normalizeSingleLine(updates.title, NAME_MAX);
  }
  if (updates.category !== undefined) {
    task.category = categories.some((c) => c.name === updates.category)
      ? updates.category
      : UNCATEGORIZED_NAME;
  }
  if (updates.startDue !== undefined) task.startDue = updates.startDue || "";
  if (updates.endDue !== undefined) task.endDue = updates.endDue || "";
  if (updates.description !== undefined) {
    task.description = normalizeMultiline(updates.description, DESC_MAX);
  }

  if (task.category !== prevCat) {
    tasks = tasks.filter((t) => t.id !== task.id);
    insertTaskIntoCategory(task);
    expandCategory(task.category);
  } else {
    syncTaskOrderAfterTimestampChange(task, prevLocked);
  }

  return persistTasks();
}

/** Delete a main task (and all its nested subtasks). */
export function deleteTask(taskId) {
  const prevLen = tasks.length;
  tasks = tasks.filter((t) => t.id !== taskId);
  if (tasks.length === prevLen) {
    return { ok: false, error: "Task was already deleted" };
  }
  return persistTasks();
}

/** Toggle a main task's completion checkbox in place. */
export function toggleTaskDone(taskId, done) {
  const task = getTaskById(taskId);
  if (!task) return { ok: false, error: "Task not found" };
  task.done = Boolean(done);
  return persistTasks();
}

/** Reorder tasks within a category (only permitted when layout is unlocked). */
export function reorderTasksInCategory(category, orderedTaskIds) {
  if (layoutLocked) return { ok: false, error: "Unlock layout to rearrange tasks" };
  const { indices, items } = getCategoryTaskSlots(category);
  const normalizedItems = normalizeInterleavedOrder(items, effectiveTaskDueTime);
  const check = reorderWithLockCheck(
    normalizedItems,
    orderedTaskIds,
    effectiveTaskDueTime,
  );
  if (!check.ok) return check;

  for (let i = 0; i < indices.length; i++) {
    tasks[indices[i]] = check.reordered[i];
  }
  return persistTasks();
}

/** Create and persist a subtask under a parent task (only when layout is unlocked). */
export function createSubtask(parentId, { title, startDue, endDue, description }) {
  if (layoutLocked) {
    return { ok: false, error: "Unlock layout to add subtasks" };
  }
  const parent = getTaskById(parentId);
  if (!parent) return { ok: false, error: "Parent task no longer exists" };

  const parentWasLocked = isTaskTimestampLocked(parent);
  const sub = {
    id: generateId(),
    title: normalizeSingleLine(title, NAME_MAX),
    startDue: startDue || "",
    endDue: endDue || "",
    description: normalizeMultiline(description, DESC_MAX),
    done: false,
    comments: [],
  };
  parent.subs = insertIntoOrderedList(parent.subs, sub, dueTime);
  syncTaskOrderAfterTimestampChange(parent, parentWasLocked);

  const res = persistTasks();
  return { ...res, sub };
}

/** Update and persist an existing subtask. */
export function updateSubtask(taskId, subId, updates) {
  const { task, sub } = getSubtaskById(taskId, subId);
  if (!task || !sub) return { ok: false, error: "Subtask no longer exists" };

  const prevSubLocked = isSubtaskTimestampLocked(sub);
  const prevTaskLocked = isTaskTimestampLocked(task);

  if (updates.title !== undefined) {
    sub.title = normalizeSingleLine(updates.title, NAME_MAX);
  }
  if (updates.startDue !== undefined) sub.startDue = updates.startDue || "";
  if (updates.endDue !== undefined) sub.endDue = updates.endDue || "";
  if (updates.description !== undefined) {
    sub.description = normalizeMultiline(updates.description, DESC_MAX);
  }

  const nextSubLocked = isSubtaskTimestampLocked(sub);
  if (!prevSubLocked && nextSubLocked) {
    task.subs = task.subs.filter((s) => s.id !== sub.id);
    task.subs = insertIntoOrderedList(task.subs, sub, dueTime);
  } else if (nextSubLocked) {
    task.subs = normalizeInterleavedOrder(task.subs, dueTime);
  }

  syncTaskOrderAfterTimestampChange(task, prevTaskLocked);

  return persistTasks();
}

/** Delete a subtask from its parent task. */
export function deleteSubtask(taskId, subId) {
  const parent = getTaskById(taskId);
  if (!parent) return { ok: false, error: "Parent task no longer exists" };
  const prevLen = parent.subs.length;
  parent.subs = parent.subs.filter((s) => s.id !== subId);
  if (parent.subs.length === prevLen) {
    return { ok: false, error: "Subtask was already deleted" };
  }
  if (isTaskTimestampLocked(parent)) {
    normalizeCategoryTasks(parent.category);
  }
  return persistTasks();
}

/** Toggle a subtask's completion checkbox in place. */
export function toggleSubtaskDone(taskId, subId, done) {
  const { sub } = getSubtaskById(taskId, subId);
  if (!sub) return { ok: false, error: "Subtask not found" };
  sub.done = Boolean(done);
  return persistTasks();
}

/** Reorder subtasks under a parent task (only permitted when layout is unlocked). */
export function reorderSubtasks(taskId, orderedSubIds) {
  if (layoutLocked) return { ok: false, error: "Unlock layout to rearrange subtasks" };
  const parent = getTaskById(taskId);
  if (!parent) return { ok: false, error: "Parent task no longer exists" };

  const normalizedSubs = normalizeInterleavedOrder(parent.subs, dueTime);
  const check = reorderWithLockCheck(normalizedSubs, orderedSubIds, dueTime);
  if (!check.ok) return check;

  parent.subs = check.reordered;
  return persistTasks();
}

/** Resolve the owning task or subtask for comment mutations. */
function resolveCommentTarget({ taskId, subId = null }) {
  if (subId) {
    const { task, sub } = getSubtaskById(taskId, subId);
    if (!task || !sub) return { item: null, error: "Subtask no longer exists" };
    if (!Array.isArray(sub.comments)) sub.comments = [];
    return { item: sub, error: "" };
  }
  const task = getTaskById(taskId);
  if (!task) return { item: null, error: "Task no longer exists" };
  if (!Array.isArray(task.comments)) task.comments = [];
  return { item: task, error: "" };
}

/** Add a top-level comment or reply on a task or subtask and persist. */
export function addComment({
  taskId,
  subId = null,
  body,
  parentCommentId = null,
}) {
  const { item, error } = resolveCommentTarget({ taskId, subId });
  if (!item) return { ok: false, error };

  const cleanBody = normalizeMultiline(body, COMMENT_MAX);
  if (!cleanBody) return { ok: false, error: "Enter a comment" };

  const entry = {
    id: generateId(),
    author: "You",
    body: cleanBody,
    liked: false,
  };

  if (parentCommentId) {
    const parent = item.comments.find((c) => c.id === parentCommentId);
    if (!parent) return { ok: false, error: "Comment no longer exists" };
    if (!Array.isArray(parent.replies)) parent.replies = [];
    parent.replies.push(entry);
    const res = persistTasks();
    return { ...res, comment: entry };
  }

  const comment = { ...entry, replies: [] };
  item.comments.push(comment);
  const res = persistTasks();
  return { ...res, comment };
}

/** Toggle the heart-like state of a comment or reply on a task or subtask. */
export function toggleCommentLike({
  taskId,
  subId = null,
  commentId,
  parentCommentId = null,
}) {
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
  const res = persistTasks();
  return { ...res, liked: target.liked };
}

/** Delete a top-level comment or reply from a task or subtask. */
export function deleteItemComment({
  taskId,
  subId = null,
  commentId,
  parentCommentId = null,
}) {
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

  return persistTasks();
}

/** Add a new custom category if it does not already exist (case-insensitive). */
export function addCategory(rawName, color) {
  const name = normalizeSingleLine(rawName, CAT_MAX);
  if (!name) return { ok: false, error: "Enter a category name" };

  const existing = categories.find(
    (c) => c.name.toLowerCase() === name.toLowerCase(),
  );
  if (existing) {
    return { ok: false, duplicate: existing, error: "Category already exists" };
  }

  const category = { name, color: normalizeColor(color) };
  categories.push(category);
  const res = persistCategories();
  return { ...res, category };
}

/** Update the color of an existing custom category. */
export function updateCategoryColor(name, color) {
  if (isReservedCategory(name)) return { ok: false };
  const cat = categories.find((c) => c.name === name);
  if (!cat) return { ok: false };
  cat.color = normalizeColor(color);
  return persistCategories();
}

/**
 * Delete a custom category and reassign any affected tasks to "Uncategorized".
 */
export function deleteCategory(name) {
  if (isReservedCategory(name)) {
    return { ok: false, error: `"${UNCATEGORIZED_NAME}" cannot be deleted` };
  }

  categories = categories.filter((c) => c.name !== name);
  let movedCount = 0;
  for (const t of tasks) {
    if (t.category === name) {
      t.category = UNCATEGORIZED_NAME;
      movedCount++;
    }
  }

  if (collapsedCategories.delete(name)) {
    persistCollapsedCategories();
  }

  const catRes = persistCategories();
  if (!catRes.ok) return catRes;
  if (movedCount > 0) {
    normalizeCategoryTasks(UNCATEGORIZED_NAME);
    const taskRes = persistTasks();
    if (!taskRes.ok) return taskRes;
  }
  return { ok: true, movedCount };
}
