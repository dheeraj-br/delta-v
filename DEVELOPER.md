Vibe coded with Gemini Hydrogen

# Delta-V Developer & Maintenance Guide

Delta-V is a zero-dependency, offline-capable Progressive Web App (PWA) for managing categorized tasks, subtasks, schedules, and comment threads. It runs directly in modern browsers using native ES modules, CSS custom properties, `localStorage`, and a network-first Service Worker.

---

## 1. Technology Stack & Browser Baseline

- **Runtime:** Vanilla HTML5, CSS3, ES2020+ JavaScript Modules (no bundler, transpiler, or runtime dependencies).
- **Persistence:** Browser `localStorage` (JSON-serialized state with schema normalization).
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
├── index.html                  # App shell, list/detail views, and shared modal trays
├── style.css                   # Design tokens, responsive mobile shell, components
├── script.js                   # ES module bootstrap entry point (calls startApp)
├── sw.js                       # Service Worker (app shell precache + network-first fetch)
├── manifest.webmanifest        # PWA install metadata and icon declarations
├── DEVELOPER.md                # This guide
├── images/                     # App icons and future-reserved branding assets
│   ├── favicon.ico
│   ├── icon-192.png
│   ├── icon-512.png
│   └── logo.png
└── js/
    ├── constants.js            # Storage keys, char limits, reserved tokens, color palette
    ├── utils.js                # Pure helpers: DOM, escaping, dates, schedule validation
    ├── store.js                # In-memory state, invariants, and localStorage persistence
    ├── renderer.js             # Pure HTML template renderer for the grouped task list
    ├── app.js                  # App coordinator: routing, drag/key reorder, comments, menus
    └── sheets/
        ├── trayManager.js      # Modal tray stack, occlusion, backdrop close, viewport sync
        ├── modalSheets.js      # Toast notifications, confirmation dialog, text popout editor
        ├── pickerSheet.js      # Scroll-snap 181-day date & 12-hour time picker tray
        ├── categorySheet.js    # Category chips & Category Manager tray
        └── taskSheet.js        # Unified Add/Edit Task & Subtask controller (#itemFormSheet)
```

### Dependency Architecture

The codebase enforces a strict acyclic top-down dependency graph:

```mermaid
flowchart TD
  Index["index.html + script.js"] --> App["js/app.js"]
  App --> Renderer["js/renderer.js"]
  App --> Sheets["js/sheets/*"]
  App --> Store["js/store.js"]
  App --> Utils["js/utils.js"]
  Renderer --> Store
  Renderer --> Utils
  Sheets --> Store
  Sheets --> Utils
  Sheets --> Constants["js/constants.js"]
  Store --> Utils
  Store --> Constants
  Utils --> Constants
