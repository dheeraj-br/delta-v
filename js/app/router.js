/**
 * Hash router, view visibility switcher, full-app re-render coordinator,
 * and foreground minute-aligned task list countdown updater.
 */

import {
  activateAiSettingsView,
  deactivateAiSettingsView,
  refreshAiSettingsView,
} from "../aiSettings.js";
import {
  activateHabitsHistoryView,
  activateHabitTrackerView,
  deactivateHabitsHistoryView,
  deactivateHabitTrackerView,
  refreshHabitsHistoryView,
  refreshHabitTrackerView,
} from "../habits.js";
import {
  activateHomeWidgets,
  renderHomeWidgets,
  stopHomeWidgetTick,
} from "../homeWidgets.js";
import {
  activateRoutineHistoryView,
  activateRoutineRunnerView,
  activateRoutinesOverviewView,
  deactivateRoutinesView,
  refreshRoutinesView,
} from "../routines.js";
import {
  activateCountdownsView,
  deactivateCountdownsView,
  refreshCountdownsView,
} from "../countdowns.js";
import {
  activateMementoView,
  deactivateMementoView,
  refreshMementoView,
} from "../memento.js";
import {
  renderArchivedCategoriesList,
  renderArchivedWorkspaceList,
  renderHabitList,
  renderTaskList,
  renderWorkspaceList,
} from "../renderer.js";
import {
  activateReviewView,
  deactivateReviewView,
  refreshReviewView,
} from "../review.js";
import { refreshCategoryManager } from "../sheets/categorySheet.js";
import { refreshTaskForm } from "../sheets/taskSheet.js";
import { closeAllTrays } from "../sheets/trayManager.js";
import {
  activateStatsView,
  deactivateStatsView,
  refreshStatsView,
} from "../stats.js";
import {
  getHabitById,
  getSubtaskById,
  getTaskById,
  getWorkspaceById,
  setActiveWorkspace,
} from "../store.js";
import { $, COUNTDOWN_STATE_CLASSES, getTaskCountdown } from "../utils.js";
import {
  renderDetailContent,
  renderDetailTime,
  resetDetailComposer,
} from "./detailView.js";
import {
  cancelActiveDrag,
  getActiveRoute,
  getListRouteHash,
  isHomeReorderMode,
  makeRoute,
  renderHomeTileOrder,
  resetMenuExpanded,
  safeDecodeURIComponent,
  setActiveRoute,
  setHomeReorderMode,
  syncAiKeyMenuBadge,
  syncDataUsageUI,
  syncHomeReorderUI,
  syncListScopeUI,
  syncReorderUI,
} from "./helpers.js";

let listCountdownTimerId = null;
let cancelHomeTileDragRef = () => {};

/** Register Home tile drag cancel callback so leaving Home ends any active drag cleanly. */
export function setHomeTileDragCancel(fn) {
  if (typeof fn === "function") cancelHomeTileDragRef = fn;
}

/* ── Live List Countdown Refresh ─────────────────────────────────────────── */

/** Return true when the main, workspace, or archived-categories task list is visible in the foreground. */
function isListViewActive() {
  const { type } = getActiveRoute();
  return (
    (type === "list" ||
      type === "ws" ||
      type === "archived-categories") &&
    (typeof document === "undefined" || !document.hidden)
  );
}

/** Cancel the active minute-aligned list countdown refresh timeout. */
export function stopListCountdownTick() {
  if (listCountdownTimerId !== null) {
    clearTimeout(listCountdownTimerId);
    listCountdownTimerId = null;
  }
}

/** Schedule the next task list countdown label refresh shortly after the minute boundary. */
function scheduleListCountdownTick() {
  stopListCountdownTick();
  if (typeof setTimeout !== "function" || !isListViewActive()) return;

  const delayMs = Math.max(50, 60000 - (Date.now() % 60000) + 25);
  listCountdownTimerId = setTimeout(() => {
    listCountdownTimerId = null;
    if (!isListViewActive()) return;
    if (!document.body?.classList?.contains("is-dragging")) {
      refreshTaskListCountdowns(Date.now());
    }
    scheduleListCountdownTick();
  }, delayMs);
  listCountdownTimerId.unref?.();
}

