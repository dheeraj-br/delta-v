/**
 * State & persistence layer backed by localStorage.
 * Starts completely empty (no sample tasks); safely normalizes corrupt data,
 * segregates tasks/categories/reorder state per workspace, and handles category
 * fallback to "Uncategorized".
 */

import {
  CAT_MAX,
  CATEGORIES_STORAGE_KEY,
  COLLAPSED_CATS_STORAGE_KEY,
  COMMENT_MAX,
  COUNTDOWNS_STORAGE_KEY,
  DEFAULT_AUTHOR,
  DESC_MAX,
  HABIT_DEFAULT_COLOR,
  HABIT_STATUS_CYCLE,
  HABITS_STORAGE_KEY,
  MEMENTO_BOUNDS,
  MEMENTO_CONFIG_STORAGE_KEY,
  MEMENTO_DEFAULTS,
  NAME_MAX,
  REORDER_LAYOUT_STORAGE_KEY,
  STORAGE_KEYS,
  TASK_STATUS_CYCLE,
  TASKS_STORAGE_KEY,
  UNCATEGORIZED_COLOR,
  UNCATEGORIZED_NAME,
  WORKSPACES_STORAGE_KEY,
} from "./constants.js";
import {
  generateId,
  normalizeMultiline,
  normalizeSingleLine,
  normalizeTaskStatus,
  parseLocalInput,
  parseTaskStatus,
  toDayStr,
  validateSubtaskAgainstParent,
} from "./utils.js";

/** Create a clean empty todo-list state scope (used for main list and each workspace). */
function createDefaultScope() {
  return {
    tasks: [],
    categories: normalizeCategories([]),
    reorderMode: false,
    collapsedCategories: new Set(),
  };
}

/** In-memory application state synchronized with localStorage. */
let mainScope = createDefaultScope();
let workspaces = [];
let activeWorkspaceId = null;
let mementoConfig = { ...MEMENTO_DEFAULTS };
let habits = [];
let countdowns = [];

/** Return the active state scope (main list or currently open workspace). */
function getActiveScope() {
  if (activeWorkspaceId) {
    const ws = workspaces.find((w) => w.id === activeWorkspaceId);
    if (ws) return ws;
  }
  return mainScope;
}

/** Check whether a category name matches the reserved fallback category. */
export function isReservedCategory(name) {
  return String(name ?? "").trim().toLowerCase() === UNCATEGORIZED_NAME.toLowerCase();
}

/** Validate and normalize a `#RRGGBB` hex color string, falling back when invalid. */
function normalizeHexColor(hex, fallback = UNCATEGORIZED_COLOR) {
  return /^#[0-9a-fA-F]{6}$/.test(String(hex ?? ""))
    ? String(hex)
    : fallback;
}

/** Ensure every loaded entity has a unique non-empty ID within `seenIds`. */
function ensureUniqueId(rawId, seenIds) {
  let id = typeof rawId === "string" && rawId ? rawId : generateId();
  while (seenIds.has(id)) {
    id = generateId();
  }
  seenIds.add(id);
  return id;
}

/** Normalize a raw reply object loaded from storage. */
function normalizeReply(raw, seenIds) {
  if (!raw || typeof raw !== "object") return null;
  const body = normalizeMultiline(raw.body, COMMENT_MAX);
  if (!body) return null;

  return {
    id: ensureUniqueId(raw.id, seenIds),
    author: normalizeSingleLine(raw.author, NAME_MAX) || DEFAULT_AUTHOR,
    body,
    liked: Boolean(raw.liked),
  };
}

/** Normalize a raw comment object (with optional replies) loaded from storage. */
function normalizeComment(raw, seenIds) {
  if (!raw || typeof raw !== "object") return null;
  const body = normalizeMultiline(raw.body, COMMENT_MAX);
  if (!body) return null;

  const replyIds = new Set();
  const replies = Array.isArray(raw.replies)
    ? raw.replies.map((r) => normalizeReply(r, replyIds)).filter(Boolean)
    : [];

  return {
    id: ensureUniqueId(raw.id, seenIds),
    author: normalizeSingleLine(raw.author, NAME_MAX) || DEFAULT_AUTHOR,
    body,
    liked: Boolean(raw.liked),
    replies,
  };
}

/** Normalize a comment list loaded from storage. */
function normalizeComments(rawList) {
  const commentIds = new Set();
  return Array.isArray(rawList)
    ? rawList.map((c) => normalizeComment(c, commentIds)).filter(Boolean)
    : [];
}

/** Normalize a raw subtask object loaded from storage. */
function normalizeSubtask(raw, seenSubIds) {
  if (!raw || typeof raw !== "object") return null;
  const title = normalizeSingleLine(raw.title, NAME_MAX);
  if (!title) return null;

  const startDue = parseLocalInput(raw.startDue) != null ? raw.startDue : "";
  const endDue = parseLocalInput(raw.endDue) != null ? raw.endDue : "";
  const status = normalizeTaskStatus(raw.status, raw.done);

  return {
    id: ensureUniqueId(raw.id, seenSubIds),
    title,
    startDue,
    endDue,
    description: normalizeMultiline(raw.description, DESC_MAX),
    status,
    done: status === "done",
    comments: normalizeComments(raw.comments),
  };
}

/** Normalize a raw task object loaded from storage. */
function normalizeTask(raw, seenTaskIds) {
  if (!raw || typeof raw !== "object") return null;
  const title = normalizeSingleLine(raw.title, NAME_MAX);
  if (!title) return null;

  const startDue = parseLocalInput(raw.startDue) != null ? raw.startDue : "";
  const endDue = parseLocalInput(raw.endDue) != null ? raw.endDue : "";
  const category =
    normalizeSingleLine(raw.category, CAT_MAX) || UNCATEGORIZED_NAME;
  const subIds = new Set();
  const subs = Array.isArray(raw.subs)
    ? raw.subs.map((s) => normalizeSubtask(s, subIds)).filter(Boolean)
    : [];
  const status = normalizeTaskStatus(raw.status, raw.done);

  return {
    id: ensureUniqueId(raw.id, seenTaskIds),
    title,
    category,
    startDue,
    endDue,
    description: normalizeMultiline(raw.description, DESC_MAX),
    status,
    done: status === "done",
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
          : normalizeHexColor(item.color),
      });
    }
  }

  // Always keep "Uncategorized" as the safe fallback category at the start.
  if (!seen.has(UNCATEGORIZED_NAME.toLowerCase())) {
    result.unshift({ name: UNCATEGORIZED_NAME, color: UNCATEGORIZED_COLOR });
  }

  return result;
}

