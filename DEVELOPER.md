Vibe coded with Gemini Hydrogen

# delta-v Developer & Maintenance Guide

delta-v is a zero-dependency, offline-capable Progressive Web App (PWA) for managing categorized tasks, subtasks, segregated workspaces, daily routine cards, habit chains, countdown timers, completion analytics, and Memento mori life timelines. It runs directly in modern browsers using native ES modules, CSS custom properties, `localStorage`, and a network-first Service Worker.

---

## 1. Technology Stack & Browser Baseline

- **Runtime:** Vanilla HTML5, CSS3, ES2020+ JavaScript Modules (no bundler, transpiler, or runtime dependencies).
- **Persistence:** Browser `localStorage` (JSON-serialized state with schema normalization and rollback on storage errors), with full JSON backup export/import from the home menu.
- **PWA / Offline:** Web App Manifest (`manifest.webmanifest`) + Service Worker (`sw.js`).
- **Required Browser Features:**
  - ES Modules (`<script type="module">`)
  - `crypto.randomUUID()` (falls back to timestamp + random ID in `generateId()`)
  - CSS `color-mix(in srgb, ...)`, `overflow: clip`, `100dvh`, `scroll-snap-type: y mandatory`, and `CSS.escape()`
  - `window.visualViewport` (gracefully degrades to `100dvh` when unavailable)

---

## 2. Repository Structure & Module Boundaries

```text
todo/
├── index.html                  # App shell, views, and shared top-down modal trays
├── style.css                   # OLED design tokens, responsive shell, views, and sheets
├── script.js                   # ES module bootstrap entry point (calls startApp)
├── sw.js                       # Service Worker (app shell precache + network-first fetch)
├── manifest.webmanifest        # PWA install metadata and icon declarations
├── README.md                   # Project overview, quick start, and verification commands
├── DEVELOPER.md                # This guide
├── images/                     # App icons and branding assets
│   ├── favicon.ico
│   ├── icon-192.png
│   ├── icon-512.png
│   └── logo.png
├── tests/                      # Built-in Node test suite (`node --test`)
│   ├── ai.test.js              # BYOK Gemini client, task describe, and 7-day review tests
│   ├── cards.test.js           # Routine cards CRUD, midnight rollover, history, and UI tests
│   ├── countdowns.test.js      # Bidirectional countdown math, markup, and sheet tests
│   ├── habits.test.js          # Habit grid math, streaks, rendering, and tap handling
│   ├── memento.test.js         # Memento mori scales, omen sequence, and header tests
│   ├── stats.test.js           # Daily/monthly aggregation, bands, and SVG chart tests
│   ├── store.test.js           # Store invariants, workspaces, backup, and rollback tests
│   ├── sw.test.js              # Service worker precache completeness check
│   ├── ui.test.js              # Shell visibility, tray manager, and comments markup tests
│   └── utils.test.js           # Formatting, preview sync, and schedule validation tests
└── js/
    ├── constants.js            # Storage keys, char limits, bounds, and color palette
    ├── utils.js                # Pure helpers: DOM, escaping, padding, dates, validation
    ├── store.js                # In-memory state, invariants, and localStorage persistence
    ├── ai.js                   # Browser-only Gemini BYOK client, task drafting & 7-day review
    ├── renderer.js             # Pure HTML template renderer for lists (tasks/workspaces/habits)
    ├── dragManager.js          # Pointer drag-and-drop & keyboard reorder controllers
    ├── cards.js                # Routine cards overview, focus mode, history & midnight rollover
    ├── countdowns.js           # Bidirectional countdowns view & 1s ticker lifecycle
    ├── habits.js               # Dedicated habit chain month/week tracker & midnight rollover
    ├── memento.js              # Memento mori timeline cards, presets, and minute clock
    ├── review.js               # 7-day Tasks & Subtasks AI review and next-plan actions
    ├── stats.js                # Daily 7-day & monthly SVG task completion analytics
    ├── app.js                  # App coordinator: hash routing, view sync, comments, menus
    └── sheets/
        ├── trayManager.js      # Modal tray stack, occlusion, focus trap, viewport sync
        ├── modalSheets.js      # Toast notifications, confirm dialog, text popout editor
        ├── aiKeySheet.js       # Local BYOK Gemini API key configuration tray (#aiKeySheet)
        ├── pickerSheet.js      # Scroll-snap 181-day date & 12-hour time picker tray
        ├── categorySheet.js    # Category chips & Category Manager tray
        ├── taskSheet.js        # Unified Add/Edit Task & Subtask controller (#itemFormSheet)
        ├── cardSheet.js        # Add/Edit Routine Card form controller (#cardFormSheet)
        ├── countdownSheet.js   # Add/Edit Countdown form controller (#countdownFormSheet)
        ├── habitSheet.js       # Add/Rename Habit Chain popout controllers
        └── workspaceSheet.js   # Add/Rename Workspace popout controllers
```

