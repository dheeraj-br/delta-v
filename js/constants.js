/**
 * Application-wide constants, storage keys, character limits, Gemini model
 * definitions, and SVG icon / palette tokens.
 */

export const TASKS_STORAGE_KEY = "delta-v-tasks";
export const CATEGORIES_STORAGE_KEY = "delta-v-categories";
export const REORDER_LAYOUT_STORAGE_KEY = "delta-v-reorder-layout";
export const COLLAPSED_CATS_STORAGE_KEY = "delta-v-collapsed-cats";
export const WORKSPACES_STORAGE_KEY = "delta-v-workspaces";
export const MEMENTO_CONFIG_STORAGE_KEY = "delta-v-memento-config";
export const HABITS_STORAGE_KEY = "delta-v-habits";
export const COUNTDOWNS_STORAGE_KEY = "delta-v-countdowns";
export const CARDS_STORAGE_KEY = "delta-v-cards";
export const MENU_ORDER_STORAGE_KEY = "delta-v-menu-order";

/** Default order of tiles on `#homeView` (persisted via `MENU_ORDER_STORAGE_KEY`). */
export const DEFAULT_MENU_ITEM_ORDER = Object.freeze([
  "todo",
  "workspaces",
  "cards",
  "habits",
  "review",
  "countdowns",
  "stats",
  "memento",
  "ai-key",
  "import",
  "export",
  "storage",
]);

/** Local-only AI settings, usage, and cache keys (intentionally excluded from backups). */
export const AI_API_KEY_STORAGE_KEY = "delta-v-gemini-api-key";
export const AI_MODEL_STORAGE_KEY = "delta-v-gemini-model";
export const AI_RPD_LIMIT_STORAGE_KEY = "delta-v-gemini-rpd-limit";
export const AI_USAGE_STORAGE_KEY = "delta-v-ai-usage";
export const AI_REVIEW_STORAGE_KEY = "delta-v-ai-review";
export const AI_QUERY_STORAGE_KEY = "delta-v-ai-query";

/** Default and curated selectable Gemini text models (Free tier listed first; Paid tier marked). */
export const DEFAULT_GEMINI_MODEL = "gemini-helium";
export const GEMINI_MODEL_OPTIONS = Object.freeze([
  Object.freeze({
    id: "gemini-helium",
    label: "Gemini Helium (Free · Recommended)",
    tier: "free",
  }),
  Object.freeze({
    id: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen (Free)",
    tier: "free",
  }),
  Object.freeze({
    id: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash (Free)",
    tier: "free",
  }),
  Object.freeze({
    id: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash-Lite (Free)",
    tier: "free",
  }),
  Object.freeze({
    id: "gemini-3.1-flash-lite",
    label: "Gemini 3.1 Flash-Lite (Free)",
    tier: "free",
  }),
  Object.freeze({
    id: "gemma-4-31b-it",
    label: "Gemma 4 31B (Free)",
    tier: "free",
  }),
  Object.freeze({
    id: "gemma-4-26b-a4b-it",
    label: "Gemma 4 26B A4B (Free)",
    tier: "free",
  }),
  Object.freeze({
    id: "gemini-4-neon",
    label: "Gemini 4 Neon [Paid tier]",
    tier: "paid",
  }),
  Object.freeze({
    id: "gemini-4-carbon",
    label: "Gemini 4 Carbon [Paid tier]",
    tier: "paid",
  }),
  Object.freeze({
    id: "gemini-3.1-pro-preview",
    label: "Gemini 3.1 Pro Preview [Paid tier]",
    tier: "paid",
  }),
]);

/** Rolling day window used by the Weekly AI Review. */
export const REVIEW_WINDOW_DAYS = 7;

/** All localStorage keys owned by delta-v and included in backups. */
export const STORAGE_KEYS = [
  TASKS_STORAGE_KEY,
  CATEGORIES_STORAGE_KEY,
  REORDER_LAYOUT_STORAGE_KEY,
  COLLAPSED_CATS_STORAGE_KEY,
  WORKSPACES_STORAGE_KEY,
  MEMENTO_CONFIG_STORAGE_KEY,
  HABITS_STORAGE_KEY,
  COUNTDOWNS_STORAGE_KEY,
  CARDS_STORAGE_KEY,
  MENU_ORDER_STORAGE_KEY,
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

/** Task & subtask priority keys and display metadata. */
export const TASK_PRIORITY_CYCLE = Object.freeze(["high", "medium", "none"]);

export const TASK_PRIORITY_META = Object.freeze({
  high: Object.freeze({
    key: "high",
    label: "High priority",
  }),
  medium: Object.freeze({
    key: "medium",
    label: "Medium priority",
  }),
  none: Object.freeze({
    key: "none",
    label: "None",
  }),
});

/** Shared flag icon SVG for priority selector options. */
export const FLAG_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>';

/** Default Memento mori life parameters and accepted bounds. */
export const MEMENTO_DEFAULTS = Object.freeze({
  birthDate: "1996-01-01",
  birthYear: 1996,
  lifeExpectancy: 80,
});
export const MEMENTO_BOUNDS = Object.freeze({
  birthDate: Object.freeze({ min: "1900-01-01", max: "2100-12-31" }),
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

/** Shared inline SVG icons for edit, delete, archive, and unarchive controls. */
export const EDIT_ICON =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>';

export const DELETE_ICON =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>';

export const ARCHIVE_ICON =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>';

export const UNARCHIVE_ICON =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h2"/><path d="M20 8v11a2 2 0 0 1-2 2h-2"/><path d="m9 15 3-3 3 3"/><path d="M12 12v9"/></svg>';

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
