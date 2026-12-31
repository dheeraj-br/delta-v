import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { TASKS_STORAGE_KEY } from "../js/constants.js";
import {
  activateStatsView,
  buildDailyStats,
  buildDayBuckets,
  buildMonthlyStats,
  classifyCompletion,
  deactivateStatsView,
  getItemDaySpan,
  initStatsView,
  refreshStatsView,
  shouldShowMonthlyLabel,
} from "../js/stats.js";
import {
  addRoutineStep,
  createRoutine,
  createTask,
  getRoutines,
  loadState,
  setActiveWorkspace,
  toggleRoutineStepDone,
  toggleTaskDone,
} from "../js/store.js";
import { toLocalInput } from "../js/utils.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("getItemDaySpan excludes missing/invalid dates and normalizes single & multi-day spans", () => {
  assert.equal(getItemDaySpan(null), null);
  assert.equal(getItemDaySpan({ startDue: "", endDue: "" }), null);
  assert.equal(
    getItemDaySpan({ startDue: "bad", endDue: "2026-02-31T10:00" }),
    null,
  );

  assert.deepEqual(
    getItemDaySpan({ startDue: "2026-12-23T09:00", endDue: "" }),
    { startDay: "2026-12-23", endDay: "2026-12-23" },
  );
  assert.deepEqual(
    getItemDaySpan({ startDue: "", endDue: "2026-12-23T18:00" }),
    { startDay: "2026-12-23", endDay: "2026-12-23" },
  );
  assert.deepEqual(
    getItemDaySpan({
      startDue: "2026-12-20T09:00",
      endDue: "2026-12-23T18:00",
    }),
    { startDay: "2026-12-20", endDay: "2026-12-23" },
  );
  assert.deepEqual(
    getItemDaySpan({
      startDue: "2026-12-24T09:00",
      endDue: "2026-12-22T09:00",
    }),
    { startDay: "2026-12-22", endDay: "2026-12-24" },
  );
});

test("buildDayBuckets counts tasks and subtasks across every spanned day and excludes dateless items", () => {
  const days = [
    "2026-12-20",
    "2026-12-21",
    "2026-12-22",
    "2026-12-23",
  ];
  const tasks = [
    {
      id: "no-date",
      done: true,
      startDue: "",
      endDue: "",
      subs: [
        { id: "sub-no-date", done: true, startDue: "", endDue: "" },
        {
          id: "sub-with-date",
          done: true,
          startDue: "2026-12-22T08:00",
          endDue: "",
        },
      ],
    },
    {
      id: "multi-day",
      done: false,
      startDue: "2026-12-18T09:00",
      endDue: "2026-12-22T17:00",
      subs: [
        {
          id: "sub-multi",
          done: true,
          startDue: "2026-12-21T10:00",
          endDue: "2026-12-22T12:00",
        },
        { id: "sub-undated", done: false, startDue: "", endDue: "" },
      ],
    },
    {
      id: "single-day-done",
      done: true,
      startDue: "",
      endDue: "2026-12-23T11:00",
      subs: [],
    },
    {
      id: "out-of-window",
      done: true,
      startDue: "2026-12-25T09:00",
      endDue: "2026-12-26T09:00",
      subs: [],
    },
  ];

  const buckets = buildDayBuckets(tasks, days);
  assert.deepEqual(buckets.get("2026-12-20"), { planned: 1, done: 0 });
  assert.deepEqual(buckets.get("2026-12-21"), { planned: 2, done: 1 });
  assert.deepEqual(buckets.get("2026-12-22"), { planned: 3, done: 2 });
  assert.deepEqual(buckets.get("2026-12-23"), { planned: 1, done: 1 });
});