/** Immediately sync visible list countdown labels / home widgets and restart foreground tickers if active. */
export function syncRealtimeListRefresh() {
  if (getActiveRoute().type === "home" && (typeof document === "undefined" || !document.hidden)) {
    activateHomeWidgets();
  } else {
    stopHomeWidgetTick();
  }
  if (!isListViewActive()) {
    stopListCountdownTick();
    return;
  }
  refreshTaskListCountdowns(Date.now());
  scheduleListCountdownTick();
}

/** Apply a task or subtask's current countdown text and semantic class to a `.due` element. */
function applyCountdownToElement(dueEl, item, nowMs = Date.now()) {
  const countdown = getTaskCountdown(item, nowMs);
  if (dueEl.textContent !== countdown.label) {
    dueEl.textContent = countdown.label;
  }
  const activeClass = COUNTDOWN_STATE_CLASSES[countdown.state] || null;
  for (const cls of Object.values(COUNTDOWN_STATE_CLASSES)) {
    dueEl.classList.toggle(cls, cls === activeClass);
  }
}

/** Refresh countdown labels inside a task list container without disturbing focus or drags. */
function refreshContainerCountdowns(containerEl, nowMs = Date.now()) {
  if (!containerEl) return;
  const taskEls = containerEl.querySelectorAll(".task[data-id]");
  for (const taskEl of taskEls) {
    const task = getTaskById(taskEl.dataset.id);
    if (!task) continue;
    const dueEl = taskEl.querySelector(":scope > .task-main .due");
    if (dueEl) applyCountdownToElement(dueEl, task, nowMs);

    const subEls = taskEl.querySelectorAll(
      ":scope > .subtasks > .subtask[data-sub]",
    );
    for (const subEl of subEls) {
      const { sub } = getSubtaskById(task.id, subEl.dataset.sub);
      if (!sub) continue;
      const subDueEl = subEl.querySelector(".sub-time .due");
      if (subDueEl) applyCountdownToElement(subDueEl, sub, nowMs);
    }
  }
}

/** Refresh list countdown labels in place without disturbing focus, scroll, or drags. */
function refreshTaskListCountdowns(nowMs = Date.now()) {
  if (!$("listView")?.classList.contains("hidden")) {
    refreshContainerCountdowns($("list"), nowMs);
  }
  if (!$("archivedCategoriesView")?.classList.contains("hidden")) {
    refreshContainerCountdowns($("archivedCategoriesList"), nowMs);
  }
}

/* ── View Visibility & Full Refresh ──────────────────────────────────────── */

const VIEW_IDS = [
  "homeView",
  "listView",
  "detailView",
  "archivedCategoriesView",
  "workspacesView",
  "archivedWorkspacesView",
  "habitsView",
  "habitsHistoryView",
  "habitDetailView",
  "countdownsView",
  "mementoView",
  "statsView",
  "reviewView",
  "aiKeyView",
  "routinesView",
  "routineHistoryView",
];

/** Show only the requested top-level view section. */
function showView(viewId) {
  for (const id of VIEW_IDS) {
    $(id)?.classList.toggle("hidden", id !== viewId);
  }
  if (viewId === "listView" || viewId === "archivedCategoriesView") {
    scheduleListCountdownTick();
  } else {
    stopListCountdownTick();
  }
  if (viewId !== "homeView") {
    stopHomeWidgetTick();
  }
}

/** Render all views and validate/refresh the active route in place. */
export function renderApp() {
  const activeRoute = getActiveRoute();
  syncListScopeUI();
  syncReorderUI();
  renderHomeTileOrder();
  syncAiKeyMenuBadge();
  syncDataUsageUI();
  renderHomeWidgets();
  if (activeRoute.type === "home") {
    activateHomeWidgets();
  }
  renderTaskList($("list"));
  renderArchivedCategoriesList($("archivedCategoriesList"));
  renderWorkspaceList($("workspacesList"));
  renderArchivedWorkspaceList($("archivedWorkspacesList"));
  renderHabitList($("habitsList"));
  refreshHabitsHistoryView();
  refreshHabitTrackerView();
  refreshCountdownsView();
  refreshMementoView();
  refreshStatsView();
  refreshReviewView();
  refreshAiSettingsView();
  refreshRoutinesView();
  refreshTaskForm();
  refreshCategoryManager();

  if (activeRoute.workspaceId && !getWorkspaceById(activeRoute.workspaceId)) {
    navigate("#workspaces");
    return;
  }
  if (activeRoute.type === "habit") {
    if (!activeRoute.habitId || !getHabitById(activeRoute.habitId)) {
      navigate("#habits");
      return;
    }
  }
  if (activeRoute.type === "task" || activeRoute.type === "ws-task") {
    const task = getTaskById(activeRoute.taskId);
    if (!task) navigate(getListRouteHash());
    else renderDetailContent(task);
  } else if (activeRoute.type === "sub" || activeRoute.type === "ws-sub") {
    const { task, sub } = getSubtaskById(activeRoute.taskId, activeRoute.subId);
    if (!task || !sub) navigate(getListRouteHash());
    else renderDetailContent(sub);
  }
}

