import assert from "node:assert/strict";
import test from "node:test";
import { renderHomeTileOrder } from "../js/app/helpers.js";
import { DEFAULT_MENU_ITEM_ORDER } from "../js/constants.js";
import {
  buildHomeCountdownsWidgetHTML,
  buildHomeHabitsWidgetHTML,
  buildHomeMementoWidgetHTML,
  buildHomeRoutinesWidgetHTML,
  buildHomeTodoWidgetHTML,
  buildHomeWorkspacesWidgetHTML,
  loadSavedHomeWidgetSlides,
  renderHomeStatsChart,
  renderHomeWidgets,
  restoreHomeWidgetScrollPositions,
  saveHomeWidgetSlide,
} from "../js/homeWidgets.js";
import {
  addCategory,
  addRoutineStep,
  createCountdown,
  createHabit,
  createRoutine,
  createSubtask,
  createTask,
  createWorkspace,
  cycleHabitDayStatus,
  loadState,
  reorderMenuItems,
  setActiveWorkspace,
  setCategoryArchived,
  setReorderMode,
  setSubtaskStatus,
  setTaskStatus,
  setWorkspaceArchived,
  toggleRoutineStepDone,
} from "../js/store.js";

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

function resetStore() {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();
}

test("home To-do list and Workspaces widgets count tasks + subtasks across statuses while excluding archived items", () => {
  resetStore();

  const activeCat = addCategory("Work", "#58b9dc").category;
  const archivedCat = addCategory("Old", "#ff6b78").category;

  const t1 = createTask({ title: "Todo parent", categoryId: activeCat.id }).task;
  const t2 = createTask({ title: "Doing parent", categoryId: activeCat.id }).task;
  setTaskStatus(t2.id, "doing");

  setReorderMode(true);
  const s1 = createSubtask(t1.id, { title: "Done sub" }).sub;
  const s2 = createSubtask(t1.id, { title: "Wont sub" }).sub;
  setSubtaskStatus(t1.id, s1.id, "done");
  setSubtaskStatus(t1.id, s2.id, "wont-do");

  const archTask = createTask({ title: "Archived parent", categoryId: archivedCat.id }).task;
  createSubtask(archTask.id, { title: "Archived sub" });
  setReorderMode(false);
  setCategoryArchived(archivedCat.id, true);

  const todoHtml = buildHomeTodoWidgetHTML();
  assert.match(todoHtml, /class="home-status-pill is-todo"[\s\S]*?>1<\/span>[\s\S]*?>todo<\/span>/);
  assert.match(todoHtml, /class="home-status-pill is-doing"[\s\S]*?>1<\/span>[\s\S]*?>doing<\/span>/);
  assert.match(todoHtml, /class="home-status-pill is-done"[\s\S]*?>1<\/span>[\s\S]*?>done<\/span>/);
  assert.match(todoHtml, /class="home-status-pill is-wont-do"[\s\S]*?>1<\/span>[\s\S]*?>wont do<\/span>/);
  assert.doesNotMatch(todoHtml, /home-status-pill-dot/);

  const ws1 = createWorkspace({ name: "Alpha <WS>" }).workspace;
  const ws2 = createWorkspace({ name: "Beta" }).workspace;
  const wsArch = createWorkspace({ name: "Archived WS" }).workspace;
  setWorkspaceArchived(wsArch.id, true);

  setActiveWorkspace(ws1.id);
  const wt1 = createTask({ title: "WS task 1" }).task;
  setTaskStatus(wt1.id, "done");
  setReorderMode(true);
  const wsSub = createSubtask(wt1.id, { title: "WS sub 1" }).sub;
  setSubtaskStatus(wt1.id, wsSub.id, "doing");
  setReorderMode(false);

  setActiveWorkspace(ws2.id);
  createTask({ title: "WS2 task" });
  setActiveWorkspace(null);

  const wsHtml = buildHomeWorkspacesWidgetHTML();
  assert.match(wsHtml, /data-widget-id="workspaces" data-has-many="true"/);
  assert.match(wsHtml, new RegExp(`data-slide-key="${ws1.id}"`));
  assert.match(wsHtml, new RegExp(`data-slide-key="${ws2.id}"`));
  assert.doesNotMatch(wsHtml, new RegExp(`data-slide-key="${wsArch.id}"`));
  assert.match(wsHtml, /Alpha &lt;WS&gt;/);
  assert.match(wsHtml, /Beta/);
  assert.equal((wsHtml.match(/class="home-widget-dot(?="| )/g) || []).length, 2);
});