test("buildDailyStats produces 7-day rolling series newest-first and accurate weekly averages", () => {
  const now = new Date(2026, 11, 23, 14, 0, 0, 0); // Wed Dec 23 2026
  const empty = buildDailyStats([], now);
  assert.equal(empty.items.length, 7);
  assert.equal(empty.items[0].dayStr, "2026-12-23");
  assert.equal(empty.items[0].isToday, true);
  assert.equal(empty.items[6].dayStr, "2026-12-17");
  assert.equal(empty.items[6].isToday, false);
  assert.equal(empty.avgDone, 0);
  assert.equal(empty.avgPlanned, 0);
  assert.equal(empty.maxVal, 1);

  const tasks = [
    {
      id: "t1",
      done: true,
      startDue: "2026-12-21T09:00",
      endDue: "2026-12-23T17:00",
      subs: [
        {
          id: "s1",
          done: false,
          startDue: "2026-12-23T10:00",
          endDue: "2026-12-23T12:00",
        },
      ],
    },
    {
      id: "t2",
      done: true,
      startDue: "",
      endDue: "",
      subs: [],
    },
  ];

  const stats = buildDailyStats(tasks, now);
  assert.equal(stats.items[0].planned, 2);
  assert.equal(stats.items[0].done, 1);
  assert.equal(stats.items[1].planned, 1);
  assert.equal(stats.items[1].done, 1);
  assert.equal(stats.items[2].planned, 1);
  assert.equal(stats.items[2].done, 1);
  assert.equal(stats.items[3].planned, 0);
  // 3 scheduled days in the 7-day window: (2 + 1 + 1) / 3 planned, (1 + 1 + 1) / 3 done
  assert.equal(stats.avgPlanned, 4 / 3);
  assert.equal(stats.avgDone, 1);
  assert.equal(stats.maxVal, 2);
});

test("buildMonthlyStats covers exact month lengths including leap years and active-day monthly averages", () => {
  const febLeap = buildMonthlyStats([], new Date(2024, 1, 15, 12, 0, 0, 0));
  assert.equal(febLeap.items.length, 29);
  assert.equal(febLeap.items[14].isToday, true);

  const febCommon = buildMonthlyStats([], new Date(2026, 1, 10, 12, 0, 0, 0));
  assert.equal(febCommon.items.length, 28);

  const decNow = new Date(2026, 11, 23, 18, 0, 0, 0);
  const decStats = buildMonthlyStats(
    [
      {
        id: "m1",
        done: true,
        startDue: "2026-12-01T08:00",
        endDue: "2026-12-03T18:00",
        subs: [],
      },
      {
        id: "m2",
        done: false,
        startDue: "2026-12-23T09:00",
        endDue: "",
        subs: [],
      },
      {
        id: "m3-future-planned",
        done: false,
        startDue: "2026-12-28T09:00",
        endDue: "",
        subs: [],
      },
      {
        id: "m4-future-done-early",
        done: true,
        startDue: "2026-12-30T09:00",
        endDue: "",
        subs: [],
      },
    ],
    decNow,
  );

  assert.equal(decStats.items.length, 31);
  assert.equal(decStats.todayDay, 23);
  assert.equal(decStats.items[0].planned, 1);
  assert.equal(decStats.items[0].done, 1);
  assert.equal(decStats.items[2].planned, 1);
  assert.equal(decStats.items[2].done, 1);
  assert.equal(decStats.items[22].isToday, true);
  assert.equal(decStats.items[22].planned, 1);
  assert.equal(decStats.items[22].done, 0);
  // Planned across 6 scheduled days (Dec 1, 2, 3, 23, 28, 30): 6 / 6 = 1
  assert.equal(decStats.avgPlanned, 1);
  // Done across 5 elapsed/early-completed scheduled days (Dec 1, 2, 3, 23, 30): 4 / 5
  assert.equal(decStats.avgDone, 4 / 5);
});

test("classifyCompletion maps completion ratios to accurate bands and deltas", () => {
  assert.deepEqual(classifyCompletion(0, 0), { band: "on-track", deltaPct: 0 });
  assert.deepEqual(classifyCompletion(5, 5), { band: "on-track", deltaPct: 0 });
  assert.deepEqual(classifyCompletion(6, 5), { band: "on-track", deltaPct: 20 });
  assert.deepEqual(classifyCompletion(3, 6), { band: "caution", deltaPct: -50 });
  assert.deepEqual(classifyCompletion(1, 4), { band: "warning", deltaPct: -75 });
  assert.deepEqual(classifyCompletion(1, 5), { band: "critical", deltaPct: -80 });
  assert.deepEqual(classifyCompletion(0, 4), { band: "critical", deltaPct: -100 });
});

test("shouldShowMonthlyLabel spaces narrow-screen x-axis ticks cleanly around today", () => {
  assert.equal(shouldShowMonthlyLabel(22, 21, 23, 640), true);
  assert.equal(shouldShowMonthlyLabel(22, 21, 22, 380), true);
  assert.equal(shouldShowMonthlyLabel(21, 20, 22, 380), false);
  assert.equal(shouldShowMonthlyLabel(23, 22, 22, 380), false);
  assert.equal(shouldShowMonthlyLabel(19, 18, 22, 380), true);
});