/** Update the URL hash and synchronize views. */
export function navigate(hash) {
  if (location.hash !== hash) {
    location.hash = hash;
  } else {
    syncRoute();
  }
}

/* ── Route Activation Helpers ────────────────────────────────────────────── */

/** Activate `#detailView` for a task or subtask in either main or workspace scope. */
function openDetailView(item, { isSub }) {
  showView("detailView");
  $("detailEditBtn").textContent = isSub ? "Edit subtask" : "Edit task";
  $("detailDeleteBtn").textContent = isSub ? "Delete subtask" : "Delete task";
  renderDetailContent(item, { resetCollapse: true, resetComposer: true });
  window.scrollTo(0, 0);
}

/** Activate a main-scope top-level view and reset any active task detail state. */
function enterMainRoute(routeSpec, viewId) {
  setActiveWorkspace(null);
  setActiveRoute(makeRoute(routeSpec));
  renderDetailContent(null, { resetCollapse: true, resetComposer: true });
  showView(viewId);
  window.scrollTo(0, 0);
}

/** Activate `#listView` for main `#todo` or an open workspace (`#ws=...`). */
function openListScopeView({ workspaceId = null } = {}) {
  setActiveRoute(
    makeRoute(workspaceId ? { type: "ws", workspaceId } : { type: "list" }),
  );
  renderDetailContent(null, { resetCollapse: true, resetComposer: true });
  syncListScopeUI();
  syncReorderUI();
  renderTaskList($("list"));
  showView("listView");
  window.scrollTo(0, 0);
}

function openArchivedCategoriesView() {
  enterMainRoute({ type: "archived-categories" }, "archivedCategoriesView");
  renderArchivedCategoriesList($("archivedCategoriesList"));
}

function openWorkspacesListView() {
  enterMainRoute({ type: "workspaces" }, "workspacesView");
  renderWorkspaceList($("workspacesList"));
}

function openArchivedWorkspacesView() {
  enterMainRoute({ type: "archived-workspaces" }, "archivedWorkspacesView");
  renderArchivedWorkspaceList($("archivedWorkspacesList"));
}

function openHabitsListView() {
  deactivateHabitsHistoryView();
  deactivateHabitTrackerView();
  enterMainRoute({ type: "habits" }, "habitsView");
  renderHabitList($("habitsList"));
}

function openRoutinesOverviewView() {
  enterMainRoute({ type: "routines" }, "routinesView");
  activateRoutinesOverviewView();
}

function openHomeView() {
  setActiveWorkspace(null);
  setActiveRoute(makeRoute({ type: "home" }));
  renderDetailContent(null, { resetCollapse: true, resetComposer: true });
  renderHomeTileOrder();
  syncAiKeyMenuBadge();
  syncDataUsageUI();
  showView("homeView");
  activateHomeWidgets();
  window.scrollTo(0, 0);
}

function openTodoListView() {
  setActiveWorkspace(null);
  openListScopeView();
}

