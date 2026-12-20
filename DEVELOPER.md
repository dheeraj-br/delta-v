Vibe coded with Gemini Hydrogen

# delta-v Developer & Maintenance Guide

delta-v is a zero-dependency, offline-capable Progressive Web App (PWA) for managing categorized tasks, subtasks, schedules, and comment threads. It runs directly in modern browsers using native ES modules, CSS custom properties, `localStorage`, and a network-first Service Worker.

---

## 1. Technology Stack & Browser Baseline

- **Runtime:** Vanilla HTML5, CSS3, ES2020+ JavaScript Modules (no bundler, transpiler, or runtime dependencies).
- **Persistence:** Browser `localStorage` (JSON-serialized state with schema normalization and rollback on storage errors), with JSON backup export/import from the home menu.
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
├── tests/                      # Built-in Node test suite (`node --test`)
│   ├── store.test.js           # Store invariants, reorder mode, and write rollback tests
│   ├── sw.test.js              # Service worker precache completeness check
│   └── utils.test.js           # Formatting and schedule validation unit tests
└── js/
    ├── constants.js            # Storage keys, char limits, reserved tokens, color palette
    ├── utils.js                # Pure helpers: DOM, escaping, dates, schedule validation
    ├── store.js                # In-memory state, invariants, and localStorage persistence
    ├── renderer.js             # Pure HTML template renderer for the grouped task list
    ├── dragManager.js          # Pointer drag-and-drop & keyboard reorder manager
    ├── app.js                  # App coordinator: routing, list/detail views, comments, menus
    └── sheets/
        ├── trayManager.js      # Modal tray stack, occlusion, focus trap, viewport sync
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
  App --> Drag["js/dragManager.js"]
  App --> Renderer["js/renderer.js"]
  App --> Sheets["js/sheets/*"]
  App --> Store["js/store.js"]
  App --> Utils["js/utils.js"]
  Drag --> Store
  Drag --> ModalSheets["js/sheets/modalSheets.js"]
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
| `delta-v-tasks` | `TASKS_STORAGE_KEY` | JSON array of `Task` | `[]` |
| `delta-v-categories` | `CATEGORIES_STORAGE_KEY` | JSON array of `Category` | `[{ name: "Uncategorized", color: "#9b9eaa" }]` |
| `delta-v-reorder-layout` | `REORDER_LAYOUT_STORAGE_KEY` | `"true"` \| `"false"` | `"false"` |
| `delta-v-collapsed-cats` | `COLLAPSED_CATS_STORAGE_KEY` | JSON array of category names | `[]` |
| `delta-v-workspaces` | `WORKSPACES_STORAGE_KEY` | JSON array of `{ id, name }` entries | `[]` |

The home menu displays an approximate usage total for these app keys and can export or restore a versioned JSON backup. Import replaces current data after confirmation and normalizes records through the same load-time rules.
Backups include the workspace list. Importing an older backup without a `workspaces` field preserves the current list.

### Limits & Reserved Tokens (`js/constants.js`)

| Constant | Value | Applied To |
| :--- | :--- | :--- |
| `NAME_MAX` | `150` | Task title, subtask title, workspace name, comment author |
| `DESC_MAX` | `1000` | Task & subtask descriptions |
| `COMMENT_MAX` | `1000` | Comments & replies |
| `CAT_MAX` | `40` | Category names |
| `UNCATEGORIZED_NAME` | `"Uncategorized"` | Reserved fallback category (cannot be deleted or recolored) |
| `UNCATEGORIZED_COLOR` | `"#9b9eaa"` | Reserved neutral accent color |
| `DEFAULT_AUTHOR` | `"You"` | Default author name for locally authored comments & replies |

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
  author: string;   // Defaults to DEFAULT_AUTHOR ("You")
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

### Boot Normalization & Atomic Writes (`js/store.js`)
1. Malformed JSON or non-array payloads safely fall back to empty task lists and the default `Uncategorized` entry.
2. Any task or subtask missing a valid `title` (or comment missing `body`) is discarded; duplicate IDs are regenerated.
3. Tasks pointing to deleted/missing categories are reassigned to `Uncategorized`.
4. All store mutators execute atomically and roll back in-memory state if `localStorage.setItem` fails (quota/security errors).

