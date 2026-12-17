/**
 * Main application coordinator: hash routing, list delegation,
 * dedicated detail-page header menu actions, and keyboard shortcuts.
 */

import { renderTaskList } from "./renderer.js";
import { initCategoryManager } from "./sheets/categorySheet.js";
import {
  askConfirm,
  initModalSheets,
  openDescSheet,
  toast,
} from "./sheets/modalSheets.js";
import { initDateTimePicker } from "./sheets/pickerSheet.js";
import {
  initTaskSheets,
  openAddSubtaskSheet,
  openAddTaskSheet,
  openEditSheet,
} from "./sheets/taskSheet.js";
import {
  closeAllTrays,
  closeTopTray,
  closeTray,
  initViewportKeyboardHandler,
  openTray,
} from "./sheets/trayManager.js";
import {
  deleteSubtask,
  deleteTask,
  getSubtaskById,
  getTaskById,
  loadState,
  toggleSubtaskDone,
  toggleTaskDone,
} from "./store.js";
import { $ } from "./utils.js";

/** Current active route descriptor (`list` | `task` | `sub`). */
let activeRoute = { type: "list", taskId: null, subId: null };
let deletingItem = false;

/** Render the main list view and validate the active detail route if open. */
function renderApp() {
  renderTaskList($("list"));

  // If the currently viewed task/subtask was deleted, return cleanly to list.
  if (activeRoute.type === "task" && !getTaskById(activeRoute.taskId)) {
    navigate("");
  } else if (activeRoute.type === "sub") {
    const { task, sub } = getSubtaskById(activeRoute.taskId, activeRoute.subId);
    if (!task || !sub) navigate("");
  }
}

/** Update the URL hash and synchronize views. */
function navigate(hash) {
  if (location.hash !== hash) {
    location.hash = hash;
  } else {
    syncRoute();
  }
}

/** Synchronize DOM views (`#listView` vs `#detailView`) with `location.hash`. */
function syncRoute() {
  closeAllTrays();
  $("menuBtn").setAttribute("aria-expanded", "false");
  $("detailMenuBtn").setAttribute("aria-expanded", "false");

  const hash = location.hash;

  if (hash.startsWith("#sub=")) {
    const parts = hash.slice(5).split("/");
    if (parts.length === 2) {
      const taskId = decodeURIComponent(parts[0]);
      const subId = decodeURIComponent(parts[1]);
      const { task, sub } = getSubtaskById(taskId, subId);
      if (task && sub) {
        activeRoute = { type: "sub", taskId, subId };
        $("listView").classList.add("hidden");
        $("detailView").classList.remove("hidden");
        $("detailEditBtn").textContent = "Edit subtask";
        $("detailDeleteBtn").textContent = "Delete subtask";
        window.scrollTo(0, 0);
        return;
      }
    }
  } else if (hash.startsWith("#task=")) {
    const taskId = decodeURIComponent(hash.slice(6));
    const task = getTaskById(taskId);
    if (task) {
      activeRoute = { type: "task", taskId, subId: null };
      $("listView").classList.add("hidden");
      $("detailView").classList.remove("hidden");
      $("detailEditBtn").textContent = "Edit task";
      $("detailDeleteBtn").textContent = "Delete task";
      window.scrollTo(0, 0);
      return;
    }
  }

  // Fallback for root hash or stale/missing task/subtask references.
  if (hash && hash !== "#") {
    history.replaceState(null, "", "#");
  }
  activeRoute = { type: "list", taskId: null, subId: null };
  $("detailView").classList.add("hidden");
  $("listView").classList.remove("hidden");
  renderTaskList($("list"));
}

