/**
 * Core store state, entity normalization, localStorage persistence, and atomic
 * commit/rollback helpers shared across domain store modules.
 */

import {
  CAT_MAX,
  CATEGORIES_STORAGE_KEY,
  COLLAPSED_CATS_STORAGE_KEY,
  COMMENT_MAX,
  COUNTDOWNS_STORAGE_KEY,
  DEFAULT_AUTHOR,
  DEFAULT_MENU_ITEM_ORDER,
  DESC_MAX,
  HABIT_DEFAULT_COLOR,
  HABITS_STORAGE_KEY,
  MEMENTO_BOUNDS,
  MEMENTO_CONFIG_STORAGE_KEY,
  MEMENTO_DEFAULTS,
  MENU_ORDER_STORAGE_KEY,
  NAME_MAX,
  REORDER_LAYOUT_STORAGE_KEY,
  ROUTINES_STORAGE_KEY,
  TASKS_STORAGE_KEY,
  UNCATEGORIZED_COLOR,
  UNCATEGORIZED_ID,
  UNCATEGORIZED_NAME,
  WORKSPACES_STORAGE_KEY,
} from "../constants.js";
import {
  generateId,
  normalizeHabitStatus,
  normalizeMultiline,
  normalizeSingleLine,
  normalizeTaskPriority,
  normalizeTaskStatus,
  parseLocalInput,
  toDayStr,
} from "../utils.js";

/* ── Shared Store State ──────────────────────────────────────────────────── */

/** Create a clean empty todo-list state scope (used for main list and each workspace). */
export function createDefaultScope() {
  return {
    tasks: [],
    categories: normalizeCategories([]),
    reorderMode: false,
    collapsedCategories: new Set(),
  };
}

let mainScope = createDefaultScope();
let workspaces = [];
let activeWorkspaceId = null;
let mementoConfig = { ...MEMENTO_DEFAULTS };
let habits = [];
let countdowns = [];
let routines = [];
let menuOrder = [...DEFAULT_MENU_ITEM_ORDER];

export function getMainScope() {
  return mainScope;
}

export function setMainScope(next) {
  mainScope = next;
}

export function getWorkspacesRef() {
  return workspaces;
}

export function setWorkspacesRef(next) {
  workspaces = next;
}

export function getMementoConfigRef() {
  return mementoConfig;
}

export function setMementoConfigRef(next) {
  mementoConfig = next;
}

export function getHabitsRef() {
  return habits;
}

export function setHabitsRef(next) {
  habits = next;
}

export function getCountdownsRef() {
  return countdowns;
}

export function setCountdownsRef(next) {
  countdowns = next;
}

export function getRoutinesRef() {
  return routines;
}

export function setRoutinesRef(next) {
  routines = next;
}

export function getMenuOrderRef() {
  return menuOrder;
}

export function setMenuOrderRef(next) {
  menuOrder = next;
}

/** Return the active state scope (main list or currently open workspace). */
export function getActiveScope() {
  if (activeWorkspaceId) {
    const ws = workspaces.find((w) => w.id === activeWorkspaceId);
    if (ws) return ws;
  }
  return mainScope;
}