test("index.html places 'Todo list stats' inside home tile grid with leading icon and defines statsView elements", () => {
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  const homeStart = html.indexOf('id="homeView"');
  const listStart = html.indexOf('id="listView"');
  const statsBtnIdx = html.indexOf('id="menuStatsBtn"');
  const workspacesBtnIdx = html.indexOf('id="menuWorkspacesBtn"');

  assert.ok(
    homeStart !== -1 &&
      listStart !== -1 &&
      statsBtnIdx !== -1 &&
      workspacesBtnIdx !== -1,
  );
  assert.ok(
    homeStart < workspacesBtnIdx &&
      workspacesBtnIdx < statsBtnIdx &&
      statsBtnIdx < listStart,
  );
  assert.match(
    html,
    /id="menuStatsBtn"[\s\S]*?<svg\b[\s\S]*?<\/svg>[\s\S]*?<span class="home-tile-label">Todo list stats<\/span>/,
  );

  for (const id of [
    "statsView",
    "statsBackBtn",
    "statsDailyLegend",
    "statsDailyDoneLegend",
    "statsDailyPlanLegend",
    "statsDailyList",
    "statsMonthlyLegend",
    "statsMonthlyDoneLegend",
    "statsMonthlyPlanLegend",
    "statsMonthlyReadout",
    "statsMonthlySvg",
  ]) {
    assert.ok(html.includes(`id="${id}"`), `Missing #${id} in index.html`);
  }

  const statsViewStart = html.indexOf('id="statsView"');
  const statsBodyStart = html.indexOf('class="stats-body"', statsViewStart);
  const statsHeaderHtml = html.slice(statsViewStart, statsBodyStart);
  assert.doesNotMatch(statsHeaderHtml, /Todo list stats/i);
});

