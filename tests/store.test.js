import assert from "node:assert/strict";
import test from "node:test";
import {
  CATEGORIES_STORAGE_KEY,
  COUNTDOWNS_STORAGE_KEY,
  DEFAULT_MENU_ITEM_ORDER,
  HABIT_DEFAULT_COLOR,
  HABITS_STORAGE_KEY,
  MEMENTO_CONFIG_STORAGE_KEY,
  MEMENTO_DEFAULTS,
  MENU_ORDER_STORAGE_KEY,
  TASKS_STORAGE_KEY,
  UNCATEGORIZED_COLOR,
  UNCATEGORIZED_ID,
  UNCATEGORIZED_NAME,
  WORKSPACES_STORAGE_KEY,
} from "../js/constants.js";
import {
  addCategory,
  canAddToCategory,
  convertTaskToSubtask,
  createCountdown,
  createHabit,
  createSubtask,
  createTask,
  createWorkspace,
  cycleHabitDayStatus,
  cycleSubtaskStatus,
  cycleTaskStatus,
  deleteCategory,
  deleteCountdown,
  deleteHabit,
  deleteWorkspace,
  exportState,
  getActiveCategories,
  getActiveWorkspaceId,
  getActiveWorkspaces,
  getArchivedCategories,
  getArchivedWorkspaces,
  getCategories,
  getCategoryById,
  getCategoryDetailNeighbors,
  getCategoryItemCount,
  getCountdownById,
  getCountdowns,
  getHabitById,
  getHabits,
  getMementoConfig,
  getMenuOrder,
  getStorageUsageBytes,
  getSubtaskById,
  getTaskById,
  getTasks,
  getWorkspaceById,
  getWorkspaces,
  importState,
  isCategoryCollapsed,
  isReorderMode,
  loadState,
  moveSubtask,
  moveTask,
  promoteSubtaskToTask,
  reorderCountdowns,
  reorderHabits,
  reorderMenuItems,
  reorderWorkspaces,
  setActiveWorkspace,
  setCategoryArchived,
  setReorderMode,
  setSubtaskStatus,
  setTaskStatus,
  setWorkspaceArchived,
  toggleCategoryCollapsed,
  toggleSubtaskDone,
  toggleTaskDone,
  updateCategory,
  updateCategoryColor,
  updateCountdown,
  updateHabit,
  updateMementoConfig,
  updateSubtask,
  updateTask,
  updateWorkspace,
} from "../js/store.js";
import { parseLocalInput, shiftDay, toDayStr, toLocalInput } from "../js/utils.js";

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  let failKey = null;
  let throwOnRead = false;
  return {
    getItem(key) {
      if (throwOnRead) throw new Error("read denied");
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      if (failKey && key === failKey) throw new Error("quota exceeded");
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    setFailKey(key) {
      failKey = key;
    },
    setThrowOnRead(flag) {
      throwOnRead = flag;
    },
  };
}

function resetStore(initial = {}) {
  const storage = createMemoryStorage(initial);
  globalThis.localStorage = storage;
  setActiveWorkspace(null);
  loadState();
  return storage;
}

test("loadState recovers cleanly from malformed JSON and reassigns missing categories", () => {
  resetStore({
    [TASKS_STORAGE_KEY]: "{not valid json",
    [CATEGORIES_STORAGE_KEY]: "[]",
  });
  assert.deepEqual(getTasks(), []);
  assert.equal(getCategories()[0].name, UNCATEGORIZED_NAME);
  assert.equal(isReorderMode(), false);

  resetStore({
    [TASKS_STORAGE_KEY]: JSON.stringify([
      { id: "t1", title: "Keep", category: "Ghost", startDue: "2026-02-31T00:00" },
      { id: "t2", title: "   " },
    ]),
    [CATEGORIES_STORAGE_KEY]: JSON.stringify([{ name: "Work", color: "#58b9dc" }]),
  });
  assert.equal(getTasks().length, 1);
  assert.equal(getTasks()[0].category, UNCATEGORIZED_NAME);
  assert.equal(getTasks()[0].startDue, "");
});

test("createTask/updateTask/createSubtask/updateSubtask reject blank titles", () => {
  resetStore();
  assert.equal(createTask({ title: "   " }).ok, false);
  const created = createTask({ title: "Alpha" });
  assert.equal(created.ok, true);
  assert.equal(updateTask(created.task.id, { title: "\n  " }).ok, false);

  setReorderMode(true);
  assert.equal(createSubtask(created.task.id, { title: "" }).ok, false);
  const sub = createSubtask(created.task.id, { title: "Sub A" });
  assert.equal(sub.ok, true);
  assert.equal(updateSubtask(created.task.id, sub.sub.id, { title: "  " }).ok, false);
});

test("reorder mode gates subtask creation and task moves", () => {
  resetStore();
  const created = createTask({ title: "Alpha" });
  assert.equal(createSubtask(created.task.id, { title: "Sub" }).ok, false);
  assert.equal(moveTask(created.task.id, UNCATEGORIZED_NAME, 0).ok, false);

  assert.equal(setReorderMode(true).ok, true);
  assert.equal(createSubtask(created.task.id, { title: "Sub" }).ok, true);
});

test("deleteCategory validates existence and reassigns tasks", () => {
  resetStore();
  assert.equal(deleteCategory(UNCATEGORIZED_NAME).ok, false);
  assert.equal(deleteCategory("DoesNotExist").ok, false);

  const cat = addCategory("Work", "#58b9dc");
  assert.equal(cat.ok, true);
  const created = createTask({ title: "Report", category: "Work" });
  assert.equal(created.ok, true);

  const del = deleteCategory("Work");
  assert.equal(del.ok, true);
  assert.equal(del.movedCount, 1);
  assert.equal(getTaskById(created.task.id).category, UNCATEGORIZED_NAME);
});

test("write failure rolls back in-memory task state", () => {
  const storage = resetStore();
  storage.setFailKey(TASKS_STORAGE_KEY);
  const res = createTask({ title: "Should rollback" });
  assert.equal(res.ok, false);
  assert.equal(getTasks().length, 0);
});

test("convertTaskToSubtask and promoteSubtaskToTask avoid ID collisions", () => {
  resetStore({
    [TASKS_STORAGE_KEY]: JSON.stringify([
      {
        id: "shared-id",
        title: "Parent",
        category: UNCATEGORIZED_NAME,
        subs: [{ id: "shared-id", title: "Existing sub" }],
      },
      {
        id: "task-2",
        title: "Second",
        category: UNCATEGORIZED_NAME,
        subs: [],
      },
    ]),
  });
  setReorderMode(true);
  const promoted = promoteSubtaskToTask("shared-id", "shared-id", UNCATEGORIZED_NAME);
  assert.equal(promoted.ok, true);
  const ids = getTasks().map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);

  const converted = convertTaskToSubtask("task-2", "shared-id");
  assert.equal(converted.ok, true);
  assert.equal(getTaskById("shared-id").subs.length, 1);
});

test("exportState/importState round-trip and handle storage read errors safely", () => {
  resetStore();
  addCategory("Home", "#5ed394");
  createTask({ title: "Groceries", category: "Home" });
  const backup = exportState();

  const usage = getStorageUsageBytes();
  assert.equal(usage.ok, true);
  assert.ok(usage.bytes > 0);

  const nextStorage = resetStore();
  assert.equal(getTasks().length, 0);
  const imported = importState(backup);
  assert.equal(imported.ok, true);
  assert.equal(getTasks().length, 1);
  assert.equal(getTasks()[0].title, "Groceries");

  nextStorage.setThrowOnRead(true);
  assert.equal(getStorageUsageBytes().ok, false);
  assert.equal(importState(backup).ok, false);
});