/** Set the active scope (`null` for main todo list, or a workspace ID). */
export function setActiveWorkspace(workspaceId) {
  if (!workspaceId) {
    activeWorkspaceId = null;
    return true;
  }
  const ws = workspaces.find((w) => w.id === workspaceId) || null;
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

/* ── Normalization & Serialization ───────────────────────────────────────── */

/** Check whether a category reference or name matches the reserved fallback category. */
export function isReservedCategory(ref) {
  if (ref && typeof ref === "object") {
    return ref.id === UNCATEGORIZED_ID || isReservedCategory(ref.name);
  }
  const clean = String(ref ?? "").trim().toLowerCase();
  return clean === UNCATEGORIZED_ID || clean === UNCATEGORIZED_NAME.toLowerCase();
}

/** Validate and normalize a `#RRGGBB` hex color string, falling back when invalid. */
export function normalizeHexColor(hex, fallback = UNCATEGORIZED_COLOR) {
  return /^#[0-9a-fA-F]{6}$/.test(String(hex ?? ""))
    ? String(hex)
    : fallback;
}

/** Validate a YYYY-MM-DD local calendar day key. */
export function isValidCalendarDayKey(key) {
  return (
    typeof key === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(key) &&
    parseLocalInput(`${key}T12:00`) != null
  );
}

/** Normalize an optional positive epoch millisecond timestamp, returning `null` if absent/invalid. */
export function normalizeOptionalTimestamp(raw) {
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

/** Ensure every loaded entity has a unique non-empty ID within `seenIds`. */
export function ensureUniqueId(rawId, seenIds) {
  let id = typeof rawId === "string" && rawId ? rawId : generateId();
  while (seenIds.has(id)) {
    id = generateId();
  }
  seenIds.add(id);
  return id;
}

function normalizeCategoryLimit(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isInteger(num) || num < 1) return null;
  return num;
}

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

function normalizeComments(rawList) {
  const commentIds = new Set();
  return Array.isArray(rawList)
    ? rawList.map((c) => normalizeComment(c, commentIds)).filter(Boolean)
    : [];
}

function normalizeSubtask(raw, seenSubIds) {
  if (!raw || typeof raw !== "object") return null;
  const title = normalizeSingleLine(raw.title, NAME_MAX);
  if (!title) return null;

  const startDue = parseLocalInput(raw.startDue) != null ? raw.startDue : "";
  const endDue = parseLocalInput(raw.endDue) != null ? raw.endDue : "";
  const status = normalizeTaskStatus(raw.status, raw.done);
  const priority = normalizeTaskPriority(raw.priority);
  const autoStartDue = Boolean(raw.autoStartDue && startDue && !endDue);
  const autoPlannedStart = Boolean(
    (raw.autoPlannedStart || raw.autoStartDue) && startDue,
  );
  const autoPlannedEnd = Boolean(raw.autoPlannedEnd && endDue);
  const createdAt = normalizeOptionalTimestamp(raw.createdAt);
  const doingAt =
    status === "doing" ? normalizeOptionalTimestamp(raw.doingAt) : null;
  const completedAt =
    status === "done" ? normalizeOptionalTimestamp(raw.completedAt) : null;
  const actualStartAt =
    normalizeOptionalTimestamp(raw.actualStartAt) ?? doingAt;
  const actualEndAt =
    normalizeOptionalTimestamp(raw.actualEndAt) ?? completedAt;

  return {
    id: ensureUniqueId(raw.id, seenSubIds),
    title,
    startDue,
    endDue,
    ...(priority !== "none" ? { priority } : {}),
    ...(autoStartDue ? { autoStartDue: true } : {}),
    ...(autoPlannedStart ? { autoPlannedStart: true } : {}),
    ...(autoPlannedEnd ? { autoPlannedEnd: true } : {}),
    ...(createdAt != null ? { createdAt } : {}),
    ...(doingAt != null ? { doingAt } : {}),
    ...(completedAt != null ? { completedAt } : {}),
    ...(actualStartAt != null ? { actualStartAt } : {}),
    ...(actualEndAt != null ? { actualEndAt } : {}),
    description: normalizeMultiline(raw.description, DESC_MAX),
    status,
    done: status === "done",
    comments: normalizeComments(raw.comments),
  };
}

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
  const priority = normalizeTaskPriority(raw.priority);
  const autoStartDue = Boolean(raw.autoStartDue && startDue && !endDue);
  const autoPlannedStart = Boolean(
    (raw.autoPlannedStart || raw.autoStartDue) && startDue,
  );
  const autoPlannedEnd = Boolean(raw.autoPlannedEnd && endDue);
  const createdAt = normalizeOptionalTimestamp(raw.createdAt);
  const doingAt =
    status === "doing" ? normalizeOptionalTimestamp(raw.doingAt) : null;
  const completedAt =
    status === "done" ? normalizeOptionalTimestamp(raw.completedAt) : null;
  const actualStartAt =
    normalizeOptionalTimestamp(raw.actualStartAt) ?? doingAt;
  const actualEndAt =
    normalizeOptionalTimestamp(raw.actualEndAt) ?? completedAt;

  return {
    id: ensureUniqueId(raw.id, seenTaskIds),
    title,
    categoryId,
    category,
    startDue,
    endDue,
    ...(priority !== "none" ? { priority } : {}),
    ...(autoStartDue ? { autoStartDue: true } : {}),
    ...(autoPlannedStart ? { autoPlannedStart: true } : {}),
    ...(autoPlannedEnd ? { autoPlannedEnd: true } : {}),
    ...(createdAt != null ? { createdAt } : {}),
    ...(doingAt != null ? { doingAt } : {}),
    ...(completedAt != null ? { completedAt } : {}),
    ...(actualStartAt != null ? { actualStartAt } : {}),
    ...(actualEndAt != null ? { actualEndAt } : {}),
    description: normalizeMultiline(raw.description, DESC_MAX),
    status,
    done: status === "done",
    subs,
    comments: normalizeComments(raw.comments),
  };
}