test("stats view renders daily/monthly DOM, excludes undated tasks, and toggles monthly readout on tap", () => {
  const makeClassList = () => {
    const set = new Set();
    return {
      add: (...cls) => cls.forEach((c) => set.add(c)),
      remove: (...cls) => cls.forEach((c) => set.delete(c)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (set.has(c)) set.delete(c);
          else set.add(c);
        } else if (force) set.add(c);
        else set.delete(c);
      },
      contains: (c) => set.has(c),
    };
  };

  const createEl = () => {
    const listeners = new Map();
    const attrs = new Map();
    return {
      textContent: "",
      innerHTML: "",
      classList: makeClassList(),
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      getBoundingClientRect: () => ({ width: 380, height: 224 }),
      addEventListener: (type, fn) => listeners.set(type, fn),
      querySelector: () => null,
      dispatch: (type, event) => listeners.get(type)?.(event),
    };
  };

  const elements = new Map([
    ["statsDailyList", createEl()],
    ["statsDailyDoneLegend", createEl()],
    ["statsDailyPlanLegend", createEl()],
    ["statsMonthlyLegend", createEl()],
    ["statsMonthlyDoneLegend", createEl()],
    ["statsMonthlyPlanLegend", createEl()],
    ["statsMonthlyReadout", createEl()],
    ["statsMonthlySvg", createEl()],
  ]);
  elements.get("statsMonthlyReadout").classList.add("hidden");

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevStorage = globalThis.localStorage;
  const storageMap = new Map();

  globalThis.document = {
    getElementById: (id) => elements.get(id) || null,
  };
  globalThis.window = {
    addEventListener: () => {},
  };
  globalThis.localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };

  try {
    setActiveWorkspace(null);
    loadState();

    const now = new Date();
    const todayNoon = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      12,
      0,
      0,
      0,
    ).getTime();
    const todayStamp = toLocalInput(todayNoon);

    initStatsView();
    activateStatsView();

    // When there are zero scheduled or done tasks, reference lines stay hidden.
    assert.equal(elements.get("statsDailyDoneLegend").textContent, "done 0.0");
    assert.equal(elements.get("statsDailyPlanLegend").textContent, "plan 0.0");
    assert.doesNotMatch(elements.get("statsDailyList").innerHTML, /stats-avg-line/);
    assert.doesNotMatch(elements.get("statsMonthlySvg").innerHTML, /stats-svg-avg-done/);
    assert.doesNotMatch(elements.get("statsMonthlySvg").innerHTML, /stats-svg-avg-plan/);

    const dated = createTask({
      title: "Scheduled task",
      category: "Uncategorized",
      startDue: todayStamp,
      endDue: todayStamp,
      description: "",
    });
    assert.equal(dated.ok, true);
    toggleTaskDone(dated.task.id, true);

    const undated = createTask({
      title: "Undated task",
      category: "Uncategorized",
      startDue: "",
      endDue: "",
      description: "",
      done: true,
    });
    assert.equal(undated.ok, true);

    const toggledDoneUndated = createTask({
      title: "Toggled done undated task",
      category: "Uncategorized",
      startDue: "",
      endDue: "",
      description: "",
    });
    assert.equal(toggledDoneUndated.ok, true);

    activateStatsView();

    assert.equal(elements.get("statsDailyDoneLegend").textContent, "done 1.0");
    assert.equal(elements.get("statsDailyPlanLegend").textContent, "plan 1.0");
    assert.equal(elements.get("statsMonthlyDoneLegend").textContent, "done 1.0");
    assert.equal(elements.get("statsMonthlyPlanLegend").textContent, "plan 1.0");

    const dailyHtml = elements.get("statsDailyList").innerHTML;
    assert.match(dailyHtml, /plan 1 · act 1/);
    assert.doesNotMatch(dailyHtml, /plan 2/);
    assert.match(dailyHtml, /stats-avg-line is-plan/);
    assert.match(dailyHtml, /stats-avg-line is-done/);

    const svgEl = elements.get("statsMonthlySvg");
    const todayIdx = now.getDate() - 1;
    assert.match(svgEl.innerHTML, new RegExp(`data-m-idx="${todayIdx}"`));
    assert.match(svgEl.innerHTML, /stats-svg-avg-plan/);
    assert.match(svgEl.innerHTML, /stats-svg-avg-done/);

    // Simulate tapping today's bar group in Monthly SVG.
    svgEl.dispatch("click", {
      target: {
        closest: () => ({ dataset: { mIdx: String(todayIdx) } }),
      },
    });
    assert.equal(
      elements.get("statsMonthlyLegend").classList.contains("hidden"),
      true,
    );
    assert.equal(
      elements.get("statsMonthlyReadout").classList.contains("hidden"),
      false,
    );
    assert.equal(
      elements.get("statsMonthlyReadout").textContent,
      "1 planned vs 1 actual",
    );

    // Tapping the same bar again restores the Monthly average legend pill.
    svgEl.dispatch("click", {
      target: {
        closest: () => ({ dataset: { mIdx: String(todayIdx) } }),
      },
    });
    assert.equal(
      elements.get("statsMonthlyLegend").classList.contains("hidden"),
      false,
    );
    assert.equal(
      elements.get("statsMonthlyReadout").classList.contains("hidden"),
      true,
    );

    // Updating a task to not done hides only the done average line while keeping the plan line.
    toggleTaskDone(dated.task.id, false);
    refreshStatsView();
    assert.equal(elements.get("statsDailyDoneLegend").textContent, "done 0.0");
    assert.equal(elements.get("statsDailyPlanLegend").textContent, "plan 1.0");
    assert.match(elements.get("statsDailyList").innerHTML, /stats-avg-line is-plan/);
    assert.doesNotMatch(elements.get("statsDailyList").innerHTML, /stats-avg-line is-done/);
    assert.match(svgEl.innerHTML, /stats-svg-avg-plan/);
    assert.doesNotMatch(svgEl.innerHTML, /stats-svg-avg-done/);

    // Marking an undated task done adds today's endDue and includes it in today's stats.
    toggleTaskDone(toggledDoneUndated.task.id, true);
    assert.ok(toggledDoneUndated.task.endDue);
    refreshStatsView();
    assert.equal(elements.get("statsDailyDoneLegend").textContent, "done 1.0");
    assert.equal(elements.get("statsDailyPlanLegend").textContent, "plan 2.0");
    assert.match(elements.get("statsDailyList").innerHTML, /plan 2 · act 1/);

    deactivateStatsView();
    assert.equal(storageMap.has(TASKS_STORAGE_KEY), true);
  } finally {
    deactivateStatsView();
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.localStorage = prevStorage;
  }
});