### Dependency Architecture

The codebase enforces a strict acyclic top-down dependency graph:

```mermaid
flowchart TD
  Index["index.html + script.js"] --> App["js/app.js"]
  App --> Views["cards / countdowns / habits / memento / review / stats"]
  App --> AI["js/ai.js"]
  App --> Drag["js/dragManager.js"]
  App --> Renderer["js/renderer.js"]
  App --> Sheets["js/sheets/*"]
  App --> Store["js/store.js"]
  App --> Utils["js/utils.js"]
  App --> Constants["js/constants.js"]
  Views --> Sheets
  Views --> Store
  Views --> Utils
  Views --> Constants
  Drag --> Store
  Drag --> ModalSheets["js/sheets/modalSheets.js"]
  Renderer --> Store
  Renderer --> Utils
  Renderer --> Constants
  Sheets --> Store
  Sheets --> Utils
  Sheets --> Constants
  Store --> Utils
  Store --> Constants
  Utils --> Constants
```

**Module Rules for Maintainers:**
- **`js/store.js`** owns all mutations and `localStorage` writes; UI modules must never read or mutate `localStorage` directly.
- **`js/renderer.js`** and **`js/utils.js`** must remain stateless and free of direct event binding.
- **`js/sheets/*`** controllers communicate mutations back to `js/app.js` via explicit callbacks (`onDataChanged`, `onApply`, `onPick`, `onChanged`) rather than importing `app.js`.

---

## 3. Data Model & Persistence Contract

### `localStorage` Keys (`js/constants.js`)

| Key | Constant | Format | Default |
| :--- | :--- | :--- | :--- |
| `delta-v-tasks` | `TASKS_STORAGE_KEY` | JSON array of `Task` | `[]` |
| `delta-v-categories` | `CATEGORIES_STORAGE_KEY` | JSON array of `Category` | `[{ id: "uncategorized", name: "Uncategorized", color: "#9b9eaa", limit: null }]` |
| `delta-v-reorder-layout` | `REORDER_LAYOUT_STORAGE_KEY` | `"true"` \| `"false"` | `"false"` |
| `delta-v-collapsed-cats` | `COLLAPSED_CATS_STORAGE_KEY` | JSON array of category IDs (legacy names migrate on load) | `[]` |
| `delta-v-workspaces` | `WORKSPACES_STORAGE_KEY` | JSON array of `Workspace` | `[]` |
| `delta-v-memento-config` | `MEMENTO_CONFIG_STORAGE_KEY` | JSON `MementoConfig` | `{ birthYear: 1996, lifeExpectancy: 80 }` |
| `delta-v-habits` | `HABITS_STORAGE_KEY` | JSON array of `Habit` | `[]` |
| `delta-v-countdowns` | `COUNTDOWNS_STORAGE_KEY` | JSON array of `Countdown` | `[]` |
| `delta-v-cards` | `CARDS_STORAGE_KEY` | JSON `CardsState` (`activeDate`, `cards`, `history`) | `{ activeDate: "", cards: [], history: [] }` |

The home menu displays an approximate UTF-16 byte footprint across all `STORAGE_KEYS` and can export or restore a versioned JSON backup (`formatVersion: 1`). Import validates the payload, normalizes every entity, and rolls back both `localStorage` and in-memory state if any key fails to persist.

### Limits & Reserved Tokens (`js/constants.js`)

