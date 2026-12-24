import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  activateHabitTrackerView,
  addDays,
  currentStreak,
  deactivateHabitTrackerView,
  getMonthStatusCounts,
  initHabitTrackerView,
  isoDate,
  monthCells,
  renderHabitTrackerHTML,
  weekDates,
} from "../js/habits.js";
import { renderHabitList } from "../js/renderer.js";
import {
  createHabit,
  cycleHabitDayStatus,
  loadState,
  setActiveWorkspace,
} from "../js/store.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

test("weekDates and monthCells compute Monday-first calendars accurately", () => {
  // Wednesday Dec 23, 2026 -> Mon Dec 21 .. Sun Dec 27
  assert.deepEqual(weekDates(new Date(2026, 11, 23, 12, 0)), [
    "2026-12-21",
    "2026-12-22",
    "2026-12-23",
    "2026-12-24",
    "2026-12-25",
    "2026-12-26",
    "2026-12-27",
  ]);
  // Sunday Dec 27, 2026 -> same Mon Dec 21 .. Sun Dec 27 week
  assert.deepEqual(weekDates(new Date(2026, 11, 27, 12, 0)), [
    "2026-12-21",
    "2026-12-22",
    "2026-12-23",
    "2026-12-24",
    "2026-12-25",
    "2026-12-26",
    "2026-12-27",
  ]);

  // Dec 2026 starts on Tuesday (1 leading blank) and has 31 days.
  const decCells = monthCells(new Date(2026, 11, 23));
  assert.equal(decCells.length, 32);
  assert.equal(decCells[0], null);
  assert.equal(decCells[1], "2026-12-01");
  assert.equal(decCells[31], "2026-12-31");

  // Leap year Feb 2024 starts on Thursday (3 leading blanks) and has 29 days.
  const febLeapCells = monthCells(new Date(2024, 1, 15));
  assert.equal(febLeapCells.length, 32);
  assert.deepEqual(febLeapCells.slice(0, 3), [null, null, null]);
  assert.equal(febLeapCells[31], "2024-02-29");
});

test("currentStreak counts active consecutive done days and ignores future entries", () => {
  const today = new Date(2026, 11, 23, 12, 0);
  assert.equal(currentStreak({}, today), 0);

  // Active ending today (stray future entry does not break or inflate streak).
  assert.equal(
    currentStreak(
      {
        "2026-12-21": "done",
        "2026-12-22": true,
        "2026-12-23": "done",
        "2026-12-25": "done",
      },
      today,
    ),
    3,
  );

  // Active ending yesterday.
  assert.equal(
    currentStreak(
      {
        "2026-12-20": "done",
        "2026-12-21": "skipped",
        "2026-12-22": "done",
      },
      today,
    ),
    1,
  );

  // Stale streak (latest done 2 days ago) resets to 0.
  assert.equal(
    currentStreak(
      {
        "2026-12-20": "done",
        "2026-12-21": "done",
        "2026-12-22": "wont",
      },
      today,
    ),
    0,
  );
});

test("getMonthStatusCounts aggregates only active month days up through today", () => {
  const dec = new Date(2026, 11, 23);
  assert.deepEqual(
    getMonthStatusCounts(
      {
        "2026-11-30": "done",
        "2026-12-01": "done",
        "2026-12-02": true,
        "2026-12-03": "skipped",
        "2026-12-04": "wont",
        "2026-12-05": "wont",
        "2026-12-28": "done",
      },
      dec,
    ),
    { done: 2, skipped: 1, wont: 2 },
  );
});

test("renderHabitTrackerHTML disables future dates and suppresses month row-wrap links", () => {
  // Dec 2026: Dec 6 is Sunday (row 1 col 7), Dec 7 is Monday (row 2 col 1).
  const anchor = new Date(2026, 11, 10, 12, 0);
  const html = renderHabitTrackerHTML(
    {
      id: "h1",
      name: "Read",
      color: "#10b981",
      done: {
        "2026-12-06": "done",
        "2026-12-07": "done",
        "2026-12-15": "done",
      },
    },
    anchor,
  );

  // Future date Dec 11 and stray Dec 15 render disabled without toggle attributes.
  assert.match(html, /disabled title="Future date" aria-label="2026-12-11: Future date"/);
  assert.match(html, /disabled title="Future date" aria-label="2026-12-15: Future date"/);
  assert.doesNotMatch(html, /data-date="2026-12-11"/);
  assert.match(html, /2 done/);

  // Sunday Dec 6 must not get a right-side stub, and Monday Dec 7 must not get a left-side stub.
  const sunCellMatch = html.match(
    /<div class="habit-chain-cell is-month">([\s\S]*?data-date="2026-12-06"[\s\S]*?)<\/div>/,
  );
  const monCellMatch = html.match(
    /<div class="habit-chain-cell is-month">([\s\S]*?data-date="2026-12-07"[\s\S]*?)<\/div>/,
  );
  assert.ok(sunCellMatch && monCellMatch);
  assert.doesNotMatch(sunCellMatch[1], /habit-link is-right/);
  assert.doesNotMatch(monCellMatch[1], /habit-link is-left/);
});