test("home Habit chains and Routines widgets render non-editable weekly chains and progress bars", () => {
  resetStore();

  const now = new Date(2026, 11, 31, 10, 0, 0, 0);
  const h1 = createHabit({ name: "Meditate", color: "#58b9dc" }).habit;
  const h2 = createHabit({ name: "Read <Daily>", color: "#e7ee4a" }).habit;
  cycleHabitDayStatus(h1.id, "2026-12-28", "2026-12-31");
  cycleHabitDayStatus(h1.id, "2026-12-31", "2026-12-31");

  const habitsHtml = buildHomeHabitsWidgetHTML(undefined, now);
  assert.match(habitsHtml, /data-widget-id="habits" data-has-many="true"/);
  assert.match(habitsHtml, /Meditate/);
  assert.match(habitsHtml, /Read &lt;Daily&gt;/);
  assert.match(habitsHtml, /habit-week-grid/);
  assert.match(habitsHtml, /habit-chain-node is-readonly/);
  assert.doesNotMatch(habitsHtml, /data-habit-toggle=/);

  const r1 = createRoutine({ title: "Morning <Flow>", createdDate: "2026-12-31" }).routine;
  const r2 = createRoutine({ title: "Night", createdDate: "2026-12-31" }).routine;
  const step1 = addRoutineStep(r1.id, { title: "Stretch" }, now.getTime()).step;
  addRoutineStep(r1.id, { title: "Hydrate" }, now.getTime());
  toggleRoutineStepDone(r1.id, step1.id, true, now.getTime());

  const routinesHtml = buildHomeRoutinesWidgetHTML(undefined, "2026-12-31");
  assert.match(routinesHtml, /data-widget-id="routines" data-has-many="true"/);
  assert.match(routinesHtml, /Morning &lt;Flow&gt;/);
  assert.match(routinesHtml, />1\/2</);
  assert.match(routinesHtml, /home-routine-track/);
  assert.match(routinesHtml, /style="width:50%"/);
  assert.match(routinesHtml, />Night</);
  assert.match(routinesHtml, />0\/0</);
  assert.doesNotMatch(routinesHtml, /home-routine-sub/);
  assert.doesNotMatch(routinesHtml, /Next: Hydrate/);
  assert.doesNotMatch(routinesHtml, /No steps yet/);
  assert.ok(r2.id);
});