| Constant | Value | Applied To |
| :--- | :--- | :--- |
| `NAME_MAX` | `150` | Task/subtask titles, workspace/habit/countdown names, comment authors |
| `DESC_MAX` | `1000` | Task & subtask descriptions |
| `COMMENT_MAX` | `1000` | Comments & replies |
| `CAT_MAX` | `40` | Category names |
| `UNCATEGORIZED_ID` | `"uncategorized"` | Reserved fallback category ID |
| `UNCATEGORIZED_NAME` | `"Uncategorized"` | Reserved fallback category (cannot be edited, deleted, recolored, or limited) |
| `UNCATEGORIZED_COLOR` | `"#9b9eaa"` | Reserved neutral accent color |
| `DEFAULT_AUTHOR` | `"You"` | Default author name for locally created comments & replies |
| `HABIT_DEFAULT_COLOR` | `"#10b981"` | Default completed-day accent color for habit chains |
| `COUNTDOWN_HAPPENING_WINDOW_MS` | `5000` | Window around target time showing `"Happening Now"` |
| `MEMENTO_BOUNDS` | `1900..2100` / `10..120` | Valid integer bounds for `birthYear` and `lifeExpectancy` |

### Entity Schemas

```ts
interface Reply {
  id: string;
  author: string;   // Defaults to DEFAULT_AUTHOR ("You")
  body: string;     // Multiline, trimmed, max COMMENT_MAX (1000)
  liked: boolean;
}

interface Comment {
  id: string;
  author: string;
  body: string;
  liked: boolean;
  replies: Reply[];
}

interface Subtask {
  id: string;
  title: string;       // Single-line, trimmed, max NAME_MAX (150)
  startDue: string;    // Local "YYYY-MM-DDTHH:mm" or ""
  endDue: string;      // Local "YYYY-MM-DDTHH:mm" or ""
  description: string; // Multiline, trimmed, max DESC_MAX (1000)
  status: "todo" | "doing" | "done" | "wont-do";
  done: boolean;       // Always synchronized with `status === "done"`
  comments: Comment[];
}

interface Task {
  id: string;
  title: string;
  categoryId: string;  // Matches a Category.id, fallback UNCATEGORIZED_ID
  category: string;    // Display name synced with Category.name, fallback UNCATEGORIZED_NAME
  startDue: string;
  endDue: string;
  description: string;
  status: "todo" | "doing" | "done" | "wont-do";
  done: boolean;       // Always synchronized with `status === "done"`
  subs: Subtask[];
  comments: Comment[];
}

interface Category {
  id: string;          // UNCATEGORIZED_ID or generated UUID
  name: string;        // Single-line, trimmed, max CAT_MAX (40); duplicate custom names allowed
  color: string;       // "#RRGGBB" hex string
  limit: number | null; // Optional max combined tasks + subtasks (>= 1), or null
}

interface Workspace {
  id: string;
  name: string;
  tasks: Task[];
  categories: Category[];
  reorderMode: boolean;
  collapsedCategories: string[]; // Persisted as category ID array, stored in memory as Set<string>
}

interface Habit {
  id: string;
  name: string;
  color: string;       // "#RRGGBB" hex string
  done: Record<string, "done" | "skipped" | "wont">; // Keys are "YYYY-MM-DD"
}

interface Countdown {
  id: string;
  title: string;
  targetAt: string;    // Local "YYYY-MM-DDTHH:mm"
}

interface MementoConfig {
  birthYear: number;
  lifeExpectancy: number;
}

interface Card {
  id: string;
  title: string;       // Single-line, trimmed, max NAME_MAX (150)
  description: string; // Multiline, trimmed, max DESC_MAX (1000)
  completed: boolean;
}

interface CardHistoryEntry {
  date: string;        // Local "YYYY-MM-DD"
  cards: Card[];
  doneCount: number;
  totalCount: number;
}

interface CardsState {
  activeDate: string;  // Local "YYYY-MM-DD" or ""
  cards: Card[];
  history: CardHistoryEntry[];
}
```

### Boot Normalization & Atomic Writes (`js/store.js`)
1. Malformed JSON or non-array payloads safely fall back to empty collections and the default `Uncategorized` category.
2. Any task, subtask, workspace, habit, countdown, or comment missing required valid fields is discarded; duplicate IDs are regenerated.
3. Tasks pointing to deleted/missing categories are reassigned to `Uncategorized`.
4. All store mutators execute atomically (`commitTasksMutation`, `commitCategoriesMutation`, `commitSnapshotMutation`) and roll back in-memory state if `localStorage.setItem` fails.

---

## 4. Core Domain Rules & Invariants

### Manual Ordering & Hierarchy Changes
- Tasks, subtasks, categories, and countdowns preserve manual ordering regardless of timestamps.
- When `isReorderMode()` is enabled, users can reorder categories, reorder/move tasks across categories, reorder/move subtasks across tasks, nest zero-subtask tasks inside another task (`convertTaskToSubtask`), or promote a subtask into a top-level task (`promoteSubtaskToTask`).
- **`renderTaskList()`** groups tasks by category in the order defined by `categories` (appending any unexpected category names).

