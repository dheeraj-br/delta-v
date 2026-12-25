/**
 * State & persistence layer backed by localStorage.
 * Starts completely empty (no sample tasks); safely normalizes corrupt data,
 * segregates tasks/categories/reorder state per workspace, and handles category
 * fallback to "Uncategorized".
 */

import {
  CARDS_STORAGE_KEY,
  CAT_MAX,
  CATEGORIES_STORAGE_KEY,
  COLLAPSED_CATS_STORAGE_KEY,
  COMMENT_MAX,
  COUNTDOWNS_STORAGE_KEY,
  DEFAULT_AUTHOR,
  DEFAULT_MENU_ITEM_ORDER,
  DESC_MAX,
  HABIT_DEFAULT_COLOR,
  HABIT_STATUS_CYCLE,
  HABITS_STORAGE_KEY,
  MEMENTO_BOUNDS,
  MEMENTO_CONFIG_STORAGE_KEY,
  MEMENTO_DEFAULTS,
  MENU_ORDER_STORAGE_KEY,
  NAME_MAX,
  REORDER_LAYOUT_STORAGE_KEY,
  REVIEW_WINDOW_DAYS,
  STORAGE_KEYS,
  TASK_STATUS_CYCLE,
  TASKS_STORAGE_KEY,
  UNCATEGORIZED_COLOR,
  UNCATEGORIZED_ID,
  UNCATEGORIZED_NAME,
  WORKSPACES_STORAGE_KEY,
} from "./constants.js";
import {
  generateId,
  normalizeHabitStatus,
  normalizeMultiline,
  normalizeSingleLine,
  normalizeTaskStatus,
  parseLocalInput,
  parseTaskStatus,
  shiftDay,
  toDayStr,
  toLocalInput,
  validateStartEnd,
  validateSubtaskAgainstParent,
} from "./utils.js";

/* ── Active State & Scope Helpers ────────────────────────────────────────── */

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
let cards = [];
let menuOrder = [...DEFAULT_MENU_ITEM_ORDER];

/** Return the active state scope (main list or currently open workspace). */
function getActiveScope() {
  if (activeWorkspaceId) {
    const ws = workspaces.find((w) => w.id === activeWorkspaceId);
    if (ws) return ws;
  }
  return mainScope;
}

/* ── Normalization & Serialization ───────────────────────────────────────── */

/** Check whether a category reference or name matches the reserved fallback category. */
export function isReservedCategory(ref) {
  if (ref && typeof ref === "object") {
    return ref.id === UNCATEGORIZED_ID || isReservedCategory(ref.name);
  }
  const clean = String(ref ?? "").trim().toLowerCase();
  return clean === UNCATEGORIZED_ID || clean === UNCATEGORIZED_NAME.toLowerCase();
}

/** Normalize a stored category item limit into a positive integer or `null`. */
function normalizeCategoryLimit(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isInteger(num) || num < 1) return null;
  return num;
}

/** Parse and validate a user-entered category limit (empty = unlimited `null`). */
function parseCategoryLimit(raw) {
  if (raw === null || raw === undefined) return { ok: true, limit: null };
  const str = String(raw).trim();
  if (!str) return { ok: true, limit: null };
  if (!/^\d+$/.test(str)) {
    return { ok: false, error: "Limit must be a whole number of 1 or more" };
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num < 1) {
    return { ok: false, error: "Limit must be 1 or more" };
  }
  return { ok: true, limit: num };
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

/** Normalize an optional positive epoch millisecond timestamp, returning `null` if absent/invalid. */
function normalizeOptionalTimestamp(raw) {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : null;
  }
  if (typeof raw === "string" && raw.trim()) {
    const asNum = Number(raw);
    if (Number.isFinite(asNum) && asNum > 0) return Math.trunc(asNum);
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return Math.trunc(parsed);
  }
  return null;
}

/** Normalize a raw subtask object loaded from storage. */
function normalizeSubtask(raw, seenSubIds) {
  if (!raw || typeof raw !== "object") return null;
  const title = normalizeSingleLine(raw.title, NAME_MAX);
  if (!title) return null;

  const startDue = parseLocalInput(raw.startDue) != null ? raw.startDue : "";
  const endDue = parseLocalInput(raw.endDue) != null ? raw.endDue : "";
  const status = normalizeTaskStatus(raw.status, raw.done);
  const autoStartDue = Boolean(raw.autoStartDue && startDue && !endDue);
  const createdAt = normalizeOptionalTimestamp(raw.createdAt);
  const doingAt =
    status === "doing" ? normalizeOptionalTimestamp(raw.doingAt) : null;
  const completedAt =
    status === "done" ? normalizeOptionalTimestamp(raw.completedAt) : null;

  return {
    id: ensureUniqueId(raw.id, seenSubIds),
    title,
    startDue,
    endDue,
    ...(autoStartDue ? { autoStartDue: true } : {}),
    ...(createdAt != null ? { createdAt } : {}),
    ...(doingAt != null ? { doingAt } : {}),
    ...(completedAt != null ? { completedAt } : {}),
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
  const categoryId = typeof raw.categoryId === "string" ? raw.categoryId : "";
  const category =
    normalizeSingleLine(raw.category, CAT_MAX) || UNCATEGORIZED_NAME;
  const subIds = new Set();
  const subs = Array.isArray(raw.subs)
    ? raw.subs.map((s) => normalizeSubtask(s, subIds)).filter(Boolean)
    : [];
  const status = normalizeTaskStatus(raw.status, raw.done);
  const autoStartDue = Boolean(raw.autoStartDue && startDue && !endDue);
  const createdAt = normalizeOptionalTimestamp(raw.createdAt);
  const doingAt =
    status === "doing" ? normalizeOptionalTimestamp(raw.doingAt) : null;
  const completedAt =
    status === "done" ? normalizeOptionalTimestamp(raw.completedAt) : null;

  return {
    id: ensureUniqueId(raw.id, seenTaskIds),
    title,
    categoryId,
    category,
    startDue,
    endDue,
    ...(autoStartDue ? { autoStartDue: true } : {}),
    ...(createdAt != null ? { createdAt } : {}),
    ...(doingAt != null ? { doingAt } : {}),
    ...(completedAt != null ? { completedAt } : {}),
    description: normalizeMultiline(raw.description, DESC_MAX),
    status,
    done: status === "done",
    subs,
    comments: normalizeComments(raw.comments),
  };
}

/** Ensure the reserved "Uncategorized" entry is present while allowing duplicate custom names. */
function normalizeCategories(rawList, { allowArchived = true } = {}) {
  const seenIds = new Set([UNCATEGORIZED_ID]);
  const result = [];
  let hasReserved = false;

  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const name = normalizeSingleLine(item.name, CAT_MAX);
      if (!name) continue;

      if (item.id === UNCATEGORIZED_ID || isReservedCategory(name)) {
        if (hasReserved) continue;
        hasReserved = true;
        result.push({
          id: UNCATEGORIZED_ID,
          name: UNCATEGORIZED_NAME,
          color: UNCATEGORIZED_COLOR,
          limit: null,
          archived: false,
        });
        continue;
      }

      const rawId = item.id === UNCATEGORIZED_ID ? null : item.id;
      result.push({
        id: ensureUniqueId(rawId, seenIds),
        name,
        color: normalizeHexColor(item.color),
        limit: normalizeCategoryLimit(item.limit),
        archived: allowArchived ? Boolean(item.archived) : false,
      });
    }
  }

  // Always keep "Uncategorized" as the safe fallback category at the start if absent.
  if (!hasReserved) {
    result.unshift({
      id: UNCATEGORIZED_ID,
      name: UNCATEGORIZED_NAME,
      color: UNCATEGORIZED_COLOR,
      limit: null,
      archived: false,
    });
  }

  return result;
}

