/**
 * State & persistence layer backed by localStorage.
 * Starts completely empty (no sample tasks); safely normalizes corrupt data
 * and handles category fallback to "Uncategorized".
 */

import {
  CAT_MAX,
  CATEGORIES_STORAGE_KEY,
  DESC_MAX,
  NAME_MAX,
  TASKS_STORAGE_KEY,
  UNCATEGORIZED_COLOR,
  UNCATEGORIZED_NAME,
} from "./constants.js";
import {
  generateId,
  normalizeMultiline,
  normalizeSingleLine,
  parseLocalInput,
} from "./utils.js";

/** In-memory application state synchronized with localStorage. */
let tasks = [];
let categories = [];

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

/** Persist tasks to localStorage with quota/security error protection. */
function persistTasks() {
  try {
    localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(tasks));
    return { ok: true };
  } catch (err) {
    console.error("Failed to save tasks to localStorage:", err);
    return { ok: false, error: "Could not save changes to device storage" };
  }
}

/** Persist categories to localStorage with quota/security error protection. */
function persistCategories() {
  try {
    localStorage.setItem(CATEGORIES_STORAGE_KEY, JSON.stringify(categories));
    return { ok: true };
  } catch (err) {
    console.error("Failed to save categories to localStorage:", err);
    return { ok: false, error: "Could not save categories to device storage" };
  }
}

/**
 * Load tasks and categories from localStorage on startup.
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
  let reassigned = false;
  for (const t of tasks) {
    if (!catNames.has(t.category)) {
      t.category = UNCATEGORIZED_NAME;
      reassigned = true;
    }
  }
  if (reassigned) persistTasks();
}

export function getTasks() {
  return tasks;
}

export function getCategories() {
  return categories;
}

export function getTaskById(taskId) {
  return tasks.find((t) => t.id === taskId) || null;
}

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
  };
  tasks.push(task);
  const res = persistTasks();
  return { ...res, task };
}

/** Update and persist an existing main task. */
export function updateTask(taskId, updates) {
  const task = getTaskById(taskId);
  if (!task) return { ok: false, error: "Task no longer exists" };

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

/** Create and persist a subtask under a parent task. */
export function createSubtask(parentId, { title, startDue, endDue, description }) {
  const parent = getTaskById(parentId);
  if (!parent) return { ok: false, error: "Parent task no longer exists" };

  const sub = {
    id: generateId(),
    title: normalizeSingleLine(title, NAME_MAX),
    startDue: startDue || "",
    endDue: endDue || "",
    description: normalizeMultiline(description, DESC_MAX),
    done: false,
  };
  parent.subs.push(sub);
  const res = persistTasks();
  return { ...res, sub };
}

/** Update and persist an existing subtask. */
export function updateSubtask(taskId, subId, updates) {
  const { sub } = getSubtaskById(taskId, subId);
  if (!sub) return { ok: false, error: "Subtask no longer exists" };

  if (updates.title !== undefined) {
    sub.title = normalizeSingleLine(updates.title, NAME_MAX);
  }
  if (updates.startDue !== undefined) sub.startDue = updates.startDue || "";
  if (updates.endDue !== undefined) sub.endDue = updates.endDue || "";
  if (updates.description !== undefined) {
    sub.description = normalizeMultiline(updates.description, DESC_MAX);
  }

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
  return persistTasks();
}

/** Toggle a subtask's completion checkbox in place. */
export function toggleSubtaskDone(taskId, subId, done) {
  const { sub } = getSubtaskById(taskId, subId);
  if (!sub) return { ok: false, error: "Subtask not found" };
  sub.done = Boolean(done);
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

  const catRes = persistCategories();
  if (!catRes.ok) return catRes;
  if (movedCount > 0) {
    const taskRes = persistTasks();
    if (!taskRes.ok) return taskRes;
  }
  return { ok: true, movedCount };
}