test("home Countdowns, Todo list stats, and Memento mori widgets render expected badges, monthly chart, and 4 scales", () => {
  resetStore();

  const now = new Date(2026, 11, 31, 14, 30, 0, 0);
  const cd1 = createCountdown({ title: "Launch <V4>", targetAt: "2027-01-03T18:30" }).countdown;
  const cd2 = createCountdown({ title: "Past Milestone", targetAt: "2026-12-30T10:30" }).countdown;

  const cdHtml = buildHomeCountdownsWidgetHTML(undefined, now.getTime());
  assert.match(cdHtml, /data-widget-id="countdowns" data-has-many="true"/);
  assert.match(cdHtml, new RegExp(`data-slide-key="${cd1.id}"`));
  assert.match(cdHtml, new RegExp(`data-slide-key="${cd2.id}"`));
  assert.match(cdHtml, /Counting Down To/);
  assert.match(cdHtml, /Days since event ended/);
  assert.match(cdHtml, /Launch &lt;V4&gt;/);
  assert.match(cdHtml, /class="home-cd-date"/);
  assert.match(cdHtml, />Days</);
  assert.match(cdHtml, />Hours</);
  assert.match(cdHtml, />Min</);
  assert.match(cdHtml, />Sec</);

  const moriHtml = buildHomeMementoWidgetHTML(now);
  assert.match(moriHtml, /data-widget-id="memento" data-has-many="true"/);
  assert.doesNotMatch(moriHtml, /home-mori-sep/);
  for (const scale of ["day", "week", "month", "year"]) {
    assert.match(moriHtml, new RegExp(`data-slide-key="${scale}"`));
  }
  assert.doesNotMatch(moriHtml, /data-slide-key="life"/);
  assert.equal((moriHtml.match(/class="home-widget-dot(?="| )/g) || []).length, 4);
  // Regression check: day/week/month render live current counts, NOT lifetime totals
  assert.match(moriHtml, /14:30 hours gone/);
  assert.match(moriHtml, /9h 30m left/);
  assert.match(moriHtml, /3 days gone/);
  assert.match(moriHtml, /30 days gone/);
  assert.doesNotMatch(moriHtml, /weeks gone/);

  // Stats monthly SVG chart renders cleanly into #homeStatsSvg
  const prevDoc = globalThis.document;
  createTask({
    title: "Dec task",
    startDue: "2026-12-31T09:00",
    endDue: "2026-12-31T10:00",
    status: "done",
  });
  const attrs = new Map();
  const svgEl = {
    innerHTML: "",
    setAttribute: (k, v) => attrs.set(k, v),
    getBoundingClientRect: () => ({ width: 380, height: 156 }),
  };
  const tagEl = { textContent: "" };
  const doneLegendEl = { textContent: "" };
  const planLegendEl = { textContent: "" };
  globalThis.document = {
    getElementById: (id) =>
      id === "homeStatsSvg"
        ? svgEl
        : id === "homeStatsMonthTag"
          ? tagEl
          : id === "homeStatsDoneLegend"
            ? doneLegendEl
            : id === "homeStatsPlanLegend"
              ? planLegendEl
              : null,
  };
  try {
    renderHomeStatsChart(now);
    assert.equal(attrs.get("viewBox"), "0 0 380 156");
    assert.match(svgEl.innerHTML, /stats-svg-bar is-on-track/);
    assert.match(svgEl.innerHTML, /stats-svg-label/);
    assert.match(doneLegendEl.textContent, /^done \d+\.\d$/);
    assert.match(planLegendEl.textContent, /^plan \d+\.\d$/);
    assert.ok(tagEl.textContent.length > 0);
  } finally {
    globalThis.document = prevDoc;
  }
});

test("home widget scroll positions persist by slide key and restore across reloads", () => {
  resetStore();

  saveHomeWidgetSlide("memento", "month");
  assert.equal(loadSavedHomeWidgetSlides().memento, "month");

  const moriHtml = buildHomeMementoWidgetHTML(new Date(2026, 11, 31, 14, 30, 0, 0));
  // 3rd dot (index 2: month) is marked active directly in markup
  const dotMatches = [...moriHtml.matchAll(/class="home-widget-dot( is-active)?"/g)].map(
    (m) => m[1] || "",
  );
  assert.deepEqual(dotMatches, ["", "", " is-active", ""]);

  const prevDoc = globalThis.document;
  const dots = [0, 1, 2, 3].map(() => {
    const classes = new Set(["home-widget-dot"]);
    return {
      classList: {
        toggle: (n, force) => (force ? classes.add(n) : classes.delete(n)),
        contains: (n) => classes.has(n),
      },
    };
  });
  const slides = ["day", "week", "month", "year"].map((key) => ({
    dataset: { slideKey: key },
  }));
  const pager = {
    dataset: { widgetId: "memento" },
    clientWidth: 160,
    scrollLeft: 0,
    parentElement: {
      querySelectorAll: (sel) => (sel === ".home-widget-dot" ? dots : []),
    },
    querySelectorAll: (sel) =>
      sel === ":scope > .home-widget-slide" ? slides : [],
  };
  const homeView = {
    querySelectorAll: (sel) =>
      sel === ".home-widget-pager[data-widget-id]" ? [pager] : [],
  };
  globalThis.document = {
    getElementById: (id) => (id === "homeView" ? homeView : null),
  };

  try {
    restoreHomeWidgetScrollPositions();
    assert.equal(pager.scrollLeft, 320);
    assert.equal(dots[2].classList.contains("is-active"), true);
    assert.equal(dots[0].classList.contains("is-active"), false);
  } finally {
    globalThis.document = prevDoc;
  }
});