/** Normalize tasks, categories, reorder mode, and collapsed sections for a single scope. */
function normalizeScopeData({ rawTasks, rawCats, rawReorder, rawCollapsed }) {
  let tasksList;
  try {
    const parsed = typeof rawTasks === "string" ? JSON.parse(rawTasks) : rawTasks;
    const taskIds = new Set();
    tasksList = Array.isArray(parsed)
      ? parsed.map((t) => normalizeTask(t, taskIds)).filter(Boolean)
      : [];
  } catch {
    tasksList = [];
  }

  let catsList;
  try {
    const parsed = typeof rawCats === "string" ? JSON.parse(rawCats) : rawCats;
    catsList = normalizeCategories(parsed);
  } catch {
    catsList = normalizeCategories([]);
  }

  // Ensure any task referencing a removed category still maps cleanly.
  const catNames = new Set(catsList.map((c) => c.name));
  let tasksChanged = false;
  for (const t of tasksList) {
    if (!catNames.has(t.category)) {
      t.category = UNCATEGORIZED_NAME;
      tasksChanged = true;
    }
  }

  let collapsedSet;
  try {
    const parsed =
      typeof rawCollapsed === "string" ? JSON.parse(rawCollapsed) : rawCollapsed;
    collapsedSet = new Set(
      Array.isArray(parsed)
        ? parsed.filter((name) => typeof name === "string" && catNames.has(name))
        : [],
    );
  } catch {
    collapsedSet = new Set();
  }

  return {
    scope: {
      tasks: tasksList,
      categories: catsList,
      reorderMode: rawReorder === true || rawReorder === "true",
      collapsedCategories: collapsedSet,
    },
    tasksChanged,
  };
}

/** Normalize a raw workspace object (with its segregated todo list) loaded from storage. */
function normalizeWorkspace(raw, seenWorkspaceIds) {
  if (!raw || typeof raw !== "object") return null;
  const name = normalizeSingleLine(raw.name, NAME_MAX);
  if (!name) return null;

  const { scope } = normalizeScopeData({
    rawTasks: raw.tasks,
    rawCats: raw.categories,
    rawReorder: raw.reorderMode,
    rawCollapsed: raw.collapsedCategories,
  });

  return {
    id: ensureUniqueId(raw.id, seenWorkspaceIds),
    name,
    ...scope,
  };
}

/** Convert a workspace scope into a JSON-serializable object. */
function serializeWorkspace(ws) {
  return {
    id: ws.id,
    name: ws.name,
    tasks: ws.tasks,
    categories: ws.categories,
    reorderMode: ws.reorderMode,
    collapsedCategories: [...ws.collapsedCategories],
  };
}

/** Restore an array of workspaces from a serialized snapshot string. */
function restoreWorkspacesSnapshot(jsonStr) {
  const rawList = JSON.parse(jsonStr);
  workspaces = rawList.map((raw) => ({
    id: raw.id,
    name: raw.name,
    ...normalizeScopeData({
      rawTasks: raw.tasks,
      rawCats: raw.categories,
      rawReorder: raw.reorderMode,
      rawCollapsed: raw.collapsedCategories,
    }).scope,
  }));
}

/** Validate a YYYY-MM-DD local calendar day key. */
function isValidHabitDateKey(key) {
  return (
    typeof key === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(key) &&
    parseLocalInput(`${key}T12:00`) != null
  );
}

/** Validate and normalize a hex color string for habit chains. */
function normalizeHabitColor(hex) {
  return normalizeHexColor(hex, HABIT_DEFAULT_COLOR);
}

/** Normalize a raw habit day status value (`"done" | "skipped" | "wont" | null`). */
function normalizeHabitStatus(val) {
  if (val === true || val === "done") return "done";
  if (val === "skipped" || val === "wont") return val;
  return null;
}

/** Normalize a habit's `done` day-status map. */
function normalizeHabitDoneMap(rawDone) {
  if (!rawDone || typeof rawDone !== "object" || Array.isArray(rawDone)) {
    return {};
  }
  const clean = {};
  for (const [key, val] of Object.entries(rawDone)) {
    if (!isValidHabitDateKey(key)) continue;
    const status = normalizeHabitStatus(val);
    if (status) clean[key] = status;
  }
  return clean;
}

/** Normalize a raw habit chain entry loaded from storage or backups. */
function normalizeHabit(raw, seenHabitIds) {
  if (!raw || typeof raw !== "object") return null;
  const name = normalizeSingleLine(raw.name, NAME_MAX);
  if (!name) return null;

  return {
    id: ensureUniqueId(raw.id, seenHabitIds),
    name,
    color: normalizeHabitColor(raw.color),
    done: normalizeHabitDoneMap(raw.done),
  };
}

/** Convert a habit chain into a JSON-serializable object. */
function serializeHabit(habit) {
  return {
    id: habit.id,
    name: habit.name,
    color: habit.color,
    done: { ...(habit.done || {}) },
  };
}

/** Restore the habits array from a serialized snapshot string. */
function restoreHabitsSnapshot(jsonStr) {
  const rawList = JSON.parse(jsonStr);
  habits = rawList.map((raw) => ({
    id: raw.id,
    name: raw.name,
    color: normalizeHabitColor(raw.color),
    done: normalizeHabitDoneMap(raw.done),
  }));
}

/** Normalize a raw countdown entry loaded from storage or backups. */
function normalizeCountdown(raw, seenCountdownIds) {
  if (!raw || typeof raw !== "object") return null;
  const title = normalizeSingleLine(raw.title, NAME_MAX);
  if (!title) return null;
  const targetAt =
    parseLocalInput(raw.targetAt) != null ? raw.targetAt : "";
  if (!targetAt) return null;

  return {
    id: ensureUniqueId(raw.id, seenCountdownIds),
    title,
    targetAt,
  };
}

/** Convert a countdown into a JSON-serializable object. */
function serializeCountdown(countdown) {
  return {
    id: countdown.id,
    title: countdown.title,
    targetAt: countdown.targetAt,
  };
}

/** Restore the countdowns array from a serialized snapshot string. */
function restoreCountdownsSnapshot(jsonStr) {
  const rawList = JSON.parse(jsonStr);
  countdowns = rawList.map((raw) => ({
    id: raw.id,
    title: raw.title,
    targetAt: raw.targetAt,
  }));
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

/** Persist main tasks to localStorage. */
function persistMainTasks() {
  return persistItem(
    TASKS_STORAGE_KEY,
    JSON.stringify(mainScope.tasks),
    "tasks",
    "Could not save changes to device storage",
  );
}

/** Persist main categories to localStorage. */
function persistMainCategories() {
  return persistItem(
    CATEGORIES_STORAGE_KEY,
    JSON.stringify(mainScope.categories),
    "categories",
    "Could not save categories to device storage",
  );
}

/** Persist main reorder layout state to localStorage. */
function persistMainReorderMode() {
  return persistItem(
    REORDER_LAYOUT_STORAGE_KEY,
    String(mainScope.reorderMode),
    "reorder layout setting",
    "Could not save reorder layout setting",
  );
}

/** Persist main collapsed category names to localStorage. */
function persistMainCollapsedCategories() {
  return persistItem(
    COLLAPSED_CATS_STORAGE_KEY,
    JSON.stringify([...mainScope.collapsedCategories]),
    "collapsed categories",
    "Could not save category view state",
  );
}

/** Normalize Memento mori birth year and expectancy loaded from storage or backups. */
function normalizeMementoConfig(raw) {
  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ...MEMENTO_DEFAULTS };
  }

  const normalizeBoundedInt = (value, bounds, fallback) => {
    if (!Number.isFinite(value)) return fallback;
    return Math.min(bounds.max, Math.max(bounds.min, Math.round(value)));
  };

  return {
    birthYear: normalizeBoundedInt(
      parsed.birthYear,
      MEMENTO_BOUNDS.birthYear,
      MEMENTO_DEFAULTS.birthYear,
    ),
    lifeExpectancy: normalizeBoundedInt(
      parsed.lifeExpectancy,
      MEMENTO_BOUNDS.lifeExpectancy,
      MEMENTO_DEFAULTS.lifeExpectancy,
    ),
  };
}

