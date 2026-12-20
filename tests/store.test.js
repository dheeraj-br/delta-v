import assert from "node:assert/strict";
import test from "node:test";
import {
  CATEGORIES_STORAGE_KEY,
  TASKS_STORAGE_KEY,
  UNCATEGORIZED_NAME,
  WORKSPACES_STORAGE_KEY,
} from "../js/constants.js";
import {
  addCategory,
  convertTaskToSubtask,
  createSubtask,
  createTask,
  createWorkspace,
  deleteCategory,
  deleteWorkspace,
  exportState,
  getCategories,
  getStorageUsageBytes,
  getTaskById,
  getTasks,
  getWorkspaceById,
  getWorkspaces,
  importState,
  isReorderMode,
  loadState,
  moveTask,
  promoteSubtaskToTask,
  setReorderMode,
  toggleWorkspaceDone,
  updateSubtask,
  updateTask,
  updateWorkspace,
} from "../js/store.js";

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
  assert.equal(getWorkspaces()[0].done, true);
  assert.notEqual(getWorkspaces()[0].id, getWorkspaces()[1].id);

  assert.equal(createWorkspace({ name: "  " }).ok, false);
  const created = createWorkspace({ name: "Work" });
  assert.equal(created.ok, true);
  assert.equal(created.workspace.done, false);

  assert.equal(updateWorkspace(created.workspace.id, { name: "" }).ok, false);
  assert.equal(
    updateWorkspace(created.workspace.id, { name: "Office" }).ok,
    true,
  );
  assert.equal(getWorkspaceById(created.workspace.id).name, "Office");

  assert.equal(toggleWorkspaceDone(created.workspace.id, true).ok, true);
  assert.equal(getWorkspaceById(created.workspace.id).done, true);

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
  storage.setFailKey(null);

  assert.equal(deleteWorkspace("missing-id").ok, false);
  assert.equal(deleteWorkspace(created.workspace.id).ok, true);
  assert.equal(getWorkspaces().length, 2);
});