### Schedule Bounds Validation (`js/utils.js`)
- `validateStartEnd(start, end)` requires `end >= start` when both are provided.
- `validateSubtaskAgainstParent(parent, subStart, subEnd)` requires subtask timestamps to fall within `[parent.startDue, parent.endDue]` for whichever bounds the parent defines.
- `validateParentAgainstSubtasks(parentStart, parentEnd, subs)` prevents tightening a parent task's start/end outside any existing subtask's schedule.

### Reorder Layout Mode & Leading Controls (`js/renderer.js`)
- **Off (`isReorderMode() === false`, default):** Tasks and subtasks show interactive completion checkboxes; subtask creation and drag/keyboard reordering are blocked in `store.js`.
- **On (`isReorderMode() === true`):** Category headers, tasks, and subtasks render `.drag-handle` buttons supporting pointer drag and `ArrowUp`/`ArrowDown` keyboard reordering, and every task renders `＋ Add subtask`.

---

## 5. UI Architecture & Interaction Patterns

### Hash Routing & Cross-Tab Sync (`js/app.js`)
All top-level `<section>` views in `index.html` start with `class="hidden"` so the main header never flashes before `syncRoute()` activates the target view:
- `""` or `"#"` → Main task list (`#listView`)
- `#task=<taskId>` / `#sub=<taskId>/<subId>` → Task/subtask detail (`#detailView`)
- `#workspaces` → Workspaces list (`#workspacesView`)
- `#ws=<workspaceId>` (plus legacy `#workspace=` / `#ws-stats=`) → Workspace task list (`#listView` in workspace scope)
- `#ws-task=<wsId>/<taskId>` / `#ws-sub=<wsId>/<taskId>/<subId>` → Workspace task/subtask detail (`#detailView`)
- `#habits` / `#habit=<habitId>` → Habit chains list (`#habitsView`) and dedicated tracker (`#habitDetailView`)
- `#cards` / `#cards-focus=<cardId>` / `#cards-history` → Routine cards overview (`#cardsView`), focus mode, and archived midnight history (`#cardsHistoryView`)
- `#countdowns` → Countdowns view (`#countdownsView`)
- `#memento-mori` → Memento mori view (`#mementoView`)
- `#stats` → Todo list completion stats view (`#statsView`)

Invalid, malformed (`URIError`), or stale IDs fall back cleanly to their parent list via `history.replaceState(...)`. A `storage` event listener reloads state and refreshes the active route when another tab modifies any key in `STORAGE_KEYS`.

### Stacked Tray, Focus Trap & Viewport Manager (`js/sheets/trayManager.js`)
- All modal sheets use `.sheet-backdrop` and are pushed onto `trayStack` via `openTray(id, { onClose, returnFocusEl })`.
- Opening a tray sets `inert`/`aria-hidden` on `.app`, traps `Tab` focus inside the topmost `.sheet`, and restores focus on close.
- Opening a stacked tray adds `.tray-occluded` (`visibility: hidden; opacity: 0; pointer-events: none;`) to lower trays while keeping their DOM state and scroll position intact.
- `initViewportKeyboardHandler()` tracks `window.visualViewport` (`--vv-height`, `--vv-offset-top`) so sheets and the centered `.toast` stay aligned above mobile virtual keyboards.

### Utility Views & Shared Trays
- **Main Menu (`#appMenuSheet`):** Directly houses icon-prefixed links to Cards, Habit chains, Countdowns, Todo list stats, Workspaces, and Memento mori alongside Export app data, Import backup, and the App data storage indicator, while `#listView`'s header provides direct `+` (Add task), Reorder layout toggle, and `⋮` Menu access (plus `← Back`, Rename, and Delete in workspace scope).
- **`#itemFormSheet` (`js/sheets/taskSheet.js`):** Single `MODE_CONFIG`-driven tray for `add-task`, `add-sub`, `edit-task`, and `edit-sub`.
- **`#countdownFormSheet` (`js/sheets/countdownSheet.js`):** Add/edit countdown form using `#textPopoutSheet` for event names and dark-themed `datetime-local` for target date & time.
- **`#textPopoutSheet` (`js/sheets/modalSheets.js`):** Shared expandable editor for names, descriptions, comments, workspaces, and habit chains.
- **`#dtSheet` (`js/sheets/pickerSheet.js`):** Scroll-snap date/time wheel (`role="listbox"`) spanning ±90 days with quick pills (`Now`, `+15m`, `+30m`, `+1h`, `Clear`).
- **`#confirmSheet` (`js/sheets/modalSheets.js`):** Promise-based confirmation dialog (`askConfirm(message, okLabel)`).

