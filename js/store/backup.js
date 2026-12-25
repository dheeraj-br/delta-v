/**
 * JSON state export, atomic state import with full storage rollback,
 * and UTF-16 localStorage footprint calculation.
 */

import { DEFAULT_MENU_ITEM_ORDER, STORAGE_KEYS } from "../constants.js";
import {
  getActiveWorkspaceId,
  getCardsRef,
  getCountdownsRef,
  getHabitsRef,
  getMainScope,
  getMementoConfigRef,
  getMenuOrderRef,
  getWorkspacesRef,
  normalizeCardsList,
  normalizeCountdown,
  normalizeHabit,
  normalizeMementoConfig,
  normalizeMenuOrder,
  normalizeScopeData,
  normalizeWorkspace,
  persistCards,
  persistCountdowns,
  persistHabits,
  persistMainCategories,
  persistMainCollapsedCategories,
  persistMainReorderMode,
  persistMainTasks,
  persistMementoConfig,
  persistMenuOrder,
  persistWorkspaces,
  restoreCardsSnapshot,
  restoreCountdownsSnapshot,
  restoreHabitsSnapshot,
  restoreMenuOrderSnapshot,
  restoreWorkspacesSnapshot,
  serializeCard,
  serializeCountdown,
  serializeHabit,
  serializeWorkspace,
  setActiveWorkspace,
  setCardsRef,
  setCountdownsRef,
  setHabitsRef,
  setMainScope,
  setMementoConfigRef,
  setMenuOrderRef,
  setWorkspacesRef,
} from "./state.js";
import { getWorkspaceById } from "./workspaces.js";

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
  const mainScope = getMainScope();
  return {
    app: "delta-v",
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    tasks: mainScope.tasks,
    categories: mainScope.categories,
    workspaces: getWorkspacesRef().map(serializeWorkspace),
    habits: getHabitsRef().map(serializeHabit),
    countdowns: getCountdownsRef().map(serializeCountdown),
    cards: getCardsRef().map(serializeCard),
    menuOrder: [...getMenuOrderRef()],
    reorderMode: mainScope.reorderMode,
    collapsedCategories: [...mainScope.collapsedCategories],
    mementoConfig: { ...getMementoConfigRef() },
  };
}

/** Replace all persisted app state from a previously exported backup. */
export function importState(raw) {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    raw.app !== "delta-v" ||
    raw.formatVersion !== 1
  ) {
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

  const mainScope = getMainScope();
  const prevActiveWorkspaceId = getActiveWorkspaceId();
  const previous = {
    tasks: JSON.stringify(mainScope.tasks),
    categories: JSON.stringify(mainScope.categories),
    workspaces: JSON.stringify(getWorkspacesRef().map(serializeWorkspace)),
    habits: JSON.stringify(getHabitsRef().map(serializeHabit)),
    countdowns: JSON.stringify(getCountdownsRef().map(serializeCountdown)),
    cards: JSON.stringify(getCardsRef().map(serializeCard)),
    menuOrder: JSON.stringify(getMenuOrderRef()),
    reorderMode: mainScope.reorderMode,
    collapsedCategories: [...mainScope.collapsedCategories],
    activeWorkspaceId: prevActiveWorkspaceId,
    mementoConfig: { ...getMementoConfigRef() },
    stored,
  };

  setMainScope(
    normalizeScopeData({
      rawTasks: raw.tasks,
      rawCats: raw.categories,
      rawReorder: Boolean(raw.reorderMode),
      rawCollapsed: raw.collapsedCategories,
    }).scope,
  );

  const workspaceIds = new Set();
  setWorkspacesRef(
    Array.isArray(raw.workspaces)
      ? raw.workspaces
          .map((workspace) => normalizeWorkspace(workspace, workspaceIds))
          .filter(Boolean)
      : [],
  );

  const habitIds = new Set();
  setHabitsRef(
    Array.isArray(raw.habits)
      ? raw.habits
          .map((habit) => normalizeHabit(habit, habitIds))
          .filter(Boolean)
      : [],
  );

  const countdownIds = new Set();
  setCountdownsRef(
    Array.isArray(raw.countdowns)
      ? raw.countdowns
          .map((countdown) => normalizeCountdown(countdown, countdownIds))
          .filter(Boolean)
      : [],
  );

  setCardsRef(
    raw.cards !== undefined
      ? normalizeCardsList(raw.cards)
      : raw.cardsState !== undefined
        ? normalizeCardsList(raw.cardsState)
        : [],
  );

  setMenuOrderRef(
    raw.menuOrder !== undefined
      ? normalizeMenuOrder(raw.menuOrder)
      : [...DEFAULT_MENU_ITEM_ORDER],
  );

  if (raw.mementoConfig !== undefined) {
    setMementoConfigRef(normalizeMementoConfig(raw.mementoConfig));
  }

  if (prevActiveWorkspaceId && !getWorkspaceById(prevActiveWorkspaceId)) {
    setActiveWorkspace(null);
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
        console.error(
          "Failed to restore storage after backup import error:",
          err,
        );
      }
    }
    setMainScope({
      tasks: JSON.parse(previous.tasks),
      categories: JSON.parse(previous.categories),
      reorderMode: previous.reorderMode,
      collapsedCategories: new Set(previous.collapsedCategories),
    });
    restoreWorkspacesSnapshot(previous.workspaces);
    restoreHabitsSnapshot(previous.habits);
    restoreCountdownsSnapshot(previous.countdowns);
    restoreCardsSnapshot(previous.cards);
    restoreMenuOrderSnapshot(previous.menuOrder);
    setActiveWorkspace(previous.activeWorkspaceId);
    setMementoConfigRef(previous.mementoConfig);
    return failure;
  }
  return { ok: true };
}
