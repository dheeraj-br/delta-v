/**
 * Application-wide constants, storage keys, character limits, and palette tokens.
 */

export const TASKS_STORAGE_KEY = "delta-v-tasks";
export const CATEGORIES_STORAGE_KEY = "delta-v-categories";
export const REORDER_LAYOUT_STORAGE_KEY = "delta-v-reorder-layout";
export const COLLAPSED_CATS_STORAGE_KEY = "delta-v-collapsed-cats";
export const WORKSPACES_STORAGE_KEY = "delta-v-workspaces";

/** Keys included in storage usage, cross-tab updates, and import rollback. */
export const APP_STORAGE_KEYS = [
  TASKS_STORAGE_KEY,
  CATEGORIES_STORAGE_KEY,
  REORDER_LAYOUT_STORAGE_KEY,
  COLLAPSED_CATS_STORAGE_KEY,
  WORKSPACES_STORAGE_KEY,
];

/** Maximum character lengths enforced across inputs and popout editors. */
export const NAME_MAX = 150;
export const DESC_MAX = 1000;
export const COMMENT_MAX = 1000;
export const CAT_MAX = 40;

/** Reserved fallback category used when custom categories are deleted or missing. */
export const UNCATEGORIZED_NAME = "Uncategorized";
export const UNCATEGORIZED_COLOR = "#9b9eaa";

/** Default display author for locally created comments and replies. */
export const DEFAULT_AUTHOR = "You";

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