test("renderHomeWidgets binds horizontal scroll handlers that persist active slide immediately", () => {
  resetStore();

  const prevDoc = globalThis.document;
  const listeners = new Map();
  const dots = [0, 1, 2, 3].map(() => {
    const classes = new Set(["home-widget-dot"]);
    return {
      classList: {
        toggle: (n, force) => (force ? classes.add(n) : classes.delete(n)),
        contains: (n) => classes.has(n),
      },
    };
  });
  const slides = ["day", "week", "month", "year"].map((key) => ({
    dataset: { slideKey: key },
  }));
  const pager = {
    dataset: { widgetId: "memento" },
    clientWidth: 160,
    scrollLeft: 0,
    addEventListener: (ev, fn) => listeners.set(ev, fn),
    parentElement: {
      querySelectorAll: (sel) => (sel === ".home-widget-dot" ? dots : []),
    },
    querySelectorAll: (sel) =>
      sel === ":scope > .home-widget-slide" ? slides : [],
  };

  const makeBox = () => ({ innerHTML: "", textContent: "", setAttribute: () => {} });
  const homeView = {
    querySelectorAll: (sel) =>
      sel === ".home-widget-pager[data-widget-id]" ? [pager] : [],
  };
  const boxes = new Map([
    ["homeView", homeView],
    ["homeTodoWidget", makeBox()],
    ["homeWorkspacesWidget", makeBox()],
    ["homeHabitsWidget", makeBox()],
    ["homeRoutinesWidget", makeBox()],
    ["homeStatsSvg", makeBox()],
    ["homeStatsMonthTag", makeBox()],
    ["homeCountdownsWidget", makeBox()],
    ["homeMementoWidget", makeBox()],
  ]);
  globalThis.document = {
    getElementById: (id) => boxes.get(id) || null,
  };

  try {
    renderHomeWidgets(new Date(2026, 11, 31, 14, 30, 0, 0));
    pager.scrollLeft = 320; // scrolled horizontally to slide index 2 ("month")
    listeners.get("scroll")?.();
    assert.equal(loadSavedHomeWidgetSlides().memento, "month");
    assert.equal(dots[2].classList.contains("is-active"), true);
    assert.equal(dots[0].classList.contains("is-active"), false);
  } finally {
    globalThis.document = prevDoc;
  }
});

test("renderHomeTileOrder keeps full-width widgets and 3-column utility row aligned cleanly", () => {
  resetStore();

  const makeTile = (id) => {
    const classes = new Set(["home-tile"]);
    if (id === "export" || id === "import" || id === "storage") {
      classes.add("home-tile-third");
    } else {
      classes.add("home-tile-wide");
    }
    return {
      dataset: { menuId: id },
      classList: {
        add: (n) => classes.add(n),
        remove: (n) => classes.delete(n),
        contains: (n) => classes.has(n),
      },
    };
  };

  const tiles = DEFAULT_MENU_ITEM_ORDER.map(makeTile);
  let appended = [];
  const gridEl = {
    querySelectorAll: (sel) => {
      if (sel === ":scope > .home-tile[data-menu-id]") return tiles;
      if (sel === ".tile-drag-handle") return [];
      return [];
    },
    classList: { toggle: () => {} },
    append: (...els) => {
      appended = els;
    },
  };

  const prevDoc = globalThis.document;
  globalThis.document = {
    getElementById: (id) => (id === "homeTilesGrid" ? gridEl : null),
  };

  try {
    renderHomeTileOrder();
    const exportTile = tiles.find((t) => t.dataset.menuId === "export");
    const importTile = tiles.find((t) => t.dataset.menuId === "import");
    const storageTile = tiles.find((t) => t.dataset.menuId === "storage");
    // Export, import, storage occupy 1 full 3-column row cleanly
    assert.equal(exportTile.classList.contains("home-tile-row-start"), false);
    assert.equal(importTile.classList.contains("home-tile-row-start"), false);
    assert.equal(storageTile.classList.contains("home-tile-row-start"), false);

    // Splitting utility tiles around a full-width tile triggers reorder DOM append cleanly
    reorderMenuItems([
      "export",
      "todo",
      "import",
      "storage",
      "workspaces",
      "routines",
      "habits",
      "countdowns",
      "stats",
      "memento",
    ]);
    renderHomeTileOrder();
    assert.equal(appended.length, DEFAULT_MENU_ITEM_ORDER.length);
    assert.equal(exportTile.classList.contains("home-tile-row-start"), false);
    assert.equal(importTile.classList.contains("home-tile-row-start"), false);
  } finally {
    globalThis.document = prevDoc;
  }
});