/** Normalize tasks, categories, reorder mode, and collapsed sections for a single scope. */
function normalizeScopeData({
  rawTasks,
  rawCats,
  rawReorder,
  rawCollapsed,
  allowArchivedCategories = true,
}) {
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
    catsList = normalizeCategories(parsed, {
      allowArchived: allowArchivedCategories,
    });
  } catch {
    catsList = normalizeCategories([], {
      allowArchived: allowArchivedCategories,
    });
  }

  // Ensure every task points to a valid category ID + synchronized name.
  const catsById = new Map(catsList.map((c) => [c.id, c]));
  const catsByName = new Map();
  for (const c of catsList) {
    if (!catsByName.has(c.name)) catsByName.set(c.name, c);
  }
  const fallbackCat = catsById.get(UNCATEGORIZED_ID);
  let tasksChanged = false;
  for (const t of tasksList) {
    const matched =
      (t.categoryId && catsById.get(t.categoryId)) ||
      (t.category && catsByName.get(t.category)) ||
      fallbackCat;
    if (t.categoryId !== matched.id || t.category !== matched.name) {
      t.categoryId = matched.id;
      t.category = matched.name;
      tasksChanged = true;
    }
  }

  let collapsedSet;
  try {
    const parsed =
      typeof rawCollapsed === "string" ? JSON.parse(rawCollapsed) : rawCollapsed;
    collapsedSet = new Set();
    if (Array.isArray(parsed)) {
      for (const ref of parsed) {
        if (typeof ref !== "string") continue;
        if (catsById.has(ref)) {
          collapsedSet.add(ref);
        } else if (catsByName.has(ref)) {
          collapsedSet.add(catsByName.get(ref).id);
        }
      }
    }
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
    allowArchivedCategories: false,
  });

  return {
    id: ensureUniqueId(raw.id, seenWorkspaceIds),
    name,
    archived: Boolean(raw.archived),
    ...scope,
  };
}

/** Convert a workspace scope into a JSON-serializable object. */
function serializeWorkspace(ws) {
  return {
    id: ws.id,
    name: ws.name,
    archived: Boolean(ws.archived),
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
    archived: Boolean(raw.archived),
    ...normalizeScopeData({
      rawTasks: raw.tasks,
      rawCats: raw.categories,
      rawReorder: raw.reorderMode,
      rawCollapsed: raw.collapsedCategories,
      allowArchivedCategories: false,
    }).scope,
  }));
}