test("workspaces CRUD, normalization, backup compatibility, and rollback", () => {
  const storage = resetStore({
    [WORKSPACES_STORAGE_KEY]: JSON.stringify([
      { id: "w1", name: "  Personal\nMain  ", done: true },
      { id: "w1", name: "Duplicate ID" },
      { id: "w2", name: "   " },
    ]),
  });

  assert.equal(getWorkspaces().length, 2);
  assert.equal(getWorkspaces()[0].name, "Personal Main");
  assert.equal("done" in getWorkspaces()[0], false);
  assert.notEqual(getWorkspaces()[0].id, getWorkspaces()[1].id);

  assert.equal(createWorkspace({ name: "  " }).ok, false);
  const created = createWorkspace({ name: "Work" });
  assert.equal(created.ok, true);
  assert.equal(created.workspace.name, "Work");

  assert.equal(updateWorkspace(created.workspace.id, { name: "" }).ok, false);
  assert.equal(
    updateWorkspace(created.workspace.id, { name: "Office" }).ok,
    true,
  );
  assert.equal(getWorkspaceById(created.workspace.id).name, "Office");

  const backupWithWorkspaces = exportState();
  assert.equal(backupWithWorkspaces.workspaces.length, 3);

  // Older v1 backup without `workspaces` field should still import cleanly.
  const { workspaces: _omitted, ...legacyBackup } = backupWithWorkspaces;
  assert.equal(importState(legacyBackup).ok, true);
  assert.equal(getWorkspaces().length, 0);

  // Full backup restores workspaces.
  assert.equal(importState(backupWithWorkspaces).ok, true);
  assert.equal(getWorkspaces().length, 3);

  // Storage failure rolls back in-memory workspace state.
  storage.setFailKey(WORKSPACES_STORAGE_KEY);
  assert.equal(createWorkspace({ name: "Rollback" }).ok, false);
  assert.equal(getWorkspaces().length, 3);
  const prevWsOrder = getWorkspaces().map((w) => w.id);
  assert.equal(reorderWorkspaces([...prevWsOrder].reverse()).ok, false);
  assert.deepEqual(
    getWorkspaces().map((w) => w.id),
    prevWsOrder,
  );
  storage.setFailKey(null);

  // Reorder workspaces persists valid order and rejects malformed ID lists.
  const reversedWsOrder = [...prevWsOrder].reverse();
  assert.equal(reorderWorkspaces(["missing-id"]).ok, false);
  assert.equal(reorderWorkspaces([prevWsOrder[0], prevWsOrder[0], prevWsOrder[1]]).ok, false);
  assert.equal(reorderWorkspaces(reversedWsOrder).ok, true);
  assert.deepEqual(
    getWorkspaces().map((w) => w.id),
    reversedWsOrder,
  );

  assert.equal(deleteWorkspace("missing-id").ok, false);
  assert.equal(deleteWorkspace(created.workspace.id).ok, true);
  assert.equal(getWorkspaces().length, 2);
});

test("workspaces segregate tasks, subtasks, categories, and reorder mode and delete everything cleanly", () => {
  const storage = resetStore();
  const mainTask = createTask({ title: "Main task" });
  assert.equal(mainTask.ok, true);

  const wsA = createWorkspace({ name: "Workspace A" }).workspace;
  const wsB = createWorkspace({ name: "Workspace B" }).workspace;

  // Switching to Workspace A reveals an empty segregated todo list.
  assert.equal(setActiveWorkspace(wsA.id), true);
  assert.equal(getActiveWorkspaceId(), wsA.id);
  assert.equal(getTasks().length, 0);
  assert.equal(isReorderMode(), false);

  // Add category, task, subtask, collapse state, and reorder mode in Workspace A.
  assert.equal(addCategory("Sprint", "#58b9dc").ok, true);
  const wsATask = createTask({ title: "WS A Task", category: "Sprint" }).task;
  assert.equal(setReorderMode(true).ok, true);
  const wsASub = createSubtask(wsATask.id, { title: "WS A Sub" }).sub;
  assert.ok(wsASub);
  assert.equal(toggleCategoryCollapsed("Sprint").ok, true);
  assert.equal(isCategoryCollapsed("Sprint"), true);

  // Workspace B and main list remain completely unaffected.
  assert.equal(setActiveWorkspace(wsB.id), true);
  assert.equal(getTasks().length, 0);
  assert.equal(isReorderMode(), false);
  assert.equal(
    getCategories().some((c) => c.name === "Sprint"),
    false,
  );

  assert.equal(setActiveWorkspace(null), true);
  assert.equal(getTasks().length, 1);
  assert.equal(getTasks()[0].title, "Main task");
  assert.equal(isReorderMode(), false);

  // Reloading from localStorage preserves segregated workspace contents.
  loadState();
  assert.equal(setActiveWorkspace(wsA.id), true);
  assert.equal(getTasks().length, 1);
  assert.equal(getTasks()[0].subs.length, 1);
  assert.equal(isReorderMode(), true);
  assert.equal(isCategoryCollapsed("Sprint"), true);

  // Deleting a category inside a workspace rolls back atomically on storage error.
  storage.setFailKey(WORKSPACES_STORAGE_KEY);
  assert.equal(deleteCategory("Sprint").ok, false);
  assert.equal(
    getCategories().some((c) => c.name === "Sprint"),
    true,
  );
  storage.setFailKey(null);
  assert.equal(deleteCategory("Sprint").ok, true);
  assert.equal(getTasks()[0].category, UNCATEGORIZED_NAME);

  // Backup round-trip preserves segregated workspace tasks/subtasks/categories.
  const backup = exportState();
  const nextStorage = resetStore();
  assert.equal(importState(backup).ok, true);
  assert.equal(setActiveWorkspace(wsA.id), true);
  assert.equal(getTasks()[0].title, "WS A Task");
  assert.equal(getTasks()[0].subs[0].title, "WS A Sub");

  // Deleting the workspace removes the workspace and all of its tasks/subtasks from storage.
  assert.equal(deleteWorkspace(wsA.id).ok, true);
  assert.equal(getActiveWorkspaceId(), null);
  assert.equal(getWorkspaceById(wsA.id), null);
  assert.equal(setActiveWorkspace(wsA.id), false);
  assert.equal(getTasks().length, 1);
  assert.equal(getTasks()[0].title, "Main task");

  const persistedWorkspaces = JSON.parse(
    nextStorage.getItem(WORKSPACES_STORAGE_KEY),
  );
  assert.equal(persistedWorkspaces.length, 1);
  assert.equal(persistedWorkspaces[0].id, wsB.id);
});

test("mementoConfig normalizes, validates, rolls back on write error, and round-trips backups", () => {
  resetStore({
    [MEMENTO_CONFIG_STORAGE_KEY]: "{bad json",
  });
  assert.deepEqual(getMementoConfig(), MEMENTO_DEFAULTS);

  resetStore({
    [MEMENTO_CONFIG_STORAGE_KEY]: JSON.stringify({
      birthYear: 1850,
      lifeExpectancy: 150,
    }),
  });
  assert.deepEqual(getMementoConfig(), {
    birthDate: "1900-01-01",
    birthYear: 1900,
    lifeExpectancy: 120,
  });

  // Valid birthDate sets birthYear automatically; invalid leap day rolls back to birthYear-01-01.
  resetStore({
    [MEMENTO_CONFIG_STORAGE_KEY]: JSON.stringify({
      birthDate: "1994-07-19",
      lifeExpectancy: 85,
    }),
  });
  assert.deepEqual(getMementoConfig(), {
    birthDate: "1994-07-19",
    birthYear: 1994,
    lifeExpectancy: 85,
  });

  const nextStorage = resetStore();
  assert.equal(updateMementoConfig({ birthYear: 1800 }).ok, false);
  assert.equal(updateMementoConfig({ birthDate: "1997-02-29" }).ok, false);
  assert.equal(updateMementoConfig({ birthDate: "1899-12-31" }).ok, false);
  assert.equal(updateMementoConfig({ lifeExpectancy: 9 }).ok, false);
  assert.equal(updateMementoConfig({ birthYear: 1992.5 }).ok, false);
  assert.deepEqual(getMementoConfig(), MEMENTO_DEFAULTS);

  assert.equal(updateMementoConfig({ birthYear: 1992 }).ok, true);
  assert.deepEqual(getMementoConfig(), {
    birthDate: "1992-01-01",
    birthYear: 1992,
    lifeExpectancy: 80,
  });

  assert.equal(updateMementoConfig({ birthDate: "1996-02-29" }).ok, true);
  assert.deepEqual(getMementoConfig(), {
    birthDate: "1996-02-29",
    birthYear: 1996,
    lifeExpectancy: 80,
  });

  nextStorage.setFailKey(MEMENTO_CONFIG_STORAGE_KEY);
  assert.equal(updateMementoConfig({ lifeExpectancy: 90 }).ok, false);
  assert.deepEqual(getMementoConfig(), {
    birthDate: "1996-02-29",
    birthYear: 1996,
    lifeExpectancy: 80,
  });
  nextStorage.setFailKey(null);

  const backup = exportState();
  assert.deepEqual(backup.mementoConfig, {
    birthDate: "1996-02-29",
    birthYear: 1996,
    lifeExpectancy: 80,
  });

  // Legacy backup omitting mementoConfig preserves the current user's setting.
  const { mementoConfig: _omitted, ...legacyBackup } = backup;
  assert.equal(importState(legacyBackup).ok, true);
  assert.deepEqual(getMementoConfig(), {
    birthDate: "1996-02-29",
    birthYear: 1996,
    lifeExpectancy: 80,
  });

  resetStore();
  assert.deepEqual(getMementoConfig(), MEMENTO_DEFAULTS);
  assert.equal(importState(backup).ok, true);
  assert.deepEqual(getMementoConfig(), {
    birthDate: "1996-02-29",
    birthYear: 1996,
    lifeExpectancy: 80,
  });
});