test("index.html places 'Habit chains' inside main menu with leading icon and omits title from tracker header", () => {
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  const appMenuStart = html.indexOf('id="appMenuSheet"');
  const detailMenuStart = html.indexOf('id="detailMenuSheet"');
  const habitsBtnIdx = html.indexOf('id="menuHabitChainsBtn"');
  const statsBtnIdx = html.indexOf('id="menuStatsBtn"');

  assert.ok(
    appMenuStart !== -1 &&
      detailMenuStart !== -1 &&
      habitsBtnIdx !== -1 &&
      statsBtnIdx !== -1,
  );
  assert.ok(
    appMenuStart < habitsBtnIdx &&
      habitsBtnIdx < statsBtnIdx &&
      statsBtnIdx < detailMenuStart,
  );
  assert.match(
    html,
    /id="menuHabitChainsBtn"[\s\S]*?>\s*<svg\b[\s\S]*?<\/svg>\s*<span>Habit chains<\/span>\s*<\/button>/,
  );

  for (const removedId of [
    "habitsMenuBtn",
    "habitsMenuSheet",
    "closeHabitsMenuSheet",
  ]) {
    assert.equal(
      html.includes(`id="${removedId}"`),
      false,
      `Unexpected #${removedId} in index.html`,
    );
  }

  for (const id of [
    "habitsView",
    "habitsBackBtn",
    "habitsAddBtn",
    "habitsList",
    "habitDetailView",
    "habitDetailBackBtn",
    "habitDetailMenuBtn",
    "habitTrackerContainer",
    "habitDetailMenuSheet",
    "closeHabitDetailMenuSheet",
    "habitRenameBtn",
    "habitDeleteBtn",
  ]) {
    assert.ok(html.includes(`id="${id}"`), `Missing #${id} in index.html`);
  }
  assert.equal(html.includes('id="habitDetailTitle"'), false);
});

test("renderHabitList and dedicated habit tracker isolate each habit, block future taps, and preserve focus", () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  const listContainer = { innerHTML: "" };
  renderHabitList(listContainer);
  assert.match(listContainer.innerHTML, /No habit chains yet\. Tap <strong>\+<\/strong>/);

  const habitA = createHabit({ name: "Read <20> pages" }).habit;
  const habitB = createHabit({ name: "Workout" }).habit;
  renderHabitList(listContainer);
  assert.match(listContainer.innerHTML, /Read &lt;20&gt; pages/);
  assert.match(listContainer.innerHTML, /Workout/);
  assert.match(listContainer.innerHTML, /class="workspace-card habit-card"/);
  assert.match(listContainer.innerHTML, /class="workspace-card-open"/);
  assert.match(listContainer.innerHTML, /class="drag-handle card-drag-handle habit-drag-handle"/);

  const now = new Date();
  const todayStr = isoDate(now);
  const tomorrowStr = isoDate(addDays(now, 1));
  cycleHabitDayStatus(habitA.id, todayStr, todayStr);
  const htmlA = renderHabitTrackerHTML(habitA, now);
  const htmlB = renderHabitTrackerHTML(habitB, now);
  assert.match(htmlA, /1 done/);
  assert.match(htmlA, /1 day streak/);
  assert.match(htmlB, /0 done/);
  assert.match(htmlB, /0 days streak/);

  let focusedSelector = null;
  const listeners = new Map();
  const fakeTodayNode = {
    dataset: { habitToggle: habitB.id, date: todayStr, grid: "week" },
    disabled: false,
  };
  const trackerEl = {
    innerHTML: "",
    addEventListener: (type, fn) => listeners.set(type, fn),
    contains: (el) => el === fakeTodayNode,
    querySelector: (selector) => ({
      focus: () => {
        focusedSelector = selector;
      },
    }),
  };
  const elements = new Map([["habitTrackerContainer", trackerEl]]);
  const prevDoc = globalThis.document;
  globalThis.document = {
    hidden: false,
    activeElement: fakeTodayNode,
    getElementById: (id) => elements.get(id) || null,
    addEventListener: () => {},
  };

  try {
    initHabitTrackerView();
    activateHabitTrackerView(habitB.id);
    assert.match(trackerEl.innerHTML, /0 done/);

    const onClick = listeners.get("click");
    const todayEvent = {
      target: {
        closest: (sel) => (sel === "[data-habit-toggle]" ? fakeTodayNode : null),
      },
    };
    onClick(todayEvent);
    assert.match(trackerEl.innerHTML, /1 done/);
    assert.match(trackerEl.innerHTML, /1 day streak/);
    assert.equal(
      focusedSelector,
      `[data-habit-toggle][data-grid="week"][data-date="${todayStr}"]`,
    );

    onClick(todayEvent);
    assert.match(trackerEl.innerHTML, /1 skipped/);
    assert.match(trackerEl.innerHTML, /0 days streak/);

    onClick(todayEvent);
    assert.match(trackerEl.innerHTML, /1 won't do/);

    // Future date clicks are ignored even if dispatched programmatically.
    onClick({
      target: {
        closest: () => ({
          dataset: { habitToggle: habitB.id, date: tomorrowStr, grid: "week" },
          disabled: false,
        }),
      },
    });
    assert.match(trackerEl.innerHTML, /1 won't do/);

    deactivateHabitTrackerView();
    assert.equal(trackerEl.innerHTML, "");
  } finally {
    globalThis.document = prevDoc;
  }
});