/** Validate a YYYY-MM-DD local calendar day key. */
function isValidCalendarDayKey(key) {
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

/** Normalize a habit's `done` day-status map. */
function normalizeHabitDoneMap(rawDone) {
  if (!rawDone || typeof rawDone !== "object" || Array.isArray(rawDone)) {
    return {};
  }
  const clean = {};
  for (const [key, val] of Object.entries(rawDone)) {
    if (!isValidCalendarDayKey(key)) continue;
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

/** Normalize a routine card's `done` date map (`{ "YYYY-MM-DD": true }`). */
function normalizeCardDoneMap(rawDone) {
  if (!rawDone || typeof rawDone !== "object" || Array.isArray(rawDone)) {
    return {};
  }
  const clean = {};
  for (const [key, val] of Object.entries(rawDone)) {
    if (!isValidCalendarDayKey(key)) continue;
    if (val === true || val === "done") {
      clean[key] = true;
    }
  }
  return clean;
}

/** Normalize a raw routine card object loaded from storage or backups. */
function normalizeCard(raw, seenCardIds, fallbackDate = toDayStr(Date.now())) {
  if (!raw || typeof raw !== "object") return null;
  const title = normalizeSingleLine(raw.title, NAME_MAX);
  if (!title) return null;

  const rawCreated =
    typeof raw.createdDate === "string" ? raw.createdDate.trim() : "";
  const createdDate = isValidCalendarDayKey(rawCreated)
    ? rawCreated
    : fallbackDate;

  return {
    id: ensureUniqueId(raw.id, seenCardIds),
    title,
    description: normalizeMultiline(raw.description, DESC_MAX),
    createdDate,
    done: normalizeCardDoneMap(raw.done),
  };
}

/** Convert a routine card into a JSON-serializable object. */
function serializeCard(card) {
  return {
    id: card.id,
    title: card.title,
    description: card.description,
    createdDate: card.createdDate,
    done: { ...(card.done || {}) },
  };
}

/** Normalize persisted or imported cards array (ignoring legacy snapshot history). */
function normalizeCardsList(raw, fallbackDate = toDayStr(Date.now())) {
  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  const rawArr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray(parsed.cards)
      ? parsed.cards
      : [];

  const cardIds = new Set();
  return rawArr
    .map((c) => normalizeCard(c, cardIds, fallbackDate))
    .filter(Boolean);
}

/** Restore the in-memory cards list from a serialized JSON snapshot string. */
function restoreCardsSnapshot(jsonStr) {
  cards = normalizeCardsList(jsonStr);
}

/** Normalize a stored or imported main-menu item ID sequence. */
function normalizeMenuOrder(raw) {
  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  if (!Array.isArray(parsed)) {
    return [...DEFAULT_MENU_ITEM_ORDER];
  }
  const allowed = new Set(DEFAULT_MENU_ITEM_ORDER);
  const seen = new Set();
  const ordered = [];
  for (const id of parsed) {
    if (typeof id !== "string" || !allowed.has(id) || seen.has(id)) continue;
    seen.add(id);
    ordered.push(id);
  }
  for (const id of DEFAULT_MENU_ITEM_ORDER) {
    if (!seen.has(id)) ordered.push(id);
  }
  return ordered;
}

/** Restore the in-memory menu order from a serialized JSON snapshot string. */
function restoreMenuOrderSnapshot(jsonStr) {
  menuOrder = normalizeMenuOrder(jsonStr);
}

/* ── Persistence & Atomic Commit Helpers ─────────────────────────────────── */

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

/** Persist all routine cards to localStorage. */
function persistCards() {
  return persistItem(
    CARDS_STORAGE_KEY,
    JSON.stringify(cards.map(serializeCard)),
    "cards",
    "Could not save cards to device storage",
  );
}

/** Persist main menu item order to localStorage. */
function persistMenuOrder() {
  return persistItem(
    MENU_ORDER_STORAGE_KEY,
    JSON.stringify(menuOrder),
    "menu order",
    "Could not save menu order to device storage",
  );
}

/** Persist tasks for either the main scope or active workspace. */
function persistScopeTasks(scope) {
  return scope === mainScope ? persistMainTasks() : persistWorkspaces();
}

/** Persist categories for either the main scope or active workspace. */
function persistScopeCategories(scope) {
  return scope === mainScope ? persistMainCategories() : persistWorkspaces();
}

/** Persist reorder layout flag for either the main scope or active workspace. */
function persistScopeReorderMode(scope) {
  return scope === mainScope ? persistMainReorderMode() : persistWorkspaces();
}

/** Persist collapsed category state for either the main scope or active workspace. */
function persistScopeCollapsedCategories(scope) {
  return scope === mainScope
    ? persistMainCollapsedCategories()
    : persistWorkspaces();
}

/** Execute a task mutation atomically on `scope`, rolling back if persistence fails. */
function commitTasksMutationForScope(scope, mutate, getExpandCat = null) {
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
    expandCategoryInScope(scope, expandCat);
  }
  return { ...outcome, ...res };
}

/** Execute a task mutation atomically on the active scope, rolling back if persistence fails. */
function commitTasksMutation(mutate, getExpandCat = null) {
  return commitTasksMutationForScope(getActiveScope(), mutate, getExpandCat);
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

/** Execute a cards mutation atomically, rolling back in-memory state if persistence fails. */
function commitCardsMutation(mutate) {
  return commitSnapshotMutation({
    snapshot: () => JSON.stringify(cards.map(serializeCard)),
    restore: restoreCardsSnapshot,
    persist: persistCards,
    mutate,
  });
}

/** Look up a category in `scope` by ID first, then by name; returns `null` if absent. */
function findCategoryInScope(scope, categoryRef) {
  if (!categoryRef || typeof categoryRef !== "string") return null;
  return (
    scope.categories.find((c) => c.id === categoryRef) ||
    scope.categories.find((c) => c.name === categoryRef) ||
    null
  );
}

/** Resolve a category object in `scope` by ID or name, falling back to "Uncategorized". */
function resolveCategoryInScope(scope, categoryRef) {
  return (
    findCategoryInScope(scope, categoryRef) ||
    scope.categories.find((c) => c.id === UNCATEGORIZED_ID) ||
    scope.categories[0]
  );
}

/** Count total tasks + subtasks currently stored in `categoryId` within `scope`. */
function countScopeCategoryItems(scope, categoryId) {
  let total = 0;
  for (const task of scope.tasks) {
    if (task.categoryId !== categoryId) continue;
    total += 1 + (Array.isArray(task.subs) ? task.subs.length : 0);
  }
  return total;
}

/** Validate whether adding `incomingCount` items to `category` stays within its configured limit. */
function checkCategoryCapacity(scope, category, incomingCount = 1) {
  if (!category || category.limit == null || incomingCount <= 0) {
    return { ok: true };
  }
  const currentCount = countScopeCategoryItems(scope, category.id);
  if (currentCount + incomingCount > category.limit) {
    const noun = category.limit === 1 ? "item" : "items";
    return {
      ok: false,
      error: `“${category.name}” is limited to ${category.limit} ${noun} (${currentCount}/${category.limit})`,
    };
  }
  return { ok: true };
}

/** Return the indices and task references in `scope.tasks` belonging to `categoryId`. */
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

/** Insert a main task into `scope.tasks` inside `categoryRef` at `targetIndex` (or end if omitted). */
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

/* ── Boot, Scope Selection & Backup Export/Import ────────────────────────── */

/** Read a raw string value from localStorage, returning `fallback` on storage errors. */
function readStorageItem(key, fallback = null) {
  try {
    return localStorage.getItem(key);
  } catch {
    return fallback;
  }
}

/** Parse a JSON array from localStorage, falling back to `[]` on error or non-array data. */
function readStorageArray(key) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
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

/** Resolve a valid category ID in the active scope, falling back to "Uncategorized". */
export function resolveCategoryId(categoryRef) {
  return resolveCategoryInScope(getActiveScope(), categoryRef).id;
}

/** Resolve a valid category name in the active scope, falling back to "Uncategorized". */
export function resolveCategoryName(categoryRef) {
  return resolveCategoryInScope(getActiveScope(), categoryRef).name;
}

/**
 * Load main state and workspaces from localStorage.
 * Recovers gracefully from malformed JSON and never injects sample tasks.
 */
export function loadState() {
  const rawTasks = readStorageItem(TASKS_STORAGE_KEY, null);
  const rawCats = readStorageItem(CATEGORIES_STORAGE_KEY, null);
  const rawReorder = readStorageItem(REORDER_LAYOUT_STORAGE_KEY, null) === "true";
  const rawCollapsed = readStorageItem(COLLAPSED_CATS_STORAGE_KEY, null);

  const normalizedMain = normalizeScopeData({
    rawTasks,
    rawCats,
    rawReorder,
    rawCollapsed,
  });
  mainScope = normalizedMain.scope;
  if (normalizedMain.tasksChanged) persistMainTasks();

  const workspaceIds = new Set();
  workspaces = readStorageArray(WORKSPACES_STORAGE_KEY)
    .map((w) => normalizeWorkspace(w, workspaceIds))
    .filter(Boolean);

  if (activeWorkspaceId && !getWorkspaceById(activeWorkspaceId)) {
    activeWorkspaceId = null;
  }

  mementoConfig = normalizeMementoConfig(
    readStorageItem(MEMENTO_CONFIG_STORAGE_KEY, null),
  );

  const habitIds = new Set();
  habits = readStorageArray(HABITS_STORAGE_KEY)
    .map((h) => normalizeHabit(h, habitIds))
    .filter(Boolean);

  const countdownIds = new Set();
  countdowns = readStorageArray(COUNTDOWNS_STORAGE_KEY)
    .map((c) => normalizeCountdown(c, countdownIds))
    .filter(Boolean);

  cards = normalizeCardsList(readStorageItem(CARDS_STORAGE_KEY, null));
  menuOrder = normalizeMenuOrder(readStorageItem(MENU_ORDER_STORAGE_KEY, null));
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
    cards: cards.map(serializeCard),
    menuOrder: [...menuOrder],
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
    cards: JSON.stringify(cards.map(serializeCard)),
    menuOrder: JSON.stringify(menuOrder),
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

  cards =
    raw.cards !== undefined
      ? normalizeCardsList(raw.cards)
      : raw.cardsState !== undefined
        ? normalizeCardsList(raw.cardsState)
        : [];

  menuOrder =
    raw.menuOrder !== undefined
      ? normalizeMenuOrder(raw.menuOrder)
      : [...DEFAULT_MENU_ITEM_ORDER];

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
    persistCards(),
    persistMenuOrder(),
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
    restoreCardsSnapshot(previous.cards);
    restoreMenuOrderSnapshot(previous.menuOrder);
    activeWorkspaceId = previous.activeWorkspaceId;
    mementoConfig = previous.mementoConfig;
    return failure;
  }
  return { ok: true };
}

/* ── Scope View State & Queries ──────────────────────────────────────────── */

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
export function isCategoryCollapsed(categoryRef) {
  const scope = getActiveScope();
  const cat = findCategoryInScope(scope, categoryRef);
  return cat ? scope.collapsedCategories.has(cat.id) : false;
}

/** Toggle and persist the collapsed state for a category section in the active scope. */
export function toggleCategoryCollapsed(categoryRef) {
  const scope = getActiveScope();
  const cat = findCategoryInScope(scope, categoryRef);
  if (!cat) return { ok: false, error: "Category no longer exists" };
  const prev = new Set(scope.collapsedCategories);
  if (scope.collapsedCategories.has(cat.id)) {
    scope.collapsedCategories.delete(cat.id);
  } else {
    scope.collapsedCategories.add(cat.id);
  }
  const res = persistScopeCollapsedCategories(scope);
  if (!res.ok) scope.collapsedCategories = prev;
  return res;
}

/** Ensure a category section is expanded within `scope`. */
function expandCategoryInScope(scope, categoryRef) {
  const cat = findCategoryInScope(scope, categoryRef);
  if (!cat || !scope.collapsedCategories.has(cat.id)) return { ok: true };
  const prev = new Set(scope.collapsedCategories);
  scope.collapsedCategories.delete(cat.id);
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

/** Return non-archived categories in the active scope. */
export function getActiveCategories() {
  return getActiveScope().categories.filter((c) => !c.archived);
}

/** Return archived custom categories in the main scope (always empty inside workspaces). */
export function getArchivedCategories() {
  if (getActiveScope() !== mainScope) return [];
  return mainScope.categories.filter(
    (c) => Boolean(c.archived) && !isReservedCategory(c),
  );
}

/** Find a category by ID in the active scope, or return null if missing. */
export function getCategoryById(categoryId) {
  return getActiveScope().categories.find((c) => c.id === categoryId) || null;
}

/** Return the combined count of tasks + subtasks in a category in the active scope. */
export function getCategoryItemCount(categoryRef) {
  const scope = getActiveScope();
  const cat = findCategoryInScope(scope, categoryRef);
  if (!cat) return 0;
  return countScopeCategoryItems(scope, cat.id);
}

/** Check whether `incomingCount` more items can be added to a category without exceeding its limit. */
export function canAddToCategory(categoryRef, incomingCount = 1) {
  const scope = getActiveScope();
  const cat = resolveCategoryInScope(scope, categoryRef);
  return checkCategoryCapacity(scope, cat, incomingCount);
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

/** Resolve the accent hex color for a category ID or name in the active scope. */
export function getCategoryColor(categoryRef) {
  const found = findCategoryInScope(getActiveScope(), categoryRef);
  return found ? found.color : UNCATEGORIZED_COLOR;
}

/* ── Tasks & Subtasks CRUD ───────────────────────────────────────────────── */

/** Synchronize a task or subtask's canonical `status`, `done`, `doingAt`, and `completedAt`. */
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
  } else {
    delete item.completedAt;
  }
}

/** Apply optional `status` or `done` updates while keeping both fields synchronized. */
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

/** Apply shared title, schedule, description, and status field updates to a task or subtask. */
function applyCommonItemUpdates(item, updates, emptyTitleError) {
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
    (updates.endDue !== undefined && item.endDue !== prevEndDue) ||
    !item.startDue ||
    item.endDue
  ) {
    delete item.autoStartDue;
  }
  if (updates.description !== undefined) {
    item.description = normalizeMultiline(updates.description, DESC_MAX);
  }
  return applyItemStatusUpdates(item, updates);
}

/** Resolve an owning main task or subtask (plus its parent task) in the active scope. */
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

/** Auto-fill `startDue` on `doing` and `endDue` on `done` for items without a planned schedule. */
function applyAutoScheduleOnStatusChange(item, parent, prevStatus, nextStatus, nowMs) {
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
      delete item.autoStartDue;
    }
  }
}