test("habit chains CRUD, normalization, status cycling, backup compatibility, and rollback", () => {
  const storage = resetStore({
    [HABITS_STORAGE_KEY]: JSON.stringify([
      {
        id: "h1",
        name: "  Read\n20 pages  ",
        color: "not-a-color",
        done: {
          "2026-12-23": true,
          "2026-12-22": "skipped",
          "2026-12-21": "wont",
          "2026-12-20": "invalid",
          "2026-02-31": "done",
        },
      },
      { id: "h1", name: "Duplicate ID" },
      { id: "h2", name: "   " },
    ]),
  });

  assert.equal(getHabits().length, 2);
  assert.equal(getHabits()[0].name, "Read 20 pages");
  assert.equal(getHabits()[0].color, HABIT_DEFAULT_COLOR);
  assert.deepEqual(getHabits()[0].done, {
    "2026-12-23": "done",
    "2026-12-22": "skipped",
    "2026-12-21": "wont",
  });
  assert.notEqual(getHabits()[0].id, getHabits()[1].id);

  assert.equal(createHabit({ name: "   " }).ok, false);
  const created = createHabit({ name: "Meditate" });
  assert.equal(created.ok, true);
  assert.equal(created.habit.name, "Meditate");
  assert.equal(created.habit.color, HABIT_DEFAULT_COLOR);

  // Day status cycles: null -> done -> skipped -> wont -> null (past/today allowed; future blocked).
  const today = toDayStr(Date.now());
  const yesterday = shiftDay(today, -1);
  const tomorrow = shiftDay(today, 1);

  assert.equal(cycleHabitDayStatus(created.habit.id, "2026-02-31").ok, false);
  assert.equal(cycleHabitDayStatus(created.habit.id, tomorrow).ok, false);
  assert.deepEqual(cycleHabitDayStatus(created.habit.id, yesterday), {
    ok: true,
    status: "done",
  });
  assert.deepEqual(cycleHabitDayStatus(created.habit.id, today), {
    ok: true,
    status: "done",
  });
  assert.deepEqual(cycleHabitDayStatus(created.habit.id, today), {
    ok: true,
    status: "skipped",
  });
  assert.deepEqual(cycleHabitDayStatus(created.habit.id, today), {
    ok: true,
    status: "wont",
  });
  assert.deepEqual(cycleHabitDayStatus(created.habit.id, today), {
    ok: true,
    status: null,
  });
  assert.equal(today in getHabitById(created.habit.id).done, false);

  assert.equal(updateHabit(created.habit.id, { name: "  " }).ok, false);
  assert.equal(
    updateHabit(created.habit.id, { name: "Evening Walk" }).ok,
    true,
  );
  assert.equal(getHabitById(created.habit.id).name, "Evening Walk");

  // Backup round-trip and legacy compatibility.
  cycleHabitDayStatus(created.habit.id, today);
  const backup = exportState();
  assert.equal(backup.habits.length, 3);

  const { habits: _omitted, ...legacyBackup } = backup;
  assert.equal(importState(legacyBackup).ok, true);
  assert.equal(getHabits().length, 0);

  assert.equal(importState(backup).ok, true);
  assert.equal(getHabits().length, 3);
  assert.equal(getHabitById(created.habit.id).done[today], "done");

  // Storage failure rolls back in-memory habit state.
  storage.setFailKey(HABITS_STORAGE_KEY);
  assert.equal(createHabit({ name: "Rollback" }).ok, false);
  assert.equal(getHabits().length, 3);
  assert.equal(cycleHabitDayStatus(created.habit.id, today).ok, false);
  assert.equal(getHabitById(created.habit.id).done[today], "done");
  const prevHabitOrder = getHabits().map((h) => h.id);
  assert.equal(reorderHabits([...prevHabitOrder].reverse()).ok, false);
  assert.deepEqual(
    getHabits().map((h) => h.id),
    prevHabitOrder,
  );
  storage.setFailKey(null);

  // Reorder habit chains persists valid order and rejects malformed ID lists.
  const reversedHabitOrder = [...prevHabitOrder].reverse();
  assert.equal(reorderHabits(["missing-id"]).ok, false);
  assert.equal(reorderHabits([prevHabitOrder[0], prevHabitOrder[0], prevHabitOrder[1]]).ok, false);
  assert.equal(reorderHabits(reversedHabitOrder).ok, true);
  assert.deepEqual(
    getHabits().map((h) => h.id),
    reversedHabitOrder,
  );

  assert.equal(deleteHabit("missing-id").ok, false);
  assert.equal(deleteHabit(created.habit.id).ok, true);
  assert.equal(getHabits().length, 2);
});

