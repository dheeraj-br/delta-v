# Developer Documentation — delta-v

## Architecture Overview

`delta-v` is a build-free, zero-dependency HTML5 / CSS3 / ES-module Progressive Web App built around a strict single-column mobile shell (`max-width: 430px` on viewports `>= 520px`, OLED `#000000` background, self-hosted `Inter` variable font).

### Design Invariants

- **Strict Layer Separation**: Pure domain state, atomic `localStorage` commits, and validation live inside `js/store/*`; HTML template generation lives in `js/renderer.js`, `js/habits.js`, `js/cards.js`, `js/stats.js`, `js/review.js`, and `js/app/detailView.js`; slide-down tray UIs live in `js/sheets/*`; route coordination and event delegation live in `js/app/*`.
- **XSS Safety**: Untrusted strings pass through `esc()` (`js/utils.js`) before HTML string interpolation, or use `textContent` when mutating existing DOM nodes.
- **Atomic Persistence with Rollback**: Store mutations snapshot the affected `localStorage` slice beforehand and restore both memory and `localStorage` on quota/security errors.
- **Offline Typography & Assets**: Fonts are self-hosted in `fonts/` (`@font-face` in `css/tokens.css`, preloaded in `index.html`, precached in `sw.js`).
- **Narrow Viewport Frame**: Tablet and desktop viewports keep the centered `430px` phone frame on both `.app` (`css/shell.css`) and slide-down `.sheet` overlays (`css/sheets.css`).

---

## Module Breakdown

### Styles (`css/`)

1. `css/tokens.css`: `@font-face` rules for `Inter`, `rem` typography scale (`--text-2xs` at `11px` floor through `--text-display`), AA-compliant neutral/accent colors, status/habit/countdown tokens, shadow tokens, and `z-index` tokens.
2. `css/base.css`: Reset, selection styling, scrollbars, `.sr-only`, `.hidden`, and unified `:focus-visible` rings across interactive controls.
3. `css/shell.css`: App shell (`430px` desktop frame), sticky top bar, buttons, form controls, category chips, and storage usage progress track.
4. `css/home.css`: `#homeTilesGrid` (`grid-auto-flow: dense`), CSS-only `[data-menu-id]` `--tile-accent` rules, tile badges, and rearrange mode handles.
5. `css/lists.css`: Task timeline, checkbox touch targets (`::before`), dragged card z-index (`--z-drag`), status dots, detail page view, comments/replies, and workspace cards.
6. `css/views.css`: Habit Chains (`.habit-chain-node.is-done/.is-skipped/.is-wont`, `--habit-accent`), Countdowns, Memento Mori, Statistics, Routine Cards, and Weekly AI Review.
7. `css/sheets.css`: Slide-down tray overlay, wheel date/time picker, AI Key sheet, Category manager chips, Toast notifications, and a consolidated `@media (prefers-reduced-motion: reduce)` rule block.

### Store (`js/store/*` + `js/store.js` barrel)

- `js/store/state.js`: Active workspace scoping (`mainScope` vs `workspaces`), entity normalizers, serializers, `localStorage` read/write wrappers, `commit*Mutation` atomic rollback helpers, `loadState()`, `isReorderMode()`, and `setReorderMode()`.
- `js/store/categories.js`: Active/archived category queries, `canAddToCategory()`, category capacity checks (counting active/archived tasks + subtasks), CRUD, collapse toggle, and archiving (`uncategorized` protected via `isReservedCategory()`).
- `js/store/tasks.js`: Task & subtask CRUD, status cycling (`to-do` → `doing` → `done` → `wont-do`) tracking `createdAt` / `doingAt` / `completedAt`, within-category reordering, cross-category task moves, subtask promotion/demotion, and nested comments/replies.
- `js/store/workspaces.js`: Segregated workspace CRUD, archiving, and partition-preserving reordering.
- `js/store/trackers.js`: Memento mori config (`updateMementoConfig()`), Habit Chains (`cycleHabitDayStatus()`), Countdowns CRUD/reorder, Routine Cards (`toggleCardDone()`), and Home launcher tile ordering (`reorderMenuItems()`).
- `js/store/backup.js`: `getStorageUsageBytes()`, `exportState()` (format v1 JSON), and atomic `importState(raw)`.
- `js/store/reviewSnapshot.js`: `getWeeklyReviewSnapshot(nowMs)` assembling a rolling 7-day view across main + workspaces (including archived scopes, all `doing` items, created/completed items, scheduled/multi-week items overlapping the window, and full parent/subtask/comment context with `YYYY-MM-DDTHH:mm` timestamps), routine cards, and habit chains.

