/**
 * Shared coordinator state, route predicates, tray menu bindings, delete guard,
 * Home tile order sync, storage meter UI, and JSON backup download helper.
 */

import { getSelectedGeminiModel, hasGeminiApiKey } from "../ai.js";
import {
  AI_API_KEYS_STORAGE_KEY,
  AI_API_KEY_STORAGE_KEY,
  AI_MODEL_STORAGE_KEY,
  AI_QUERY_STORAGE_KEY,
  AI_RPD_LIMIT_STORAGE_KEY,
  AI_SUGGESTIONS_STORAGE_KEY,
  AI_USAGE_STORAGE_KEY,
  ARCHIVE_ICON,
  HOME_WIDGET_SLIDES_STORAGE_KEY,
  STORAGE_KEYS,
  UNARCHIVE_ICON,
} from "../constants.js";
import { restoreHomeWidgetScrollPositions } from "../homeWidgets.js";
import { askConfirm } from "../sheets/modalSheets.js";
import { openTray } from "../sheets/trayManager.js";
import {
  exportState,
  getCategoryById,
  getMenuOrder,
  getStorageUsageBytes,
  getSubtaskById,
  getTaskById,
  getWorkspaceById,
  isReorderMode,
} from "../store.js";
import { $ } from "../utils.js";

/** Storage keys observed across tabs for cross-window state synchronization. */
export const SYNC_STORAGE_KEYS = new Set([
  ...STORAGE_KEYS,
  AI_API_KEY_STORAGE_KEY,
  AI_API_KEYS_STORAGE_KEY,
  AI_MODEL_STORAGE_KEY,
  AI_RPD_LIMIT_STORAGE_KEY,
  AI_USAGE_STORAGE_KEY,
  AI_SUGGESTIONS_STORAGE_KEY,
  AI_QUERY_STORAGE_KEY,
  HOME_WIDGET_SLIDES_STORAGE_KEY,
]);

const MENU_TRIGGER_IDS = [
  "detailMenuBtn",
  "habitDetailMenuBtn",
  "mementoMenuBtn",
  "routineMenuBtn",
];