/** Persist Memento mori configuration to localStorage. */
function persistMementoConfig() {
  return persistItem(
    MEMENTO_CONFIG_STORAGE_KEY,
    JSON.stringify(mementoConfig),
    "memento mori settings",
    "Could not save Memento mori settings to device storage",
  );
}

/** Persist all workspaces (and their segregated todo data) to localStorage. */
function persistWorkspaces() {
  return persistItem(
    WORKSPACES_STORAGE_KEY,
    JSON.stringify(workspaces.map(serializeWorkspace)),
    "workspaces",
    "Could not save workspaces to device storage",
  );
}

/** Persist all habit chains to localStorage. */
function persistHabits() {
  return persistItem(
    HABITS_STORAGE_KEY,
    JSON.stringify(habits.map(serializeHabit)),
    "habit chains",
    "Could not save habit chains to device storage",
  );
}

/** Persist all countdowns to localStorage. */
function persistCountdowns() {
  return persistItem(
    COUNTDOWNS_STORAGE_KEY,
    JSON.stringify(countdowns.map(serializeCountdown)),
    "countdowns",
    "Could not save countdowns to device storage",
  );
}

function persistScopeTasks(scope) {
  return scope === mainScope ? persistMainTasks() : persistWorkspaces();
}

function persistScopeCategories(scope) {
  return scope === mainScope ? persistMainCategories() : persistWorkspaces();
}

function persistScopeReorderMode(scope) {
  return scope === mainScope ? persistMainReorderMode() : persistWorkspaces();
}

function persistScopeCollapsedCategories(scope) {
  return scope === mainScope
    ? persistMainCollapsedCategories()
    : persistWorkspaces();
}

/** Execute a task mutation atomically on the active scope, rolling back if persistence fails. */
function commitTasksMutation(mutate, getExpandCat = null) {
  const scope = getActiveScope();
  const prevTasksJson = JSON.stringify(scope.tasks);
  const outcome = mutate(scope);
  if (!outcome.ok) {
    scope.tasks = JSON.parse(prevTasksJson);
    return outcome;
  }

  const res = persistScopeTasks(scope);
  if (!res.ok) {
    scope.tasks = JSON.parse(prevTasksJson);
    return res;
  }

  const expandCat = getExpandCat ? getExpandCat(outcome) : null;
  if (expandCat) {
    expandCategory(expandCat);
  }
  return { ...outcome, ...res };
}

/** Execute a category mutation atomically on the active scope, rolling back if persistence fails. */
function commitCategoriesMutation(mutate) {
  const scope = getActiveScope();
  const prevCatsJson = JSON.stringify(scope.categories);
  const outcome = mutate(scope);
  if (!outcome.ok) {
    scope.categories = JSON.parse(prevCatsJson);
    return outcome;
  }

  const res = persistScopeCategories(scope);
  if (!res.ok) {
    scope.categories = JSON.parse(prevCatsJson);
    return res;
  }
  return { ...outcome, ...res };
}

/** Execute a collection mutation atomically, restoring the prior snapshot on failure. */
function commitSnapshotMutation({ snapshot, restore, persist, mutate }) {
  const prevJson = snapshot();
  const outcome = mutate();
  if (!outcome.ok) {
    restore(prevJson);
    return outcome;
  }

  const res = persist();
  if (!res.ok) {
    restore(prevJson);
    return res;
  }
  return { ...outcome, ...res };
}

/** Execute a workspace mutation atomically, rolling back in-memory state if persistence fails. */
function commitWorkspacesMutation(mutate) {
  return commitSnapshotMutation({
    snapshot: () => JSON.stringify(workspaces.map(serializeWorkspace)),
    restore: restoreWorkspacesSnapshot,
    persist: persistWorkspaces,
    mutate,
  });
}

/** Execute a habit chain mutation atomically, rolling back in-memory state if persistence fails. */
function commitHabitsMutation(mutate) {
  return commitSnapshotMutation({
    snapshot: () => JSON.stringify(habits.map(serializeHabit)),
    restore: restoreHabitsSnapshot,
    persist: persistHabits,
    mutate,
  });
}

/** Execute a countdown mutation atomically, rolling back in-memory state if persistence fails. */
function commitCountdownsMutation(mutate) {
  return commitSnapshotMutation({
    snapshot: () => JSON.stringify(countdowns.map(serializeCountdown)),
    restore: restoreCountdownsSnapshot,
    persist: persistCountdowns,
    mutate,
  });
}

/** Return the indices and task references in `scope.tasks` belonging to `category`. */
function getCategoryTaskSlots(scope, category) {
  const indices = [];
  const items = [];
  for (let i = 0; i < scope.tasks.length; i++) {
    if (scope.tasks[i].category === category) {
      indices.push(i);
      items.push(scope.tasks[i]);
    }
  }
  return { indices, items };
}