test("countdowns CRUD, normalization, backup compatibility, and rollback", () => {
  const storage = resetStore({
    [COUNTDOWNS_STORAGE_KEY]: JSON.stringify([
      {
        id: "c1",
        title: "  New Year\n2027  ",
        targetAt: "2027-01-01T00:00",
      },
      { id: "c1", title: "Duplicate ID", targetAt: "2026-12-09T09:30" },
      { id: "c2", title: "   ", targetAt: "2027-01-01T00:00" },
      { id: "c3", title: "Bad date", targetAt: "2026-02-31T10:00" },
      { id: "c4", title: "Missing date", targetAt: "" },
    ]),
  });

  assert.equal(getCountdowns().length, 2);
  assert.equal(getCountdowns()[0].title, "New Year 2027");
  assert.equal(getCountdowns()[0].targetAt, "2027-01-01T00:00");
  assert.notEqual(getCountdowns()[0].id, getCountdowns()[1].id);

  assert.equal(
    createCountdown({ title: "  ", targetAt: "2027-01-01T00:00" }).ok,
    false,
  );
  assert.equal(
    createCountdown({ title: "Launch", targetAt: "2026-02-31T12:00" }).ok,
    false,
  );
  const created = createCountdown({
    title: "Launch Day",
    targetAt: "2027-05-15T14:30",
  });
  assert.equal(created.ok, true);
  assert.equal(created.countdown.title, "Launch Day");
  assert.equal(created.countdown.targetAt, "2027-05-15T14:30");

  assert.equal(
    updateCountdown(created.countdown.id, { title: "  " }).ok,
    false,
  );
  assert.equal(
    updateCountdown(created.countdown.id, { targetAt: "invalid" }).ok,
    false,
  );
  assert.equal(
    updateCountdown(created.countdown.id, {
      title: "Product Launch",
      targetAt: "2027-06-01T09:00",
    }).ok,
    true,
  );
  assert.equal(getCountdownById(created.countdown.id).title, "Product Launch");
  assert.equal(
    getCountdownById(created.countdown.id).targetAt,
    "2027-06-01T09:00",
  );

  // Backup round-trip and legacy compatibility.
  const backup = exportState();
  assert.equal(backup.countdowns.length, 3);

  const { countdowns: _omitted, ...legacyBackup } = backup;
  assert.equal(importState(legacyBackup).ok, true);
  assert.equal(getCountdowns().length, 0);

  assert.equal(importState(backup).ok, true);
  assert.equal(getCountdowns().length, 3);
  assert.equal(
    getCountdownById(created.countdown.id).targetAt,
    "2027-06-01T09:00",
  );

  // Storage failure rolls back in-memory countdown state.
  storage.setFailKey(COUNTDOWNS_STORAGE_KEY);
  assert.equal(
    createCountdown({ title: "Rollback", targetAt: "2027-01-01T00:00" }).ok,
    false,
  );
  assert.equal(getCountdowns().length, 3);
  assert.equal(
    updateCountdown(created.countdown.id, { title: "Should rollback" }).ok,
    false,
  );
  assert.equal(getCountdownById(created.countdown.id).title, "Product Launch");
  const prevOrder = getCountdowns().map((c) => c.id);
  assert.equal(reorderCountdowns([...prevOrder].reverse()).ok, false);
  assert.deepEqual(
    getCountdowns().map((c) => c.id),
    prevOrder,
  );
  storage.setFailKey(null);

  // Reorder countdowns persists valid order and rejects malformed ID lists.
  const reversedOrder = [...prevOrder].reverse();
  assert.equal(reorderCountdowns(["missing-id"]).ok, false);
  assert.equal(reorderCountdowns([prevOrder[0], prevOrder[0], prevOrder[1]]).ok, false);
  assert.equal(reorderCountdowns(reversedOrder).ok, true);
  assert.deepEqual(
    getCountdowns().map((c) => c.id),
    reversedOrder,
  );

  assert.equal(deleteCountdown("missing-id").ok, false);
  assert.equal(deleteCountdown(created.countdown.id).ok, true);
  assert.equal(getCountdowns().length, 2);
});

test("task & subtask status cycling, checkbox sync, conversions, persistence, and rollback", () => {
  const storage = resetStore({
    [TASKS_STORAGE_KEY]: JSON.stringify([
      { id: "legacy-done", title: "Legacy done", done: true },
      { id: "legacy-todo", title: "Legacy todo", done: false },
      {
        id: "explicit-doing",
        title: "Explicit doing",
        status: "doing",
        done: true,
        subs: [
          { id: "s-legacy-done", title: "Sub done", done: true },
          { id: "s-wont", title: "Sub wont", status: "wont-do" },
        ],
      },
    ]),
  });

  // Legacy and mismatched items normalize cleanly with done === (status === "done").
  assert.equal(getTaskById("legacy-done").status, "done");
  assert.equal(getTaskById("legacy-done").done, true);
  assert.equal(getTaskById("legacy-todo").status, "todo");
  assert.equal(getTaskById("legacy-todo").done, false);
  assert.equal(getTaskById("explicit-doing").status, "doing");
  assert.equal(getTaskById("explicit-doing").done, false);
  assert.equal(getSubtaskById("explicit-doing", "s-legacy-done").sub.status, "done");
  assert.equal(getSubtaskById("explicit-doing", "s-wont").sub.status, "wont-do");
  assert.equal(getSubtaskById("explicit-doing", "s-wont").sub.done, false);

  // Create task & subtask default to "todo" and cycle through todo -> doing -> done -> wont-do -> todo.
  const t = createTask({ title: "Cycle task" }).task;
  assert.equal(t.status, "todo");
  assert.equal(t.done, false);

  assert.deepEqual(cycleTaskStatus(t.id), { ok: true, status: "doing", done: false });
  assert.deepEqual(cycleTaskStatus(t.id), { ok: true, status: "done", done: true });
  assert.deepEqual(cycleTaskStatus(t.id), { ok: true, status: "wont-do", done: false });
  assert.deepEqual(cycleTaskStatus(t.id), { ok: true, status: "todo", done: false });

  // Checkbox toggle keeps status and done synchronized.
  assert.deepEqual(toggleTaskDone(t.id, true), { ok: true, status: "done", done: true });
  assert.deepEqual(toggleTaskDone(t.id, false), { ok: true, status: "todo", done: false });

  // Invalid explicit status is rejected.
  assert.equal(setTaskStatus(t.id, "bogus").ok, false);
  assert.equal(setTaskStatus(t.id, "doing").ok, true);

  // Subtask status cycling, checkbox sync, and preservation across promote/convert.
  setReorderMode(true);
  const sub = createSubtask(t.id, { title: "Cycle sub" }).sub;
  assert.equal(sub.status, "todo");
  assert.deepEqual(cycleSubtaskStatus(t.id, sub.id), { ok: true, status: "doing", done: false });
  assert.deepEqual(cycleSubtaskStatus(t.id, sub.id), { ok: true, status: "done", done: true });
  assert.deepEqual(toggleSubtaskDone(t.id, sub.id, false), { ok: true, status: "todo", done: false });
  assert.equal(setSubtaskStatus(t.id, sub.id, "wont-do").ok, true);

  // Updating title preserves status.
  assert.equal(updateSubtask(t.id, sub.id, { title: "Renamed sub" }).ok, true);
  assert.equal(getSubtaskById(t.id, sub.id).sub.status, "wont-do");

  // Promoting subtask to task and converting back preserves status.
  assert.equal(promoteSubtaskToTask(t.id, sub.id, UNCATEGORIZED_NAME).ok, true);
  const promoted = getTasks().find((item) => item.title === "Renamed sub");
  assert.equal(promoted.status, "wont-do");
  assert.equal(promoted.done, false);

  assert.equal(convertTaskToSubtask(promoted.id, t.id).ok, true);
  const reconverted = getTaskById(t.id).subs.find((s) => s.title === "Renamed sub");
  assert.equal(reconverted.status, "wont-do");
  assert.equal(reconverted.done, false);

  // Persists cleanly across reload & backup export/import.
  loadState();
  assert.equal(getTaskById(t.id).status, "doing");
  assert.equal(getSubtaskById(t.id, reconverted.id).sub.status, "wont-do");

  const backup = exportState();
  const nextStorage = resetStore();
  assert.equal(importState(backup).ok, true);
  assert.equal(getTaskById(t.id).status, "doing");
  assert.equal(getSubtaskById(t.id, reconverted.id).sub.status, "wont-do");

  // Storage failure rolls back status changes cleanly.
  nextStorage.setFailKey(TASKS_STORAGE_KEY);
  assert.equal(cycleTaskStatus(t.id).ok, false);
  assert.equal(getTaskById(t.id).status, "doing");
  assert.equal(cycleSubtaskStatus(t.id, reconverted.id).ok, false);
  assert.equal(getSubtaskById(t.id, reconverted.id).sub.status, "wont-do");
  nextStorage.setFailKey(null);

  // Workspace tasks & subtasks also persist and roll back status cleanly.
  const ws = createWorkspace({ name: "Status WS" }).workspace;
  setActiveWorkspace(ws.id);
  const wsTask = createTask({ title: "WS task" }).task;
  assert.deepEqual(cycleTaskStatus(wsTask.id), { ok: true, status: "doing", done: false });
  nextStorage.setFailKey(WORKSPACES_STORAGE_KEY);
  assert.equal(cycleTaskStatus(wsTask.id).ok, false);
  assert.equal(getTaskById(wsTask.id).status, "doing");
  nextStorage.setFailKey(null);
  loadState();
  setActiveWorkspace(ws.id);
  assert.equal(getTaskById(wsTask.id).status, "doing");
});