---

## 4. Core Domain Rules & Invariants

### Manual Ordering & Hierarchy Changes
- Tasks, subtasks, and categories preserve the user's exact manual ordering regardless of timestamps.
- When `isReorderMode()` is enabled, users can:
  - Reorder categories via `.category-drag-handle` or `ArrowUp`/`ArrowDown`.
  - Reorder tasks within a category or move them across categories (`moveTask`).
  - Reorder subtasks or move them across tasks (`moveSubtask`).
  - Nest a zero-subtask task inside another task (`convertTaskToSubtask`) or promote a subtask into a top-level task (`promoteSubtaskToTask`).
- **`renderTaskList()`** groups tasks by category in the order defined by `categories` (appending any unexpected category names).

### Schedule Bounds Validation (`js/utils.js`)
- `validateStartEnd(start, end)` requires `end >= start` when both are provided.
- `validateSubtaskAgainstParent(parent, subStart, subEnd)` requires any subtask start/end timestamp to fall within `[parent.startDue, parent.endDue]` for whichever bounds the parent has set. Enforced in both `#itemFormSheet` and hierarchy drag operations (`moveSubtask`, `convertTaskToSubtask`).
- `validateParentAgainstSubtasks(parentStart, parentEnd, subs)` prevents tightening a parent task's start/end outside any existing subtask's schedule.

### Reorder Layout Mode & Leading Controls (`js/renderer.js`)
- **Off (`isReorderMode() === false`, default):** Tasks and subtasks show interactive completion checkboxes; subtask creation and drag/keyboard reordering are blocked (`createSubtask`, `reorderTasksInCategory`, `moveTask`, `reorderSubtasks`, `moveSubtask`, `convertTaskToSubtask`, `promoteSubtaskToTask`, `reorderCategories` enforce this in `store.js`).
- **On (`isReorderMode() === true`):**
  - Every category header, task, and subtask renders a `.drag-handle` button supporting pointer drag and `ArrowUp`/`ArrowDown` keyboard reordering within its container.
  - Every task renders a `＋ Add subtask` button (and renders `.subtasks` only when subtasks exist).

---

## 5. UI Architecture & Interaction Patterns

### Hash Routing & Cross-Tab Sync (`js/app.js`)
- `""` or `"#"` → Primary list view (`#listView`).
- `#workspaces` → Workspace list (`#workspacesView`) with the detail header. Its menu opens Add workspace. Checking an entry opens a delete confirmation. Workspace entries are independent of tasks.
- `#task=<encodeURIComponent(taskId)>` → Task detail view (`#detailView`).
- `#sub=<encodeURIComponent(taskId)>/<encodeURIComponent(subId)>` → Subtask detail view (`#detailView`).
- Invalid, malformed (`URIError`), or stale IDs fall back cleanly to list view via `history.replaceState(null, "", "#")`.
- A `storage` event listener reloads state and re-renders when another tab modifies delta-v keys.

### Stacked Tray, Focus Trap & Viewport Manager (`js/sheets/trayManager.js`)
- All modal sheets use `.sheet-backdrop` and are pushed onto `trayStack` via `openTray(id, { onClose })`.
- Opening a tray sets `inert`/`aria-hidden` on `.app`, traps `Tab` focus inside the topmost `.sheet`, and restores focus to the triggering element on close.
- Opening a higher tray adds `.tray-occluded` (`visibility: hidden; opacity: 0; pointer-events: none;`) to lower trays so backdrops never double-darken while preserving underlying DOM state and scroll position.
- `bindTrayClose(trayId, closeBtnId)` wires both backdrop clicks and cancel/close button clicks consistently across all trays.
- `initViewportKeyboardHandler()` tracks `window.visualViewport` (`--vv-height`, `--vv-offset-top`) so sheets and the centered `.toast` stay aligned above mobile virtual keyboards.

