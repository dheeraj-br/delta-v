import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  activateHabitTrackerView,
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

test("currentStreak counts active consecutive done days and breaks on skipped/wont/gaps", () => {
  const today = new Date(2026, 11, 23, 12, 0);
  assert.equal(currentStreak({}, today), 0);

  // Active ending today.
  assert.equal(
    currentStreak(
      {
        "2026-12-21": "done",
        "2026-12-22": true,
        "2026-12-23": "done",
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

test("getMonthStatusCounts aggregates only the active month counts", () => {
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
      },
      dec,
    ),
    { done: 2, skipped: 1, wont: 2 },
  );
});

test("index.html places 'Habit chains' under reorder layout and defines habit views and menus", () => {
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  const reorderIdx = html.indexOf('id="menuReorderBtn"');
  const habitsBtnIdx = html.indexOf('id="menuHabitChainsBtn"');
  const statsBtnIdx = html.indexOf('id="menuStatsBtn"');

  assert.ok(reorderIdx !== -1 && habitsBtnIdx !== -1 && statsBtnIdx !== -1);
  assert.ok(reorderIdx < habitsBtnIdx && habitsBtnIdx < statsBtnIdx);
  assert.match(
    html,
    /id="menuHabitChainsBtn"[\s\S]*?>\s*<span>Habit chains<\/span>\s*<\/button>/,
  );

  for (const id of [
    "habitsView",
    "habitsBackBtn",
    "habitsMenuBtn",
    "habitsList",
    "habitsMenuSheet",
    "closeHabitsMenuSheet",
    "habitsAddBtn",
    "habitDetailView",
    "habitDetailBackBtn",
    "habitDetailTitle",
    "habitDetailMenuBtn",
    "habitTrackerContainer",
    "habitDetailMenuSheet",
    "closeHabitDetailMenuSheet",
    "habitRenameBtn",
    "habitDeleteBtn",
  ]) {
    assert.ok(html.includes(`id="${id}"`), `Missing #${id} in index.html`);
  }
});

test("renderHabitList and dedicated habit tracker isolate each habit and cycle status cleanly", () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  const listContainer = { innerHTML: "" };
  renderHabitList(listContainer);
  assert.match(listContainer.innerHTML, /No habit chains yet/);

  const habitA = createHabit({ name: "Read <20> pages" }).habit;
  const habitB = createHabit({ name: "Workout" }).habit;
  renderHabitList(listContainer);
  assert.match(listContainer.innerHTML, /Read &lt;20&gt; pages/);
  assert.match(listContainer.innerHTML, /Workout/);

  const todayStr = isoDate(new Date());
  cycleHabitDayStatus(habitA.id, todayStr);
  const htmlA = renderHabitTrackerHTML(habitA, new Date());
  const htmlB = renderHabitTrackerHTML(habitB, new Date());
  assert.match(htmlA, /1 done/);
  assert.match(htmlA, /1 day streak/);
  assert.match(htmlB, /0 done/);
  assert.match(htmlB, /0 days streak/);

  // Exercise DOM click handler integration for dedicated tracker container.
  const listeners = new Map();
  const trackerEl = {
    innerHTML: "",
    addEventListener: (type, fn) => listeners.set(type, fn),
  };
  const titleEl = { textContent: "" };
  const elements = new Map([
    ["habitTrackerContainer", trackerEl],
    ["habitDetailTitle", titleEl],
  ]);
  const prevDoc = globalThis.document;
  globalThis.document = {
    getElementById: (id) => elements.get(id) || null,
  };

  try {
    initHabitTrackerView();
    activateHabitTrackerView(habitB.id);
    assert.equal(titleEl.textContent, "Workout");
    assert.match(trackerEl.innerHTML, /0 done/);

    // Simulate clicking today's node in Workout: null -> done -> skipped -> wont.
    const onClick = listeners.get("click");
    const fakeToggle = {
      dataset: { habitToggle: habitB.id, date: todayStr },
    };
    const fakeEvent = {
      target: {
        closest: (sel) => (sel === "[data-habit-toggle]" ? fakeToggle : null),
      },
    };
    onClick(fakeEvent);
    assert.match(trackerEl.innerHTML, /1 done/);
    assert.match(trackerEl.innerHTML, /1 day streak/);

    onClick(fakeEvent);
    assert.match(trackerEl.innerHTML, /1 skipped/);
    assert.match(trackerEl.innerHTML, /0 days streak/);

    onClick(fakeEvent);
    assert.match(trackerEl.innerHTML, /1 won't do/);

    deactivateHabitTrackerView();
    assert.equal(trackerEl.innerHTML, "");
    assert.equal(titleEl.textContent, "");
  } finally {
    globalThis.document = prevDoc;
  }
});