test("tasks and subtasks without date time auto-fill startDue on doing and endDue on done", () => {
  const storage = resetStore();

  const t1Ms = parseLocalInput("2026-12-24T10:15");
  const t2Ms = parseLocalInput("2026-12-24T11:45");
  const t3Ms = parseLocalInput("2026-12-24T12:30");

  // 1. Undated task: doing sets startDue, subsequent done sets endDue while preserving startDue.
  const undated = createTask({ title: "Undated flow" }).task;
  assert.equal(cycleTaskStatus(undated.id, t1Ms).status, "doing");
  assert.equal(getTaskById(undated.id).startDue, "2026-12-24T10:15");
  assert.equal(getTaskById(undated.id).endDue, "");
  assert.equal(getTaskById(undated.id).autoStartDue, true);

  // Editing title/description while doing preserves autoStartDue; reload & backup preserve it too.
  assert.equal(updateTask(undated.id, { title: "Undated flow edited", startDue: "2026-12-24T10:15", endDue: "" }).ok, true);
  loadState();
  assert.equal(getTaskById(undated.id).autoStartDue, true);

  assert.equal(cycleTaskStatus(undated.id, t2Ms).status, "done");
  assert.equal(getTaskById(undated.id).startDue, "2026-12-24T10:15");
  assert.equal(getTaskById(undated.id).endDue, "2026-12-24T11:45");
  assert.equal("autoStartDue" in getTaskById(undated.id), false);

  // Cycling back through wont-do -> todo -> doing does not overwrite existing start/end dates.
  assert.equal(cycleTaskStatus(undated.id, t3Ms).status, "wont-do");
  assert.equal(cycleTaskStatus(undated.id, t3Ms).status, "todo");
  assert.equal(cycleTaskStatus(undated.id, t3Ms).status, "doing");
  assert.equal(getTaskById(undated.id).startDue, "2026-12-24T10:15");
  assert.equal(getTaskById(undated.id).endDue, "2026-12-24T11:45");

  // 2. Undated task: pressing done directly (e.g. checkbox) sets endDue and leaves startDue empty.
  const directDone = createTask({ title: "Checkbox done" }).task;
  assert.equal(toggleTaskDone(directDone.id, true, t2Ms).ok, true);
  assert.equal(getTaskById(directDone.id).startDue, "");
  assert.equal(getTaskById(directDone.id).endDue, "2026-12-24T11:45");

  // 3. Tasks that already have a startDue-only, endDue-only, or full schedule are left untouched.
  const startOnly = createTask({ title: "Start only", startDue: "2026-12-27T09:00" }).task;
  assert.equal(setTaskStatus(startOnly.id, "doing", t1Ms).ok, true);
  assert.equal(setTaskStatus(startOnly.id, "done", t2Ms).ok, true);
  assert.equal(getTaskById(startOnly.id).startDue, "2026-12-27T09:00");
  assert.equal(getTaskById(startOnly.id).endDue, "");

  const endOnly = createTask({ title: "End only", endDue: "2026-12-27T17:00" }).task;
  assert.equal(setTaskStatus(endOnly.id, "doing", t1Ms).ok, true);
  assert.equal(setTaskStatus(endOnly.id, "done", t2Ms).ok, true);
  assert.equal(getTaskById(endOnly.id).startDue, "");
  assert.equal(getTaskById(endOnly.id).endDue, "2026-12-27T17:00");

  // 4. Manually editing startDue after doing clears autoStartDue so done won't add endDue.
  const editedStart = createTask({ title: "Edited start" }).task;
  assert.equal(setTaskStatus(editedStart.id, "doing", t1Ms).ok, true);
  assert.equal(updateTask(editedStart.id, { startDue: "2026-12-24T09:30", endDue: "" }).ok, true);
  assert.equal("autoStartDue" in getTaskById(editedStart.id), false);
  assert.equal(setTaskStatus(editedStart.id, "done", t2Ms).ok, true);
  assert.equal(getTaskById(editedStart.id).startDue, "2026-12-24T09:30");
  assert.equal(getTaskById(editedStart.id).endDue, "");

  // Clearing dates back to empty makes it eligible again.
  assert.equal(updateTask(editedStart.id, { startDue: "", endDue: "", status: "todo" }).ok, true);
  assert.equal(setTaskStatus(editedStart.id, "doing", t2Ms).ok, true);
  assert.equal(getTaskById(editedStart.id).startDue, "2026-12-24T11:45");

  // 5. Subtasks: undated subtask under undated parent fills startDue/endDue and preserves across promote/convert.
  setReorderMode(true);
  const parent = createTask({ title: "Parent undated" }).task;
  const sub = createSubtask(parent.id, { title: "Sub undated" }).sub;
  assert.equal(cycleSubtaskStatus(parent.id, sub.id, t1Ms).status, "doing");
  assert.equal(getSubtaskById(parent.id, sub.id).sub.startDue, "2026-12-24T10:15");
  assert.equal(getSubtaskById(parent.id, sub.id).sub.autoStartDue, true);

  assert.equal(promoteSubtaskToTask(parent.id, sub.id, UNCATEGORIZED_NAME).ok, true);
  const promoted = getTasks().find((item) => item.title === "Sub undated");
  assert.equal(promoted.autoStartDue, true);
  assert.equal(convertTaskToSubtask(promoted.id, parent.id).ok, true);
  const reconverted = getTaskById(parent.id).subs.find((s) => s.title === "Sub undated");
  assert.equal(reconverted.autoStartDue, true);
  assert.equal(cycleSubtaskStatus(parent.id, reconverted.id, t2Ms).status, "done");
  assert.equal(getSubtaskById(parent.id, reconverted.id).sub.endDue, "2026-12-24T11:45");

  // Subtask under a future-dated parent skips out-of-bounds auto-date without failing status change.
  const futureParent = createTask({ title: "Future parent", startDue: "2026-12-28T09:00" }).task;
  const boundedSub = createSubtask(futureParent.id, { title: "Bounded sub" }).sub;
  assert.equal(cycleSubtaskStatus(futureParent.id, boundedSub.id, t1Ms).status, "doing");
  assert.equal(getSubtaskById(futureParent.id, boundedSub.id).sub.startDue, "");
  assert.equal(cycleSubtaskStatus(futureParent.id, boundedSub.id, t2Ms).status, "done");
  assert.equal(getSubtaskById(futureParent.id, boundedSub.id).sub.endDue, "");

  // 6. Backup export/import and storage rollback preserve autoStartDue & dates accurately.
  const ws = createWorkspace({ name: "Auto Date WS" }).workspace;
  setActiveWorkspace(ws.id);
  const wsUndated = createTask({ title: "WS undated" }).task;
  assert.equal(cycleTaskStatus(wsUndated.id, t1Ms).status, "doing");
  const backup = exportState();
  const nextStorage = resetStore();
  assert.equal(importState(backup).ok, true);
  setActiveWorkspace(ws.id);
  const restoredWsTask = getTaskById(wsUndated.id);
  assert.equal(restoredWsTask.startDue, "2026-12-24T10:15");
  assert.equal(restoredWsTask.autoStartDue, true);

  nextStorage.setFailKey(WORKSPACES_STORAGE_KEY);
  assert.equal(cycleTaskStatus(wsUndated.id, t2Ms).ok, false);
  assert.equal(getTaskById(wsUndated.id).status, "doing");
  assert.equal(getTaskById(wsUndated.id).endDue, "");
  nextStorage.setFailKey(null);
  assert.equal(toLocalInput(t3Ms), "2026-12-24T12:30");
  assert.ok(storage);
});