/** Insert a main task into `scope.tasks` inside `category` at `targetIndex` (or end if omitted). */
function insertTaskAtCategoryIndex(scope, task, category, targetIndex = null) {
  task.category = resolveCategoryName(category);
  const { indices } = getCategoryTaskSlots(scope, task.category);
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

/** Insert a subtask into `parent.subs` at `targetIndex` (or end if omitted). */
function insertSubtaskAtIndex(parent, sub, targetIndex = null) {
  const clamped =
    targetIndex == null
      ? parent.subs.length
      : Math.max(0, Math.min(targetIndex, parent.subs.length));
  parent.subs.splice(clamped, 0, sub);
}

/** Validate a 1-to-1 ID ordering against `items` and return the reordered array. */
function reorderByIds(items, orderedIds) {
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

  return { ok: true, reordered };
}

/** Set the active scope (`null` for main todo list, or a workspace ID). */
export function setActiveWorkspace(workspaceId) {
  if (!workspaceId) {
    activeWorkspaceId = null;
    return true;
  }
  const ws = getWorkspaceById(workspaceId);
  if (!ws) {
    activeWorkspaceId = null;
    return false;
  }
  activeWorkspaceId = ws.id;
  return true;
}

/** Return the currently active workspace ID, or `null` for the main todo list. */
export function getActiveWorkspaceId() {
  return activeWorkspaceId;
}

/** Resolve a valid category name in the active scope, falling back to "Uncategorized". */
export function resolveCategoryName(category) {
  return getActiveScope().categories.some((c) => c.name === category)
    ? category
    : UNCATEGORIZED_NAME;
}

/**
 * Load main state and workspaces from localStorage.
 * Recovers gracefully from malformed JSON and never injects sample tasks.
 */
export function loadState() {
  let rawTasks = null;
  let rawCats = null;
  let rawReorder = false;
  let rawCollapsed = null;

  try {
    rawTasks = localStorage.getItem(TASKS_STORAGE_KEY);
  } catch {
    rawTasks = null;
  }
  try {
    rawCats = localStorage.getItem(CATEGORIES_STORAGE_KEY);
  } catch {
    rawCats = null;
  }
  try {
    rawReorder = localStorage.getItem(REORDER_LAYOUT_STORAGE_KEY) === "true";
  } catch {
    rawReorder = false;
  }
  try {
    rawCollapsed = localStorage.getItem(COLLAPSED_CATS_STORAGE_KEY);
  } catch {
    rawCollapsed = null;
  }

  const normalizedMain = normalizeScopeData({
    rawTasks,
    rawCats,
    rawReorder,
    rawCollapsed,
  });
  mainScope = normalizedMain.scope;
  if (normalizedMain.tasksChanged) persistMainTasks();

  try {
    const rawWorkspaces = JSON.parse(
      localStorage.getItem(WORKSPACES_STORAGE_KEY),
    );
    const workspaceIds = new Set();
    workspaces = Array.isArray(rawWorkspaces)
      ? rawWorkspaces
          .map((w) => normalizeWorkspace(w, workspaceIds))
          .filter(Boolean)
      : [];
  } catch {
    workspaces = [];
  }

  if (activeWorkspaceId && !getWorkspaceById(activeWorkspaceId)) {
    activeWorkspaceId = null;
  }

  try {
    mementoConfig = normalizeMementoConfig(
      localStorage.getItem(MEMENTO_CONFIG_STORAGE_KEY),
    );
  } catch {
    mementoConfig = { ...MEMENTO_DEFAULTS };
  }

  try {
    const rawHabits = JSON.parse(localStorage.getItem(HABITS_STORAGE_KEY));
    const habitIds = new Set();
    habits = Array.isArray(rawHabits)
      ? rawHabits.map((h) => normalizeHabit(h, habitIds)).filter(Boolean)
      : [];
  } catch {
    habits = [];
  }

  try {
    const rawCountdowns = JSON.parse(
      localStorage.getItem(COUNTDOWNS_STORAGE_KEY),
    );
    const countdownIds = new Set();
    countdowns = Array.isArray(rawCountdowns)
      ? rawCountdowns
          .map((c) => normalizeCountdown(c, countdownIds))
          .filter(Boolean)
      : [];
  } catch {
    countdowns = [];
  }
}

/** Return the approximate UTF-16 storage footprint of all delta-v localStorage keys. */
export function getStorageUsageBytes() {
  let bytes = 0;
  try {
    for (const key of STORAGE_KEYS) {
      const value = localStorage.getItem(key) || "";
      bytes += value.length * 2;
    }
    return { ok: true, bytes };
  } catch (err) {
    console.error("Failed to read localStorage usage:", err);
    return { ok: false, error: "Local storage usage unavailable" };
  }
}

/** Serialize the complete persisted app state for a portable backup. */
export function exportState() {
  return {
    app: "delta-v",
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    tasks: mainScope.tasks,
    categories: mainScope.categories,
    workspaces: workspaces.map(serializeWorkspace),
    habits: habits.map(serializeHabit),
    countdowns: countdowns.map(serializeCountdown),
    reorderMode: mainScope.reorderMode,
    collapsedCategories: [...mainScope.collapsedCategories],
    mementoConfig: { ...mementoConfig },
  };
}

/** Replace all persisted app state from a previously exported backup. */
export function importState(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.app !== "delta-v" || raw.formatVersion !== 1) {
    return { ok: false, error: "This is not a supported delta-v backup" };
  }
  if (!Array.isArray(raw.tasks) || !Array.isArray(raw.categories)) {
    return { ok: false, error: "Backup is missing tasks or categories" };
  }

  let stored;
  try {
    stored = STORAGE_KEYS.map((key) => [key, localStorage.getItem(key)]);
  } catch (err) {
    console.error("Failed to read current storage before backup import:", err);
    return { ok: false, error: "Could not access device storage" };
  }

  const previous = {
    tasks: JSON.stringify(mainScope.tasks),
    categories: JSON.stringify(mainScope.categories),
    workspaces: JSON.stringify(workspaces.map(serializeWorkspace)),
    habits: JSON.stringify(habits.map(serializeHabit)),
    countdowns: JSON.stringify(countdowns.map(serializeCountdown)),
    reorderMode: mainScope.reorderMode,
    collapsedCategories: [...mainScope.collapsedCategories],
    activeWorkspaceId,
    mementoConfig: { ...mementoConfig },
    stored,
  };

  mainScope = normalizeScopeData({
    rawTasks: raw.tasks,
    rawCats: raw.categories,
    rawReorder: Boolean(raw.reorderMode),
    rawCollapsed: raw.collapsedCategories,
  }).scope;

  const workspaceIds = new Set();
  workspaces = Array.isArray(raw.workspaces)
    ? raw.workspaces
        .map((workspace) => normalizeWorkspace(workspace, workspaceIds))
        .filter(Boolean)
    : [];

  const habitIds = new Set();
  habits = Array.isArray(raw.habits)
    ? raw.habits
        .map((habit) => normalizeHabit(habit, habitIds))
        .filter(Boolean)
    : [];

  const countdownIds = new Set();
  countdowns = Array.isArray(raw.countdowns)
    ? raw.countdowns
        .map((countdown) => normalizeCountdown(countdown, countdownIds))
        .filter(Boolean)
    : [];

  if (raw.mementoConfig !== undefined) {
    mementoConfig = normalizeMementoConfig(raw.mementoConfig);
  }

  if (activeWorkspaceId && !getWorkspaceById(activeWorkspaceId)) {
    activeWorkspaceId = null;
  }

  const results = [
    persistMainTasks(),
    persistMainCategories(),
    persistWorkspaces(),
    persistHabits(),
    persistCountdowns(),
    persistMainReorderMode(),
    persistMainCollapsedCategories(),
    persistMementoConfig(),
  ];
  const failure = results.find((result) => !result.ok);
  if (failure) {
    for (const [key, value] of previous.stored) {
      try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      } catch (err) {
        console.error("Failed to restore storage after backup import error:", err);
      }
    }
    mainScope = {
      tasks: JSON.parse(previous.tasks),
      categories: JSON.parse(previous.categories),
      reorderMode: previous.reorderMode,
      collapsedCategories: new Set(previous.collapsedCategories),
    };
    restoreWorkspacesSnapshot(previous.workspaces);
    restoreHabitsSnapshot(previous.habits);
    restoreCountdownsSnapshot(previous.countdowns);
    activeWorkspaceId = previous.activeWorkspaceId;
    mementoConfig = previous.mementoConfig;
    return failure;
  }
  return { ok: true };
}

