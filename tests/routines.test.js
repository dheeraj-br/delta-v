import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ROUTINES_STORAGE_KEY } from "../js/constants.js";
import {
  renderRoutineHistoryTrackerHTML,
  renderRoutineStepHistoryTrackerHTML,
} from "../js/habits.js";
import {
  activateRoutineHistoryView,
  activateRoutineRunnerView,
  activateRoutinesOverviewView,
  buildRoutineAllStepsHistoryHTML,
  buildRoutineQueueHTML,
  buildRoutinesOverviewHTML,
  deactivateRoutinesView,
  initRoutinesView,
} from "../js/routines.js";
import { initModalSheets } from "../js/sheets/modalSheets.js";
import {
  initRoutineSheet,
  openAddRoutineSheet,
  openEditRoutineStepSheet,
  openRenameRoutineSheet,
} from "../js/sheets/routineSheet.js";
import { closeAllTrays } from "../js/sheets/trayManager.js";
import {
  addRoutineStep,
  createRoutine,
  deleteRoutine,
  deleteRoutineStep,
  exportState,
  getRoutineById,
  getRoutineProgressForDate,
  getRoutines,
  importState,
  isRoutineStepDoneOnDate,
  loadState,
  reorderRoutineSteps,
  reorderRoutines,
  resetRoutineTodayProgress,
  setActiveWorkspace,
  setRoutineSessionState,
  toggleRoutineStepDone,
  updateRoutine,
  updateRoutineStep,
} from "../js/store.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  let failKey = null;
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      if (failKey && key === failKey) throw new Error("quota exceeded");
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    setFailKey(key) {
      failKey = key;
    },
  };
}

function resetStore(initial = {}) {
  const storage = createMemoryStorage(initial);
  globalThis.localStorage = storage;
  setActiveWorkspace(null);
  loadState();
  return storage;
}