test("categories allow duplicate names, support editing name/color/limit, keep Uncategorized immutable, and enforce limits across tasks + subtasks", () => {
  const storage = resetStore();

  // Reserved "Uncategorized" stays unaffected and cannot be created/edited/deleted.
  assert.equal(addCategory("  uncategorized  ", "#58b9dc", 5).ok, false);
  assert.equal(updateCategory(UNCATEGORIZED_ID, { name: "Other" }).ok, false);
  assert.equal(updateCategory(UNCATEGORIZED_ID, { color: "#58b9dc" }).ok, false);
  assert.equal(updateCategory(UNCATEGORIZED_ID, { limit: 3 }).ok, false);
  assert.equal(updateCategoryColor(UNCATEGORIZED_NAME, "#58b9dc").ok, false);
  const uncat = getCategoryById(UNCATEGORIZED_ID);
  assert.equal(uncat.name, UNCATEGORIZED_NAME);
  assert.equal(uncat.color, UNCATEGORIZED_COLOR);
  assert.equal(uncat.limit, null);

  // Invalid limits and blank names are rejected.
  assert.equal(addCategory("   ", "#58b9dc").ok, false);
  assert.equal(addCategory("Work", "#58b9dc", 0).ok, false);
  assert.equal(addCategory("Work", "#58b9dc", -2).ok, false);
  assert.equal(addCategory("Work", "#58b9dc", "2.5").ok, false);

  // Duplicate category names are allowed and isolated by unique IDs.
  const cat1Res = addCategory("Work", "#58b9dc", 3);
  const cat2Res = addCategory("Work", "#e7ee4a", "");
  assert.equal(cat1Res.ok, true);
  assert.equal(cat2Res.ok, true);
  const cat1 = cat1Res.category;
  const cat2 = cat2Res.category;
  assert.notEqual(cat1.id, cat2.id);
  assert.equal(cat1.limit, 3);
  assert.equal(cat2.limit, null);

  // Collapse state is tracked per category ID, even when names match.
  assert.equal(toggleCategoryCollapsed(cat1.id).ok, true);
  assert.equal(isCategoryCollapsed(cat1.id), true);
  assert.equal(isCategoryCollapsed(cat2.id), false);

  // Add tasks + subtasks up to cat1's limit of 3 (1 task + 2 subtasks = 3 total).
  setReorderMode(true);
  const t1 = createTask({ title: "Main 1", categoryId: cat1.id }).task;
  const s1 = createSubtask(t1.id, { title: "Sub 1" }).sub;
  const s2 = createSubtask(t1.id, { title: "Sub 2" }).sub;
  setTaskStatus(t1.id, "done");
  setSubtaskStatus(t1.id, s1.id, "wont-do");
  assert.equal(getCategoryItemCount(cat1.id), 3);

  // Done / wont-do items still count toward the total limit.
  assert.equal(canAddToCategory(cat1.id, 1).ok, false);
  assert.equal(createTask({ title: "Overflow", categoryId: cat1.id }).ok, false);
  assert.equal(createSubtask(t1.id, { title: "Sub overflow" }).ok, false);

  // Editing an existing task inside the full category without changing category succeeds.
  assert.equal(updateTask(t1.id, { title: "Main 1 edited" }).ok, true);

  // Moving/promoting/converting within the same category stays allowed (0 net change),
  // while cross-category moves into a full category are blocked.
  const t2 = createTask({ title: "Cat2 task", categoryId: cat2.id }).task;
  const t2Sub = createSubtask(t2.id, { title: "Cat2 sub" }).sub;
  assert.equal(getCategoryItemCount(cat2.id), 2);
  assert.equal(moveTask(t2.id, cat1.id).ok, false);
  assert.equal(updateTask(t2.id, { categoryId: cat1.id }).ok, false);
  assert.equal(moveSubtask(t2.id, t2Sub.id, t1.id).ok, false);
  assert.equal(promoteSubtaskToTask(t2.id, t2Sub.id, cat1.id).ok, false);

  const soloCat2 = createTask({ title: "Solo", categoryId: cat2.id }).task;
  assert.equal(convertTaskToSubtask(soloCat2.id, t1.id).ok, false);

  // Same-category promote/convert preserves exact net total and works even at limit.
  assert.equal(promoteSubtaskToTask(t1.id, s2.id, cat1.id).ok, true);
  assert.equal(getCategoryItemCount(cat1.id), 3);
  const promotedT1 = getTasks().find((t) => t.title === "Sub 2");
  assert.equal(convertTaskToSubtask(promotedT1.id, t1.id).ok, true);
  assert.equal(getCategoryItemCount(cat1.id), 3);

  // Edit category: rename, border color, and limit update propagate to tasks and preserve collapse.
  assert.equal(toggleCategoryCollapsed(cat1.id).ok, true);
  assert.equal(isCategoryCollapsed(cat1.id), true);
  assert.equal(updateCategory(cat1.id, { name: "   " }).ok, false);
  assert.equal(updateCategory(cat1.id, { name: "Uncategorized" }).ok, false);
  assert.equal(updateCategory(cat1.id, { limit: 0 }).ok, false);

  const updated = updateCategory(cat1.id, {
    name: "Deep Work",
    color: "#ff6b78",
    limit: "5",
  });
  assert.equal(updated.ok, true);
  assert.equal(getCategoryById(cat1.id).name, "Deep Work");
  assert.equal(getCategoryById(cat1.id).color, "#ff6b78");
  assert.equal(getCategoryById(cat1.id).limit, 5);
  assert.equal(getTaskById(t1.id).category, "Deep Work");
  assert.equal(isCategoryCollapsed(cat1.id), true);

  // Raising limit to 5 allows moving t2 (1 task + 1 sub = 2 items -> 3 + 2 = 5).
  assert.equal(moveTask(t2.id, cat1.id).ok, true);
  assert.equal(getCategoryItemCount(cat1.id), 5);
  assert.equal(getCategoryItemCount(cat2.id), 1);

  // Lowering limit below existing items keeps tasks intact and blocks further additions.
  assert.equal(updateCategory(cat1.id, { limit: 2 }).ok, true);
  assert.equal(getCategoryItemCount(cat1.id), 5);
  assert.equal(createTask({ title: "Blocked", categoryId: cat1.id }).ok, false);

  // Clearing limit restores unlimited capacity.
  assert.equal(updateCategory(cat1.id, { limit: "" }).ok, true);
  assert.equal(getCategoryById(cat1.id).limit, null);
  assert.equal(createTask({ title: "Allowed again", categoryId: cat1.id }).ok, true);

  // Storage write failure rolls back category rename + task sync atomically.
  storage.setFailKey(TASKS_STORAGE_KEY);
  assert.equal(updateCategory(cat1.id, { name: "Rollback Name" }).ok, false);
  assert.equal(getCategoryById(cat1.id).name, "Deep Work");
  assert.equal(getTaskById(t1.id).category, "Deep Work");
  storage.setFailKey(null);

  // Deleting one duplicate-named category leaves the other intact.
  const dupA = addCategory("Dup", "#58b9dc", 2).category;
  const dupB = addCategory("Dup", "#5ed394", 4).category;
  const tDupB = createTask({ title: "Keep in B", categoryId: dupB.id }).task;
  assert.equal(deleteCategory(dupA.id).ok, true);
  assert.equal(getCategoryById(dupA.id), null);
  assert.equal(getCategoryById(dupB.id).name, "Dup");
  assert.equal(getTaskById(tDupB.id).categoryId, dupB.id);

  // Backup round-trip and reload preserve category IDs, limits, collapse state, and duplicate names.
  assert.equal(toggleCategoryCollapsed(dupB.id).ok, true);
  const backup = exportState();
  resetStore();
  assert.equal(importState(backup).ok, true);
  loadState();
  assert.equal(getCategoryById(cat1.id).name, "Deep Work");
  assert.equal(getCategoryById(cat1.id).color, "#ff6b78");
  assert.equal(getCategoryById(dupB.id).limit, 4);
  assert.equal(isCategoryCollapsed(dupB.id), true);

  // Limits & editing also work cleanly inside segregated workspaces.
  const ws = createWorkspace({ name: "Limit WS" }).workspace;
  setActiveWorkspace(ws.id);
  const wsCat = addCategory("WS Sprint", "#7765ff", 1).category;
  assert.equal(createTask({ title: "One", categoryId: wsCat.id }).ok, true);
  assert.equal(createTask({ title: "Two", categoryId: wsCat.id }).ok, false);
  assert.equal(
    updateCategory(wsCat.id, { name: "WS Focus", color: "#2dd4bf", limit: 2 }).ok,
    true,
  );
  assert.equal(createTask({ title: "Two", categoryId: wsCat.id }).ok, true);
});