/** Commit a status change or status cycle on a task or subtask with rollback protection. */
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

/** Create and persist a new main task inside `scope`. */
function createTaskInTargetScope(
  scope,
  {
    title,
    categoryId,
    category,
    startDue,
    endDue,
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
        createdAt,
        ...(doingAt != null ? { doingAt } : {}),
        ...(status === "done" ? { completedAt: createdAt } : {}),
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

/** Create and persist a new main task in the active scope. */
export function createTask(params) {
  return createTaskInTargetScope(getActiveScope(), params);
}

/** Create and persist a new main task in `"main"` or an active workspace ID. */
export function createTaskInScope(targetScopeId, params) {
  const scope =
    targetScopeId && targetScopeId !== "main"
      ? workspaces.find((w) => w.id === targetScopeId && !w.archived) || mainScope
      : mainScope;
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
  if (!isReorderMode()) return { ok: false, error: "Turn on reorder layout to rearrange tasks" };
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
  if (!isReorderMode()) return { ok: false, error: "Turn on reorder layout to move tasks" };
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

/** Create and persist a subtask under a parent task (only when reorder layout is on). */
export function createSubtask(
  parentId,
  {
    title,
    startDue,
    endDue,
    description,
    status: rawStatus,
    done: rawDone,
    createdAt: rawCreatedAt,
    nowMs = Date.now(),
  },
) {
  if (!isReorderMode()) {
    return { ok: false, error: "Turn on reorder layout to add subtasks" };
  }
  const cleanTitle = normalizeSingleLine(title, NAME_MAX);
  if (!cleanTitle) return { ok: false, error: "Enter a subtask name" };
  const status = normalizeTaskStatus(rawStatus, rawDone);
  const createdAt =
    normalizeOptionalTimestamp(rawCreatedAt) ??
    normalizeOptionalTimestamp(nowMs) ??
    Date.now();
  return commitTasksMutation((scope) => {
    const parent = getTaskById(parentId);
    if (!parent) return { ok: false, error: "Parent task no longer exists" };

    const parentCat = resolveCategoryInScope(scope, parent.categoryId);
    const cap = checkCategoryCapacity(scope, parentCat, 1);
    if (!cap.ok) return cap;

    const sub = {
      id: generateId(),
      title: cleanTitle,
      startDue: startDue || "",
      endDue: endDue || "",
      createdAt,
      ...(status === "doing" ? { doingAt: createdAt } : {}),
      ...(status === "done" ? { completedAt: createdAt } : {}),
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
  if (!isReorderMode()) return { ok: false, error: "Turn on reorder layout to move tasks" };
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
        return { ok: false, error: "Only tasks without subtasks can become a subtask" };
      }

      if (task.categoryId !== target.categoryId) {
        const targetCat = resolveCategoryInScope(scope, target.categoryId);
        const cap = checkCategoryCapacity(scope, targetCat, 1);
        if (!cap.ok) return cap;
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
        ...(task.autoStartDue && task.startDue && !task.endDue
          ? { autoStartDue: true }
          : {}),
        ...(task.createdAt != null ? { createdAt: task.createdAt } : {}),
        ...(subStatus === "doing" && task.doingAt != null
          ? { doingAt: task.doingAt }
          : {}),
        ...(subStatus === "done" && task.completedAt != null
          ? { completedAt: task.completedAt }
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
  if (!isReorderMode()) return { ok: false, error: "Turn on reorder layout to move subtasks" };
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
      const task = {
        id: promotedId,
        title: sub.title,
        categoryId: targetCat.id,
        category: targetCat.name,
        startDue: sub.startDue || "",
        endDue: sub.endDue || "",
        ...(sub.autoStartDue && sub.startDue && !sub.endDue
          ? { autoStartDue: true }
          : {}),
        ...(sub.createdAt != null ? { createdAt: sub.createdAt } : {}),
        ...(taskStatus === "doing" && sub.doingAt != null
          ? { doingAt: sub.doingAt }
          : {}),
        ...(taskStatus === "done" && sub.completedAt != null
          ? { completedAt: sub.completedAt }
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

/* ── Categories CRUD ─────────────────────────────────────────────────────── */

/**
 * Atomically execute a mutation that touches both `scope.categories` and `scope.tasks`
 * (and optionally `scope.collapsedCategories`), rolling back storage and memory on failure.
 */
function commitCategoryAndTaskMutation(mutate) {
  const scope = getActiveScope();
  const prevCatsJson = JSON.stringify(scope.categories);
  const prevTasksJson = JSON.stringify(scope.tasks);
  const prevCollapsed = new Set(scope.collapsedCategories);

  const rollbackMemory = () => {
    scope.categories = JSON.parse(prevCatsJson);
    scope.tasks = JSON.parse(prevTasksJson);
    scope.collapsedCategories = prevCollapsed;
  };

  const outcome = mutate(scope);
  if (!outcome.ok) {
    rollbackMemory();
    return outcome;
  }

  if (scope !== mainScope) {
    const wsRes = persistWorkspaces();
    if (!wsRes.ok) {
      rollbackMemory();
      return wsRes;
    }
    return outcome;
  }

  if (outcome.tasksTouched) {
    const taskRes = persistMainTasks();
    if (!taskRes.ok) {
      rollbackMemory();
      return taskRes;
    }
  }

  const catRes = persistMainCategories();
  if (!catRes.ok) {
    if (outcome.tasksTouched) {
      persistItem(
        TASKS_STORAGE_KEY,
        prevTasksJson,
        "tasks rollback",
        "Could not restore tasks after failed category change",
      );
    }
    rollbackMemory();
    return catRes;
  }

  if (outcome.collapsedTouched) {
    const collapseRes = persistMainCollapsedCategories();
    if (!collapseRes.ok) {
      scope.collapsedCategories = prevCollapsed;
    }
  }

  return outcome;
}

/** Add a new custom category in the active scope (duplicate custom names are allowed). */
export function addCategory(rawName, color, rawLimit = null) {
  const name = normalizeSingleLine(rawName, CAT_MAX);
  if (!name) return { ok: false, error: "Enter a category name" };
  if (isReservedCategory(name)) {
    return { ok: false, error: `"${UNCATEGORIZED_NAME}" is reserved` };
  }
  const limitCheck = parseCategoryLimit(rawLimit);
  if (!limitCheck.ok) return limitCheck;

  return commitCategoriesMutation((scope) => {
    const seenIds = new Set(scope.categories.map((c) => c.id));
    seenIds.add(UNCATEGORIZED_ID);
    const category = {
      id: ensureUniqueId(null, seenIds),
      name,
      color: normalizeHexColor(color),
      limit: limitCheck.limit,
      archived: false,
    };
    scope.categories.push(category);
    return { ok: true, category };
  });
}

/** Update a custom category's name, border color, and/or item limit in the active scope. */
export function updateCategory(categoryRef, updates = {}) {
  return commitCategoryAndTaskMutation((scope) => {
    const cat = findCategoryInScope(scope, categoryRef);
    if (!cat) return { ok: false, error: "Category no longer exists" };
    if (isReservedCategory(cat)) {
      return { ok: false, error: `"${UNCATEGORIZED_NAME}" cannot be edited` };
    }

    let nextName = cat.name;
    if (updates.name !== undefined) {
      const cleanName = normalizeSingleLine(updates.name, CAT_MAX);
      if (!cleanName) return { ok: false, error: "Enter a category name" };
      if (isReservedCategory(cleanName)) {
        return { ok: false, error: `"${UNCATEGORIZED_NAME}" is reserved` };
      }
      nextName = cleanName;
    }

    let nextLimit = cat.limit;
    if (updates.limit !== undefined) {
      const limitCheck = parseCategoryLimit(updates.limit);
      if (!limitCheck.ok) return limitCheck;
      nextLimit = limitCheck.limit;
    }

    const nextColor =
      updates.color !== undefined
        ? normalizeHexColor(updates.color, cat.color)
        : cat.color;

    const nameChanged = nextName !== cat.name;
    cat.name = nextName;
    cat.color = nextColor;
    cat.limit = nextLimit;

    let tasksTouched = false;
    if (nameChanged) {
      for (const task of scope.tasks) {
        if (task.categoryId === cat.id && task.category !== nextName) {
          task.category = nextName;
          tasksTouched = true;
        }
      }
    }

    return { ok: true, category: cat, tasksTouched };
  });
}

/** Update the color of an existing custom category in the active scope. */
export function updateCategoryColor(categoryRef, color) {
  const cat = findCategoryInScope(getActiveScope(), categoryRef);
  if (isReservedCategory(cat || categoryRef)) {
    return { ok: false, error: `"${UNCATEGORIZED_NAME}" color cannot be changed` };
  }
  return updateCategory(categoryRef, { color });
}

/** Reorder categories in any user-defined order (when reorder layout is on). */
export function reorderCategories(orderedRefs) {
  if (!isReorderMode()) return { ok: false, error: "Turn on reorder layout to rearrange categories" };
  return commitCategoriesMutation((scope) => {
    if (!Array.isArray(orderedRefs) || orderedRefs.length === 0) {
      return { ok: false, error: "Invalid category order" };
    }

    const byId = new Map(scope.categories.map((c) => [c.id, c]));
    const seenIds = new Set();
    const reordered = [];

    for (const ref of orderedRefs) {
      let match = byId.get(ref);
      if (!match) {
        match = scope.categories.find((c) => !seenIds.has(c.id) && c.name === ref);
      }
      if (!match || seenIds.has(match.id)) continue;
      seenIds.add(match.id);
      reordered.push(match);
    }
    // Keep any hidden/empty categories not currently rendered in their original relative order.
    for (const cat of scope.categories) {
      if (!seenIds.has(cat.id)) reordered.push(cat);
    }

    scope.categories = reordered;
    return { ok: true };
  });
}

/**
 * Delete a custom category in the active scope and reassign affected tasks to "Uncategorized".
 * Rolls back in-memory state and best-effort reverts storage if persistence fails.
 */
export function deleteCategory(categoryRef) {
  return commitCategoryAndTaskMutation((scope) => {
    const cat = findCategoryInScope(scope, categoryRef);
    if (!cat) {
      if (isReservedCategory(categoryRef)) {
        return { ok: false, error: `"${UNCATEGORIZED_NAME}" cannot be deleted` };
      }
      return { ok: false, error: "Category no longer exists" };
    }
    if (isReservedCategory(cat)) {
      return { ok: false, error: `"${UNCATEGORIZED_NAME}" cannot be deleted` };
    }

    scope.categories = scope.categories.filter((c) => c.id !== cat.id);
    let movedCount = 0;
    for (const t of scope.tasks) {
      if (t.categoryId === cat.id) {
        t.categoryId = UNCATEGORIZED_ID;
        t.category = UNCATEGORIZED_NAME;
        movedCount++;
      }
    }
    const collapsedTouched = scope.collapsedCategories.delete(cat.id);

    return {
      ok: true,
      movedCount,
      tasksTouched: movedCount > 0,
      collapsedTouched,
    };
  });
}

/** Archive or unarchive a custom category on the main todo list (workspaces archive as a whole). */
export function setCategoryArchived(categoryRef, archived) {
  if (getActiveScope() !== mainScope) {
    return {
      ok: false,
      error: "Categories can only be archived on the main todo list",
    };
  }
  return commitCategoriesMutation((scope) => {
    const cat = findCategoryInScope(scope, categoryRef);
    if (!cat) {
      if (isReservedCategory(categoryRef)) {
        return { ok: false, error: `"${UNCATEGORIZED_NAME}" cannot be archived` };
      }
      return { ok: false, error: "Category no longer exists" };
    }
    if (isReservedCategory(cat)) {
      return { ok: false, error: `"${UNCATEGORIZED_NAME}" cannot be archived` };
    }
    cat.archived = Boolean(archived);
    return { ok: true, category: cat };
  });
}

/* ── Workspaces CRUD ─────────────────────────────────────────────────────── */

/** Return the in-memory list of all workspaces. */
export function getWorkspaces() {
  return workspaces;
}

/** Return the in-memory list of active (non-archived) workspaces. */
export function getActiveWorkspaces() {
  return workspaces.filter((w) => !w.archived);
}

/** Return the in-memory list of archived workspaces. */
export function getArchivedWorkspaces() {
  return workspaces.filter((w) => Boolean(w.archived));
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
    archived: false,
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

/** Archive or unarchive an entire workspace and persist. */
export function setWorkspaceArchived(workspaceId, archived) {
  return commitWorkspacesMutation(() => {
    const workspace = getWorkspaceById(workspaceId);
    if (!workspace) return { ok: false, error: "Workspace no longer exists" };
    workspace.archived = Boolean(archived);
    return { ok: true, workspace };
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

/** Reorder workspaces (either all workspaces or the active/archived partition) and persist. */
export function reorderWorkspaces(orderedWorkspaceIds) {
  return commitWorkspacesMutation(() => {
    if (!Array.isArray(orderedWorkspaceIds) || orderedWorkspaceIds.length === 0) {
      return { ok: false, error: "Invalid item order" };
    }
    if (orderedWorkspaceIds.length === workspaces.length) {
      const check = reorderByIds(workspaces, orderedWorkspaceIds);
      if (!check.ok) return check;
      workspaces = check.reordered;
      return { ok: true };
    }

    const first = getWorkspaceById(orderedWorkspaceIds[0]);
    if (!first) return { ok: false, error: "Invalid item order" };

    const targetArchived = Boolean(first.archived);
    const subsetIndices = [];
    const subsetItems = [];
    for (let i = 0; i < workspaces.length; i++) {
      if (Boolean(workspaces[i].archived) === targetArchived) {
        subsetIndices.push(i);
        subsetItems.push(workspaces[i]);
      }
    }

    const check = reorderByIds(subsetItems, orderedWorkspaceIds);
    if (!check.ok) return check;

    for (let i = 0; i < subsetIndices.length; i++) {
      workspaces[subsetIndices[i]] = check.reordered[i];
    }
    return { ok: true };
  });
}

/* ── Memento Mori Configuration ──────────────────────────────────────────── */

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

/* ── Habit Chains CRUD ───────────────────────────────────────────────────── */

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

/** Reorder habit chains and persist the updated sequence. */
export function reorderHabits(orderedHabitIds) {
  return commitHabitsMutation(() => {
    const check = reorderByIds(habits, orderedHabitIds);
    if (!check.ok) return check;
    habits = check.reordered;
    return { ok: true };
  });
}

/** Cycle a habit chain's day status (`null -> done -> skipped -> wont -> null`) and persist. */
export function cycleHabitDayStatus(
  habitId,
  dateKey,
  todayKey = toDayStr(Date.now()),
) {
  if (!isValidCalendarDayKey(dateKey)) {
    return { ok: false, error: "Invalid habit date" };
  }
  if (isValidCalendarDayKey(todayKey) && dateKey > todayKey) {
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

/* ── Countdowns CRUD ─────────────────────────────────────────────────────── */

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

/* ── Routine Cards CRUD ──────────────────────────────────────────────────── */

/** Return true if `card` was marked done on `dateKey` (`YYYY-MM-DD`). */
export function isCardDoneOnDate(card, dateKey = toDayStr(Date.now())) {
  if (!card || !card.done || !isValidCalendarDayKey(dateKey)) return false;
  return card.done[dateKey] === true;
}

/** Return the in-memory list of routine cards. */
export function getCards() {
  return cards;
}

/** Find a routine card by ID, or return null if missing. */
export function getCardById(cardId) {
  return cards.find((c) => c.id === cardId) || null;
}

/** Create and persist a new routine card (`createdDate` defaults to today). */
export function createCard(
  { title, description = "", createdDate } = {},
  nowMs = Date.now(),
) {
  const cleanTitle = normalizeSingleLine(title, NAME_MAX);
  if (!cleanTitle) return { ok: false, error: "Enter a card title" };

  const todayKey = isValidCalendarDayKey(createdDate)
    ? createdDate
    : toDayStr(nowMs);
  return commitCardsMutation(() => {
    const card = {
      id: generateId(),
      title: cleanTitle,
      description: normalizeMultiline(description, DESC_MAX),
      createdDate: todayKey,
      done: {},
    };
    cards.push(card);
    return { ok: true, card };
  });
}

/** Update and persist an existing routine card's title and/or description. */
export function updateCard(cardId, updates = {}) {
  return commitCardsMutation(() => {
    const card = getCardById(cardId);
    if (!card) return { ok: false, error: "Card no longer exists" };

    if (updates.title !== undefined) {
      const cleanTitle = normalizeSingleLine(updates.title, NAME_MAX);
      if (!cleanTitle) return { ok: false, error: "Enter a card title" };
      card.title = cleanTitle;
    }
    if (updates.description !== undefined) {
      card.description = normalizeMultiline(updates.description, DESC_MAX);
    }
    return { ok: true, card };
  });
}

/** Delete and persist a routine card. */
export function deleteCard(cardId) {
  return commitCardsMutation(() => {
    const prevLen = cards.length;
    cards = cards.filter((c) => c.id !== cardId);
    if (cards.length === prevLen) {
      return { ok: false, error: "Card was already deleted" };
    }
    return { ok: true };
  });
}

/** Set or toggle a routine card's completion state for `nowMs`'s calendar day and persist. */
export function toggleCardDone(cardId, completed = undefined, nowMs = Date.now()) {
  const todayKey = toDayStr(nowMs);
  return commitCardsMutation(() => {
    const card = getCardById(cardId);
    if (!card) return { ok: false, error: "Card no longer exists" };

    const doneMap =
      card.done && typeof card.done === "object" ? { ...card.done } : {};
    const wasDone = doneMap[todayKey] === true;
    const nextDone = completed === undefined ? !wasDone : Boolean(completed);
    if (nextDone) {
      doneMap[todayKey] = true;
    } else {
      delete doneMap[todayKey];
    }
    card.done = doneMap;
    return { ok: true, completed: nextDone, dateKey: todayKey, card };
  });
}

/* ── Main Menu Order ─────────────────────────────────────────────────────── */

/** Return the ordered list of item IDs for `#appMenuSheet`. */
export function getMenuOrder() {
  return [...menuOrder];
}

/** Reorder main menu items and persist the updated sequence atomically. */
export function reorderMenuItems(orderedIds) {
  return commitSnapshotMutation({
    snapshot: () => JSON.stringify(menuOrder),
    restore: restoreMenuOrderSnapshot,
    persist: persistMenuOrder,
    mutate: () => {
      const check = reorderByIds(
        menuOrder.map((id) => ({ id })),
        orderedIds,
      );
      if (!check.ok) return check;
      menuOrder = check.reordered.map((item) => item.id);
      return { ok: true };
    },
  });
}

/* ── Weekly AI Review Snapshot ───────────────────────────────────────────── */

/** Compute local inclusive `[startMs, endMs]` bounds for a `YYYY-MM-DD` day string. */
function localDayBoundsMs(dayStr) {
  const [y, m, d] = dayStr.split("-").map(Number);
  return {
    startMs: new Date(y, m - 1, d, 0, 0, 0, 0).getTime(),
    endMs: new Date(y, m - 1, d, 23, 59, 59, 999).getTime(),
  };
}

/**
 * Collect Tasks & Subtasks from the rolling last 7 days across main list
 * (including archived categories) and all workspaces (including archived),
/** Serialize task or subtask comments and replies concisely for AI context. */
function serializeCommentsForAi(rawComments) {
  if (!Array.isArray(rawComments) || rawComments.length === 0) return [];
  const out = [];
  for (const comment of rawComments) {
    const body = normalizeMultiline(comment?.body, COMMENT_MAX);
    if (!body) continue;
    const replies = Array.isArray(comment.replies)
      ? comment.replies
          .map((reply) => normalizeMultiline(reply?.body, COMMENT_MAX))
          .filter(Boolean)
      : [];
    out.push({
      body,
      ...(replies.length > 0 ? { replies } : {}),
    });
  }
  return out;
}

/**
 * Build a privacy-trimmed snapshot of the past 7 days across Main list and Workspaces
 * (including archived items), covering tasks/subtasks created or moved to `doing`/`done`
 * in the last 7 days, all Routine Cards' 7-day states, and all Habit Chains' 7-day statuses.
 */
export function getWeeklyReviewSnapshot(nowMs = Date.now()) {
  const ts = normalizeOptionalTimestamp(nowMs) ?? Date.now();
  const endDay = toDayStr(ts);
  const startDay = shiftDay(endDay, -(REVIEW_WINDOW_DAYS - 1));
  const { startMs: windowStartMs } = localDayBoundsMs(startDay);
  const { endMs: windowEndMs } = localDayBoundsMs(endDay);

  const daysInWindow = [];
  for (let offset = 0; offset < REVIEW_WINDOW_DAYS; offset++) {
    daysInWindow.push(shiftDay(startDay, offset));
  }

  const matchesWeeklyItem = (item) => {
    if (!item || typeof item !== "object") return false;
    const status = normalizeTaskStatus(item.status, item.done);
    const createdAt = normalizeOptionalTimestamp(item.createdAt);
    const doingAt = normalizeOptionalTimestamp(item.doingAt);
    const completedAt = normalizeOptionalTimestamp(item.completedAt);
    const itemStartMs = parseLocalInput(item.startDue);
    const itemEndMs = parseLocalInput(item.endDue);

    if (
      createdAt != null &&
      createdAt >= windowStartMs &&
      createdAt <= windowEndMs
    ) {
      return true;
    }
    if (status === "doing") {
      if (doingAt != null) {
        return doingAt >= windowStartMs && doingAt <= windowEndMs;
      }
      if (itemStartMs != null) {
        const startDayStr = toDayStr(itemStartMs);
        if (startDayStr >= startDay && startDayStr <= endDay) return true;
      }
    }
    if (status === "done") {
      const completedInWindow =
        completedAt != null &&
        completedAt >= windowStartMs &&
        completedAt <= windowEndMs;
      const endDayStr = itemEndMs != null ? toDayStr(itemEndMs) : "";
      const endInWindow =
        Boolean(endDayStr) && endDayStr >= startDay && endDayStr <= endDay;
      if (completedInWindow || endInWindow) return true;
    }

    // Legacy fallback for pre-existing items created before timestamps existed.
    if (
      createdAt == null &&
      doingAt == null &&
      completedAt == null &&
      (itemStartMs != null || itemEndMs != null)
    ) {
      const a = itemStartMs != null ? toDayStr(itemStartMs) : toDayStr(itemEndMs);
      const b = itemEndMs != null ? toDayStr(itemEndMs) : a;
      const spanStart = a <= b ? a : b;
      const spanEnd = a <= b ? b : a;
      return spanEnd >= startDay && spanStart <= endDay;
    }
    return false;
  };

  const counts = {
    total: 0,
    todo: 0,
    doing: 0,
    done: 0,
    "wont-do": 0,
  };

  const scopeEntries = [
    {
      scopeId: "main",
      scopeName: "Main list",
      archivedWorkspace: false,
      tasks: mainScope.tasks,
      categories: mainScope.categories,
    },
    ...workspaces.map((ws) => ({
      scopeId: ws.id,
      scopeName: ws.name,
      archivedWorkspace: Boolean(ws.archived),
      tasks: ws.tasks,
      categories: ws.categories,
    })),
  ];

  const items = [];
  for (const entry of scopeEntries) {
    const categoriesById = new Map(entry.categories.map((c) => [c.id, c]));
    for (const task of entry.tasks) {
      const taskMatched = matchesWeeklyItem(task);
      const matchedSubs = Array.isArray(task.subs)
        ? task.subs.filter((sub) => matchesWeeklyItem(sub))
        : [];
      if (!taskMatched && matchedSubs.length === 0) continue;

      const taskStatus = normalizeTaskStatus(task.status, task.done);
      if (taskMatched) {
        counts.total += 1;
        counts[taskStatus] = (counts[taskStatus] || 0) + 1;
      }

      const serializedSubs = matchedSubs.map((sub) => {
        const subStatus = normalizeTaskStatus(sub.status, sub.done);
        counts.total += 1;
        counts[subStatus] = (counts[subStatus] || 0) + 1;
        return {
          id: sub.id,
          title: sub.title,
          description: sub.description || "",
          status: subStatus,
          createdDay: sub.createdAt != null ? toDayStr(sub.createdAt) : "",
          doingDay: sub.doingAt != null ? toDayStr(sub.doingAt) : "",
          completedDay: sub.completedAt != null ? toDayStr(sub.completedAt) : "",
          startDue: sub.startDue || "",
          endDue: sub.endDue || "",
          comments: serializeCommentsForAi(sub.comments),
        };
      });

      const cat = categoriesById.get(task.categoryId);
      const categoryName = cat?.name || task.category || UNCATEGORIZED_NAME;
      const archivedCategory = Boolean(cat?.archived);

      items.push({
        id: task.id,
        scopeId: entry.scopeId,
        scopeName: entry.scopeName,
        archived: entry.archivedWorkspace || archivedCategory,
        archivedWorkspace: entry.archivedWorkspace,
        archivedCategory,
        category: categoryName,
        ...(cat?.limit != null ? { categoryLimit: cat.limit } : {}),
        title: task.title,
        description: task.description || "",
        status: taskStatus,
        matchedSelf: taskMatched,
        createdDay: task.createdAt != null ? toDayStr(task.createdAt) : "",
        doingDay: task.doingAt != null ? toDayStr(task.doingAt) : "",
        completedDay: task.completedAt != null ? toDayStr(task.completedAt) : "",
        startDue: task.startDue || "",
        endDue: task.endDue || "",
        comments: taskMatched ? serializeCommentsForAi(task.comments) : [],
        subtasks: serializedSubs,
      });
    }
  }

  const snapshotCards = cards.map((card) => {
    const past7Days = {};
    for (const dayKey of daysInWindow) {
      if (card.createdDate && dayKey < card.createdDate) continue;
      past7Days[dayKey] = card.done?.[dayKey] === true;
    }
    return {
      title: card.title,
      ...(card.description ? { description: card.description } : {}),
      createdDate: card.createdDate,
      todayDone: card.done?.[endDay] === true,
      past7Days,
    };
  });

  const snapshotHabits = habits.map((habit) => {
    const past7Days = {};
    for (const dayKey of daysInWindow) {
      past7Days[dayKey] = normalizeHabitStatus(habit.done?.[dayKey]) || "none";
    }
    return {
      name: habit.name,
      past7Days,
    };
  });

  return {
    startDay,
    endDay,
    counts,
    items,
    cards: snapshotCards,
    habits: snapshotHabits,
    activeScopes: [
      { id: "main", name: "Main list" },
      ...getActiveWorkspaces().map((ws) => ({ id: ws.id, name: ws.name })),
    ],
  };
}