/** Bind main-list ellipsis menu and inner-page header menu handlers. */
function bindMenus() {
  // Main list ellipsis menu (Add task only).
  $("menuBtn").addEventListener("click", () => {
    $("menuBtn").setAttribute("aria-expanded", "true");
    openTray("appMenuSheet", {
      onClose: () => $("menuBtn").setAttribute("aria-expanded", "false"),
    });
  });

  $("closeAppMenuSheet").addEventListener("click", () =>
    closeTray("appMenuSheet"),
  );
  $("appMenuSheet").addEventListener("click", (e) => {
    if (e.target === $("appMenuSheet")) closeTray("appMenuSheet");
  });

  $("menuAddBtn").addEventListener("click", () => {
    closeTray("appMenuSheet");
    openAddTaskSheet();
  });

  // Inner detail page Back button and ellipsis menu.
  $("backBtn").addEventListener("click", () => navigate(""));

  $("detailMenuBtn").addEventListener("click", () => {
    if (activeRoute.type === "list") return;
    $("detailMenuBtn").setAttribute("aria-expanded", "true");
    openTray("detailMenuSheet", {
      onClose: () => $("detailMenuBtn").setAttribute("aria-expanded", "false"),
    });
  });

  $("closeDetailMenuSheet").addEventListener("click", () =>
    closeTray("detailMenuSheet"),
  );
  $("detailMenuSheet").addEventListener("click", (e) => {
    if (e.target === $("detailMenuSheet")) closeTray("detailMenuSheet");
  });

  // Detail menu: plain-text Edit action.
  $("detailEditBtn").addEventListener("click", () => {
    const targetRoute = { ...activeRoute };
    closeTray("detailMenuSheet");

    if (targetRoute.type === "sub") {
      openEditSheet({
        kind: "sub",
        taskId: targetRoute.taskId,
        subId: targetRoute.subId,
      });
    } else if (targetRoute.type === "task") {
      openEditSheet({
        kind: "task",
        taskId: targetRoute.taskId,
      });
    }
  });

  // Detail menu: plain-text Delete action with confirmation + double-tap guard.
  $("detailDeleteBtn").addEventListener("click", async () => {
    if (deletingItem) return;
    const targetRoute = { ...activeRoute };
    closeTray("detailMenuSheet");

    if (targetRoute.type === "sub") {
      const { task, sub } = getSubtaskById(
        targetRoute.taskId,
        targetRoute.subId,
      );
      if (!task || !sub) {
        navigate("");
        return;
      }

      deletingItem = true;
      const confirmed = await askConfirm(
        `Delete “${sub.title}”?`,
        "Delete subtask",
      );
      deletingItem = false;
      if (!confirmed) return;

      const res = deleteSubtask(targetRoute.taskId, targetRoute.subId);
      if (!res.ok) {
        toast(res.error);
        return;
      }
      toast("Subtask deleted");
      navigate("");
      return;
    }

    if (targetRoute.type === "task") {
      const task = getTaskById(targetRoute.taskId);
      if (!task) {
        navigate("");
        return;
      }

      deletingItem = true;
      const confirmed = await askConfirm(
        `Delete “${task.title}” and its subtasks?`,
        "Delete task",
      );
      deletingItem = false;
      if (!confirmed) return;

      const res = deleteTask(targetRoute.taskId);
      if (!res.ok) {
        toast(res.error);
        return;
      }
      toast("Task deleted");
      navigate("");
    }
  });
}

/** Bind delegated click, keyboard, and checkbox events on the task list. */
function bindTaskListEvents() {
  const listEl = $("list");

  listEl.addEventListener("click", (e) => {
    const article = e.target.closest(".task");
    if (!article) return;
    const task = getTaskById(article.dataset.id);
    if (!task) return;

    // Ignore clicks on checkboxes (handled by change listener).
    if (e.target.closest(".check")) return;

    // Description icon opens read-only description viewer tray.
    const descBtn = e.target.closest(".desc-tip-btn");
    if (descBtn) {
      if (descBtn.dataset.descSub) {
        const { sub } = getSubtaskById(task.id, descBtn.dataset.descSub);
        if (sub) openDescSheet(sub.title, sub.description);
      } else {
        openDescSheet(task.title, task.description);
      }
      return;
    }

    // "+ Add subtask" button opens the Add Subtask tray.
    if (e.target.closest(".add-sub")) {
      openAddSubtaskSheet(task.id);
      return;
    }

    // Tapping a subtask row navigates to its dedicated inner page.
    const subContent = e.target.closest(".sub-content");
    if (subContent) {
      const subRow = subContent.closest(".subtask");
      if (subRow) {
        navigate(
          `#sub=${encodeURIComponent(task.id)}/${encodeURIComponent(subRow.dataset.sub)}`,
        );
      }
      return;
    }

    // Tapping a task row navigates to its dedicated inner page.
    if (e.target.closest(".task-content")) {
      navigate(`#task=${encodeURIComponent(task.id)}`);
    }
  });

  // Keyboard activation (Enter / Space) for task and subtask rows.
  listEl.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    if (e.target.closest(".desc-tip-btn")) return;
    const target = e.target.closest(".task-content, .sub-content");
    if (!target) return;
    e.preventDefault();
    target.click();
  });

  // Checkbox toggle strikes through tasks & subtasks in place.
  listEl.addEventListener("change", (e) => {
    const article = e.target.closest(".task");
    if (!article) return;
    const taskId = article.dataset.id;

    if (e.target.classList.contains("task-check")) {
      const res = toggleTaskDone(taskId, e.target.checked);
      if (!res.ok) toast(res.error);
      renderTaskList(listEl);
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
      renderTaskList(listEl);
    }
  });
}

/** Bootstrap the application once the DOM is ready. */
export function startApp() {
  loadState();
  initViewportKeyboardHandler();
  initModalSheets();
  initDateTimePicker();
  initCategoryManager();
  initTaskSheets(renderApp);
  bindMenus();
  bindTaskListEvents();

  // Escape key closes only the topmost active tray.
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeTopTray();
  });

  window.addEventListener("hashchange", syncRoute);
  syncRoute();
}