test("getCategoryDetailNeighbors traverses tasks and subtasks within a category without wrap-around", () => {
  resetStore();

  const catA = addCategory("Work", "#58b9dc").category;
  const catB = addCategory("Personal", "#5ed394").category;

  const t1 = createTask({ title: "Task 1", categoryId: catA.id }).task;
  const tOther = createTask({ title: "Other", categoryId: catB.id }).task;
  const t2 = createTask({ title: "Task 2", categoryId: catA.id }).task;
  const t3 = createTask({ title: "Task 3", categoryId: catA.id }).task;

  setReorderMode(true);
  const s1a = createSubtask(t1.id, { title: "Sub 1a" }).sub;
  const s1b = createSubtask(t1.id, { title: "Sub 1b" }).sub;
  const s3a = createSubtask(t3.id, { title: "Sub 3a" }).sub;
  setReorderMode(false);

  // Category A sequence: t1 -> s1a -> s1b -> t2 -> t3 -> s3a
  assert.deepEqual(getCategoryDetailNeighbors(t1.id), {
    prev: null,
    next: { taskId: t1.id, subId: s1a.id, title: "Sub 1a" },
  });
  assert.deepEqual(getCategoryDetailNeighbors(t1.id, s1a.id), {
    prev: { taskId: t1.id, subId: null, title: "Task 1" },
    next: { taskId: t1.id, subId: s1b.id, title: "Sub 1b" },
  });
  assert.deepEqual(getCategoryDetailNeighbors(t1.id, s1b.id), {
    prev: { taskId: t1.id, subId: s1a.id, title: "Sub 1a" },
    next: { taskId: t2.id, subId: null, title: "Task 2" },
  });
  assert.deepEqual(getCategoryDetailNeighbors(t2.id), {
    prev: { taskId: t1.id, subId: s1b.id, title: "Sub 1b" },
    next: { taskId: t3.id, subId: null, title: "Task 3" },
  });
  assert.deepEqual(getCategoryDetailNeighbors(t3.id), {
    prev: { taskId: t2.id, subId: null, title: "Task 2" },
    next: { taskId: t3.id, subId: s3a.id, title: "Sub 3a" },
  });
  assert.deepEqual(getCategoryDetailNeighbors(t3.id, s3a.id), {
    prev: { taskId: t3.id, subId: null, title: "Task 3" },
    next: null,
  });

  // Single-item category B hides both directions
  assert.deepEqual(getCategoryDetailNeighbors(tOther.id), {
    prev: null,
    next: null,
  });

  // Invalid task or subtask IDs
  assert.deepEqual(getCategoryDetailNeighbors("missing"), {
    prev: null,
    next: null,
  });
  assert.deepEqual(getCategoryDetailNeighbors(t1.id, "missing-sub"), {
    prev: null,
    next: null,
  });

  // Segregated workspace scope
  const ws = createWorkspace({ name: "Nav WS" }).workspace;
  setActiveWorkspace(ws.id);
  const wsTask1 = createTask({ title: "WS 1" }).task;
  setReorderMode(true);
  const wsSub1 = createSubtask(wsTask1.id, { title: "WS Sub" }).sub;
  setReorderMode(false);
  const wsTask2 = createTask({ title: "WS 2" }).task;

  assert.deepEqual(getCategoryDetailNeighbors(wsTask1.id, wsSub1.id), {
    prev: { taskId: wsTask1.id, subId: null, title: "WS 1" },
    next: { taskId: wsTask2.id, subId: null, title: "WS 2" },
  });
});

test("category archiving works on main list, blocks Uncategorized and workspaces, and round-trips backups", () => {
  const storage = resetStore();

  const cat = addCategory("Archive Me", "#58b9dc", 5).category;
  const task = createTask({ title: "Kept Task", categoryId: cat.id }).task;
  setReorderMode(true);
  const sub = createSubtask(task.id, { title: "Kept Sub" }).sub;
  setReorderMode(false);

  // Reserved Uncategorized cannot be archived.
  assert.equal(setCategoryArchived(UNCATEGORIZED_ID, true).ok, false);
  assert.equal(getCategoryById(UNCATEGORIZED_ID).archived, false);

  // Missing category returns error.
  assert.equal(setCategoryArchived("missing-cat", true).ok, false);

  // Storage failure rolls back archive toggle.
  storage.setFailKey(CATEGORIES_STORAGE_KEY);
  assert.equal(setCategoryArchived(cat.id, true).ok, false);
  assert.equal(getCategoryById(cat.id).archived, false);
  storage.setFailKey(null);

  // Archive moves category to getArchivedCategories() while preserving tasks and subtasks.
  assert.equal(setCategoryArchived(cat.id, true).ok, true);
  assert.equal(getCategoryById(cat.id).archived, true);
  assert.equal(
    getActiveCategories().some((c) => c.id === cat.id),
    false,
  );
  assert.deepEqual(
    getArchivedCategories().map((c) => c.id),
    [cat.id],
  );
  assert.equal(getTaskById(task.id).categoryId, cat.id);
  assert.equal(getSubtaskById(task.id, sub.id).sub.title, "Kept Sub");

  // Backup round-trip and reload preserve archived state.
  const backup = exportState();
  resetStore();
  assert.equal(importState(backup).ok, true);
  loadState();
  assert.equal(getCategoryById(cat.id).archived, true);
  assert.equal(getTaskById(task.id).categoryId, cat.id);

  // Unarchive restores category to active list.
  assert.equal(setCategoryArchived(cat.id, false).ok, true);
  assert.equal(getArchivedCategories().length, 0);
  assert.equal(
    getActiveCategories().some((c) => c.id === cat.id),
    true,
  );

  // Category-level archiving is disallowed inside workspaces.
  const ws = createWorkspace({ name: "No Cat Archive" }).workspace;
  setActiveWorkspace(ws.id);
  const wsCat = addCategory("WS Cat", "#5ed394").category;
  assert.equal(setCategoryArchived(wsCat.id, true).ok, false);
  assert.equal(getCategoryById(wsCat.id).archived, false);
  assert.equal(getArchivedCategories().length, 0);
});

test("workspace archiving partitions active vs archived workspaces, preserves reorder & rollback, and round-trips backups", () => {
  const storage = resetStore();

  const w1 = createWorkspace({ name: "Alpha" }).workspace;
  const w2 = createWorkspace({ name: "Beta" }).workspace;
  const w3 = createWorkspace({ name: "Gamma" }).workspace;

  setActiveWorkspace(w2.id);
  const w2Task = createTask({ title: "Beta task" }).task;
  setActiveWorkspace(null);

  // Missing workspace fails cleanly.
  assert.equal(setWorkspaceArchived("missing-ws", true).ok, false);

  // Storage failure rolls back workspace archive state.
  storage.setFailKey(WORKSPACES_STORAGE_KEY);
  assert.equal(setWorkspaceArchived(w2.id, true).ok, false);
  assert.equal(getWorkspaceById(w2.id).archived, false);
  storage.setFailKey(null);

  // Archiving w2 removes it from active list and exposes it in archived list.
  assert.equal(setWorkspaceArchived(w2.id, true).ok, true);
  assert.deepEqual(
    getActiveWorkspaces().map((w) => w.id),
    [w1.id, w3.id],
  );
  assert.deepEqual(
    getArchivedWorkspaces().map((w) => w.id),
    [w2.id],
  );

  // Reordering active workspaces preserves archived workspaces in place while rejecting invalid lists.
  assert.equal(reorderWorkspaces([w1.id]).ok, false);
  assert.equal(reorderWorkspaces([w3.id, w1.id]).ok, true);
  assert.deepEqual(
    getActiveWorkspaces().map((w) => w.id),
    [w3.id, w1.id],
  );
  assert.deepEqual(
    getArchivedWorkspaces().map((w) => w.id),
    [w2.id],
  );

  // Backup round-trip and reload preserve workspace archived state and segregated tasks.
  const backup = exportState();
  resetStore();
  assert.equal(importState(backup).ok, true);
  loadState();
  assert.deepEqual(
    getArchivedWorkspaces().map((w) => w.id),
    [w2.id],
  );
  setActiveWorkspace(w2.id);
  assert.equal(getTaskById(w2Task.id).title, "Beta task");
  setActiveWorkspace(null);

  // Unarchiving restores workspace to active list.
  assert.equal(setWorkspaceArchived(w2.id, false).ok, true);
  assert.equal(getArchivedWorkspaces().length, 0);
  assert.equal(getActiveWorkspaces().length, 3);
});