```

**Module Rules for Maintainers:**
- **`js/store.js`** owns all mutations and `localStorage` writes; UI modules must never read or mutate `localStorage` directly.
- **`js/renderer.js`** and **`js/utils.js`** must remain stateless and free of direct event binding.
- **`js/sheets/*`** controllers communicate changes back to `js/app.js` via explicit callbacks (`onDataChanged`, `onApply`, `onPick`, `onChanged`) rather than importing `app.js`.

---

## 3. Data Model & Persistence Contract

### `localStorage` Keys (`js/constants.js`)

| Key | Constant | Format | Default |
| :--- | :--- | :--- | :--- |
| `delta-v-tasks-v1` | `TASKS_STORAGE_KEY` | JSON array of `Task` | `[]` |
| `delta-v-categories-v1` | `CATEGORIES_STORAGE_KEY` | JSON array of `Category` | `[{ name: "Uncategorized", color: "#9b9eaa" }]` |
| `delta-v-layout-locked-v1` | `LAYOUT_LOCKED_STORAGE_KEY` | `"true"` \| `"false"` | `"true"` (`layoutLocked !== false`) |
| `delta-v-collapsed-cats-v1` | `COLLAPSED_CATS_STORAGE_KEY` | JSON array of category names | `[]` |

### Limits & Reserved Tokens (`js/constants.js`)

| Constant | Value | Applied To |
| :--- | :--- | :--- |
| `NAME_MAX` | `150` | Task title, subtask title, comment author |
| `DESC_MAX` | `1000` | Task & subtask descriptions |
| `COMMENT_MAX` | `1000` | Comments & replies |
| `CAT_MAX` | `40` | Category names |
| `UNCATEGORIZED_NAME` | `"Uncategorized"` | Reserved fallback category (cannot be deleted or recolored) |
| `UNCATEGORIZED_COLOR` | `"#9b9eaa"` | Reserved neutral accent color |

### Entity Schemas

```ts
interface Reply {
  id: string;
  author: string;   // Currently "You"
  body: string;     // Multiline, trimmed, max COMMENT_MAX (1000)
  liked: boolean;
}

interface Comment {
  id: string;
  author: string;   // Currently "You"
  body: string;     // Multiline, trimmed, max COMMENT_MAX (1000)
  liked: boolean;
  replies: Reply[];
}

interface Subtask {
  id: string;
  title: string;       // Single-line, trimmed, max NAME_MAX (150)
  startDue: string;    // Local "YYYY-MM-DDTHH:mm" or ""
  endDue: string;      // Local "YYYY-MM-DDTHH:mm" or ""
  description: string; // Multiline, trimmed, max DESC_MAX (1000)
  done: boolean;
  comments: Comment[];
}

interface Task {
  id: string;
  title: string;       // Single-line, trimmed, max NAME_MAX (150)
  category: string;    // Matches a Category.name, fallback UNCATEGORIZED_NAME
  startDue: string;    // Local "YYYY-MM-DDTHH:mm" or ""
  endDue: string;      // Local "YYYY-MM-DDTHH:mm" or ""
  description: string; // Multiline, trimmed, max DESC_MAX (1000)
  done: boolean;
  subs: Subtask[];
  comments: Comment[];
}

interface Category {
  name: string;        // Single-line, trimmed, max CAT_MAX (40), case-insensitively unique
  color: string;       // "#RRGGBB" hex string
}
```

### Boot Normalization (`loadState()` in `js/store.js`)
1. Malformed JSON or non-array payloads safely fall back to empty task lists and the default `Uncategorized` entry.
2. Any task or subtask missing a valid `title` (or comment missing `body`) is discarded.
3. Tasks pointing to deleted/missing categories are reassigned to `Uncategorized`.
4. Subtasks and category task groups have their interleaved chronological order normalized and persisted if corrections were needed.

---

## 4. Core Domain Rules & Invariants

### Interleaved Chronological Ordering
- **Scheduled vs. Unscheduled Items:** `dueTime(item)` parses `startDue || endDue` into epoch milliseconds (or `Infinity` if unscheduled). For main tasks, `effectiveTaskDueTime(task)` takes the earliest timestamp across the task itself and all of its subtasks.
- **Timestamp Lock:** A subtask is timestamp-locked (`isSubtaskTimestampLocked`) if it has a start or end date. A main task is timestamp-locked (`isTaskTimestampLocked`) if it has a date itself *or* contains any scheduled subtask.
- **Preserving Slots (`normalizeInterleavedOrder`):** Unscheduled items retain their manual array slots, while scheduled items are sorted chronologically across the scheduled slots. `reorderWithLockCheck` allows unscheduled items to be dragged before, between, or after scheduled items, while forbidding any reorder that alters the relative sequence of scheduled items.
- **Category Group Sorting (`renderTaskList`):** Category sections are sorted ascending by the earliest `effectiveTaskDueTime` among their tasks (`Infinity` categories appear after scheduled categories in insertion order).

### Schedule Bounds Validation (`js/utils.js`)
- `validateStartEnd(start, end)` requires `end >= start` when both are provided.
- `validateSubtaskAgainstParent(parent, subStart, subEnd)` requires any subtask start/end timestamp to fall within `[parent.startDue, parent.endDue]` for whichever bounds the parent has set.
- `validateParentAgainstSubtasks(parentStart, parentEnd, subs)` prevents tightening a parent task's start/end outside any existing subtask's schedule.

### Layout Lock Mode & Leading Controls (`js/renderer.js`)
- **Locked (`isLayoutLocked() === true`, default):** Tasks and subtasks show interactive completion checkboxes; subtask creation and drag reordering are blocked (`createSubtask`, `reorderTasksInCategory`, `reorderSubtasks` enforce this in `store.js`).
- **Unlocked (`isLayoutLocked() === false`):**
  - Unscheduled items with at least one sibling in the same group (`categoryTaskCount > 1` or `subs.length > 1`) render a `.drag-handle` button for pointer and `ArrowUp`/`ArrowDown` keyboard reordering.
  - Timestamp-locked items and solo unscheduled items (`<= 1` item in the category or subtask list) render a **disabled checkbox** instead of a drag handle.

---

## 5. UI Architecture & Interaction Patterns

### Hash Routing (`js/app.js`)
- `""` or `"#"` → Primary list view (`#listView`).
- `#task=<encodeURIComponent(taskId)>` → Task detail view (`#detailView`).
- `#sub=<encodeURIComponent(taskId)>/<encodeURIComponent(subId)>` → Subtask detail view (`#detailView`).
- Invalid or stale IDs fall back cleanly to list view via `history.replaceState(null, "", "#")`.

### Stacked Tray & Viewport Manager (`js/sheets/trayManager.js`)
- All modal sheets use `.sheet-backdrop` and are pushed onto `trayStack` via `openTray(id, { onClose })`.
- Opening a higher tray adds `.tray-occluded` (`visibility: hidden; opacity: 0; pointer-events: none;`) to lower trays so backdrops never double-darken while preserving underlying DOM state and scroll position.
- `bindTrayClose(trayId, closeBtnId)` wires both backdrop clicks and cancel/close button clicks consistently across all trays.
- `initViewportKeyboardHandler()` tracks `window.visualViewport` (`--vv-height`, `--vv-offset-top`) so sheets and the centered `.toast` stay aligned above mobile virtual keyboards.

### Shared Input & Form Trays
- **`#itemFormSheet` (`js/sheets/taskSheet.js`):** A single parameterized form tray driven by `MODE_CONFIG` handles all four modes (`add-task`, `add-sub`, `edit-task`, `edit-sub`).
- **`#textPopoutSheet` (`js/sheets/modalSheets.js`):** Shared expandable editor for Task/Subtask Names (`NAME_MAX`), Descriptions (`DESC_MAX`), and Comments/Replies (`COMMENT_MAX`), displaying a live character counter (`updateCharCount` with `.near` at 85% and `.full` at 100%).
- **`#dtSheet` (`js/sheets/pickerSheet.js`):** Scroll-snap date/time wheel spanning ±90 days around the initial value (`36px` row height, `72px` top/bottom container padding) with `Now`, `+15m`, `+30m`, `+1h`, and `Clear` pills.
- **`#confirmSheet` (`js/sheets/modalSheets.js`):** Promise-based confirmation dialog (`askConfirm(message, okLabel)`) used for deleting tasks, subtasks, categories, comments, and replies.

### Pointer & Keyboard Reordering (`js/app.js`)
- `resolveReorderTarget(handle)` validates movable status and resolves sibling selectors for both pointer drag (`bindDragReorder`) and `ArrowUp`/`ArrowDown` keyboard shortcuts (`handleKeyboardReorder`).
- During pointer drag, `updateDragPosition()` shifts the item in the DOM as the pointer crosses sibling midpoints and compensates `activeDrag.anchorY` by the resulting bounding-rect offset to prevent visual jumps; `stepAutoScroll()` scrolls near the top/bottom 64px viewport margin.

---

## 6. PWA, Service Worker & Asset Management

- **Cache Strategy (`sw.js`):**
  - On `install`, precaches every path listed in `ASSETS` and calls `self.skipWaiting()`.
  - On `activate`, cleans up older cache keys and calls `self.clients.claim()`.
  - On `fetch` (`GET` requests), attempts `fetch(event.request, { cache: "no-store" })`, caches same-origin `200 OK` responses, and falls back to `caches.match(event.request)` when offline.
  - `index.html` listens for `controllerchange` to reload once when a new Service Worker takes control.
- **Maintenance Checklist:** Whenever adding, removing, or renaming HTML/CSS/JS modules or active icons, update `ASSETS` in [sw.js](file:///c:/Users/dheer/Desktop/todo/sw.js#L2-L20).

---

## 7. Security, Accessibility & Style Conventions

- **XSS Prevention:** All dynamic text interpolated into HTML templates (`renderer.js`, `app.js`, `categorySheet.js`, `pickerSheet.js`) MUST pass through `esc()` from `js/utils.js`. Text-only DOM updates use `.textContent`.
- **Concurrency / Double-Tap Guards:** Async confirmation flows (`deletingItem`, `busyAction`, `confirmResolver`/`confirmBusy`) and form submits (`submitLocked`) guard against duplicate triggers.
- **Accessibility:** Interactive trays set `role="dialog" aria-modal="true"`; toggles maintain `aria-expanded`, `aria-checked`, and `aria-pressed`; custom list rows expose `role="button" tabindex="0"` with `Enter`/`Space` handling; `.toast` uses `role="status" aria-live="polite"`.
- **CSS Conventions (`style.css`):** Theme colors live in `:root` custom properties; the app shell caps desktop width at `430px` (`@media (min-width: 520px)`). Always reuse `.btn`, `.card-group`, `.field-row`, `.field-box`, and `.chip` primitives before introducing new styles.

---

## 8. Local Development, Testing & Hardening Backlog

### Running Locally
Because ES modules (`type="module"`) and Service Workers (`./sw.js`) do not load cleanly over `file://`, serve the directory over HTTP:

```powershell
# Python 3 static server
python -m http.server 8080

# or Node
npx --yes serve .
```

### Verification Checklist
1. **Syntax check all modules:**
   ```powershell
   Get-ChildItem -Path . -Recurse -Include *.js | ForEach-Object { node --check $_.FullName; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }
   ```
2. **Manual smoke tests (desktop + mobile viewport):**
   - Create/edit/delete tasks & subtasks (including schedule boundary validation and 150/1000-char limits).
   - Toggle Lock Layout: verify checkboxes vs. grip handles (solo unscheduled tasks/subtasks show disabled checkboxes; multi-item unscheduled rows show grip handles and drag/arrow-key reorder).
   - Detail view: expand/collapse >4-line descriptions, draft/post comments & replies via `#textPopoutSheet`, toggle likes, confirm comment/reply deletion.
   - Category Manager: create, recolor (preset & custom), and delete category (verify tasks reassign to `Uncategorized`).

### Known Hardening Backlog
Items identified for future engineering sprints:
1. Wrap `decodeURIComponent` in `syncRoute()` (`js/app.js`) inside `try/catch` to guard against malformed URL hashes (`URIError`).
2. Guard `bindDragReorder`'s `pointerdown` with `if (activeDrag) return;` to prevent multi-touch pointer collisions.
3. Add snapshot/rollback around `localStorage` writes in `js/store.js` so quota/security write failures do not leave unsaved mutations in memory.
4. Clamp/extend `pickerSheet.js` days cleanly when `Now` or `+15m`/`+30m`/`+1h` leaves the ±90-day window, and snap target index synchronously if `Done` is tapped mid-smooth-scroll.
5. Add `width: max-content; max-width: min(390px, calc(100vw - 32px)); text-align: center;` to `.toast` (`style.css`) for long validation messages.
6. Defer `localStorage` + full list re-render on `<input type="color">` from `input` to `change` in `categorySheet.js`.
7. Add modal `Tab` focus trapping, trigger focus restoration, `storage` cross-tab sync, and `.catch(...)` on Service Worker registration.
