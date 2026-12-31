/**
 * DOM event bindings for Home launcher tiles, task lists, archived categories,
 * workspaces, habit chains, and countdown views.
 */

import { refreshCountdownsView } from "../countdowns.js";
import {
  initCountdownDragManager,
  initDragManager,
  initHabitDragManager,
  initHomeTilesDragManager,
  initWorkspaceDragManager,
} from "../dragManager.js";
import {
  renderArchivedCategoriesList,
  renderHabitList,
  renderTaskList,
  renderWorkspaceList,
} from "../renderer.js";
import { openCategoryManager } from "../sheets/categorySheet.js";
import {
  openAddCountdownSheet,
  openEditCountdownSheet,
} from "../sheets/countdownSheet.js";
import { openAddHabitSheet, openRenameHabitSheet } from "../sheets/habitSheet.js";
import { askConfirm, toast } from "../sheets/modalSheets.js";
import { closeSubtaskSheet, openAddSubtaskSheet, openAddTaskSheet } from "../sheets/taskSheet.js";
import { bindTrayClose, closeTray, openTray } from "../sheets/trayManager.js";
import {
  openAddWorkspaceSheet,
  openRenameWorkspaceSheet,
} from "../sheets/workspaceSheet.js";
import {
  deleteCategory,
  deleteCountdown,
  deleteHabit,
  deleteWorkspace,
  getCategoryById,
  getCountdownById,
  getHabitById,
  getTaskById,
  getTasks,
  getWorkspaceById,
  importState,
  isReorderMode,
  setCategoryArchived,
  setReorderMode,
  setWorkspaceArchived,
  toggleCategoryCollapsed,
  toggleSubtaskDone,
  toggleTaskDone,
} from "../store.js";
import { $, createAsyncLock } from "../utils.js";
import {
  bindMenuTrayButton,
  cancelActiveDrag,
  downloadBackup,
  getActiveRoute,
  getSelectedCountdownId,
  getSubDetailHash,
  getTaskDetailHash,
  isHomeReorderMode,
  registerDragCancel,
  renderHomeTileOrder,
  setHomeReorderMode,
  setSelectedCountdownId,
  syncAiKeyMenuBadge,
  syncDataUsageUI,
  syncHomeReorderUI,
  syncReorderUI,
  withDeleteLock,
} from "./helpers.js";
import {
  navigate,
  renderApp,
  resetDetailComposer,
  setHomeTileDragCancel,
} from "./router.js";

const STATIC_HOME_ROUTES = [
  ["menuTodoBtn", "#todo"],
  ["menuRoutinesBtn", "#routines"],
  ["menuStatsBtn", "#stats"],
  ["menuWorkspacesBtn", "#workspaces"],
  ["menuHabitChainsBtn", "#habits"],
  ["menuCountdownsBtn", "#countdowns"],
  ["menuMementoBtn", "#memento-mori"],
];

const runBackupImport = createAsyncLock();