test("menu order normalizes, validates permutations, rolls back on write error, and round-trips backups", () => {
  let storage = resetStore();

  assert.deepEqual(getMenuOrder(), [...DEFAULT_MENU_ITEM_ORDER]);

  // Rejects invalid permutations (missing items, duplicates, unknown IDs)
  assert.equal(reorderMenuItems(["routines"]).ok, false);
  assert.equal(
    reorderMenuItems([DEFAULT_MENU_ITEM_ORDER[0], ...DEFAULT_MENU_ITEM_ORDER.slice(0, -1)]).ok,
    false,
  );
  assert.equal(
    reorderMenuItems(["unknown-item", ...DEFAULT_MENU_ITEM_ORDER.slice(1)]).ok,
    false,
  );

  const reversed = [...DEFAULT_MENU_ITEM_ORDER].reverse();

  // Write failure rolls back in-memory menu order
  storage.setFailKey(MENU_ORDER_STORAGE_KEY);
  assert.equal(reorderMenuItems(reversed).ok, false);
  assert.deepEqual(getMenuOrder(), [...DEFAULT_MENU_ITEM_ORDER]);
  storage.setFailKey(null);

  // Valid reorder persists across loadState and exportState/importState
  assert.equal(reorderMenuItems(reversed).ok, true);
  assert.deepEqual(getMenuOrder(), reversed);
  loadState();
  assert.deepEqual(getMenuOrder(), reversed);

  const backup = exportState();
  assert.deepEqual(backup.menuOrder, reversed);

  storage = resetStore();
  assert.deepEqual(getMenuOrder(), [...DEFAULT_MENU_ITEM_ORDER]);
  assert.equal(importState(backup).ok, true);
  loadState();
  assert.deepEqual(getMenuOrder(), reversed);

  // Legacy backups without menuOrder fall back to default order cleanly
  const legacyBackup = { ...backup };
  delete legacyBackup.menuOrder;
  assert.equal(importState(legacyBackup).ok, true);
  assert.deepEqual(getMenuOrder(), [...DEFAULT_MENU_ITEM_ORDER]);

  // Corrupt or partial storage values normalize safely by appending missing defaults
  storage.setItem(MENU_ORDER_STORAGE_KEY, "{bad-json");
  loadState();
  assert.deepEqual(getMenuOrder(), [...DEFAULT_MENU_ITEM_ORDER]);

  storage.setItem(
    MENU_ORDER_STORAGE_KEY,
    JSON.stringify(["habits", "cards", "habits", "review", "ai-key", "bad"]),
  );
  loadState();
  assert.equal(getMenuOrder()[0], "habits");
  assert.equal(getMenuOrder()[1], "routines");
  assert.equal(getMenuOrder().includes("review"), false);
  assert.equal(getMenuOrder().includes("ai-key"), false);
  assert.equal(getMenuOrder().length, DEFAULT_MENU_ITEM_ORDER.length);
});

test("priority persists on tasks and subtasks, survives conversions, rejects invalid values, and round-trips backups", () => {
  resetStore();

  const t1 = createTask({ title: "Urgent", priority: "high" }).task;
  const t2 = createTask({ title: "Normal" }).task;
  assert.equal(t1.priority, "high");
  assert.equal("priority" in t2, false);

  setReorderMode(true);
  const sub = createSubtask(t1.id, { title: "Sub", priority: "medium" }).sub;
  assert.equal(sub.priority, "medium");

  assert.equal(updateTask(t1.id, { priority: "bogus" }).ok, false);
  assert.equal(getTaskById(t1.id).priority, "high");

  assert.equal(updateTask(t1.id, { priority: "none" }).ok, true);
  assert.equal("priority" in getTaskById(t1.id), false);

  assert.equal(promoteSubtaskToTask(t1.id, sub.id, UNCATEGORIZED_NAME).ok, true);
  const promoted = getTasks().find((t) => t.title === "Sub");
  assert.equal(promoted.priority, "medium");

  assert.equal(convertTaskToSubtask(promoted.id, t1.id).ok, true);
  const reconverted = getTaskById(t1.id).subs.find((s) => s.title === "Sub");
  assert.equal(reconverted.priority, "medium");

  assert.equal(updateSubtask(t1.id, reconverted.id, { priority: "high" }).ok, true);
  const backup = exportState();
  resetStore();
  assert.equal(importState(backup).ok, true);
  loadState();
  assert.equal(getSubtaskById(t1.id, reconverted.id).sub.priority, "high");
});

test("actualStartAt, actualEndAt, autoPlannedStart, and autoPlannedEnd track actual vs planned times cleanly", () => {
  resetStore();

  const t1Ms = parseLocalInput("2026-12-24T10:15");
  const t2Ms = parseLocalInput("2026-12-24T11:45");
  const t3Ms = parseLocalInput("2026-12-24T12:15");

  // 1. Undated task: doing -> done marks both start and end as auto-planned and retains actualStartAt + actualEndAt.
  const undated = createTask({ title: "Undated tracked" }).task;
  assert.equal(cycleTaskStatus(undated.id, t1Ms).status, "doing");
  let cur = getTaskById(undated.id);
  assert.equal(cur.actualStartAt, t1Ms);
  assert.equal(cur.autoPlannedStart, true);

  assert.equal(cycleTaskStatus(undated.id, t2Ms).status, "done");
  cur = getTaskById(undated.id);
  assert.equal(cur.actualStartAt, t1Ms);
  assert.equal(cur.actualEndAt, t2Ms);
  assert.equal(cur.autoPlannedStart, true);
  assert.equal(cur.autoPlannedEnd, true);

  // Moving to wont-do preserves actualStartAt while clearing actualEndAt; resetting to todo clears both.
  assert.equal(setTaskStatus(undated.id, "wont-do", t3Ms).ok, true);
  cur = getTaskById(undated.id);
  assert.equal(cur.actualStartAt, t1Ms);
  assert.equal(cur.actualEndAt, undefined);

  assert.equal(setTaskStatus(undated.id, "todo", t3Ms).ok, true);
  cur = getTaskById(undated.id);
  assert.equal(cur.actualStartAt, undefined);
  assert.equal(cur.actualEndAt, undefined);

  // 2. Explicitly planned task keeps planned dates distinct from actual start/end timestamps.
  const planned = createTask({
    title: "Planned tracked",
    startDue: "2026-12-24T09:00",
    endDue: "2026-12-24T10:00",
  }).task;
  assert.equal(setTaskStatus(planned.id, "doing", t1Ms).ok, true);
  assert.equal(setTaskStatus(planned.id, "done", t2Ms).ok, true);
  cur = getTaskById(planned.id);
  assert.equal(cur.startDue, "2026-12-24T09:00");
  assert.equal(cur.endDue, "2026-12-24T10:00");
  assert.equal(cur.autoPlannedStart, undefined);
  assert.equal(cur.autoPlannedEnd, undefined);
  assert.equal(cur.actualStartAt, t1Ms);
  assert.equal(cur.actualEndAt, t2Ms);

  // Backup round-trip preserves actual timestamps & auto-planned flags.
  const backup = exportState();
  resetStore();
  assert.equal(importState(backup).ok, true);
  loadState();
  const restored = getTaskById(planned.id);
  assert.equal(restored.actualStartAt, t1Ms);
  assert.equal(restored.actualEndAt, t2Ms);
});