test("stats aggregation counts completed live routine steps today and historical step completions on past days", () => {
  const prevStorage = globalThis.localStorage;
  const storageMap = new Map();
  globalThis.localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };

  try {
    setActiveWorkspace(null);
    loadState();

    const day1Ms = new Date(2026, 11, 23, 9, 0, 0, 0).getTime();
    const day2Ms = new Date(2026, 11, 24, 9, 0, 0, 0).getTime();
    const day3Date = new Date(2026, 11, 25, 12, 0, 0, 0);
    const day3Ms = day3Date.getTime();

    const r1 = createRoutine({ title: "Daily Routine" }, day1Ms).routine;

    // Dec 23: step 1 created & completed.
    const s1 = addRoutineStep(r1.id, { title: "Hydrate", description: "Water" }, day1Ms).step;
    toggleRoutineStepDone(r1.id, s1.id, true, day1Ms);

    // Dec 24: step 2 added on Dec 24; both s1 and s2 completed on Dec 24.
    const s2 = addRoutineStep(r1.id, { title: "Walk", description: "15m" }, day2Ms).step;
    toggleRoutineStepDone(r1.id, s1.id, true, day2Ms);
    toggleRoutineStepDone(r1.id, s2.id, true, day2Ms);

    // Dec 25: brand-new step 3 added on Dec 25; s1 & s3 completed, s2 undone.
    // Days before Dec 25 must stay neutral for s3 (not counted as missed on Dec 23/24).
    const s3 = addRoutineStep(r1.id, { title: "Journal", description: "Night" }, day3Ms).step;
    toggleRoutineStepDone(r1.id, s1.id, true, day3Ms);
    toggleRoutineStepDone(r1.id, s3.id, true, day3Ms);

    const dailyWithoutRoutines = buildDailyStats([], day3Date, undefined);
    assert.equal(dailyWithoutRoutines.items[0].done, 0);

    const routinesList = getRoutines();
    const daily = buildDailyStats([], day3Date, routinesList);
    assert.equal(daily.items[0].dayStr, "2026-12-25");
    assert.equal(daily.items[0].planned, 3);
    assert.equal(daily.items[0].done, 2);
    assert.equal(daily.items[1].dayStr, "2026-12-24");
    assert.equal(daily.items[1].planned, 2);
    assert.equal(daily.items[1].done, 2);
    assert.equal(daily.items[2].dayStr, "2026-12-23");
    assert.equal(daily.items[2].planned, 1);
    assert.equal(daily.items[2].done, 1);
    assert.equal(daily.items[3].dayStr, "2026-12-22");
    assert.equal(daily.items[3].planned, 0);
    assert.equal(daily.items[3].done, 0);

    // Undoing a step keeps Todo List Stats done count in sync immediately.
    toggleRoutineStepDone(r1.id, s3.id, false, day3Ms);
    const syncedDaily = buildDailyStats([], day3Date, getRoutines());
    assert.equal(syncedDaily.items[0].planned, 3);
    assert.equal(syncedDaily.items[0].done, 1);

    // Monthly view also leaves days before createdDate and future days neutral.
    const monthly = buildMonthlyStats([], day3Date, getRoutines());
    assert.equal(monthly.items[21].planned, 0); // Dec 22
    assert.equal(monthly.items[22].planned, 1); // Dec 23
    assert.equal(monthly.items[22].done, 1);
    assert.equal(monthly.items[23].planned, 2); // Dec 24
    assert.equal(monthly.items[23].done, 2);
    assert.equal(monthly.items[24].planned, 3); // Dec 25
    assert.equal(monthly.items[24].done, 1);
    assert.equal(monthly.items[25].planned, 0); // Dec 26 (future)
    assert.equal(monthly.items[25].done, 0);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test("daily stats section includes top and bottom padding around dates", () => {
  const css = fs.readFileSync(path.join(rootDir, "css", "views.css"), "utf8");
  const dailyListBlock = css.match(/\.stats-daily-list\s*\{[\s\S]*?\}/)?.[0] || "";
  const overlayBlock = css.match(/\.stats-daily-overlay\s*\{[\s\S]*?\}/)?.[0] || "";
  assert.match(dailyListBlock, /padding:\s*12px\s+0/);
  assert.match(overlayBlock, /padding:\s*12px\s+15px/);
});