/** Bind Arrow key reordering (supporting 2D tile grids and 1D card lists). */
function bindCardListKeyboardReorder(listEl, handleSelector, dragManager) {
  listEl?.addEventListener("keydown", (e) => {
    const dragHandle = e.target.closest(handleSelector);
    if (
      dragHandle &&
      (e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight")
    ) {
      e.preventDefault();
      dragManager.handleKeyboardReorder(dragHandle, e.key);
    }
  });
}

/** Bind Home tile launcher, tile rearrange mode, list header actions, and view Back handlers. */
export function bindMenus() {
  $("listBackBtn").addEventListener("click", () => {
    const { workspaceId } = getActiveRoute();
    if (workspaceId) {
      const ws = getWorkspaceById(workspaceId);
      navigate(ws?.archived ? "#archived-workspaces" : "#workspaces");
      return;
    }
    navigate("");
  });

  $("listAddBtn").addEventListener("click", () => {
    openAddTaskSheet();
  });

  $("listArchivedBtn")?.addEventListener("click", () => {
    navigate("#archived-categories");
  });

  $("listReorderBtn").addEventListener("click", () => {
    const nextEnabled = !isReorderMode();
    const res = setReorderMode(nextEnabled);
    if (!res.ok) {
      toast(res.error);
      return;
    }
    if (!nextEnabled) {
      cancelActiveDrag();
      closeSubtaskSheet();
    }
    syncReorderUI();
    renderTaskList($("list"));
  });

  $("homeReorderBtn")?.addEventListener("click", () => {
    const next = !isHomeReorderMode();
    setHomeReorderMode(next);
    if (!next) {
      cancelActiveDrag();
    }
    syncHomeReorderUI();
  });

  const homeTilesGridEl = $("homeTilesGrid");
  if (homeTilesGridEl) {
    const homeDragManager = initHomeTilesDragManager(
      homeTilesGridEl,
      renderHomeTileOrder,
      () => isHomeReorderMode(),
    );
    registerDragCancel(homeDragManager.cancelActiveDrag);
    setHomeTileDragCancel(homeDragManager.cancelActiveDrag);
    bindCardListKeyboardReorder(
      homeTilesGridEl,
      ".tile-drag-handle",
      homeDragManager,
    );
  }

  for (const [btnId, routeHash] of STATIC_HOME_ROUTES) {
    const el = $(btnId);
    if (!el) continue;
    el.addEventListener("click", () => {
      if (isHomeReorderMode()) return;
      if (el.querySelector?.('.home-widget-pager[data-suppress-click="true"]')) {
        return;
      }
      navigate(routeHash);
    });
    if (el.tagName !== "BUTTON") {
      el.addEventListener("keydown", (e) => {
        if (isHomeReorderMode()) return;
        if (e.key !== "Enter" && e.key !== " ") return;
        if (e.target.closest(".tile-drag-handle")) return;
        e.preventDefault();
        navigate(routeHash);
      });
    }
  }

  $("homeAiBtn")?.addEventListener("click", () => {
    navigate("#review");
  });

  $("statsBackBtn").addEventListener("click", () => {
    navigate("");
  });

  $("menuExportBtn")?.addEventListener("click", () => {
    if (isHomeReorderMode()) return;
    downloadBackup();
    toast("Backup exported");
  });

  const backupInput = $("backupFileInput");
  $("menuImportBtn")?.addEventListener("click", () => {
    if (isHomeReorderMode()) return;
    backupInput?.click();
  });

  $("menuStorageBtn")?.addEventListener("click", () => {
    if (isHomeReorderMode()) return;
    const val = $("dataUsageValue")?.textContent || "";
    if (val && val !== "Unavailable") {
      toast(`App data: ${val}`);
    }
  });

  backupInput?.addEventListener("change", () => {
    const file = backupInput.files?.[0];
    backupInput.value = "";
    if (!file) return;
    void runBackupImport(async () => {
      let backup;
      try {
        backup = JSON.parse(await file.text());
      } catch {
        toast("Could not read backup JSON");
        return;
      }
      const confirmed = await askConfirm(
        "Importing this backup will replace the current app data. Continue?",
        "Import",
      );
      if (!confirmed) return;
      const result = importState(backup);
      if (!result.ok) {
        toast(result.error);
        return;
      }
      cancelActiveDrag();
      resetDetailComposer();
      if (!isReorderMode()) closeSubtaskSheet();
      renderApp();
      toast("Backup imported");
    });
  });
}

/** Bind workspaces list navigation, archived view, add/reorder, and workspace header actions. */
export function bindWorkspaceEvents() {
  const listEl = $("workspacesList");
  const archivedListEl = $("archivedWorkspacesList");
  const workspaceDragManager = initWorkspaceDragManager(listEl, () =>
    renderWorkspaceList(listEl),
  );
  registerDragCancel(workspaceDragManager.cancelActiveDrag);

  $("workspacesBackBtn").addEventListener("click", () => navigate(""));
  $("workspacesArchivedBtn").addEventListener("click", () =>
    navigate("#archived-workspaces"),
  );
  $("archivedWorkspacesBackBtn").addEventListener("click", () =>
    navigate("#workspaces"),
  );
  $("workspacesAddBtn").addEventListener("click", () =>
    openAddWorkspaceSheet(),
  );

  listEl.addEventListener("click", (e) => {
    const openBtn = e.target.closest(".workspace-card-open");
    const card = openBtn?.closest(".workspace-card");
    const workspaceId = card?.dataset.workspaceId;
    if (workspaceId) {
      navigate(`#ws=${encodeURIComponent(workspaceId)}`);
    }
  });

  archivedListEl?.addEventListener("click", async (e) => {
    const unarchiveBtn = e.target.closest("[data-workspace-unarchive]");
    if (unarchiveBtn) {
      const workspaceId = unarchiveBtn.dataset.workspaceUnarchive;
      const res = setWorkspaceArchived(workspaceId, false);
      if (!res.ok) {
        toast(res.error);
        return;
      }
      toast("Workspace unarchived");
      renderApp();
      return;
    }

    const deleteBtn = e.target.closest("[data-workspace-delete]");
    if (deleteBtn) {
      const workspaceId = deleteBtn.dataset.workspaceDelete;
      const workspace = getWorkspaceById(workspaceId);
      if (!workspace) {
        renderApp();
        return;
      }
      await withDeleteLock(
        `Delete workspace “${workspace.name}”?`,
        "Delete workspace",
        () => getActiveRoute().type === "archived-workspaces",
        () => {
          const res = deleteWorkspace(workspaceId);
          if (!res.ok) {
            toast(res.error);
            return;
          }
          toast("Workspace deleted");
          renderApp();
        },
      );
      return;
    }

    const openBtn = e.target.closest(".workspace-card-open");
    const card = openBtn?.closest(".workspace-card");
    const workspaceId = card?.dataset.workspaceId;
    if (workspaceId) {
      navigate(`#ws=${encodeURIComponent(workspaceId)}`);
    }
  });

  bindCardListKeyboardReorder(
    listEl,
    ".workspace-drag-handle",
    workspaceDragManager,
  );

  $("wsRenameBtn").addEventListener("click", () => {
    const route = getActiveRoute();
    if (route.type !== "ws" || !route.workspaceId) return;
    openRenameWorkspaceSheet(route.workspaceId);
  });

  $("wsArchiveBtn").addEventListener("click", async () => {
    const route = getActiveRoute();
    if (route.type !== "ws" || !route.workspaceId) return;
    const workspaceId = route.workspaceId;
    const workspace = getWorkspaceById(workspaceId);
    if (!workspace) {
      navigate("#workspaces");
      return;
    }

    if (workspace.archived) {
      const res = setWorkspaceArchived(workspaceId, false);
      if (!res.ok) {
        toast(res.error);
        return;
      }
      toast("Workspace unarchived");
      renderApp();
      return;
    }

    await withDeleteLock(
      `Archive workspace “${workspace.name}”?`,
      "Archive",
      () => {
        const cur = getActiveRoute();
        return cur.type === "ws" && cur.workspaceId === workspaceId;
      },
      () => {
        const res = setWorkspaceArchived(workspaceId, true);
        if (!res.ok) {
          toast(res.error);
          return;
        }
        toast("Workspace archived");
        navigate("#workspaces");
      },
      { variant: "primary" },
    );
  });

  $("wsDeleteBtn").addEventListener("click", async () => {
    const route = getActiveRoute();
    if (route.type !== "ws" || !route.workspaceId) return;
    const workspaceId = route.workspaceId;
    const workspace = getWorkspaceById(workspaceId);
    if (!workspace) {
      navigate("#workspaces");
      return;
    }
    const returnHash = workspace.archived
      ? "#archived-workspaces"
      : "#workspaces";

    await withDeleteLock(
      `Delete workspace “${workspace.name}”?`,
      "Delete workspace",
      () => {
        const cur = getActiveRoute();
        return cur.type === "ws" && cur.workspaceId === workspaceId;
      },
      () => {
        const res = deleteWorkspace(workspaceId);
        if (!res.ok) {
          toast(res.error);
          return;
        }
        toast("Workspace deleted");
        navigate(returnHash);
      },
    );
  });
}

/** Bind habit chains list navigation, add action, card reordering, and tracker actions. */
export function bindHabitEvents() {
  const listEl = $("habitsList");
  const habitDragManager = initHabitDragManager(listEl, () =>
    renderHabitList(listEl),
  );
  registerDragCancel(habitDragManager.cancelActiveDrag);

  $("habitsBackBtn").addEventListener("click", () => navigate(""));
  $("habitsHistoryBtn")?.addEventListener("click", () =>
    navigate("#habits-history"),
  );
  $("habitsHistoryBackBtn")?.addEventListener("click", () =>
    navigate("#habits"),
  );
  $("habitsAddBtn").addEventListener("click", () => openAddHabitSheet());

  listEl.addEventListener("click", (e) => {
    const openBtn = e.target.closest(".workspace-card-open");
    const card = openBtn?.closest(".habit-card");
    const habitId = card?.dataset.habitId;
    if (habitId) {
      navigate(`#habit=${encodeURIComponent(habitId)}`);
    }
  });

  bindCardListKeyboardReorder(listEl, ".habit-drag-handle", habitDragManager);

  $("habitDetailBackBtn").addEventListener("click", () => navigate("#habits"));

  bindMenuTrayButton("habitDetailMenuBtn", "habitDetailMenuSheet", {
    guard: () => {
      const route = getActiveRoute();
      return route.type === "habit" && Boolean(route.habitId);
    },
  });

  bindTrayClose("habitDetailMenuSheet", "closeHabitDetailMenuSheet");

  $("habitRenameBtn").addEventListener("click", () => {
    const route = getActiveRoute();
    if (route.type !== "habit" || !route.habitId) return;
    const habitId = route.habitId;
    closeTray("habitDetailMenuSheet");
    openRenameHabitSheet(habitId);
  });

  $("habitDeleteBtn").addEventListener("click", async () => {
    const route = getActiveRoute();
    if (route.type !== "habit" || !route.habitId) return;
    const habitId = route.habitId;
    const habit = getHabitById(habitId);
    closeTray("habitDetailMenuSheet");
    if (!habit) {
      navigate("#habits");
      return;
    }

    await withDeleteLock(
      `Delete habit chain “${habit.name}”?`,
      "Delete habit chain",
      () => {
        const cur = getActiveRoute();
        return cur.type === "habit" && cur.habitId === habitId;
      },
      () => {
        const res = deleteHabit(habitId);
        if (!res.ok) {
          toast(res.error);
          return;
        }
        toast("Habit chain deleted");
        navigate("#habits");
      },
    );
  });
}

/** Bind countdowns page navigation, card tap action sheet, and delete flow. */
export function bindCountdownEvents() {
  const listEl = $("countdownsList");
  const countdownDragManager = initCountdownDragManager(
    listEl,
    refreshCountdownsView,
  );
  registerDragCancel(countdownDragManager.cancelActiveDrag);

  $("countdownsBackBtn").addEventListener("click", () => navigate(""));
  bindTrayClose("countdownActionsSheet", "closeCountdownActionsSheet");
  $("countdownsAddBtn").addEventListener("click", () => openAddCountdownSheet());

  const openActionsForCard = (card, menuBtn) => {
    const countdownId = card?.dataset.countdownId;
    const countdown = countdownId ? getCountdownById(countdownId) : null;
    if (!countdown) return;
    setSelectedCountdownId(countdownId);
    const titleEl = $("countdownActionsTitle");
    if (titleEl) titleEl.textContent = countdown.title;
    menuBtn?.setAttribute("aria-expanded", "true");
    openTray("countdownActionsSheet", {
      returnFocusEl: menuBtn || null,
      onClose: () => {
        setSelectedCountdownId(null);
        menuBtn?.setAttribute("aria-expanded", "false");
      },
    });
  };

  listEl.addEventListener("click", (e) => {
    const menuBtn = e.target.closest(".countdown-card-menu-btn");
    if (!menuBtn) return;
    const card = menuBtn.closest(".countdown-card");
    if (card) openActionsForCard(card, menuBtn);
  });

  bindCardListKeyboardReorder(
    listEl,
    ".countdown-drag-handle",
    countdownDragManager,
  );

  $("countdownEditBtn").addEventListener("click", () => {
    const countdownId = getSelectedCountdownId();
    closeTray("countdownActionsSheet");
    if (countdownId) openEditCountdownSheet(countdownId);
  });

  $("countdownDeleteBtn").addEventListener("click", async () => {
    const countdownId = getSelectedCountdownId();
    if (!countdownId) return;
    const countdown = getCountdownById(countdownId);
    closeTray("countdownActionsSheet");
    if (!countdown) {
      renderApp();
      return;
    }

    await withDeleteLock(
      `Delete countdown “${countdown.title}”?`,
      "Delete countdown",
      () => getActiveRoute().type === "countdowns",
      () => {
        const res = deleteCountdown(countdownId);
        if (!res.ok) {
          toast(res.error);
          renderApp();
          return;
        }
        setSelectedCountdownId(null);
        toast("Countdown deleted");
        renderApp();
      },
    );
  });
}

/** Bind shared click, keyboard, collapse, and checkbox events on a task container. */
function bindTaskContainerEvents(
  containerEl,
  { onRender, dragManager = null, allowCheckWhenReorder = false },
) {
  if (!containerEl) return;

  containerEl.addEventListener("click", (e) => {
    const sectionToggle = e.target.closest(".section-toggle");
    if (sectionToggle) {
      const section = sectionToggle.closest(".section");
      const categoryRef =
        section?.dataset.categoryId || section?.dataset.category;
      if (categoryRef) {
        const res = toggleCategoryCollapsed(categoryRef);
        if (!res.ok) toast(res.error);
        onRender();
      }
      return;
    }

    const article = e.target.closest(".task");
    if (!article) return;
    const task = getTaskById(article.dataset.id);
    if (!task) return;

    if (e.target.closest(".check, .drag-handle")) return;

    if (e.target.closest(".add-sub")) {
      if (!isReorderMode()) {
        toast("Turn on reorder layout to add subtasks");
        return;
      }
      openAddSubtaskSheet(task.id);
      return;
    }

    const subContent = e.target.closest(".sub-content");
    if (subContent) {
      const subRow = subContent.closest(".subtask");
      if (subRow) {
        navigate(getSubDetailHash(task.id, subRow.dataset.sub));
      }
      return;
    }

    if (e.target.closest(".task-content")) {
      navigate(getTaskDetailHash(task.id));
    }
  });

  containerEl.addEventListener("keydown", (e) => {
    if (dragManager) {
      const dragHandle = e.target.closest(".drag-handle");
      if (dragHandle && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        dragManager.handleKeyboardReorder(
          dragHandle,
          e.key === "ArrowUp" ? -1 : 1,
        );
        return;
      }
    }

    if (e.key !== "Enter" && e.key !== " ") return;
    if (e.target.closest(".drag-handle, .section-toggle")) return;
    const target = e.target.closest(".task-content, .sub-content");
    if (!target) return;
    e.preventDefault();
    target.click();
  });

  containerEl.addEventListener("change", (e) => {
    if (!allowCheckWhenReorder && isReorderMode()) return;
    const article = e.target.closest(".task");
    if (!article) return;
    const taskId = article.dataset.id;

    if (e.target.classList.contains("task-check")) {
      const res = toggleTaskDone(taskId, e.target.checked);
      if (!res.ok) toast(res.error);
      onRender();
      return;
    }

    if (e.target.classList.contains("sub-check")) {
      const subRow = e.target.closest(".subtask");
      if (!subRow) return;
      const res = toggleSubtaskDone(
        taskId,
        subRow.dataset.sub,
        e.target.checked,
      );
      if (!res.ok) toast(res.error);
      onRender();
    }
  });
}

/** Bind delegated click, keyboard, collapse, and checkbox events on the task list. */
export function bindTaskListEvents() {
  const listEl = $("list");
  const dragManager = initDragManager(listEl, () => renderTaskList(listEl));
  registerDragCancel(dragManager.cancelActiveDrag);

  bindTaskContainerEvents(listEl, {
    onRender: () => renderTaskList(listEl),
    dragManager,
  });
}

/** Bind Archived Categories header, unarchive/delete controls, and interactive tasks. */
export function bindArchivedCategoryEvents() {
  const listEl = $("archivedCategoriesList");

  $("archivedCategoriesBackBtn")?.addEventListener("click", () =>
    navigate("#todo"),
  );

  $("archivedCategoriesManageBtn")?.addEventListener("click", () => {
    openCategoryManager({
      allowCreate: false,
      allowArchive: true,
      onChanged: () => renderApp(),
    });
  });

  listEl?.addEventListener("click", async (e) => {
    const unarchiveBtn = e.target.closest("[data-cat-unarchive]");
    if (unarchiveBtn) {
      const catId = unarchiveBtn.dataset.catUnarchive;
      const res = setCategoryArchived(catId, false);
      if (!res.ok) {
        toast(res.error);
        return;
      }
      toast("Category unarchived");
      renderApp();
      return;
    }

    const deleteBtn = e.target.closest("[data-cat-del]");
    if (deleteBtn) {
      const catId = deleteBtn.dataset.catDel;
      const cat = getCategoryById(catId);
      if (!cat) {
        renderApp();
        return;
      }
      const usedCount = getTasks().filter(
        (t) => (t.categoryId || t.category) === catId,
      ).length;
      const msg =
        usedCount > 0
          ? `Delete “${cat.name}”? ${usedCount} ${usedCount === 1 ? "task" : "tasks"} will move to “Uncategorized”.`
          : `Delete category “${cat.name}”?`;

      await withDeleteLock(
        msg,
        "Delete",
        () => getActiveRoute().type === "archived-categories",
        () => {
          const res = deleteCategory(catId);
          if (!res.ok) {
            toast(res.error);
            return;
          }
          toast("Category deleted");
          renderApp();
        },
      );
    }
  });

  bindTaskContainerEvents(listEl, {
    onRender: () => {
      renderArchivedCategoriesList(listEl);
      renderTaskList($("list"));
    },
    allowCheckWhenReorder: true,
  });
}