/** Return whether drag-reordering and subtask creation are currently enabled in the active scope. */
export function isReorderMode() {
  return getActiveScope().reorderMode;
}

/** Set and persist the reorder layout state for the active scope (with rollback on failure). */
export function setReorderMode(enabled) {
  const scope = getActiveScope();
  const prev = scope.reorderMode;
  scope.reorderMode = Boolean(enabled);
  const res = persistScopeReorderMode(scope);
  if (!res.ok) scope.reorderMode = prev;
  return res;
}

/** Return whether a category section is currently collapsed in the active scope. */
export function isCategoryCollapsed(categoryName) {
  return getActiveScope().collapsedCategories.has(categoryName);
}

/** Toggle and persist the collapsed state for a category section in the active scope. */
export function toggleCategoryCollapsed(categoryName) {
  const scope = getActiveScope();
  const prev = new Set(scope.collapsedCategories);
  if (scope.collapsedCategories.has(categoryName)) {
    scope.collapsedCategories.delete(categoryName);
  } else {
    scope.collapsedCategories.add(categoryName);
  }
  const res = persistScopeCollapsedCategories(scope);
  if (!res.ok) scope.collapsedCategories = prev;
  return res;
}

/** Ensure a category section is expanded (used when adding or moving a task into it). */
function expandCategory(categoryName) {
  const scope = getActiveScope();
  if (!scope.collapsedCategories.has(categoryName)) return { ok: true };
  const prev = new Set(scope.collapsedCategories);
  scope.collapsedCategories.delete(categoryName);
  const res = persistScopeCollapsedCategories(scope);
  if (!res.ok) scope.collapsedCategories = prev;
  return res;
}

/** Return the in-memory list of all tasks in the active scope. */
export function getTasks() {
  return getActiveScope().tasks;
}