### App Coordinator (`js/app/*` + `js/app.js`)

- `js/app/helpers.js`: Route object state (`makeRoute`, `getActiveRoute`, `setActiveRoute`), detail target helpers, Home tile order/AI badge/storage UI updaters, `withDeleteLock()`, drag cancel registry, and `downloadBackup()`.
- `js/app/detailView.js`: Inner task/subtask detail rendering (`renderDetailContent`, `renderDetailTime`, `renderDetailStatus`, `renderDetailNavButtons`), 4-line collapsible description toggle, and comment/reply composer (`buildDetailCommentsHTML`).
- `js/app/router.js`: `syncRoute()`, `navigate()`, `showView()`, `renderApp()`, shared list scope activation, and minute-aligned countdown refresh for visible task lists.
- `js/app/bindings.js`: Event delegation for Home tiles (including 2D grid arrow reordering), task lists, archived categories, workspaces, habits, countdowns, and JSON backup import/export.
- `js/app.js`: Bootstraps all controllers via `startApp()`, binds global `resize`, `Escape`, `storage`, `hashchange`, `visibilitychange`, `focus`, and `pageshow` listeners, and re-exports tested detail helpers.

### Drag & Drop (`js/dragManager.js`)

- Single lazily shared `<div class="drop-indicator">` positioned with viewport coordinates.
- Supports vertical reordering (`categories`, `tasks`, `subtasks`, `workspaces`, `habits`, `countdowns`), cross-category task drops, task-to-subtask demotion, subtask-to-task promotion, and 2D pointer/keyboard reordering (`ArrowUp` / `ArrowDown` across grid rows; `ArrowLeft` / `ArrowRight` linearly) on `#homeTilesGrid`.

### Gemini AI Integration (`js/ai.js`, `js/aiSettings.js`, `js/review.js`)

- **Endpoints**: `POST https://generativelanguage.googleapis.com/v1/interactions` (`store: false`, JSON schema structured outputs) for `Describe`, `Review`, and `Ask`; `GET https://generativelanguage.googleapis.com/v1/models` for live model catalog refresh.
- **Model Selection & Tiers**: Curated models in `GEMINI_MODEL_OPTIONS` list **Free tier** models first (`gemini-helium` default, `gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemma-4-31b-it`, `gemma-4-26b-a4b-it`) and clearly label **Paid tier** models (`gemini-4-neon`, `gemini-4-carbon`, `gemini-3.1-pro-preview` with `[Paid tier]`). `renderModelSelector()` in `js/aiSettings.js` groups models under `<optgroup label="Free tier">` and `<optgroup label="Paid tier">`, keeping paid options selectable alongside custom model IDs.
- **Review & Settings Views**: `#reviewView` contains only **Ask** and **Review** screens, while `#aiKeyView` (`#ai-key`) hosts API key, model, quota/usage, and AI context data preview controls.
- **Model Filtering**: `fetchAvailableGeminiModels()` excludes embedding/non-`generateContent` entries, `-image` models, and deprecated legacy generations (`1.0`, `1.5`, `2.0`, `2.5`, `gemini-4-argon`).

---

## Hash Routes