test("routines & steps CRUD, daily session reset, step-ID stability, backup round-trip, and rollback", () => {
  let storage = resetStore({
    [ROUTINES_STORAGE_KEY]: JSON.stringify([
      {
        id: "r1",
        title: "  Morning\nBoot  ",
        createdDate: "2026-12-25",
        sessionDate: "2026-12-25",
        activeStepId: "s2",
        isCompleteView: false,
        steps: [
          {
            id: "s1",
            title: "Hydrate",
            description: "Water",
            createdDate: "2026-12-25",
            done: { "2026-12-25": true, "bad-date": true, "2026-12-24": false },
          },
          {
            id: "s1",
            title: "Duplicate id step",
            createdDate: "2026-12-25",
          },
          { id: "s2", title: "   " },
        ],
      },
      { id: "r1", title: "Duplicate id routine" },
      { id: "r2", title: "   " },
    ]),
  });

  assert.equal(getRoutines().length, 2);
  assert.equal(getRoutines()[0].title, "Morning Boot");
  assert.equal(getRoutines()[0].steps.length, 2);
  assert.notEqual(getRoutines()[0].id, getRoutines()[1].id);
  assert.notEqual(getRoutines()[0].steps[0].id, getRoutines()[0].steps[1].id);
  assert.deepEqual(getRoutines()[0].steps[0].done, { "2026-12-25": true });

  storage = resetStore();
  assert.equal(createRoutine({ title: "   " }).ok, false);
  const dec25Ms = new Date(2026, 11, 25, 10, 0, 0, 0).getTime();
  const created = createRoutine({ title: "Deep Study" }, dec25Ms);
  assert.equal(created.ok, true);
  const rId = created.routine.id;

  // Empty routine progress handles 0 steps without NaN or crashes
  assert.deepEqual(getRoutineProgressForDate(getRoutineById(rId), "2026-12-25"), {
    total: 0,
    done: 0,
    currentIndex: 0,
    currentStep: null,
    isCompleteView: false,
  });

  // Add steps
  assert.equal(addRoutineStep(rId, { title: "   " }, dec25Ms).ok, false);
  const s1 = addRoutineStep(rId, { title: "Triage", description: "Line 1\nLine 2" }, dec25Ms).step;
  const s2 = addRoutineStep(rId, { title: "Break" }, dec25Ms).step;
  const s3 = addRoutineStep(rId, { title: "Wrap Up" }, dec25Ms).step;
  assert.equal(getRoutineById(rId).steps.length, 3);

  // Completion & session tracking on Dec 25
  toggleRoutineStepDone(rId, s1.id, true, dec25Ms);
  setRoutineSessionState(rId, { activeStepId: s2.id, isCompleteView: false }, dec25Ms);
  let prog = getRoutineProgressForDate(getRoutineById(rId), "2026-12-25");
  assert.equal(prog.total, 3);
  assert.equal(prog.done, 1);
  assert.equal(prog.currentIndex, 1);
  assert.equal(prog.currentStep.id, s2.id);

  // Deleting step 1 before active step 2 keeps active step pointing at s2!
  deleteRoutineStep(rId, s1.id, dec25Ms);
  prog = getRoutineProgressForDate(getRoutineById(rId), "2026-12-25");
  assert.equal(prog.total, 2);
  assert.equal(prog.done, 0);
  assert.equal(prog.currentIndex, 0);
  assert.equal(prog.currentStep.id, s2.id);

  // Reordering steps preserves activeStepId and done map
  toggleRoutineStepDone(rId, s3.id, true, dec25Ms);
  assert.equal(reorderRoutineSteps(rId, [s3.id, s2.id]).ok, true);
  prog = getRoutineProgressForDate(getRoutineById(rId), "2026-12-25");
  assert.equal(prog.currentIndex, 1);
  assert.equal(isRoutineStepDoneOnDate(getRoutineById(rId).steps[0], "2026-12-25"), true);

  // Adding a step while on completion view exits completion view and activates the new step
  setRoutineSessionState(rId, { activeStepId: s2.id, isCompleteView: true }, dec25Ms);
  const s4 = addRoutineStep(rId, { title: "Review" }, dec25Ms).step;
  prog = getRoutineProgressForDate(getRoutineById(rId), "2026-12-25");
  assert.equal(prog.isCompleteView, false);
  assert.equal(prog.currentStep.id, s4.id);

  // Day rollover on Dec 26 resets session to Step 1 and 0 done while keeping Dec 25 history
  const dec26Prog = getRoutineProgressForDate(getRoutineById(rId), "2026-12-26");
  assert.equal(dec26Prog.done, 0);
  assert.equal(dec26Prog.currentIndex, 0);
  assert.equal(dec26Prog.isCompleteView, false);
  assert.equal(isRoutineStepDoneOnDate(s3, "2026-12-25"), true);

  // Backup round-trip
  const r2 = createRoutine({ title: "Evening Reset" }, dec25Ms).routine;
  assert.equal(reorderRoutines([r2.id, rId]).ok, true);
  const backup = exportState();
  assert.equal(backup.routines.length, 2);
  assert.equal(backup.routines[0].id, r2.id);

  const { routines: _omitted, ...legacyBackup } = backup;
  assert.equal(importState(legacyBackup).ok, true);
  assert.equal(getRoutines().length, 0);
  assert.equal(importState(backup).ok, true);
  assert.equal(getRoutines().length, 2);
  assert.equal(getRoutines()[1].steps.length, 3);

  // Write failure rolls back in-memory mutations
  storage.setFailKey(ROUTINES_STORAGE_KEY);
  assert.equal(createRoutine({ title: "Fail" }).ok, false);
  assert.equal(getRoutines().length, 2);
  assert.equal(updateRoutine(rId, { title: "Fail" }).ok, false);
  assert.equal(getRoutineById(rId).title, "Deep Study");
  assert.equal(updateRoutineStep(rId, s2.id, { title: "Fail" }).ok, false);
  assert.equal(deleteRoutine(rId).ok, false);
  assert.equal(getRoutines().length, 2);

  storage.setFailKey(null);
  assert.equal(resetRoutineTodayProgress(rId, dec25Ms).ok, true);
  assert.equal(getRoutineProgressForDate(getRoutineById(rId), "2026-12-25").done, 0);
  assert.equal(deleteRoutine(rId).ok, true);
  assert.equal(getRoutines().length, 1);
});