/** Return the in-memory list of all categories in the active scope (including "Uncategorized"). */
export function getCategories() {
  return getActiveScope().categories;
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

/** Resolve the accent hex color for a category name in the active scope. */
export function getCategoryColor(categoryName) {
  const found = getActiveScope().categories.find((c) => c.name === categoryName);
  return found ? found.color : UNCATEGORIZED_COLOR;
}

/** Synchronize a task or subtask's canonical `status` and `done` boolean. */
function applyItemStatus(item, status) {
  const canonical = normalizeTaskStatus(status, false);
  item.status = canonical;
  item.done = canonical === "done";
}

/** Apply optional `status` or `done` updates while keeping both fields synchronized. */
function applyItemStatusUpdates(item, updates) {
  if (updates.status !== undefined) {
    const parsed = parseTaskStatus(updates.status);
    if (!parsed) return { ok: false, error: "Invalid status" };
    applyItemStatus(item, parsed);
  } else if (updates.done !== undefined) {
    applyItemStatus(item, updates.done ? "done" : "todo");
  }
  return { ok: true };
}

/** Resolve an owning main task or subtask in the active scope. */
function resolveTaskOrSubtask({ taskId, subId = null }) {
  if (subId != null) {
    const { task, sub } = getSubtaskById(taskId, subId);
    if (!task || !sub) return { item: null, error: "Subtask no longer exists" };
    return { item: sub, error: "" };
  }
  const task = getTaskById(taskId);
  if (!task) return { item: null, error: "Task no longer exists" };
  return { item: task, error: "" };
}

/** Commit a status change or status cycle on a task or subtask with rollback protection. */
function mutateItemStatus({ taskId, subId = null, nextStatus = null, cycle = false }) {
  return commitTasksMutation(() => {
    const { item, error } = resolveTaskOrSubtask({ taskId, subId });
    if (!item) return { ok: false, error };
    let targetStatus;
    if (cycle) {
      const current = normalizeTaskStatus(item.status, item.done);
      const idx = TASK_STATUS_CYCLE.indexOf(current);
      targetStatus = TASK_STATUS_CYCLE[(idx + 1) % TASK_STATUS_CYCLE.length];
    } else {
      targetStatus = parseTaskStatus(nextStatus);
      if (!targetStatus) return { ok: false, error: "Invalid status" };
    }
    applyItemStatus(item, targetStatus);
    return { ok: true, status: item.status, done: item.done };
  });
}

/** Create and persist a new main task in the active scope. */
export function createTask({
  title,
  category,
  startDue,
  endDue,
  description,
  status: rawStatus,
  done: rawDone,
}) {
  const cleanTitle = normalizeSingleLine(title, NAME_MAX);
  if (!cleanTitle) return { ok: false, error: "Enter a task name" };
  const safeCat = resolveCategoryName(category);
  const status = normalizeTaskStatus(rawStatus, rawDone);
  const task = {
    id: generateId(),
    title: cleanTitle,
    category: safeCat,
    startDue: startDue || "",
    endDue: endDue || "",
    description: normalizeMultiline(description, DESC_MAX),
    status,
    done: status === "done",
    subs: [],
    comments: [],
  };
  return commitTasksMutation(
    (scope) => {
      insertTaskAtCategoryIndex(scope, task, safeCat, null);
      return { ok: true, task };
    },
    () => safeCat,
  );
}

/** Update and persist an existing main task in the active scope. */
export function updateTask(taskId, updates) {
  let movedToCat = null;
  return commitTasksMutation(
    (scope) => {
      const task = getTaskById(taskId);
      if (!task) return { ok: false, error: "Task no longer exists" };

      const prevCat = task.category;

      if (updates.title !== undefined) {
        const cleanTitle = normalizeSingleLine(updates.title, NAME_MAX);
        if (!cleanTitle) return { ok: false, error: "Enter a task name" };
        task.title = cleanTitle;
      }
      if (updates.category !== undefined) {
        task.category = resolveCategoryName(updates.category);
      }
      if (updates.startDue !== undefined) task.startDue = updates.startDue || "";
      if (updates.endDue !== undefined) task.endDue = updates.endDue || "";
      if (updates.description !== undefined) {
        task.description = normalizeMultiline(updates.description, DESC_MAX);
      }
      const statusRes = applyItemStatusUpdates(task, updates);
      if (!statusRes.ok) return statusRes;

      if (task.category !== prevCat) {
        scope.tasks = scope.tasks.filter((t) => t.id !== task.id);
        insertTaskAtCategoryIndex(scope, task, task.category, null);
        movedToCat = task.category;
      }

      return { ok: true };
    },
    () => movedToCat,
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
export function toggleTaskDone(taskId, done) {
  return mutateItemStatus({
    taskId,
    nextStatus: done ? "done" : "todo",
  });
}

/** Explicitly set and persist a main task's status (`todo` | `doing` | `done` | `wont-do`). */
export function setTaskStatus(taskId, status) {
  return mutateItemStatus({ taskId, nextStatus: status });
}

/** Cycle a main task's status (`todo` -> `doing` -> `done` -> `wont-do` -> `todo`) and persist. */
export function cycleTaskStatus(taskId) {
  return mutateItemStatus({ taskId, cycle: true });
}

/** Reorder tasks within a category regardless of timestamps (when reorder layout is on). */
export function reorderTasksInCategory(category, orderedTaskIds) {
  if (!isReorderMode()) return { ok: false, error: "Turn on reorder layout to rearrange tasks" };
  return commitTasksMutation((scope) => {
    const { indices, items } = getCategoryTaskSlots(scope, category);
    const check = reorderByIds(items, orderedTaskIds);
    if (!check.ok) return check;

    for (let i = 0; i < indices.length; i++) {
      scope.tasks[indices[i]] = check.reordered[i];
    }
    return { ok: true };
  });
}

/** Move a task to any category at `targetIndex` (handles same-category reorder too). */
export function moveTask(taskId, targetCategory, targetIndex = null) {
  if (!isReorderMode()) return { ok: false, error: "Turn on reorder layout to move tasks" };
  const safeCat = resolveCategoryName(targetCategory);
  return commitTasksMutation(
    (scope) => {
      const idx = scope.tasks.findIndex((t) => t.id === taskId);
      if (idx === -1) return { ok: false, error: "Task no longer exists" };

      const [task] = scope.tasks.splice(idx, 1);
      insertTaskAtCategoryIndex(scope, task, safeCat, targetIndex);
      return { ok: true };
    },
    () => safeCat,
  );
}

/** Create and persist a subtask under a parent task (only when reorder layout is on). */
export function createSubtask(
  parentId,
  { title, startDue, endDue, description, status: rawStatus, done: rawDone },
) {
  if (!isReorderMode()) {
    return { ok: false, error: "Turn on reorder layout to add subtasks" };
  }
  const cleanTitle = normalizeSingleLine(title, NAME_MAX);
  if (!cleanTitle) return { ok: false, error: "Enter a subtask name" };
  const status = normalizeTaskStatus(rawStatus, rawDone);
  return commitTasksMutation(() => {
    const parent = getTaskById(parentId);
    if (!parent) return { ok: false, error: "Parent task no longer exists" };

    const sub = {
      id: generateId(),
      title: cleanTitle,
      startDue: startDue || "",
      endDue: endDue || "",
      description: normalizeMultiline(description, DESC_MAX),
      status,
      done: status === "done",
      comments: [],
    };
    parent.subs.push(sub);
    return { ok: true, sub };
  });
}

/** Update and persist an existing subtask. */
export function updateSubtask(taskId, subId, updates) {
  return commitTasksMutation(() => {
    const { task, sub } = getSubtaskById(taskId, subId);
    if (!task || !sub) return { ok: false, error: "Subtask no longer exists" };

    if (updates.title !== undefined) {
      const cleanTitle = normalizeSingleLine(updates.title, NAME_MAX);
      if (!cleanTitle) return { ok: false, error: "Enter a subtask name" };
      sub.title = cleanTitle;
    }
    if (updates.startDue !== undefined) sub.startDue = updates.startDue || "";
    if (updates.endDue !== undefined) sub.endDue = updates.endDue || "";
    if (updates.description !== undefined) {
      sub.description = normalizeMultiline(updates.description, DESC_MAX);
    }
    return applyItemStatusUpdates(sub, updates);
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
export function toggleSubtaskDone(taskId, subId, done) {
  return mutateItemStatus({
    taskId,
    subId,
    nextStatus: done ? "done" : "todo",
  });
}

/** Explicitly set and persist a subtask's status (`todo` | `doing` | `done` | `wont-do`). */
export function setSubtaskStatus(taskId, subId, status) {
  return mutateItemStatus({ taskId, subId, nextStatus: status });
}

/** Cycle a subtask's status (`todo` -> `doing` -> `done` -> `wont-do` -> `todo`) and persist. */
export function cycleSubtaskStatus(taskId, subId) {
  return mutateItemStatus({ taskId, subId, cycle: true });
}

/** Reorder subtasks under a parent task regardless of timestamps (when reorder layout is on). */
export function reorderSubtasks(taskId, orderedSubIds) {
  if (!isReorderMode()) return { ok: false, error: "Turn on reorder layout to rearrange subtasks" };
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
  if (!isReorderMode()) return { ok: false, error: "Turn on reorder layout to move subtasks" };
  let targetCat = null;
  return commitTasksMutation(
    () => {
      const source = getTaskById(sourceTaskId);
      const target = getTaskById(targetTaskId);
      if (!source || !target) return { ok: false, error: "Task no longer exists" };

      const subIdx = source.subs.findIndex((s) => s.id === subId);
      if (subIdx === -1) return { ok: false, error: "Subtask no longer exists" };

      const candidate = source.subs[subIdx];
      if (sourceTaskId !== targetTaskId) {
        const bounds = validateSubtaskAgainstParent(
          target,
          candidate.startDue,
          candidate.endDue,
        );
        if (!bounds.valid) return { ok: false, error: bounds.message };
      }

      const [sub] = source.subs.splice(subIdx, 1);
      insertSubtaskAtIndex(target, sub, targetIndex);
      targetCat = target.category;
      return { ok: true };
    },
    () => targetCat,
  );
}

/** Convert a main task with zero subtasks into a subtask of `targetTaskId`. */
export function convertTaskToSubtask(taskId, targetTaskId, targetIndex = null) {
  if (!isReorderMode()) return { ok: false, error: "Turn on reorder layout to move tasks" };
  if (taskId === targetTaskId) {
    return { ok: false, error: "Cannot move a task inside itself" };
  }

  let targetCat = null;
  return commitTasksMutation(
    (scope) => {
      const taskIdx = scope.tasks.findIndex((t) => t.id === taskId);
      const target = getTaskById(targetTaskId);
      if (taskIdx === -1 || !target) return { ok: false, error: "Task no longer exists" };

      const task = scope.tasks[taskIdx];
      if (Array.isArray(task.subs) && task.subs.length > 0) {
        return { ok: false, error: "Only tasks without subtasks can become a subtask" };
      }

      const bounds = validateSubtaskAgainstParent(target, task.startDue, task.endDue);
      if (!bounds.valid) return { ok: false, error: bounds.message };

      scope.tasks.splice(taskIdx, 1);
      const subId = ensureUniqueId(
        task.id,
        new Set(target.subs.map((s) => s.id)),
      );
      const subStatus = normalizeTaskStatus(task.status, task.done);
      const sub = {
        id: subId,
        title: task.title,
        startDue: task.startDue || "",
        endDue: task.endDue || "",
        description: task.description || "",
        status: subStatus,
        done: subStatus === "done",
        comments: Array.isArray(task.comments) ? task.comments : [],
      };
      insertSubtaskAtIndex(target, sub, targetIndex);
      targetCat = target.category;
      return { ok: true };
    },
    () => targetCat,
  );
}

/** Convert a subtask into a main task in `targetCategory` at `targetIndex`. */
export function promoteSubtaskToTask(
  sourceTaskId,
  subId,
  targetCategory,
  targetIndex = null,
) {
  if (!isReorderMode()) return { ok: false, error: "Turn on reorder layout to move subtasks" };
  let safeCat = null;
  return commitTasksMutation(
    (scope) => {
      const source = getTaskById(sourceTaskId);
      if (!source) return { ok: false, error: "Parent task no longer exists" };

      const subIdx = source.subs.findIndex((s) => s.id === subId);
      if (subIdx === -1) return { ok: false, error: "Subtask no longer exists" };

      safeCat = resolveCategoryName(targetCategory || source.category);
      const [sub] = source.subs.splice(subIdx, 1);
      const promotedId = ensureUniqueId(
        sub.id,
        new Set(scope.tasks.map((t) => t.id)),
      );
      const taskStatus = normalizeTaskStatus(sub.status, sub.done);
      const task = {
        id: promotedId,
        title: sub.title,
        category: safeCat,
        startDue: sub.startDue || "",
        endDue: sub.endDue || "",
        description: sub.description || "",
        status: taskStatus,
        done: taskStatus === "done",
        subs: [],
        comments: Array.isArray(sub.comments) ? sub.comments : [],
      };
      insertTaskAtCategoryIndex(scope, task, safeCat, targetIndex);
      return { ok: true };
    },
    () => safeCat,
  );
}

/** Resolve the owning task or subtask for comment mutations. */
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

/** Add a new custom category in the active scope if it does not already exist (case-insensitive). */
export function addCategory(rawName, color) {
  return commitCategoriesMutation((scope) => {
    const name = normalizeSingleLine(rawName, CAT_MAX);
    if (!name) return { ok: false, error: "Enter a category name" };

    const existing = scope.categories.find(
      (c) => c.name.toLowerCase() === name.toLowerCase(),
    );
    if (existing) {
      return { ok: false, duplicate: existing, error: "Category already exists" };
    }

    const category = { name, color: normalizeHexColor(color) };
    scope.categories.push(category);
    return { ok: true, category };
  });
}

/** Update the color of an existing custom category in the active scope. */
export function updateCategoryColor(name, color) {
  if (isReservedCategory(name)) {
    return { ok: false, error: `"${UNCATEGORIZED_NAME}" color cannot be changed` };
  }
  return commitCategoriesMutation((scope) => {
    const cat = scope.categories.find((c) => c.name === name);
    if (!cat) return { ok: false, error: "Category no longer exists" };
    cat.color = normalizeHexColor(color);
    return { ok: true };
  });
}

/** Reorder categories in any user-defined order (when reorder layout is on). */
export function reorderCategories(orderedNames) {
  if (!isReorderMode()) return { ok: false, error: "Turn on reorder layout to rearrange categories" };
  return commitCategoriesMutation((scope) => {
    if (!Array.isArray(orderedNames) || orderedNames.length === 0) {
      return { ok: false, error: "Invalid category order" };
    }

    const byName = new Map(scope.categories.map((c) => [c.name, c]));
    const seen = new Set();
    const reordered = [];

    for (const name of orderedNames) {
      if (seen.has(name) || !byName.has(name)) continue;
      seen.add(name);
      reordered.push(byName.get(name));
    }
    // Keep any hidden/empty categories not currently rendered in their original relative order.
    for (const cat of scope.categories) {
      if (!seen.has(cat.name)) reordered.push(cat);
    }

    scope.categories = reordered;
    return { ok: true };
  });
}

/**
 * Delete a custom category in the active scope and reassign affected tasks to "Uncategorized".
 * Rolls back in-memory state and best-effort reverts storage if persistence fails.
 */
export function deleteCategory(name) {
  if (isReservedCategory(name)) {
    return { ok: false, error: `"${UNCATEGORIZED_NAME}" cannot be deleted` };
  }

  const scope = getActiveScope();
  if (!scope.categories.some((c) => c.name === name)) {
    return { ok: false, error: "Category no longer exists" };
  }

  const prevCatsJson = JSON.stringify(scope.categories);
  const prevTasksJson = JSON.stringify(scope.tasks);
  const prevCollapsed = new Set(scope.collapsedCategories);

  scope.categories = scope.categories.filter((c) => c.name !== name);
  let movedCount = 0;
  for (const t of scope.tasks) {
    if (t.category === name) {
      t.category = UNCATEGORIZED_NAME;
      movedCount++;
    }
  }
  const collapsedChanged = scope.collapsedCategories.delete(name);

  if (scope !== mainScope) {
    const wsRes = persistWorkspaces();
    if (!wsRes.ok) {
      scope.categories = JSON.parse(prevCatsJson);
      scope.tasks = JSON.parse(prevTasksJson);
      scope.collapsedCategories = prevCollapsed;
      return wsRes;
    }
    return { ok: true, movedCount };
  }

  if (movedCount > 0) {
    const taskRes = persistMainTasks();
    if (!taskRes.ok) {
      scope.categories = JSON.parse(prevCatsJson);
      scope.tasks = JSON.parse(prevTasksJson);
      scope.collapsedCategories = prevCollapsed;
      return taskRes;
    }
  }

  const catRes = persistMainCategories();
  if (!catRes.ok) {
    if (movedCount > 0) {
      persistItem(
        TASKS_STORAGE_KEY,
        prevTasksJson,
        "tasks rollback",
        "Could not restore tasks after failed category delete",
      );
    }
    scope.categories = JSON.parse(prevCatsJson);
    scope.tasks = JSON.parse(prevTasksJson);
    scope.collapsedCategories = prevCollapsed;
    return catRes;
  }

  if (collapsedChanged) {
    const collapseRes = persistMainCollapsedCategories();
    if (!collapseRes.ok) {
      scope.collapsedCategories = prevCollapsed;
    }
  }

  return { ok: true, movedCount };
}

/** Return the in-memory list of all workspaces. */
export function getWorkspaces() {
  return workspaces;
}

/** Find a workspace by ID, or return null if missing. */
export function getWorkspaceById(workspaceId) {
  return workspaces.find((w) => w.id === workspaceId) || null;
}

/** Create and persist a new workspace with its own empty segregated todo list. */
export function createWorkspace({ name }) {
  const cleanName = normalizeSingleLine(name, NAME_MAX);
  if (!cleanName) return { ok: false, error: "Enter a workspace name" };
  const workspace = {
    id: generateId(),
    name: cleanName,
    ...createDefaultScope(),
  };
  return commitWorkspacesMutation(() => {
    workspaces.push(workspace);
    return { ok: true, workspace };
  });
}

/** Rename and persist an existing workspace. */
export function updateWorkspace(workspaceId, updates) {
  return commitWorkspacesMutation(() => {
    const workspace = getWorkspaceById(workspaceId);
    if (!workspace) return { ok: false, error: "Workspace no longer exists" };

    if (updates.name !== undefined) {
      const cleanName = normalizeSingleLine(updates.name, NAME_MAX);
      if (!cleanName) return { ok: false, error: "Enter a workspace name" };
      workspace.name = cleanName;
    }
    return { ok: true };
  });
}

/** Delete a workspace and all tasks, subtasks, and categories stored inside it. */
export function deleteWorkspace(workspaceId) {
  const res = commitWorkspacesMutation(() => {
    const prevLen = workspaces.length;
    workspaces = workspaces.filter((w) => w.id !== workspaceId);
    if (workspaces.length === prevLen) {
      return { ok: false, error: "Workspace was already deleted" };
    }
    return { ok: true };
  });
  if (res.ok && activeWorkspaceId === workspaceId) {
    activeWorkspaceId = null;
  }
  return res;
}

/** Return a copy of the persisted Memento mori life parameters. */
export function getMementoConfig() {
  return { ...mementoConfig };
}

/** Validate an integer setting against inclusive `[min, max]` bounds. */
function validateBoundedInt(value, { min, max }, label) {
  if (!Number.isInteger(value) || value < min || value > max) {
    return { ok: false, error: `${label} must be between ${min} and ${max}` };
  }
  return { ok: true };
}

/** Validate, update, and persist Memento mori parameters with rollback on failure. */
export function updateMementoConfig(updates = {}) {
  const next = { ...mementoConfig };

  if (updates.birthYear !== undefined) {
    const check = validateBoundedInt(
      updates.birthYear,
      MEMENTO_BOUNDS.birthYear,
      "Birth year",
    );
    if (!check.ok) return check;
    next.birthYear = updates.birthYear;
  }

  if (updates.lifeExpectancy !== undefined) {
    const check = validateBoundedInt(
      updates.lifeExpectancy,
      MEMENTO_BOUNDS.lifeExpectancy,
      "Life expectancy",
    );
    if (!check.ok) return check;
    next.lifeExpectancy = updates.lifeExpectancy;
  }

  const prev = mementoConfig;
  mementoConfig = next;
  const res = persistMementoConfig();
  if (!res.ok) {
    mementoConfig = prev;
    return res;
  }
  return { ok: true, config: { ...mementoConfig } };
}

/** Return the in-memory list of all habit chains. */
export function getHabits() {
  return habits;
}

/** Find a habit chain by ID, or return null if missing. */
export function getHabitById(habitId) {
  return habits.find((h) => h.id === habitId) || null;
}

/** Create and persist a new habit chain. */
export function createHabit({ name, color } = {}) {
  const cleanName = normalizeSingleLine(name, NAME_MAX);
  if (!cleanName) return { ok: false, error: "Enter a habit chain name" };
  const habit = {
    id: generateId(),
    name: cleanName,
    color: normalizeHabitColor(color),
    done: {},
  };
  return commitHabitsMutation(() => {
    habits.push(habit);
    return { ok: true, habit };
  });
}

/** Rename or recolor and persist an existing habit chain. */
export function updateHabit(habitId, updates = {}) {
  return commitHabitsMutation(() => {
    const habit = getHabitById(habitId);
    if (!habit) return { ok: false, error: "Habit chain no longer exists" };

    if (updates.name !== undefined) {
      const cleanName = normalizeSingleLine(updates.name, NAME_MAX);
      if (!cleanName) return { ok: false, error: "Enter a habit chain name" };
      habit.name = cleanName;
    }
    if (updates.color !== undefined) {
      habit.color = normalizeHabitColor(updates.color);
    }
    return { ok: true, habit };
  });
}

/** Delete and persist a habit chain. */
export function deleteHabit(habitId) {
  return commitHabitsMutation(() => {
    const prevLen = habits.length;
    habits = habits.filter((h) => h.id !== habitId);
    if (habits.length === prevLen) {
      return { ok: false, error: "Habit chain was already deleted" };
    }
    return { ok: true };
  });
}

/** Cycle a habit chain's day status (`null -> done -> skipped -> wont -> null`) and persist. */
export function cycleHabitDayStatus(
  habitId,
  dateKey,
  todayKey = toDayStr(Date.now()),
) {
  if (!isValidHabitDateKey(dateKey)) {
    return { ok: false, error: "Invalid habit date" };
  }
  if (isValidHabitDateKey(todayKey) && dateKey > todayKey) {
    return { ok: false, error: "Cannot mark future dates" };
  }
  return commitHabitsMutation(() => {
    const habit = getHabitById(habitId);
    if (!habit) return { ok: false, error: "Habit chain no longer exists" };

    const doneMap =
      habit.done && typeof habit.done === "object" ? { ...habit.done } : {};
    const current = normalizeHabitStatus(doneMap[dateKey]);
    const currentIdx = HABIT_STATUS_CYCLE.indexOf(current);
    const next =
      HABIT_STATUS_CYCLE[(currentIdx + 1) % HABIT_STATUS_CYCLE.length];

    if (next) doneMap[dateKey] = next;
    else delete doneMap[dateKey];

    habit.done = doneMap;
    return { ok: true, status: next };
  });
}

/** Return the in-memory list of all countdown events. */
export function getCountdowns() {
  return countdowns;
}

/** Find a countdown event by ID, or return null if missing. */
export function getCountdownById(countdownId) {
  return countdowns.find((c) => c.id === countdownId) || null;
}

/** Create and persist a new countdown event. */
export function createCountdown({ title, targetAt } = {}) {
  const cleanTitle = normalizeSingleLine(title, NAME_MAX);
  if (!cleanTitle) return { ok: false, error: "Enter an event name" };
  if (parseLocalInput(targetAt) == null) {
    return { ok: false, error: "Select an event date and time" };
  }
  const countdown = {
    id: generateId(),
    title: cleanTitle,
    targetAt,
  };
  return commitCountdownsMutation(() => {
    countdowns.push(countdown);
    return { ok: true, countdown };
  });
}

/** Update and persist an existing countdown event. */
export function updateCountdown(countdownId, updates = {}) {
  return commitCountdownsMutation(() => {
    const countdown = getCountdownById(countdownId);
    if (!countdown) return { ok: false, error: "Countdown no longer exists" };

    if (updates.title !== undefined) {
      const cleanTitle = normalizeSingleLine(updates.title, NAME_MAX);
      if (!cleanTitle) return { ok: false, error: "Enter an event name" };
      countdown.title = cleanTitle;
    }
    if (updates.targetAt !== undefined) {
      if (parseLocalInput(updates.targetAt) == null) {
        return { ok: false, error: "Select an event date and time" };
      }
      countdown.targetAt = updates.targetAt;
    }
    return { ok: true, countdown };
  });
}

/** Delete and persist a countdown event. */
export function deleteCountdown(countdownId) {
  return commitCountdownsMutation(() => {
    const prevLen = countdowns.length;
    countdowns = countdowns.filter((c) => c.id !== countdownId);
    if (countdowns.length === prevLen) {
      return { ok: false, error: "Countdown was already deleted" };
    }
    return { ok: true };
  });
}

/** Reorder countdown events and persist the updated sequence. */
export function reorderCountdowns(orderedCountdownIds) {
  return commitCountdownsMutation(() => {
    const check = reorderByIds(countdowns, orderedCountdownIds);
    if (!check.ok) return check;
    countdowns = check.reordered;
    return { ok: true };
  });
}
