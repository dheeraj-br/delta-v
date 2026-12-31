/**
 * Main application entrypoint: wires sheet controllers, views, global listeners,
 * and exports detail-view helpers used across modules and tests.
 */

import {
  initAiSettingsView,
  setAiSettingsReturnHash,
} from "./aiSettings.js";
import { initCountdownsView } from "./countdowns.js";
import { initHabitsHistoryView, initHabitTrackerView } from "./habits.js";
import { initHomeWidgets, stopHomeWidgetTick } from "./homeWidgets.js";
import { initMementoView } from "./memento.js";
import { renderArchivedCategoriesList, renderTaskList } from "./renderer.js";
import { initReviewView, refreshReviewView } from "./review.js";
import { initRoutinesView, refreshRoutinesView } from "./routines.js";
import { initCategoryManager } from "./sheets/categorySheet.js";
import { initCountdownSheet } from "./sheets/countdownSheet.js";
import { initHabitSheet } from "./sheets/habitSheet.js";
import { initModalSheets } from "./sheets/modalSheets.js";
import { initDateTimePicker } from "./sheets/pickerSheet.js";
import { initRoutineSheet } from "./sheets/routineSheet.js";
import {
  closeSubtaskSheet,
  initTaskSheets,
  openAddSubtaskSheet,
  openAddTaskSheet,
} from "./sheets/taskSheet.js";
import { closeTopTray, initViewportKeyboardHandler } from "./sheets/trayManager.js";
import { initWorkspaceSheet } from "./sheets/workspaceSheet.js";
import { initStatsView, refreshStatsView } from "./stats.js";
import { isReorderMode, loadState, setActiveWorkspace } from "./store.js";
import { $ } from "./utils.js";
import {
  bindArchivedCategoryEvents,
  bindCountdownEvents,
  bindHabitEvents,
  bindMenus,
  bindTaskListEvents,
  bindWorkspaceEvents,
} from "./app/bindings.js";
import {
  bindDetailViewEvents,
  buildDetailCommentsHTML,
  buildTimeCompareHTML,
  cancelReply,
  hasActiveReply,
  renderDetailNavButtons,
  renderDetailStatus,
  renderDetailTime,
  syncDetailDescToggle,
} from "./app/detailView.js";
import {
  SYNC_STORAGE_KEYS,
  cancelActiveDrag,
  getActiveRoute,
  isTaskDetailRoute,
  registerDragCancel,
  renderHomeTileOrder,
  syncAiKeyMenuBadge,
  syncDataUsageUI,
  syncReorderUI,
} from "./app/helpers.js";
import {
  navigate,
  renderApp,
  stopListCountdownTick,
  syncRealtimeListRefresh,
  syncRoute,
} from "./app/router.js";

/** Bootstrap the application once the DOM is ready. */
export function startApp() {
  const openAiSettingsFrom = (returnHash) => {
    setAiSettingsReturnHash(returnHash);
    navigate("#ai-key");
  };

  loadState();
  syncReorderUI();
  renderHomeTileOrder();
  initHomeWidgets();
  initViewportKeyboardHandler();
  initModalSheets();
  initAiSettingsView({
    onBack: (dest) => navigate(dest || ""),
    onSettingsChanged: () => {
      syncAiKeyMenuBadge();
      syncDataUsageUI();
      refreshReviewView();
    },
  });
  initDateTimePicker();
  initCategoryManager();
  initTaskSheets(renderApp, {
    onOpenAiSettings: () => openAiSettingsFrom(location.hash || "#todo"),
  });
  initWorkspaceSheet(renderApp);
  initHabitSheet(renderApp);
  initCountdownSheet(renderApp);
  initRoutineSheet(() => {
    refreshRoutinesView();
    refreshStatsView();
  });
  initHabitTrackerView();
  initHabitsHistoryView();
  initCountdownsView();
  initMementoView({ onBackHome: () => navigate("") });
  initStatsView();
  initReviewView({
    onBackHome: () => navigate(""),
    onOpenAiSettings: () => openAiSettingsFrom("#review"),
    onEditAndAddIdea: ({
      kind,
      parentTaskId,
      title,
      description,
      targetScope,
      onIdeaAdded,
    }) => {
      const useWorkspace =
        Boolean(targetScope) &&
        targetScope !== "main" &&
        setActiveWorkspace(targetScope);
      if (!useWorkspace) {
        setActiveWorkspace(null);
      }
      const handleClose = () => {
        if (getActiveRoute().type === "review") {
          setActiveWorkspace(null);
        }
      };
      const handleCreated = () => {
        onIdeaAdded?.(useWorkspace ? targetScope : "main");
      };
      if (kind === "subtask" && parentTaskId) {
        openAddSubtaskSheet(parentTaskId, {
          title,
          description,
          bypassReorderGuard: true,
          onCreated: handleCreated,
          onClose: handleClose,
        });
        return;
      }
      openAddTaskSheet({
        title,
        description,
        onCreated: handleCreated,
        onClose: handleClose,
      });
    },
    onDataChanged: renderApp,
  });
  initRoutinesView({
    onNavigate: navigate,
    onRoutinesChanged: () => refreshStatsView(),
    registerDragCancel,
  });

  bindMenus();
  bindWorkspaceEvents();
  bindHabitEvents();
  bindCountdownEvents();
  bindTaskListEvents();
  bindArchivedCategoryEvents();
  bindDetailViewEvents({
    navigate,
    onTasksUpdated: () => {
      renderTaskList($("list"));
      renderArchivedCategoriesList($("archivedCategoriesList"));
    },
  });

  window.addEventListener("resize", () => {
    if (isTaskDetailRoute()) {
      syncDetailDescToggle();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      cancelActiveDrag();
      if (closeTopTray()) {
        e.preventDefault();
        return;
      }
      if (isTaskDetailRoute() && hasActiveReply()) {
        cancelReply();
      }
    }
  });

  window.addEventListener("storage", (e) => {
    if (e.key !== null && !SYNC_STORAGE_KEYS.has(e.key)) return;
    cancelActiveDrag();
    loadState();
    const { workspaceId } = getActiveRoute();
    if (workspaceId && !setActiveWorkspace(workspaceId)) {
      if (!isReorderMode()) closeSubtaskSheet();
      navigate("#workspaces");
      return;
    }
    if (!isReorderMode()) closeSubtaskSheet();
    renderApp();
  });

  window.addEventListener("hashchange", syncRoute);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopListCountdownTick();
      stopHomeWidgetTick();
      return;
    }
    syncRealtimeListRefresh();
  });
  window.addEventListener("focus", syncRealtimeListRefresh);
  window.addEventListener("pageshow", (e) => {
    if (e?.persisted) syncRealtimeListRefresh();
  });
  syncRoute();
}

export {
  buildDetailCommentsHTML,
  buildTimeCompareHTML,
  renderDetailNavButtons,
  renderDetailStatus,
  renderDetailTime,
};