/** Safely decode a URL hash segment, returning null on malformed percent-encoding. */
export function safeDecodeURIComponent(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** Build a normalized route descriptor with all fields present. */
export function makeRoute({
  type = "list",
  taskId = null,
  subId = null,
  workspaceId = null,
  habitId = null,
  routineId = null,
} = {}) {
  return { type, taskId, subId, workspaceId, habitId, routineId };
}

let activeRoute = makeRoute({ type: "home" });
let selectedCountdownId = null;
let deletingItem = false;
let homeReorderMode = false;
const dragCancels = new Set();

export function getActiveRoute() {
  return activeRoute;
}

export function setActiveRoute(nextRoute) {
  activeRoute = nextRoute;
}

export function getSelectedCountdownId() {
  return selectedCountdownId;
}

export function setSelectedCountdownId(id) {
  selectedCountdownId = id;
}

export function isHomeReorderMode() {
  return homeReorderMode;
}

export function setHomeReorderMode(enabled) {
  homeReorderMode = Boolean(enabled);
}

/** Register a drag controller cancel callback for route transitions and Esc. */
export function registerDragCancel(fn) {
  if (typeof fn === "function") dragCancels.add(fn);
}

/** Cancel any active pointer drag across every view manager. */
export function cancelActiveDrag() {
  for (const fn of dragCancels) fn();
}

/** Return true when a confirmation delete/archive flow is currently open. */
export function isDeleteLocked() {
  return deletingItem;
}

/** Guard confirmation flows against concurrent triggers and stale route transitions. */
export async function withDeleteLock(
  confirmMessage,
  okLabel,
  isStillValid,
  onConfirm,
  confirmOptions = undefined,
) {
  if (deletingItem) return;
  let confirmed = false;
  deletingItem = true;
  try {
    confirmed = await askConfirm(confirmMessage, okLabel, confirmOptions);
  } finally {
    deletingItem = false;
  }
  if (!confirmed || !isStillValid()) return;
  onConfirm();
}

/** Collapse `aria-expanded` across every header/menu dialog trigger. */
export function resetMenuExpanded() {
  for (const id of MENU_TRIGGER_IDS) {
    $(id)?.setAttribute("aria-expanded", "false");
  }
}

/** Bind a menu trigger button to open a tray while keeping `aria-expanded` synced. */
export function bindMenuTrayButton(
  btnId,
  trayId,
  { guard = null, beforeOpen = null, afterClose = null, returnFocusEl = null } = {},
) {
  const btn = $(btnId);
  if (!btn) return;
  btn.addEventListener("click", () => {
    if (guard && !guard()) return;
    beforeOpen?.();
    btn.setAttribute("aria-expanded", "true");
    openTray(trayId, {
      ...(returnFocusEl ? { returnFocusEl } : {}),
      onClose: () => {
        btn.setAttribute("aria-expanded", "false");
        afterClose?.();
      },
    });
  });
}

/* ── Active Route Predicates & Hash Builders ─────────────────────────────── */

/** Return true when viewing a task or subtask detail route (main or workspace). */
export function isTaskDetailRoute() {
  return (
    activeRoute.type === "task" ||
    activeRoute.type === "sub" ||
    activeRoute.type === "ws-task" ||
    activeRoute.type === "ws-sub"
  );
}

/** Return true when viewing a subtask detail route (main or workspace). */
export function isSubDetailRoute() {
  return activeRoute.type === "sub" || activeRoute.type === "ws-sub";
}

/** Return the list-view hash matching the active scope (`#todo`, `#archived-categories`, or `#ws=...`). */
export function getListRouteHash() {
  if (activeRoute.workspaceId) {
    return `#ws=${encodeURIComponent(activeRoute.workspaceId)}`;
  }
  if (isTaskDetailRoute() && activeRoute.taskId) {
    const task = getTaskById(activeRoute.taskId);
    const cat = task ? getCategoryById(task.categoryId) : null;
    if (cat?.archived) return "#archived-categories";
  }
  return "#todo";
}

/** Build the detail-view hash for a task in the active scope. */
export function getTaskDetailHash(taskId) {
  return activeRoute.workspaceId
    ? `#ws-task=${encodeURIComponent(activeRoute.workspaceId)}/${encodeURIComponent(taskId)}`
    : `#task=${encodeURIComponent(taskId)}`;
}

/** Build the detail-view hash for a subtask in the active scope. */
export function getSubDetailHash(taskId, subId) {
  return activeRoute.workspaceId
    ? `#ws-sub=${encodeURIComponent(activeRoute.workspaceId)}/${encodeURIComponent(taskId)}/${encodeURIComponent(subId)}`
    : `#sub=${encodeURIComponent(taskId)}/${encodeURIComponent(subId)}`;
}

/** Resolve active task/subtask coordinates for detail-page mutations. */
export function getActiveDetailTarget() {
  if (!isTaskDetailRoute() || !activeRoute.taskId) return null;
  return {
    taskId: activeRoute.taskId,
    subId: isSubDetailRoute() ? activeRoute.subId : null,
  };
}

/** Resolve the currently viewed task or subtask object from the store. */
export function getActiveDetailItem() {
  if (!isTaskDetailRoute()) return null;
  if (isSubDetailRoute()) {
    return getSubtaskById(activeRoute.taskId, activeRoute.subId).sub;
  }
  return getTaskById(activeRoute.taskId);
}

/* ── Global UI Sync & Backup ─────────────────────────────────────────────── */

/** Sync the header "Reorder layout" icon toggle state with the store. */
export function syncReorderUI() {
  const btn = $("listReorderBtn");
  if (!btn) return;
  const active = isReorderMode();
  btn.classList.toggle("is-active", active);
  btn.setAttribute("aria-pressed", String(active));
}

/** Sync `#homeReorderBtn` toggle and `.tile-drag-handle` visibility on `#homeView`. */
export function syncHomeReorderUI() {
  const btn = $("homeReorderBtn");
  if (btn) {
    btn.classList.toggle("is-active", homeReorderMode);
    btn.setAttribute("aria-pressed", String(homeReorderMode));
  }
  const gridEl = $("homeTilesGrid");
  if (!gridEl) return;
  gridEl.classList.toggle("is-reordering", homeReorderMode);
  for (const handle of gridEl.querySelectorAll(".tile-drag-handle")) {
    handle.classList.toggle("hidden", !homeReorderMode);
  }
}

/** Apply the persisted tile order to `#homeTilesGrid`, enforce row alignment for 3-column utility strips, and sync drag handles. */
export function renderHomeTileOrder() {
  const gridEl = $("homeTilesGrid");
  if (!gridEl) return;
  const tiles = [
    ...gridEl.querySelectorAll(":scope > .home-tile[data-menu-id]"),
  ];
  const byId = new Map(tiles.map((tile) => [tile.dataset.menuId, tile]));
  const ordered = [];
  for (const id of getMenuOrder()) {
    const tile = byId.get(id);
    if (tile) {
      ordered.push(tile);
      byId.delete(id);
    }
  }
  for (const tile of byId.values()) {
    ordered.push(tile);
  }

  let col = 0;
  for (let i = 0; i < ordered.length; i++) {
    const tile = ordered[i];
    tile.classList.remove("home-tile-row-start");
    if (tile.classList.contains("home-tile-wide")) {
      col = 0;
      continue;
    }
    if (tile.classList.contains("home-tile-third")) {
      let runLen = 1;
      while (
        i + runLen < ordered.length &&
        ordered[i + runLen].classList.contains("home-tile-third")
      ) {
        runLen += 1;
      }
      if (col > 0 && col + runLen > 3) {
        tile.classList.add("home-tile-row-start");
        col = 1;
        continue;
      }
      col = (col + 1) % 3;
      continue;
    }
    col = 0;
  }

  const orderChanged =
    ordered.length !== tiles.length ||
    ordered.some((tile, idx) => tile !== tiles[idx]);
  if (orderChanged) {
    gridEl.append(...ordered);
  }
  syncHomeReorderUI();
  if (orderChanged) {
    restoreHomeWidgetScrollPositions();
  }
}

/** Update AI key status indicators in headers (`#reviewAiKeyBtn` / `#homeAiBtn`). */
export function syncAiKeyMenuBadge() {
  const configured = hasGeminiApiKey();
  const model = getSelectedGeminiModel();
  const keyBtn = $("reviewAiKeyBtn");
  if (keyBtn) {
    keyBtn.classList.toggle("has-key", configured);
    keyBtn.setAttribute(
      "title",
      configured ? `Gemini API key (${model})` : "Set Gemini API key",
    );
  }
  const homeAiBtn = $("homeAiBtn");
  if (homeAiBtn) {
    homeAiBtn.setAttribute(
      "title",
      configured ? `Ask AI (${model})` : "Ask AI",
    );
  }
}

/** Show the approximate UTF-16 storage footprint of the app's localStorage data. */
export function syncDataUsageUI() {
  const valueEl = $("dataUsageValue");
  const fillEl = $("dataUsageFill");
  if (!valueEl || !fillEl) return;

  const usage = getStorageUsageBytes();
  if (!usage.ok) {
    valueEl.textContent = "Unavailable";
    fillEl.style.width = "0%";
    return;
  }

  const { bytes } = usage;
  const used =
    bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  valueEl.textContent = `${used} / ~5 MB`;
  fillEl.style.width = `${Math.min(100, (bytes / (5 * 1024 * 1024)) * 100)}%`;
}

/** Sync workspace header action buttons (`#todo` vs open workspace `#ws=...`). */
export function syncListScopeUI() {
  const inWorkspace = activeRoute.type === "ws";
  const ws =
    inWorkspace && activeRoute.workspaceId
      ? getWorkspaceById(activeRoute.workspaceId)
      : null;
  const isArchivedWs = Boolean(ws?.archived);

  $("listArchivedBtn")?.classList.toggle("hidden", inWorkspace);
  $("wsRenameBtn")?.classList.toggle("hidden", !inWorkspace);
  $("wsArchiveBtn")?.classList.toggle("hidden", !inWorkspace);
  $("wsDeleteBtn")?.classList.toggle("hidden", !inWorkspace);

  const archiveBtn = $("wsArchiveBtn");
  if (archiveBtn && inWorkspace) {
    archiveBtn.innerHTML = isArchivedWs ? UNARCHIVE_ICON : ARCHIVE_ICON;
    archiveBtn.classList.toggle("is-active", isArchivedWs);
    archiveBtn.setAttribute(
      "aria-label",
      isArchivedWs ? "Unarchive workspace" : "Archive workspace",
    );
    archiveBtn.setAttribute(
      "title",
      isArchivedWs ? "Unarchive workspace" : "Archive workspace",
    );
  }
}

/** Trigger a browser download containing a JSON backup of all app data. */
export function downloadBackup() {
  const blob = new Blob([JSON.stringify(exportState(), null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `delta-v-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