export function normalizeCategories(rawList, { allowArchived = true } = {}) {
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

export function normalizeScopeData({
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

export function normalizeWorkspace(raw, seenWorkspaceIds) {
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

export function serializeWorkspace(ws) {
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

export function restoreWorkspacesSnapshot(jsonStr) {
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

export function normalizeHabitColor(hex) {
  return normalizeHexColor(hex, HABIT_DEFAULT_COLOR);
}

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

export function normalizeHabit(raw, seenHabitIds) {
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

export function serializeHabit(habit) {
  return {
    id: habit.id,
    name: habit.name,
    color: habit.color,
    done: { ...(habit.done || {}) },
  };
}

export function restoreHabitsSnapshot(jsonStr) {
  const rawList = JSON.parse(jsonStr);
  habits = rawList.map((raw) => ({
    id: raw.id,
    name: raw.name,
    color: normalizeHabitColor(raw.color),
    done: normalizeHabitDoneMap(raw.done),
  }));
}

export function normalizeCountdown(raw, seenCountdownIds) {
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

export function serializeCountdown(countdown) {
  return {
    id: countdown.id,
    title: countdown.title,
    targetAt: countdown.targetAt,
  };
}

export function restoreCountdownsSnapshot(jsonStr) {
  const rawList = JSON.parse(jsonStr);
  countdowns = rawList.map((raw) => ({
    id: raw.id,
    title: raw.title,
    targetAt: raw.targetAt,
  }));
}

function normalizeRoutineStepDoneMap(rawDone) {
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

function normalizeRoutineStep(
  raw,
  seenStepIds,
  fallbackDate = toDayStr(Date.now()),
) {
  if (!raw || typeof raw !== "object") return null;
  const title = normalizeSingleLine(raw.title, NAME_MAX);
  if (!title) return null;

  const rawCreated =
    typeof raw.createdDate === "string" ? raw.createdDate.trim() : "";
  const createdDate = isValidCalendarDayKey(rawCreated)
    ? rawCreated
    : fallbackDate;

  return {
    id: ensureUniqueId(raw.id, seenStepIds),
    title,
    description: normalizeMultiline(raw.description, DESC_MAX),
    createdDate,
    done: normalizeRoutineStepDoneMap(raw.done),
  };
}

function normalizeRoutine(
  raw,
  seenRoutineIds,
  fallbackDate = toDayStr(Date.now()),
) {
  if (!raw || typeof raw !== "object") return null;
  const title = normalizeSingleLine(raw.title, NAME_MAX);
  if (!title) return null;

  const rawCreated =
    typeof raw.createdDate === "string" ? raw.createdDate.trim() : "";
  const createdDate = isValidCalendarDayKey(rawCreated)
    ? rawCreated
    : fallbackDate;

  const stepIds = new Set();
  const steps = Array.isArray(raw.steps)
    ? raw.steps
        .map((s) => normalizeRoutineStep(s, stepIds, createdDate))
        .filter(Boolean)
    : [];

  const rawSessionDate =
    typeof raw.sessionDate === "string" ? raw.sessionDate.trim() : "";
  const sessionDate = isValidCalendarDayKey(rawSessionDate)
    ? rawSessionDate
    : fallbackDate;
  const rawActiveId =
    typeof raw.activeStepId === "string" ? raw.activeStepId.trim() : "";
  const activeStepId = steps.some((s) => s.id === rawActiveId)
    ? rawActiveId
    : steps[0]?.id || null;
  const isCompleteView = steps.length > 0 && Boolean(raw.isCompleteView);

  return {
    id: ensureUniqueId(raw.id, seenRoutineIds),
    title,
    createdDate,
    steps,
    sessionDate,
    activeStepId,
    isCompleteView,
  };
}

export function serializeRoutineStep(step) {
  return {
    id: step.id,
    title: step.title,
    description: step.description,
    createdDate: step.createdDate,
    done: { ...(step.done || {}) },
  };
}

export function serializeRoutine(routine) {
  return {
    id: routine.id,
    title: routine.title,
    createdDate: routine.createdDate,
    steps: (routine.steps || []).map(serializeRoutineStep),
    sessionDate: routine.sessionDate,
    activeStepId: routine.activeStepId,
    isCompleteView: Boolean(routine.isCompleteView),
  };
}

export function normalizeRoutinesList(raw, fallbackDate = toDayStr(Date.now())) {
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
    : parsed && typeof parsed === "object" && Array.isArray(parsed.routines)
      ? parsed.routines
      : [];

  const routineIds = new Set();
  return rawArr
    .map((r) => normalizeRoutine(r, routineIds, fallbackDate))
    .filter(Boolean);
}

export function restoreRoutinesSnapshot(jsonStr) {
  routines = normalizeRoutinesList(jsonStr);
}

export function normalizeMenuOrder(raw) {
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
  for (const rawId of parsed) {
    const id = rawId === "cards" ? "routines" : rawId;
    if (typeof id !== "string" || !allowed.has(id) || seen.has(id)) continue;
    seen.add(id);
    ordered.push(id);
  }
  for (const id of DEFAULT_MENU_ITEM_ORDER) {
    if (!seen.has(id)) ordered.push(id);
  }
  return ordered;
}

export function restoreMenuOrderSnapshot(jsonStr) {
  menuOrder = normalizeMenuOrder(jsonStr);
}

function clampBirthDateYear(dateStr) {
  if (typeof dateStr !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  const [, rawY, rawM, rawD] = match;
  const origYear = Number(rawY);
  const month = Number(rawM);
  const day = Number(rawD);
  if (month < 1 || month > 12 || day < 1) return null;
  const origMaxDay = new Date(origYear, month, 0).getDate();
  if (day > origMaxDay) return null;

  const year = Math.min(
    MEMENTO_BOUNDS.birthYear.max,
    Math.max(MEMENTO_BOUNDS.birthYear.min, origYear),
  );
  const maxDay = new Date(year, month, 0).getDate();
  const clampedDay = Math.min(day, maxDay);
  return `${String(year).padStart(4, "0")}-${rawM}-${String(clampedDay).padStart(2, "0")}`;
}

export function normalizeMementoConfig(raw) {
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

  const normalizedBirthDate = clampBirthDateYear(parsed.birthDate);
  const birthYear = normalizedBirthDate
    ? Number(normalizedBirthDate.slice(0, 4))
    : normalizeBoundedInt(
        parsed.birthYear,
        MEMENTO_BOUNDS.birthYear,
        MEMENTO_DEFAULTS.birthYear,
      );
  const birthDate = normalizedBirthDate ?? `${birthYear}-01-01`;

  return {
    birthDate,
    birthYear,
    lifeExpectancy: normalizeBoundedInt(
      parsed.lifeExpectancy,
      MEMENTO_BOUNDS.lifeExpectancy,
      MEMENTO_DEFAULTS.lifeExpectancy,
    ),
  };
}

/* ── Persistence & Atomic Commit Helpers ─────────────────────────────────── */

/** Write a serialized entry to localStorage with quota/security error protection. */
export function persistItem(key, value, label, errorMessage) {
  try {
    localStorage.setItem(key, value);
    return { ok: true };
  } catch (err) {
    console.error(`Failed to save ${label} to localStorage:`, err);
    return { ok: false, error: errorMessage };
  }
}

export function persistMainTasks() {
  return persistItem(
    TASKS_STORAGE_KEY,
    JSON.stringify(mainScope.tasks),
    "tasks",
    "Could not save changes to device storage",
  );
}

export function persistMainCategories() {
  return persistItem(
    CATEGORIES_STORAGE_KEY,
    JSON.stringify(mainScope.categories),
    "categories",
    "Could not save categories to device storage",
  );
}

export function persistMainReorderMode() {
  return persistItem(
    REORDER_LAYOUT_STORAGE_KEY,
    String(mainScope.reorderMode),
    "reorder layout setting",
    "Could not save reorder layout setting",
  );
}

export function persistMainCollapsedCategories() {
  return persistItem(
    COLLAPSED_CATS_STORAGE_KEY,
    JSON.stringify([...mainScope.collapsedCategories]),
    "collapsed categories",
    "Could not save category view state",
  );
}

export function persistMementoConfig() {
  return persistItem(
    MEMENTO_CONFIG_STORAGE_KEY,
    JSON.stringify(mementoConfig),
    "memento mori settings",
    "Could not save Memento mori settings to device storage",
  );
}

export function persistWorkspaces() {
  return persistItem(
    WORKSPACES_STORAGE_KEY,
    JSON.stringify(workspaces.map(serializeWorkspace)),
    "workspaces",
    "Could not save workspaces to device storage",
  );
}

export function persistHabits() {
  return persistItem(
    HABITS_STORAGE_KEY,
    JSON.stringify(habits.map(serializeHabit)),
    "habit chains",
    "Could not save habit chains to device storage",
  );
}

export function persistCountdowns() {
  return persistItem(
    COUNTDOWNS_STORAGE_KEY,
    JSON.stringify(countdowns.map(serializeCountdown)),
    "countdowns",
    "Could not save countdowns to device storage",
  );
}

export function persistRoutines() {
  return persistItem(
    ROUTINES_STORAGE_KEY,
    JSON.stringify(routines.map(serializeRoutine)),
    "routines",
    "Could not save routines to device storage",
  );
}

export function persistMenuOrder() {
  return persistItem(
    MENU_ORDER_STORAGE_KEY,
    JSON.stringify(menuOrder),
    "menu order",
    "Could not save menu order to device storage",
  );
}

export function persistScopeTasks(scope) {
  return scope === mainScope ? persistMainTasks() : persistWorkspaces();
}

export function persistScopeCategories(scope) {
  return scope === mainScope ? persistMainCategories() : persistWorkspaces();
}

export function persistScopeReorderMode(scope) {
  return scope === mainScope ? persistMainReorderMode() : persistWorkspaces();
}

export function persistScopeCollapsedCategories(scope) {
  return scope === mainScope
    ? persistMainCollapsedCategories()
    : persistWorkspaces();
}

/** Look up a category in `scope` by ID first, then by name; returns `null` if absent. */
export function findCategoryInScope(scope, categoryRef) {
  if (!categoryRef || typeof categoryRef !== "string") return null;
  return (
    scope.categories.find((c) => c.id === categoryRef) ||
    scope.categories.find((c) => c.name === categoryRef) ||
    null
  );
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

/** Execute a task mutation atomically on `scope`, rolling back if persistence fails. */
export function commitTasksMutationForScope(scope, mutate, getExpandCat = null) {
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
export function commitTasksMutation(mutate, getExpandCat = null) {
  return commitTasksMutationForScope(getActiveScope(), mutate, getExpandCat);
}

/** Execute a category mutation atomically on the active scope, rolling back if persistence fails. */
export function commitCategoriesMutation(mutate) {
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

/**
 * Atomically execute a mutation touching both `scope.categories` and `scope.tasks`
 * (and optionally `scope.collapsedCategories`), rolling back storage and memory on failure.
 */
export function commitCategoryAndTaskMutation(mutate) {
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
    return { ...outcome, ...wsRes };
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

  return { ...outcome, ...catRes };
}

/** Execute a collection mutation atomically, restoring the prior snapshot on failure. */
export function commitSnapshotMutation({ snapshot, restore, persist, mutate }) {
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

export function commitWorkspacesMutation(mutate) {
  return commitSnapshotMutation({
    snapshot: () => JSON.stringify(workspaces.map(serializeWorkspace)),
    restore: restoreWorkspacesSnapshot,
    persist: persistWorkspaces,
    mutate,
  });
}

export function commitHabitsMutation(mutate) {
  return commitSnapshotMutation({
    snapshot: () => JSON.stringify(habits.map(serializeHabit)),
    restore: restoreHabitsSnapshot,
    persist: persistHabits,
    mutate,
  });
}

export function commitCountdownsMutation(mutate) {
  return commitSnapshotMutation({
    snapshot: () => JSON.stringify(countdowns.map(serializeCountdown)),
    restore: restoreCountdownsSnapshot,
    persist: persistCountdowns,
    mutate,
  });
}

export function commitRoutinesMutation(mutate) {
  return commitSnapshotMutation({
    snapshot: () => JSON.stringify(routines.map(serializeRoutine)),
    restore: restoreRoutinesSnapshot,
    persist: persistRoutines,
    mutate,
  });
}

/** Validate a 1-to-1 ID ordering against `items` and return the reordered array. */
export function reorderByIds(items, orderedIds) {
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

/* ── Boot Loader & Reorder Mode ──────────────────────────────────────────── */

function readStorageItem(key, fallback = null) {
  try {
    return localStorage.getItem(key);
  } catch {
    return fallback;
  }
}

function readStorageArray(key) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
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

  if (activeWorkspaceId && !workspaces.some((w) => w.id === activeWorkspaceId)) {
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

  routines = normalizeRoutinesList(readStorageItem(ROUTINES_STORAGE_KEY, null));
  menuOrder = normalizeMenuOrder(readStorageItem(MENU_ORDER_STORAGE_KEY, null));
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
