/**
 * Application-wide constants, storage keys, character limits, and palette tokens.
 */

export const TASKS_STORAGE_KEY = "delta-v-tasks";
export const CATEGORIES_STORAGE_KEY = "delta-v-categories";
export const REORDER_LAYOUT_STORAGE_KEY = "delta-v-reorder-layout";
export const COLLAPSED_CATS_STORAGE_KEY = "delta-v-collapsed-cats";
export const WORKSPACES_STORAGE_KEY = "delta-v-workspaces";
export const MEMENTO_CONFIG_STORAGE_KEY = "delta-v-memento-config";
export const HABITS_STORAGE_KEY = "delta-v-habits";
export const COUNTDOWNS_STORAGE_KEY = "delta-v-countdowns";

/** All localStorage keys owned by delta-v. */
export const STORAGE_KEYS = [
  TASKS_STORAGE_KEY,
  CATEGORIES_STORAGE_KEY,
  REORDER_LAYOUT_STORAGE_KEY,
  COLLAPSED_CATS_STORAGE_KEY,
  WORKSPACES_STORAGE_KEY,
  MEMENTO_CONFIG_STORAGE_KEY,
  HABITS_STORAGE_KEY,
  COUNTDOWNS_STORAGE_KEY,
];

/** Window around target timestamp where a countdown displays "Happening Now". */
export const COUNTDOWN_HAPPENING_WINDOW_MS = 5000;

/** Habit chain status progression and default completed accent color. */
export const HABIT_DEFAULT_COLOR = "#10b981";
export const HABIT_STATUS_CYCLE = Object.freeze([
  null,
  "done",
  "skipped",
  "wont",
]);

/** Task & subtask status progression, display labels, and badge/pill dot colors. */
export const TASK_STATUS_CYCLE = Object.freeze([
  "todo",
  "doing",
  "done",
  "wont-do",
]);

export const TASK_STATUS_META = Object.freeze({
  todo: Object.freeze({
    key: "todo",
    label: "to-do",
    color: "#2563EB",
  }),
  doing: Object.freeze({
    key: "doing",
    label: "doing",
    color: "#FACC15",
  }),
  done: Object.freeze({
    key: "done",
    label: "done",
    color: "#16A34A",
  }),
  "wont-do": Object.freeze({
    key: "wont-do",
    label: "wont do",
    color: "#9CA3AF",
  }),
});

/** Default Memento mori life parameters and accepted integer bounds. */
export const MEMENTO_DEFAULTS = Object.freeze({
  birthYear: 1996,
  lifeExpectancy: 80,
});
export const MEMENTO_BOUNDS = Object.freeze({
  birthYear: Object.freeze({ min: 1900, max: 2100 }),
  lifeExpectancy: Object.freeze({ min: 10, max: 120 }),
});

/** Maximum character lengths enforced across inputs and popout editors. */
export const NAME_MAX = 150;
export const DESC_MAX = 1000;
export const COMMENT_MAX = 1000;
export const CAT_MAX = 40;

/** Reserved fallback category used when custom categories are deleted or missing. */
export const UNCATEGORIZED_ID = "uncategorized";
export const UNCATEGORIZED_NAME = "Uncategorized";
export const UNCATEGORIZED_COLOR = "#9b9eaa";

/** Default display author for locally created comments and replies. */
export const DEFAULT_AUTHOR = "You";

/** Shared 6-dot grip icon markup for reorder drag handles. */
export const DRAG_HANDLE_ICON =
  '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="3" r="1.45"/><circle cx="10.5" cy="3" r="1.45"/><circle cx="5.5" cy="8" r="1.45"/><circle cx="10.5" cy="8" r="1.45"/><circle cx="5.5" cy="13" r="1.45"/><circle cx="10.5" cy="13" r="1.45"/></svg>';

/** Preset neon/dark-theme accent colors matching the delta-v visual identity. */
export const COLOR_PALETTE = [
  "#e7ee4a",
  "#7765ff",
  "#58b9dc",
  "#e6a45b",
  "#5ed394",
  "#ff6b78",
  "#6b8cff",
  "#f472b6",
  "#2dd4bf",
  "#9b9eaa",
];