test("renderRoutineHistoryTrackerHTML stays read-only and marks a day done only when all existing steps are done", () => {
  resetStore();
  const dec25Ms = new Date(2026, 11, 25, 10, 0, 0, 0).getTime();
  const dec26Ms = new Date(2026, 11, 26, 10, 0, 0, 0).getTime();
  const routine = createRoutine({ title: "Morning" }, dec25Ms).routine;
  const s1 = addRoutineStep(routine.id, { title: "Step 1" }, dec25Ms).step;
  toggleRoutineStepDone(routine.id, s1.id, true, dec25Ms);

  // On Dec 26, step 2 is added; only s1 is done on Dec 26 so Dec 26 is NOT fully done,
  // while Dec 25 (when only s1 existed) remains Done!
  addRoutineStep(routine.id, { title: "Step 2" }, dec26Ms);
  toggleRoutineStepDone(routine.id, s1.id, true, dec26Ms);

  const html = renderRoutineHistoryTrackerHTML(
    getRoutineById(routine.id),
    new Date(2026, 11, 26, 12, 0, 0, 0),
  );
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /data-habit-toggle=/);
  assert.match(html, /2026-12-24: Before creation/);
  assert.match(html, /2026-12-25: Done/);
  assert.match(html, /2026-12-26: Unset/);
  assert.match(html, /2026-12-27: Future date/);
  assert.match(html, /1 done/);
  assert.doesNotMatch(html, /skipped/);
  assert.doesNotMatch(html, /won't do/);
});

test("renderRoutineStepHistoryTrackerHTML renders read-only Monthly & Weekly calendars per individual step", () => {
  resetStore();
  const dec25Ms = new Date(2026, 11, 25, 10, 0, 0, 0).getTime();
  const dec26Ms = new Date(2026, 11, 26, 10, 0, 0, 0).getTime();
  const routine = createRoutine({ title: "Morning" }, dec25Ms).routine;
  const s1 = addRoutineStep(routine.id, { title: "Hydrate" }, dec25Ms).step;
  const s2 = addRoutineStep(routine.id, { title: "Meditate" }, dec25Ms).step;
  toggleRoutineStepDone(routine.id, s1.id, true, dec25Ms);
  toggleRoutineStepDone(routine.id, s1.id, false, dec26Ms);

  const saved = getRoutineById(routine.id);
  const s1Html = renderRoutineStepHistoryTrackerHTML(
    saved.steps[0],
    new Date(2026, 11, 26, 12, 0, 0, 0),
  );
  assert.doesNotMatch(s1Html, /<button\b/i);
  assert.match(s1Html, />Week</);
  assert.match(s1Html, /2026-12-25: Done/);
  assert.match(s1Html, /2026-12-26: Unset/);
  assert.match(s1Html, /1 done/);

  const allHtml = buildRoutineAllStepsHistoryHTML(
    saved,
    new Date(2026, 11, 26, 12, 0, 0, 0),
  );
  assert.match(allHtml, /1\. Hydrate/);
  assert.match(allHtml, /2\. Meditate/);
  assert.doesNotMatch(allHtml, /<button\b/i);
  assert.equal(s2.title, "Meditate");
});