/** Synchronize DOM views with `location.hash`. */
export function syncRoute() {
  cancelActiveDrag();
  closeAllTrays();
  resetMenuExpanded();

  const hash = location.hash;

  if (!hash.startsWith("#habit=")) deactivateHabitTrackerView();
  if (hash !== "#habits-history") deactivateHabitsHistoryView();
  if (hash !== "#countdowns") deactivateCountdownsView();
  if (hash !== "#memento-mori") deactivateMementoView();
  if (hash !== "#stats") deactivateStatsView();
  if (hash !== "" && hash !== "#" && isHomeReorderMode()) {
    setHomeReorderMode(false);
    cancelHomeTileDragRef();
    syncHomeReorderUI();
  }
  if (hash !== "#review") deactivateReviewView();
  if (hash !== "#ai-key") deactivateAiSettingsView();
  if (!hash.startsWith("#routine") && !hash.startsWith("#cards")) {
    deactivateRoutinesView();
  }

  if (hash === "#review") {
    enterMainRoute({ type: "review" }, "reviewView");
    activateReviewView();
    return;
  }

  if (hash === "#ai-key") {
    enterMainRoute({ type: "ai-key" }, "aiKeyView");
    activateAiSettingsView();
    return;
  }

  if (hash === "#cards") {
    history.replaceState(null, "", "#routines");
    openRoutinesOverviewView();
    return;
  }

  if (hash === "#routines") {
    openRoutinesOverviewView();
    return;
  }

  if (hash.startsWith("#routine-step-history=")) {
    setActiveWorkspace(null);
    const parts = hash.slice(22).split("/");
    if (parts.length === 2) {
      const routineId = safeDecodeURIComponent(parts[0]);
      const stepId = safeDecodeURIComponent(parts[1]);
      if (routineId && stepId && activateRoutineHistoryView(routineId, stepId)) {
        enterMainRoute(
          { type: "routine-step-history", routineId, stepId },
          "routineHistoryView",
        );
        return;
      }
      if (routineId && activateRoutineRunnerView(routineId)) {
        history.replaceState(
          null,
          "",
          `#routine=${encodeURIComponent(routineId)}`,
        );
        enterMainRoute({ type: "routine", routineId }, "routinesView");
        return;
      }
    }
    history.replaceState(null, "", "#routines");
    openRoutinesOverviewView();
    return;
  }

  if (hash.startsWith("#routine-history=")) {
    setActiveWorkspace(null);
    const routineId = safeDecodeURIComponent(hash.slice(17));
    if (routineId && activateRoutineHistoryView(routineId)) {
      enterMainRoute({ type: "routine-history", routineId }, "routineHistoryView");
      return;
    }
    history.replaceState(null, "", "#routines");
    openRoutinesOverviewView();
    return;
  }

  if (hash.startsWith("#routine=")) {
    setActiveWorkspace(null);
    const routineId = safeDecodeURIComponent(hash.slice(9));
    if (routineId && activateRoutineRunnerView(routineId)) {
      enterMainRoute({ type: "routine", routineId }, "routinesView");
      return;
    }
    history.replaceState(null, "", "#routines");
    openRoutinesOverviewView();
    return;
  }

  if (hash === "#stats") {
    enterMainRoute({ type: "stats" }, "statsView");
    activateStatsView();
    return;
  }

  if (hash.startsWith("#ws-stats=")) {
    const workspaceId = safeDecodeURIComponent(hash.slice(10));
    const workspace = workspaceId != null ? getWorkspaceById(workspaceId) : null;
    if (workspace) {
      history.replaceState(null, "", `#ws=${encodeURIComponent(workspace.id)}`);
      syncRoute();
      return;
    }
    setActiveWorkspace(null);
    history.replaceState(null, "", "#");
  }

  if (hash === "#memento-mori") {
    enterMainRoute({ type: "memento" }, "mementoView");
    activateMementoView();
    return;
  }

  if (hash === "#countdowns") {
    enterMainRoute({ type: "countdowns" }, "countdownsView");
    activateCountdownsView();
    return;
  }

  if (hash === "#habits") {
    openHabitsListView();
    return;
  }

  if (hash === "#habits-history") {
    deactivateHabitTrackerView();
    enterMainRoute({ type: "habits-history" }, "habitsHistoryView");
    activateHabitsHistoryView();
    return;
  }

  if (hash.startsWith("#habit=")) {
    setActiveWorkspace(null);
    const habitId = safeDecodeURIComponent(hash.slice(7));
    const habit = habitId != null ? getHabitById(habitId) : null;
    if (habit) {
      enterMainRoute({ type: "habit", habitId }, "habitDetailView");
      activateHabitTrackerView(habitId);
      return;
    }
    history.replaceState(null, "", "#habits");
    openHabitsListView();
    return;
  }

  if (hash === "#archived-categories") {
    openArchivedCategoriesView();
    return;
  }

  if (hash === "#workspaces") {
    openWorkspacesListView();
    return;
  }

  if (hash === "#archived-workspaces") {
    openArchivedWorkspacesView();
    return;
  }

  if (hash.startsWith("#workspace=")) {
    const workspaceId = safeDecodeURIComponent(hash.slice(11));
    const workspace = workspaceId != null ? getWorkspaceById(workspaceId) : null;
    if (workspace) {
      history.replaceState(null, "", `#ws=${encodeURIComponent(workspace.id)}`);
      syncRoute();
      return;
    }
    setActiveWorkspace(null);
    history.replaceState(null, "", "#workspaces");
    openWorkspacesListView();
    return;
  }

  if (hash.startsWith("#ws=")) {
    const workspaceId = safeDecodeURIComponent(hash.slice(4));
    if (workspaceId && setActiveWorkspace(workspaceId)) {
      openListScopeView({ workspaceId });
      return;
    }
    history.replaceState(null, "", "#workspaces");
    openWorkspacesListView();
    return;
  }

  if (hash.startsWith("#ws-sub=")) {
    const parts = hash.slice(8).split("/");
    if (parts.length === 3) {
      const workspaceId = safeDecodeURIComponent(parts[0]);
      const taskId = safeDecodeURIComponent(parts[1]);
      const subId = safeDecodeURIComponent(parts[2]);
      if (
        workspaceId &&
        taskId != null &&
        subId != null &&
        setActiveWorkspace(workspaceId)
      ) {
        const { task, sub } = getSubtaskById(taskId, subId);
        if (task && sub) {
          setActiveRoute(
            makeRoute({ type: "ws-sub", taskId, subId, workspaceId }),
          );
          openDetailView(sub, { isSub: true });
          return;
        }
        history.replaceState(
          null,
          "",
          `#ws=${encodeURIComponent(workspaceId)}`,
        );
        syncRoute();
        return;
      }
    }
    history.replaceState(null, "", "#workspaces");
    openWorkspacesListView();
    return;
  }

  if (hash.startsWith("#ws-task=")) {
    const parts = hash.slice(9).split("/");
    if (parts.length === 2) {
      const workspaceId = safeDecodeURIComponent(parts[0]);
      const taskId = safeDecodeURIComponent(parts[1]);
      if (workspaceId && taskId != null && setActiveWorkspace(workspaceId)) {
        const task = getTaskById(taskId);
        if (task) {
          setActiveRoute(makeRoute({ type: "ws-task", taskId, workspaceId }));
          openDetailView(task, { isSub: false });
          return;
        }
        history.replaceState(
          null,
          "",
          `#ws=${encodeURIComponent(workspaceId)}`,
        );
        syncRoute();
        return;
      }
    }
    history.replaceState(null, "", "#workspaces");
    openWorkspacesListView();
    return;
  }

  setActiveWorkspace(null);

  if (hash === "#todo") {
    openTodoListView();
    return;
  }

  if (hash.startsWith("#sub=")) {
    const parts = hash.slice(5).split("/");
    if (parts.length === 2) {
      const taskId = safeDecodeURIComponent(parts[0]);
      const subId = safeDecodeURIComponent(parts[1]);
      if (taskId != null && subId != null) {
        const { task, sub } = getSubtaskById(taskId, subId);
        if (task && sub) {
          setActiveRoute(makeRoute({ type: "sub", taskId, subId }));
          openDetailView(sub, { isSub: true });
          return;
        }
      }
    }
    history.replaceState(null, "", "#todo");
    openTodoListView();
    return;
  } else if (hash.startsWith("#task=")) {
    const taskId = safeDecodeURIComponent(hash.slice(6));
    const task = taskId != null ? getTaskById(taskId) : null;
    if (task) {
      setActiveRoute(makeRoute({ type: "task", taskId }));
      openDetailView(task, { isSub: false });
      return;
    }
    history.replaceState(null, "", "#todo");
    openTodoListView();
    return;
  }

  if (hash && hash !== "#") {
    history.replaceState(null, "", "#");
  }
  openHomeView();
}

export { renderDetailTime, resetDetailComposer };