### Shared Input & Form Trays
- `#itemFormSheet` in `js/sheets/taskSheet.js` handles task and subtask creation and editing. The `add-workspace` mode shows only the name field and uses the same expanded editor and character counter.
- **`#textPopoutSheet` (`js/sheets/modalSheets.js`):** Shared expandable editor for Task/Subtask Names (`NAME_MAX`), Descriptions (`DESC_MAX`), and Comments/Replies (`COMMENT_MAX`), displaying a live character counter (`updateCharCount` with `.near` at 85% and `.full` at 100%).
- **`#dtSheet` (`js/sheets/pickerSheet.js`):** Scroll-snap date/time wheel (`role="listbox"`, keyboard arrow/Home/End support) spanning ±90 days around the initial value (`36px` row height, `72px` top/bottom container padding) with `Now`, `+15m`, `+30m`, `+1h`, and `Clear` pills.
- **`#confirmSheet` (`js/sheets/modalSheets.js`):** Promise-based confirmation dialog (`askConfirm(message, okLabel)`) used for deleting tasks, subtasks, categories, comments, and replies.

### Pointer & Keyboard Reordering (`js/dragManager.js`)
- Single-pointer drag guard (`if (activeDrag) return;`) tracks `pointermove`/`pointerup`/`pointercancel`/`blur`, renders a floating `.drop-indicator`, and highlights the active `.subtasks` or `.timeline` drop container (anchoring cleanly to `.section-head` for collapsed sections).
- Edge auto-scroll (`stepAutoScroll()`) runs only when the pointer is within the top/bottom 64px viewport margin.
- `handleKeyboardReorder()` moves categories, tasks, or subtasks up/down by one slot via `ArrowUp`/`ArrowDown` and restores focus to the moved handle.

---

## 6. PWA, Service Worker & Asset Management

- **Cache Strategy (`sw.js`):**
  - On `install`, precaches every path listed in `ASSETS` (under `CACHE_NAME`) and calls `self.skipWaiting()`.
  - On `activate`, cleans up older cache keys and calls `self.clients.claim()`.
  - On `fetch` (same-origin `GET` requests), attempts `fetch(event.request, { cache: "no-store" })`, caches same-origin `200 OK` responses, and falls back to `caches.match(event.request)` when offline.
  - `index.html` listens for `controllerchange` to reload once when a new Service Worker takes control, and logs registration failures via `.catch(...)`.
- **Maintenance Checklist:** Whenever adding, removing, or renaming HTML/CSS/JS modules or active icons, update `ASSETS` in [sw.js](file:///c:/Users/dheer/Desktop/todo/sw.js#L2-L21). `tests/sw.test.js` automatically verifies `ASSETS` completeness.

---

## 7. Security, Accessibility & Style Conventions

- **XSS Prevention:** All dynamic text interpolated into HTML templates (`renderer.js`, `app.js`, `categorySheet.js`, `pickerSheet.js`) MUST pass through `esc()` from `js/utils.js`. Text-only DOM updates use `.textContent`.
- **Concurrency / Double-Tap Guards:** Async confirmation flows (`deletingItem`, `busyAction`, `confirmResolver`/`confirmBusy`) and form submits (`submitLocked`) guard against duplicate triggers with `try`/`finally` lock cleanup.
- **Accessibility:** Interactive trays set `role="dialog" aria-modal="true"`; toggles maintain `aria-expanded`, `aria-checked`, and `aria-pressed`; custom list rows expose `role="button" tabindex="0"` with `Enter`/`Space` handling; `.toast` uses `role="status" aria-live="polite"`; interactive controls expose `:focus-visible` outlines.
- **CSS Conventions (`style.css`):** Theme colors live in `:root` custom properties; the app shell caps desktop width at `430px` (`@media (min-width: 520px)`). Always reuse `.btn`, `.card-group`, `.field-row`, `.field-box`, and `.chip` primitives before introducing new styles.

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
   - Create/edit/delete tasks & subtasks (including schedule boundary validation and 150/1000-char limits).
   - Toggle Reorder layout: verify checkboxes vs. grip handles, drag-and-drop across categories, nesting zero-subtask tasks, promoting subtasks, and `ArrowUp`/`ArrowDown` keyboard reordering.
   - Detail view: expand/collapse >4-line descriptions, verify `FROM`/`TO` duration badges, post comments & replies via `#textPopoutSheet`, toggle likes, confirm comment/reply deletion.
   - Category Manager: create, recolor (preset & custom), and delete category (verify tasks reassign to `Uncategorized`).