test("buildRoutinesOverviewHTML and buildRoutineQueueHTML handle empty, active, and completed routines safely", () => {
  assert.match(buildRoutinesOverviewHTML([], "2026-12-25"), /No routines yet/);

  const overviewHtml = buildRoutinesOverviewHTML(
    [
      {
        id: "r1",
        title: "Empty <Routine>",
        steps: [],
      },
      {
        id: "r2",
        title: "Active Routine",
        sessionDate: "2026-12-25",
        activeStepId: "s2",
        isCompleteView: false,
        steps: [
          { id: "s1", title: "Step A", done: { "2026-12-25": true } },
          { id: "s2", title: "Step B & C", done: {} },
        ],
      },
      {
        id: "r3",
        title: "Done Routine",
        sessionDate: "2026-12-25",
        activeStepId: "s3",
        isCompleteView: true,
        steps: [{ id: "s3", title: "Only Step", done: { "2026-12-25": true } }],
      },
    ],
    "2026-12-25",
  );
  assert.match(overviewHtml, /Empty &lt;Routine&gt;/);
  assert.match(overviewHtml, />0\/0</);
  assert.doesNotMatch(overviewHtml, /NaN%/);
  assert.doesNotMatch(overviewHtml, /routine-home-sub/);
  assert.doesNotMatch(overviewHtml, /No steps yet/);
  assert.doesNotMatch(overviewHtml, /Next:/);
  assert.doesNotMatch(overviewHtml, /Ready to run again/);
  assert.match(overviewHtml, /1\/2/);
  assert.match(overviewHtml, /routine-home-fill is-complete/);

  const queueHtml = buildRoutineQueueHTML(
    {
      id: "r2",
      sessionDate: "2026-12-25",
      activeStepId: "s2",
      isCompleteView: false,
      steps: [
        { id: "s1", title: "Step A", done: { "2026-12-25": true } },
        { id: "s2", title: "Step B", done: {} },
        { id: "s3", title: "Step C", done: {} },
      ],
    },
    "2026-12-25",
  );
  assert.match(queueHtml, /routine-queue-status is-done">Done/);
  assert.match(queueHtml, /routine-queue-status is-active">Active/);
  assert.match(queueHtml, /routine-queue-status is-pending">Up Next/);
});

test("index.html wires Routines home tile with updated icon and all Runner/Queue/History/Step elements without skip button", () => {
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  for (const oldId of [
    "menuCardsBtn",
    "cardsView",
    "cardHistoryView",
    "cardActionsSheet",
    "cardFormSheet",
  ]) {
    assert.equal(html.includes(`id="${oldId}"`), false, `Unexpected #${oldId}`);
  }

  for (const id of [
    "menuRoutinesBtn",
    "routinesView",
    "routinesOverviewPanel",
    "routinesBackBtn",
    "routinesAddBtn",
    "routinesList",
    "routinesRunnerPanel",
    "routineRunnerBackBtn",
    "routineQueueBtn",
    "routineAddStepBtn",
    "routineMenuBtn",
    "routineProgressLabel",
    "routineDoneCounterBtn",
    "routineSegmentedBar",
    "routineRunnerStage",
    "routineBottomBar",
    "routinePrevBtn",
    "routineDoneBtn",
    "routineDoneLabel",
    "routineNextBtn",
    "routineNextLabel",
    "routineHistoryView",
    "routineHistoryBackBtn",
    "routineHistoryHeading",
    "routineHistoryContainer",
    "routineQueueSheet",
    "routineQueueList",
    "routineActionsSheet",
    "routineActionRenameBtn",
    "routineActionResetBtn",
    "routineActionHistoryBtn",
    "routineActionDeleteBtn",
    "routineStepFormSheet",
    "routineStepFormTitleBtn",
    "routineStepFormDescBtn",
    "saveRoutineStepFormBtn",
    "deleteRoutineStepFormBtn",
  ]) {
    assert.ok(html.includes(`id="${id}"`), `Missing #${id} in index.html`);
  }

  assert.match(
    html,
    /id="menuRoutinesBtn"[\s\S]*?<svg\b[\s\S]*?M3 11v-1a4 4 0 0 1 4-4h14[\s\S]*?<span class="home-tile-label">Routines<\/span>/,
  );
  const bottomBar = html.slice(
    html.indexOf('id="routineBottomBar"'),
    html.indexOf('id="routineHistoryView"'),
  );
  assert.doesNotMatch(bottomBar, /skip/i);

  const viewsCss = fs.readFileSync(path.join(rootDir, "css/views.css"), "utf8");
  const sheetsCss = fs.readFileSync(path.join(rootDir, "css/sheets.css"), "utf8");
  assert.match(sheetsCss, /\.sheet-body\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(viewsCss, /\.routine-queue-item-title\s*\{[\s\S]*?white-space:\s*normal[\s\S]*?overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(viewsCss, /\.routine-complete-card/);
});

test("routinesView lifecycle handles overview, 0-step empty state, focus runner without completion screen, keyboard guards, step edit/history, and routine actions", async () => {
  const storage = resetStore();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHTMLElement = globalThis.HTMLElement;
  globalThis.HTMLElement = class {};

  const makeEl = () => {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    return {
      textContent: "",
      innerHTML: "",
      value: "",
      disabled: false,
      scrollTop: 0,
      style: {},
      classList: {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        toggle: (n, force) => {
          if (force === undefined) {
            if (classes.has(n)) classes.delete(n);
            else classes.add(n);
          } else if (force) classes.add(n);
          else classes.delete(n);
        },
        contains: (n) => classes.has(n),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      removeAttribute: (k) => attrs.delete(k),
      hasAttribute: (k) => attrs.has(k),
      closest: () => null,
      focus: () => {},
      setSelectionRange: () => {},
      appendChild: () => {},
      addEventListener: (ev, fn) => listeners.set(ev, fn),
      dispatch: (ev, payload) => listeners.get(ev)?.(payload),
      querySelector: () => makeEl(),
    };
  };

  const docListeners = new Map();
  const elements = new Map([
    ["routinesOverviewPanel", makeEl()],
    ["routinesRunnerPanel", makeEl()],
    ["routinesBackBtn", makeEl()],
    ["routinesAddBtn", makeEl()],
    ["routinesList", makeEl()],
    ["routineRunnerBackBtn", makeEl()],
    ["routineQueueBtn", makeEl()],
    ["routineAddStepBtn", makeEl()],
    ["routineMenuBtn", makeEl()],
    ["routineProgressLabel", makeEl()],
    ["routineDoneCounterBtn", makeEl()],
    ["routineSegmentedBar", makeEl()],
    ["routineRunnerStage", makeEl()],
    ["routineBottomBar", makeEl()],
    ["routinePrevBtn", makeEl()],
    ["routineDoneBtn", makeEl()],
    ["routineDoneLabel", makeEl()],
    ["routineNextBtn", makeEl()],
    ["routineNextLabel", makeEl()],
    ["routineHistoryBackBtn", makeEl()],
    ["routineHistoryHeading", makeEl()],
    ["routineHistoryContainer", makeEl()],
    ["routineQueueSheet", makeEl()],
    ["closeRoutineQueueSheet", makeEl()],
    ["routineQueueTitle", makeEl()],
    ["routineQueueList", makeEl()],
    ["routineActionsSheet", makeEl()],
    ["closeRoutineActionsSheet", makeEl()],
    ["routineActionRenameBtn", makeEl()],
    ["routineActionResetBtn", makeEl()],
    ["routineActionHistoryBtn", makeEl()],
    ["routineActionDeleteBtn", makeEl()],
    ["routineStepFormSheet", makeEl()],
    ["closeRoutineStepFormSheet", makeEl()],
    ["routineStepFormSheetTitle", makeEl()],
    ["saveRoutineStepFormBtn", makeEl()],
    ["deleteRoutineStepFormBtn", makeEl()],
    ["routineStepFormTitleBtn", makeEl()],
    ["routineStepFormTitlePreview", makeEl()],
    ["routineStepFormTitleCount", makeEl()],
    ["routineStepFormDescBtn", makeEl()],
    ["routineStepFormDescPreview", makeEl()],
    ["routineStepFormDescCount", makeEl()],
    ["confirmSheet", makeEl()],
    ["confirmOkBtn", makeEl()],
    ["confirmCancelBtn", makeEl()],
    ["confirmMsg", makeEl()],
    ["textPopoutSheet", makeEl()],
    ["textPopoutTitle", makeEl()],
    ["textPopoutLabel", makeEl()],
    ["textPopoutCount", makeEl()],
    ["textPopoutCancelBtn", makeEl()],
    ["textPopoutDoneBtn", makeEl()],
    ["textPopoutInput", makeEl()],
    ["toast", makeEl()],
  ]);
  for (const id of [
    "routineQueueSheet",
    "routineActionsSheet",
    "routineStepFormSheet",
    "confirmSheet",
    "textPopoutSheet",
  ]) {
    elements.get(id).classList.add("hidden");
  }

  globalThis.document = {
    hidden: false,
    activeElement: null,
    body: makeEl(),
    getElementById: (id) => elements.get(id) || null,
    querySelector: () => null,
    createElement: () => makeEl(),
    addEventListener: (ev, fn) => docListeners.set(ev, fn),
  };
  globalThis.window = {
    addEventListener: () => {},
    scrollTo: () => {},
  };

  const navigated = [];
  let changedCalls = 0;

  try {
    const todayMs = Date.now();
    const rEmpty = createRoutine({ title: "Empty Routine" }, todayMs).routine;
    const rStudy = createRoutine({ title: "Study Chain" }, todayMs).routine;
    const s1 = addRoutineStep(
      rStudy.id,
      { title: "Step One", description: "Long ".repeat(60) },
      todayMs,
    ).step;
    const s2 = addRoutineStep(
      rStudy.id,
      { title: "Step Two", description: "" },
      todayMs,
    ).step;
    setRoutineSessionState(rStudy.id, { activeStepId: s1.id, isCompleteView: false }, todayMs);

    initModalSheets();
    initRoutineSheet(() => {
      changedCalls += 1;
    });
    initRoutinesView({
      onNavigate: (hash) => navigated.push(hash),
      onRoutinesChanged: () => {
        changedCalls += 1;
      },
    });

    // Overview renders both routines safely (including 0-step routine) without subtitle descriptions
    activateRoutinesOverviewView();
    assert.match(elements.get("routinesList").innerHTML, /Empty Routine/);
    assert.match(elements.get("routinesList").innerHTML, />0\/0</);
    assert.match(elements.get("routinesList").innerHTML, /Study Chain/);
    assert.match(elements.get("routinesList").innerHTML, />0\/2</);
    assert.doesNotMatch(elements.get("routinesList").innerHTML, /routine-home-sub/);
    assert.doesNotMatch(elements.get("routinesList").innerHTML, /No steps yet/);
    assert.doesNotMatch(elements.get("routinesList").innerHTML, /Next: Step One/);

    // Opening 0-step routine shows empty state and hides bottom bar
    assert.equal(activateRoutineRunnerView(rEmpty.id), true);
    assert.equal(elements.get("routineProgressLabel").textContent, "0 steps");
    assert.equal(elements.get("routineBottomBar").classList.contains("hidden"), true);
    assert.match(elements.get("routineRunnerStage").innerHTML, /Add Step/);

    // Opening Study Chain renders Step 1 of 2 with History/Edit buttons and Show more toggle
    assert.equal(activateRoutineRunnerView(rStudy.id), true);
    assert.equal(elements.get("routineBottomBar").classList.contains("hidden"), false);
    assert.equal(elements.get("routineProgressLabel").textContent, "Step 1 of 2");
    assert.equal(elements.get("routineDoneCounterBtn").textContent, "0/2 Done");
    assert.equal(elements.get("routinePrevBtn").disabled, true);
    assert.equal(elements.get("routineNextBtn").disabled, false);
    assert.equal(elements.get("routineNextLabel").textContent, "Next");
    assert.match(elements.get("routineRunnerStage").innerHTML, /Show more/);
    assert.match(elements.get("routineRunnerStage").innerHTML, /data-routine-step-history="/);
    assert.match(elements.get("routineRunnerStage").innerHTML, /data-routine-edit-step="/);

    // Keyboard Enter inside a button does NOT toggle Done; Enter outside buttons toggles Done
    const onKeyDown = docListeners.get("keydown");
    onKeyDown({
      key: "Enter",
      defaultPrevented: false,
      target: { closest: () => ({}) },
      preventDefault: () => {},
    });
    assert.equal(isRoutineStepDoneOnDate(getRoutineById(rStudy.id).steps[0]), false);

    onKeyDown({
      key: "Enter",
      defaultPrevented: false,
      target: { closest: () => null },
      preventDefault: () => {},
    });
    assert.equal(isRoutineStepDoneOnDate(getRoutineById(rStudy.id).steps[0]), true);
    assert.equal(elements.get("routineDoneLabel").textContent, "Undo");
    assert.equal(elements.get("routineDoneCounterBtn").textContent, "1/2 Done");
    assert.ok(changedCalls >= 1);

    // Moving Next advances to Step 2 and stops cleanly at the last step (no Finish / Session Complete)
    elements.get("routineNextBtn").dispatch("click");
    assert.equal(elements.get("routineProgressLabel").textContent, "Step 2 of 2");
    assert.equal(elements.get("routinePrevBtn").disabled, false);
    assert.equal(elements.get("routineNextBtn").disabled, true);
    assert.equal(elements.get("routineNextLabel").textContent, "Next");
    assert.equal(isRoutineStepDoneOnDate(getRoutineById(rStudy.id).steps[1]), false);

    // Trying to advance past the last step via click or ArrowRight keeps Step 2 visible and bottom bar open
    elements.get("routineNextBtn").dispatch("click");
    onKeyDown({
      key: "ArrowRight",
      defaultPrevented: false,
      target: { closest: () => null },
      preventDefault: () => {},
    });
    assert.equal(elements.get("routineProgressLabel").textContent, "Step 2 of 2");
    assert.equal(elements.get("routineBottomBar").classList.contains("hidden"), false);
    assert.doesNotMatch(elements.get("routineRunnerStage").innerHTML, /Session Complete!/);

    // Clicking History on Step 2 navigates to per-step history view
    elements.get("routineRunnerStage").dispatch("click", {
      target: {
        closest: (sel) =>
          sel === "[data-routine-step-history]"
            ? { dataset: { routineStepHistory: s2.id } }
            : null,
      },
    });
    assert.equal(navigated.at(-1), `#routine-step-history=${rStudy.id}/${s2.id}`);
    assert.equal(activateRoutineHistoryView(rStudy.id, s2.id), true);
    assert.equal(elements.get("routineHistoryHeading").textContent, "Step Two");
    assert.match(elements.get("routineHistoryContainer").innerHTML, />Week</);
    assert.doesNotMatch(elements.get("routineHistoryContainer").innerHTML, /1\. Step One/);
    assert.doesNotMatch(elements.get("routineHistoryContainer").innerHTML, /<button\b/i);

    elements.get("routineHistoryBackBtn").dispatch("click");
    assert.equal(navigated.at(-1), `#routine=${rStudy.id}`);
    assert.equal(activateRoutineRunnerView(rStudy.id), true);

    // Queue button opens Queue drawer with steps
    elements.get("routineQueueBtn").dispatch("click", { currentTarget: elements.get("routineQueueBtn") });
    assert.equal(elements.get("routineQueueSheet").classList.contains("hidden"), false);
    assert.match(elements.get("routineQueueList").innerHTML, /Step One/);
    assert.match(elements.get("routineQueueList").innerHTML, /Step Two/);
    elements.get("closeRoutineQueueSheet").dispatch("click");

    // Edit step sheet opens prefilled with delete button visible
    assert.equal(openEditRoutineStepSheet(rStudy.id, s2.id), true);
    assert.equal(elements.get("routineStepFormSheet").classList.contains("hidden"), false);
    assert.equal(elements.get("deleteRoutineStepFormBtn").classList.contains("hidden"), false);
    assert.equal(elements.get("routineStepFormTitlePreview").textContent, "Step Two");
    elements.get("closeRoutineStepFormSheet").dispatch("click");

    // Rename & Add routine popouts work
    assert.equal(openRenameRoutineSheet(rStudy.id), true);
    assert.equal(elements.get("textPopoutSheet").classList.contains("hidden"), false);
    elements.get("textPopoutInput").value = "Focused Study";
    elements.get("textPopoutDoneBtn").dispatch("click");
    assert.equal(getRoutineById(rStudy.id).title, "Focused Study");

    openAddRoutineSheet();
    elements.get("textPopoutInput").value = "Night Shutdown";
    elements.get("textPopoutDoneBtn").dispatch("click");
    assert.equal(getRoutines().length, 3);

    // ⋮ -> History view renders read-only Monthly & Weekly calendars for all steps
    elements.get("routineActionHistoryBtn").dispatch("click");
    assert.equal(navigated.at(-1), `#routine-history=${rStudy.id}`);
    assert.equal(activateRoutineHistoryView(rStudy.id), true);
    assert.equal(elements.get("routineHistoryHeading").textContent, "Focused Study");
    assert.match(elements.get("routineHistoryContainer").innerHTML, /1\. Step One/);
    assert.match(elements.get("routineHistoryContainer").innerHTML, /2\. Step Two/);
    assert.match(elements.get("routineHistoryContainer").innerHTML, /1 done/);
    assert.doesNotMatch(elements.get("routineHistoryContainer").innerHTML, /<button\b/i);

    // Reset today's progress & delete routine via menu
    assert.equal(activateRoutineRunnerView(rStudy.id), true);
    elements.get("routineActionResetBtn").dispatch("click");
    assert.equal(elements.get("routineDoneCounterBtn").textContent, "0/2 Done");
    assert.equal(elements.get("routineProgressLabel").textContent, "Step 1 of 2");

    elements.get("routineMenuBtn").dispatch("click");
    assert.equal(elements.get("routineActionsSheet").classList.contains("hidden"), false);
    elements.get("routineActionDeleteBtn").dispatch("click");
    assert.equal(elements.get("confirmSheet").classList.contains("hidden"), false);
    elements.get("confirmOkBtn").dispatch("click");
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(getRoutineById(rStudy.id), null);
    assert.equal(navigated.at(-1), "#routines");

    deactivateRoutinesView();
    assert.ok(storage.getItem(ROUTINES_STORAGE_KEY));
  } finally {
    closeAllTrays();
    deactivateRoutinesView();
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.HTMLElement = prevHTMLElement;
  }
});