| Route | Active View | Scope / Behavior |
| --- | --- | --- |
| `""` / `"#"` | `#homeView` | Root tile launcher |
| `"#todo"` | `#listView` | Main todo list |
| `"#task=<id>"` | `#detailView` | Task detail in main list |
| `"#sub=<taskId>/<subId>"` | `#detailView` | Subtask detail in main list |
| `"#archived-categories"` | `#archivedCategoriesView` | Archived categories + tasks (main list) |
| `"#workspaces"` | `#workspacesView` | Active workspaces list |
| `"#archived-workspaces"` | `#archivedWorkspacesView` | Archived workspaces list |
| `"#ws=<wsId>"` | `#listView` | Workspace task list |
| `"#ws-task=<wsId>/<taskId>"` | `#detailView` | Task detail in workspace |
| `"#ws-sub=<wsId>/<taskId>/<subId>"` | `#detailView` | Subtask detail in workspace |
| `"#habits"` / `"#habit=<id>"` | `#habitsView` / `#habitDetailView` | Habit chains list / tracker card |
| `"#countdowns"` | `#countdownsView` | Countdown & elapsed event timers |
| `"#memento-mori"` | `#mementoView` | Live life/year/month/week/day progress |
| `"#stats"` | `#statsView` | Daily, weekly & monthly stats |
| `"#review"` | `#reviewView` | Ask / Weekly AI Review |
| `"#ai-key"` | `#aiKeyView` | Gemini API key, model, usage & AI data preview |
| `"#cards"` / `"#cards-focus=<id>"` / `"#card-history=<id>"` | `#cardsView` / `#cardHistoryView` | Routine Cards overview / focus / history |

Legacy `#workspace=<id>` and `#ws-stats=<id>` hashes redirect transparently to `#ws=<id>`.

---

## Persisted `localStorage` Keys

### Included in Backups (`STORAGE_KEYS`)

| Key | Format | Description |
| --- | --- | --- |
| `delta-v-tasks` | `Task[]` | Main list tasks with nested `subs` & `comments` |
| `delta-v-categories` | `Category[]` | Main list categories (`uncategorized` always present) |
| `delta-v-reorder-layout` | `"true"` / `"false"` | Main list reorder mode |
| `delta-v-collapsed-cats` | `string[]` | Main list collapsed category IDs |
| `delta-v-workspaces` | `Workspace[]` | Isolated workspace scopes (`archived`, `tasks`, `categories`, etc.) |
| `delta-v-memento-config` | `{ birthDate, birthYear, lifeExpectancy }` | Memento mori parameters |
| `delta-v-habits` | `HabitChain[]` | Habit chains with `{ [YYYY-MM-DD]: "done" \| "skipped" \| "wont" }` |
| `delta-v-countdowns` | `Countdown[]` | Target date/time events (`YYYY-MM-DDTHH:mm`) |
| `delta-v-cards` | `RoutineCard[]` | Routine cards with `createdDate` and `{ [YYYY-MM-DD]: true }` |
| `delta-v-menu-order` | `string[]` | Home launcher tile order |

### Browser-Local Only (Excluded from Backups)

- `delta-v-gemini-api-key`
- `delta-v-gemini-model`
- `delta-v-gemini-rpd-limit`
- `delta-v-ai-usage`
- `delta-v-ai-review`
- `delta-v-ai-query`

---

## Key Entity Schemas

- **Task**: `{ id, title, categoryId, category, startDue, endDue, autoStartDue?, createdAt?, doingAt?, completedAt?, description, status, done, subs, comments }`
- **Subtask**: `{ id, title, startDue, endDue, autoStartDue?, createdAt?, doingAt?, completedAt?, description, status, done, comments }`
- **Comment / Reply**: `Comment { id, author, body, liked, replies }`, `Reply { id, author, body, liked }`
- **Category**: `{ id, name, color, limit, archived }`
- **Workspace**: `{ id, name, archived, tasks, categories, reorderMode, collapsedCategories }`
- **HabitChain**: `{ id, name, color, done }`
- **Countdown**: `{ id, title, targetAt }`
- **RoutineCard**: `{ id, title, description, createdDate, done }`

---

## Service Worker & Caching

- `script.js` registers `./sw.js` with `updateViaCache: "none"` and reloads open tabs on `controllerchange` only when replacing a previously active controller.
- `sw.js` (`CACHE_NAME = "delta-v-46"`) precaches every HTML/CSS/JS/WOFF2/manifest/icon asset on `install`, prunes stale caches on `activate`, and serves same-origin `GET` requests network-first with cache fallback when offline.
- `tests/sw.test.js` automatically fails if any workspace runtime asset (`.html`, `.css`, `.js`, `.webmanifest`, `.woff2`) is missing from `ASSETS`.
