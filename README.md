# delta-v Version 2027

An offline-first, pure OLED mobile-frame Progressive Web App (PWA) for organizing tasks, workspaces, routine cards, habit chains, countdowns, life-progress timelines, statistics, and optional BYOK Gemini AI task reviews.

## Highlights

- **Narrow Mobile Frame Everywhere**: Preserves a focused `430px` mobile screen layout centered on tablets and desktops (`>= 520px`), with self-hosted **Inter** variable fonts in `fonts/` for consistent typography online and offline.
- **Home Tile Launcher (`#`)**: Rearrangeable quick-access tiles persisted via `localStorage`, plus backup export/import and a live storage footprint meter.
- **To-do List & Segregated Workspaces**: Categories (including duplicate category names resolved by ID, WIP limits, custom colors, and archiving), tasks & subtasks (`to-do` → `doing` → `done` → `wont-do`), due countdowns, collapsible descriptions, drag-and-drop / keyboard reordering, and nested comment/reply threads.
- **Habit Chains & Routine Cards**: Interactive monthly/weekly habit chain grids (`done` / `skipped` / `wont`), daily reset routine cards with distraction-free Focus Mode, and per-card completion history calendars.
- **Statistics, Countdowns & Memento Mori**: Daily/weekly/monthly charts over active & archived tasks, live countdown timers, and configurable life-scale progress bars.
- **BYOK Gemini AI (`Review`, `Ask`, `Describe`, `#ai-key`)**: Dedicated Gemini API key, model & usage screen with Free-tier models first (default `gemini-helium`), Paid-tier models marked `[Paid tier]` and selectable, live `Refresh`, daily RPD quota estimator, and AI data preview; stored strictly locally in your browser (excluded from JSON backups).

## Project Structure

```text
.
├── css/                  # Modular stylesheets (tokens, base, shell, home, lists, views, sheets)
├── fonts/                # Self-hosted Inter variable WOFF2 fonts & license
├── images/               # App favicon, PWA icons, and brand assets
├── js/
│   ├── app/              # Coordinator split: helpers, detailView, router, bindings
│   ├── sheets/           # Slide-down tray/modal controllers
│   ├── store/            # State persistence split: state, categories, tasks, workspaces, trackers, backup, reviewSnapshot
│   ├── ai.js             # Gemini v1 Interactions client, model catalog & tier sorting, usage tracker
│   ├── aiSettings.js     # Dedicated Gemini API key, model selector & quota screen controller
│   ├── app.js            # App bootstrap and detail-view re-exports
│   ├── cards.js          # Routine Cards overview, focus mode & history
│   ├── constants.js      # Storage keys, limits, Gemini model lists, icons
│   ├── countdowns.js     # Countdowns list & live tick formatting
│   ├── dragManager.js    # Pointer & 1D/2D keyboard reordering controller
│   ├── habits.js         # Habit chain math & calendar grid renderer
│   ├── memento.js        # Memento mori life/year/month/week/day progress bars
│   ├── renderer.js       # List, archived category, workspace & habit HTML builders
│   ├── review.js         # Two-tab Ask & Weekly AI Review UI
│   ├── stats.js          # SVG daily/weekly/monthly statistics renderer
│   ├── store.js          # Public store API barrel
│   └── utils.js          # Pure utilities (escaping, normalization, dates, validation, motion)
├── tests/                # Node native test runner suite
├── index.html            # Single-page shell with view sections and tray markup
├── manifest.webmanifest  # Standalone PWA manifest
├── script.js             # ES module entrypoint & Service Worker registration
├── sw.js                 # Network-first caching Service Worker with offline precache
├── DEVELOPER.md          # Detailed architecture, schemas & routing reference
└── package.json          # Syntax check & test scripts
```

## Development & Verification

This app uses zero build steps and zero runtime dependencies (`ES2022+` modules). Serve it over any local HTTP server (for example `npx serve .` or `python -m http.server`) because browsers require HTTP(S) for ES modules and Service Workers.

Run the full syntax check and test suite using Node 20+:

```sh
npm run check
```

Individual commands:

```sh
npm run check:syntax   # Run `node --check` on every JS file
npm test               # Execute all tests in `tests/*.test.js`
```