### Pointer & Keyboard Reordering (`js/dragManager.js`)
- Shared `createDragController` powers both main/workspace task reordering (`initDragManager`) and flat card-list reordering (`initCountdownDragManager`, `initWorkspaceDragManager`, `initHabitDragManager`).
- Tracks single-pointer drags (`pointermove`/`pointerup`/`pointercancel`/`blur`), renders a floating `.drop-indicator`, auto-scrolls within the top/bottom 64px viewport edge, and supports `ArrowUp`/`ArrowDown` keyboard reordering with focus restoration.

---

## 6. PWA, Service Worker & Asset Management

- **Cache Strategy (`sw.js`):**
  - On `install`, precaches every path listed in `ASSETS` (under `CACHE_NAME`) and calls `self.skipWaiting()`.
  - On `activate`, cleans up older cache keys and calls `self.clients.claim()`.
  - On `fetch` (same-origin `GET` requests), uses network-first (`fetch(event.request, { cache: "no-store" })`), updates the cache on `200 OK`, and falls back to `caches.match(event.request)` when offline.
  - `index.html` listens for `controllerchange` to reload once when a new Service Worker activates.
- **Maintenance Checklist:** Whenever adding, removing, or renaming HTML/CSS/JS modules or manifest files, update `ASSETS` and bump `CACHE_NAME` in [sw.js](file:///c:/Users/dheer/Desktop/todo/sw.js). `tests/sw.test.js` automatically verifies `ASSETS` completeness.

---

## 7. Security, Accessibility & Style Conventions

- **XSS Prevention:** All dynamic text interpolated into HTML templates (`renderer.js`, `app.js`, `habits.js`, `countdowns.js`, `stats.js`, `categorySheet.js`, `pickerSheet.js`) MUST pass through `esc()` from `js/utils.js`. Text-only DOM updates use `.textContent`.
- **Concurrency / Double-Tap Guards:** Async confirmation flows (`deletingItem`, `busyAction`, `confirmResolver`/`confirmBusy`) and form submits (`submitLocked`) guard against duplicate triggers with `try`/`finally` lock cleanup.
- **Accessibility:** Interactive trays set `role="dialog" aria-modal="true"`; toggles maintain `aria-expanded`, `aria-pressed`, and `aria-selected`; custom rows expose `role="button" tabindex="0"` with `Enter`/`Space` handling; `.toast` uses `role="status" aria-live="polite"`; interactive controls expose `:focus-visible` outlines and respect `@media (prefers-reduced-motion: reduce)`.
- **CSS Conventions (`style.css`):** Design tokens live in `:root`; the app shell is mobile-first (`width: 100%` below `520px`) and centers inside a `430px` phone frame on tablet/desktop (`@media (min-width: 520px)`), without adding redundant bottom padding beyond view-level containers and `env(safe-area-inset-bottom)`. Always reuse `.btn`, `.card-group`, `.field-row`, `.field-box`, and `.chip` primitives before adding custom styles.

---

## 8. Local Development & Testing

### Running Locally
Because ES modules (`type="module"`) and Service Workers (`./sw.js`) do not load cleanly over `file://`, serve the directory over HTTP:

```powershell
# Python 3 static server
python -m http.server 8080

# or Node
npx --yes serve .
```

### Automated Verification
1. **Syntax check all modules:**
   ```powershell
   Get-ChildItem -Path . -Recurse -Include *.js | ForEach-Object { node --check $_.FullName; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }
   ```
2. **Run Node test suite:**
   ```powershell
   node --test
   ```
3. **Manual smoke tests (desktop + mobile viewport):**
   - Tasks & subtasks: create/edit/delete, schedule validation, 150/1000-char limits, reorder layout drag/keyboard/nesting/promotion.
   - Workspaces, Habit chains, Countdowns, Memento mori, and Todo list stats: route navigation, refresh on sub-routes, empty/populated layout fit without spurious scrollbars, and JSON backup export/import.
