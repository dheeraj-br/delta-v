# Delta-V Version 3.0

**delta-v** is a zero-dependency, offline-capable Progressive Web App (PWA) for managing categorized tasks and subtasks alongside segregated workspaces, habit chains, bidirectional countdowns, completion analytics, and a Memento mori life timeline.

## Features

- **Tasks & Subtasks:** Status cycling (`to-do`, `doing`, `done`, `wont do`), optional start/end schedules with parent-subtask bound validation, collapsible descriptions, and threaded comments/replies with likes.
- **Categories & Limits:** Custom color-coded categories with optional combined item caps (tasks + subtasks) and a reserved `Uncategorized` fallback.
- **Reorder Layout Mode:** Pointer drag-and-drop and `ArrowUp`/`ArrowDown` keyboard reordering for categories, tasks, and subtasks—including cross-category moves, task-to-subtask nesting, and subtask promotion.
- **Workspaces:** Segregated task lists with independent tasks, categories, collapsed states, and reorder mode.
- **Routine Cards & History:** Minimalist daily card checklist with single-card focus mode (`Previous`/`Next`/`Done`), automatic exact-midnight reset, archived daily history snapshots, and stats integration.
- **Habit Chains:** Monthly calendar and weekly streak views supporting `done`, `skipped`, and `won't do` states with automatic midnight rollover.
- **Countdowns:** Live 1-second bidirectional timers classifying upcoming, happening-now, and elapsed events.
- **Todo List Stats:** Rolling 7-day horizontal bars and interactive monthly SVG column chart comparing planned vs. completed tasks.
- **Memento Mori:** Live minute-synced day, week, month, year, and life expectancy progress bars with customizable birth year and expectancy.
- **Offline & Portable:** Local-first persistence in `localStorage`, network-first Service Worker precaching (`sw.js`), and full JSON backup export/import.

## Project Structure

```text
todo/
├── index.html             # App shell, views, and shared modal trays
├── style.css              # OLED design tokens, mobile-first layout, and view/sheet styles
├── script.js              # ES module bootstrap entry point
├── sw.js                  # Service Worker (app shell precache + network-first fetch)
├── manifest.webmanifest   # PWA install manifest
├── README.md              # Project overview and usage
├── DEVELOPER.md           # Architecture, schemas, invariants, and maintenance guide
├── images/                # Icons and branding assets
├── js/                    # Core modules, store, views, and sheets controllers
└── tests/                 # Built-in Node test suite (`node --test`)
```

## Running Locally

Serve the directory over HTTP (ES modules and Service Workers require an HTTP origin rather than `file://`):

```powershell
# Python 3 static server
python -m http.server 8080

# or Node
npx --yes serve .
```

## Verification

```powershell
# Syntax-check all JavaScript modules
Get-ChildItem -Path . -Recurse -Include *.js | ForEach-Object { node --check $_.FullName; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }

# Run automated test suite
node --test
```

For full architecture diagrams, `localStorage` schemas, domain invariants, and CSS conventions, see [DEVELOPER.md](./DEVELOPER.md).
