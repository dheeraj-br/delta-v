import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  addGeminiApiKey,
  buildCompactWeeklyPayload,
  deleteGeminiApiKey,
  draftTaskWithGemini,
  extractInteractionOutputText,
  getActiveGeminiApiKeyEntry,
  getActiveGeminiApiKeyId,
  getAiUsageStats,
  getDailyRequestLimit,
  getGeminiApiKey,
  getGeminiApiKeys,
  getPacificDayKey,
  getSelectedGeminiModel,
  hasGeminiApiKey,
  loadCachedReviewQuery,
  loadCachedTaskSuggestions,
  markCachedTaskSuggestionAdded,
  queryWeeklyTasksWithGemini,
  recordGeminiUsage,
  resetAiUsageStats,
  saveCachedReviewQuery,
  saveCachedTaskSuggestions,
  setActiveGeminiApiKey,
  setDailyRequestLimit,
  setGeminiApiKey,
  setSelectedGeminiModel,
  suggestTasksWithGemini,
  updateGeminiApiKey,
} from "../js/ai.js";
import {
  AI_API_KEYS_STORAGE_KEY,
  AI_API_KEY_STORAGE_KEY,
  AI_MODEL_STORAGE_KEY,
  AI_QUERY_STORAGE_KEY,
  AI_RPD_LIMIT_STORAGE_KEY,
  AI_SUGGESTIONS_STORAGE_KEY,
  AI_USAGE_STORAGE_KEY,
  DEFAULT_GEMINI_MODEL,
  DESC_MAX,
  GEMINI_MODEL_OPTIONS,
  NAME_MAX,
  STORAGE_KEYS,
} from "../js/constants.js";
import {
  activateReviewView,
  buildAskResultHTML,
  buildReviewSnapshotHTML,
  buildTaskSuggestionsHTML,
  deactivateReviewView,
  formatDescriptiveAnswerHTML,
  formatReviewDateRange,
  initReviewView,
} from "../js/review.js";
import {
  activateAiSettingsView,
  buildAiUsageSummaryHTML,
  buildApiKeyOptionsHTML,
  initAiSettingsView,
  setAiSettingsReturnHash,
} from "../js/aiSettings.js";
import { initModalSheets } from "../js/sheets/modalSheets.js";
import {
  initTaskSheets,
  openAddSubtaskSheet,
  openAddTaskSheet,
  openEditSheet,
} from "../js/sheets/taskSheet.js";
import {
  addCategory,
  addComment,
  addRoutineStep,
  convertTaskToSubtask,
  createHabit,
  createRoutine,
  createSubtask,
  createSubtaskInScope,
  createTask,
  createTaskInScope,
  createWorkspace,
  cycleHabitDayStatus,
  exportState,
  getSubtaskById,
  getTaskById,
  getTasks,
  getWeeklyReviewSnapshot,
  loadState,
  promoteSubtaskToTask,
  setActiveWorkspace,
  setCategoryArchived,
  setReorderMode,
  setSubtaskStatus,
  setTaskStatus,
  setWorkspaceArchived,
  toggleRoutineStepDone,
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

function localMs(year, month, day, hour = 12, minute = 0) {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

test("BYOK multi-keys stay isolated from STORAGE_KEYS and exportState backups, and migrate legacy single key", () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  assert.equal(STORAGE_KEYS.includes(AI_API_KEY_STORAGE_KEY), false);
  assert.equal(STORAGE_KEYS.includes(AI_API_KEYS_STORAGE_KEY), false);
  assert.equal(STORAGE_KEYS.includes(AI_MODEL_STORAGE_KEY), false);
  assert.equal(STORAGE_KEYS.includes(AI_RPD_LIMIT_STORAGE_KEY), false);
  assert.equal(STORAGE_KEYS.includes(AI_USAGE_STORAGE_KEY), false);
  assert.equal(STORAGE_KEYS.includes(AI_SUGGESTIONS_STORAGE_KEY), false);
  assert.equal(STORAGE_KEYS.includes(AI_QUERY_STORAGE_KEY), false);
  assert.equal(hasGeminiApiKey(), false);
  assert.equal(getSelectedGeminiModel(), DEFAULT_GEMINI_MODEL);

  // Legacy single key migrates seamlessly into multi-key list
  globalThis.localStorage.setItem(AI_API_KEY_STORAGE_KEY, "AIza-legacy-key");
  const migrated = getGeminiApiKeys();
  assert.equal(migrated.length, 1);
  assert.equal(migrated[0].name, "Default");
  assert.equal(getGeminiApiKey(), "AIza-legacy-key");

  // Multi-key add, switch, edit, delete
  const addedWork = addGeminiApiKey({ name: "Work", key: "  AIza-work-key  " });
  assert.equal(addedWork.ok, true);
  assert.equal(getGeminiApiKey(), "AIza-work-key");
  assert.equal(getActiveGeminiApiKeyEntry().name, "Work");

  const switched = setActiveGeminiApiKey(migrated[0].id);
  assert.equal(switched.ok, true);
  assert.equal(getGeminiApiKey(), "AIza-legacy-key");

  const edited = updateGeminiApiKey(addedWork.entry.id, {
    name: "Work Prod",
    key: "AIza-work-v2",
  });
  assert.equal(edited.ok, true);
  assert.equal(edited.entry.name, "Work Prod");
  setActiveGeminiApiKey(addedWork.entry.id);
  assert.equal(getGeminiApiKey(), "AIza-work-v2");

  const backupJson = JSON.stringify(exportState());
  assert.equal(backupJson.includes("AIza-legacy-key"), false);
  assert.equal(backupJson.includes("AIza-work-v2"), false);

  assert.equal(deleteGeminiApiKey(addedWork.entry.id).ok, true);
  assert.equal(getActiveGeminiApiKeyId(), migrated[0].id);
  assert.equal(getGeminiApiKey(), "AIza-legacy-key");

  const cleared = setGeminiApiKey("   ");
  assert.equal(cleared.ok, true);
  assert.equal(cleared.hasKey, false);
  assert.equal(hasGeminiApiKey(), false);
});

test("createTask, createSubtask, status transitions, and move/promote preserve createdAt and completedAt", () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();
  setReorderMode(true);

  const createdTs = localMs(2026, 12, 20, 9, 30);
  const completedTs = localMs(2026, 12, 25, 16, 45);

  const parent = createTask({
    title: "Parent task",
    nowMs: createdTs,
  }).task;
  assert.equal(parent.createdAt, createdTs);
  assert.equal(parent.completedAt, undefined);

  setTaskStatus(parent.id, "doing", createdTs + 60_000);
  assert.equal(getTaskById(parent.id).doingAt, createdTs + 60_000);

  setTaskStatus(parent.id, "done", completedTs);
  assert.equal(getTaskById(parent.id).completedAt, completedTs);
  assert.equal(getTaskById(parent.id).doingAt, undefined);

  // Toggling back out of done clears completedAt while keeping original createdAt.
  setTaskStatus(parent.id, "todo", localMs(2026, 12, 25, 17, 0));
  assert.equal(getTaskById(parent.id).createdAt, createdTs);
  assert.equal(getTaskById(parent.id).completedAt, undefined);

  const child = createTask({
    title: "Moveable child",
    nowMs: createdTs,
  }).task;
  setTaskStatus(child.id, "done", completedTs);

  assert.equal(convertTaskToSubtask(child.id, parent.id).ok, true);
  const nested = getSubtaskById(parent.id, child.id).sub;
  assert.equal(nested.createdAt, createdTs);
  assert.equal(nested.completedAt, completedTs);

  assert.equal(promoteSubtaskToTask(parent.id, child.id, "uncategorized").ok, true);
  const promoted = getTaskById(child.id);
  assert.equal(promoted.createdAt, createdTs);
  assert.equal(promoted.completedAt, completedTs);

  // Reload from localStorage preserves createdAt/completedAt and leaves legacy tasks without them.
  const sub = createSubtask(parent.id, {
    title: "Subtask",
    nowMs: createdTs,
  }).sub;
  assert.equal(sub.createdAt, createdTs);
  setSubtaskStatus(parent.id, sub.id, "done", completedTs);

  loadState();
  assert.equal(getTaskById(parent.id).createdAt, createdTs);
  assert.equal(getSubtaskById(parent.id, sub.id).sub.completedAt, completedTs);
});

test("getWeeklyReviewSnapshot includes rolling 7 days, all doing items, scheduled/multi-week items, full context, comments, routines, and habit chains", () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  const reviewNow = localMs(2026, 12, 25, 14, 0); // Window: Dec 19 .. Dec 25
  const dec21Ms = localMs(2026, 12, 21, 10, 5);
  const dec23Ms = localMs(2026, 12, 23, 10, 0);
  const olderDate = localMs(2026, 12, 10, 8, 15);

  // Routine step created on Dec 23 -> past7Days only includes Dec 23..Dec 25 (Dec 19..22 stay neutral/omitted).
  const routine = createRoutine({ title: "Morning Routine" }, dec23Ms).routine;
  const step = addRoutineStep(
    routine.id,
    { title: "Daily Routine Step", description: "Morning" },
    dec23Ms,
  ).step;
  toggleRoutineStepDone(routine.id, step.id, true, dec23Ms);
  toggleRoutineStepDone(routine.id, step.id, true, reviewNow);

  // Habit chain with one log older than 7 days and one log inside past 7 days -> only past 7 days included.
  const habit = createHabit({ name: "Read 20m" }).habit;
  cycleHabitDayStatus(habit.id, "2026-12-10", "2026-12-25");
  cycleHabitDayStatus(habit.id, "2026-12-24", "2026-12-25");

  const archivedCat = addCategory("Old Cat", "#58b9dc").category;
  const activeCat = addCategory("Deep Work", "#5ed394", 10).category;

  // 1. Created inside last 7 days (wont-do + archived category) -> included with comment + reply
  const wontDoTask = createTask({
    title: "Archived cat wont-do",
    categoryId: archivedCat.id,
    status: "wont-do",
    nowMs: dec21Ms,
  }).task;
  const cRes = addComment({ taskId: wontDoTask.id, body: "Dropped for Q1" });
  addComment({
    taskId: wontDoTask.id,
    body: "Confirmed with team",
    parentCommentId: cRes.comment.id,
  });
  setCategoryArchived(archivedCat.id, true);

  // 2. Old task (> 7 days) moved to doing in last 7 days -> included
  const movedToDoingRecently = createTask({
    title: "Old moved to doing recently",
    categoryId: activeCat.id,
    status: "todo",
    nowMs: olderDate,
  }).task;
  setTaskStatus(movedToDoingRecently.id, "doing", dec21Ms);

  // 2b. Old task (> 7 days) still in doing -> MUST be included (all in-progress items included)
  createTask({
    title: "Stale doing task",
    categoryId: activeCat.id,
    status: "doing",
    nowMs: olderDate,
  });

  // 3. Old task (> 7 days) finished in last 7 days -> included
  const oldDoneRecently = createTask({
    title: "Old finished recently",
    categoryId: activeCat.id,
    status: "todo",
    nowMs: olderDate,
  }).task;
  setTaskStatus(oldDoneRecently.id, "done", dec21Ms);

  // 4. Old todo task (> 7 days, unscheduled) -> excluded
  createTask({
    title: "Old untouched todo",
    categoryId: activeCat.id,
    status: "todo",
    nowMs: olderDate,
  });

  // 4b. Old todo task with multi-week span across the 7-day window -> included
  createTask({
    title: "Multi-week spanning task",
    categoryId: activeCat.id,
    status: "todo",
    startDue: "2026-12-10T09:00",
    endDue: "2026-12-30T17:00",
    nowMs: olderDate,
  });

  // 4c. Old todo task scheduled entirely before the 7-day window -> excluded
  createTask({
    title: "Old finished schedule",
    categoryId: activeCat.id,
    status: "todo",
    startDue: "2026-12-01T09:00",
    endDue: "2026-12-15T17:00",
    nowMs: olderDate,
  });

  // 5. Old parent task with parent comment + older sibling sub + recent sub -> full context sent
  setReorderMode(true);
  const oldParent = createTask({
    title: "Old parent container",
    categoryId: activeCat.id,
    status: "todo",
    nowMs: olderDate,
  }).task;
  addComment({ taskId: oldParent.id, body: "Parent context comment" });
  createSubtask(oldParent.id, {
    title: "Old untouched sub",
    status: "todo",
    nowMs: olderDate,
  });
  const recentSub = createSubtask(oldParent.id, {
    title: "Recent sub inside old parent",
    status: "todo",
    nowMs: dec21Ms,
  }).sub;
  addComment({ taskId: oldParent.id, subId: recentSub.id, body: "Sub note" });

  // 6. Active workspace task & archived workspace task created in last 7 days -> both included,
  //    but only active workspace appears in activeScopes.
  const activeWs = createWorkspace({ name: "Active WS" }).workspace;
  setActiveWorkspace(activeWs.id);
  createTask({ title: "Active WS recent task", status: "todo", nowMs: dec21Ms });

  const archivedWs = createWorkspace({ name: "Archived WS" }).workspace;
  setActiveWorkspace(archivedWs.id);
  createTask({ title: "Archived WS recent task", status: "done", nowMs: dec21Ms });
  setWorkspaceArchived(archivedWs.id, true);
  setActiveWorkspace(null);

  const snapshot = getWeeklyReviewSnapshot(reviewNow);
  assert.equal(snapshot.startDay, "2026-12-19");
  assert.equal(snapshot.endDay, "2026-12-25");

  const titles = snapshot.items.map((item) => item.title);
  assert.ok(titles.includes("Archived cat wont-do"));
  assert.ok(titles.includes("Old moved to doing recently"));
  assert.ok(titles.includes("Stale doing task"));
  assert.ok(titles.includes("Old finished recently"));
  assert.ok(titles.includes("Multi-week spanning task"));
  assert.ok(titles.includes("Old parent container"));
  assert.ok(titles.includes("Active WS recent task"));
  assert.ok(titles.includes("Archived WS recent task"));
  assert.equal(titles.includes("Old untouched todo"), false);
  assert.equal(titles.includes("Old finished schedule"), false);

  const wontDoEntry = snapshot.items.find((i) => i.title === "Archived cat wont-do");
  assert.deepEqual(wontDoEntry.comments, [
    { body: "Dropped for Q1", replies: ["Confirmed with team"] },
  ]);

  const doingEntry = snapshot.items.find(
    (i) => i.title === "Old moved to doing recently",
  );
  assert.equal(doingEntry.categoryLimit, 10);
  assert.equal(doingEntry.createdAt, "2026-12-10T08:15");
  assert.equal(doingEntry.doingAt, "2026-12-21T10:05");

  const parentEntry = snapshot.items.find((i) => i.title === "Old parent container");
  assert.equal(parentEntry.matchedSelf, false);
  assert.deepEqual(parentEntry.comments, [{ body: "Parent context comment" }]);
  assert.equal(parentEntry.subtasks.length, 2);
  assert.equal(parentEntry.subtasks[0].title, "Old untouched sub");
  assert.equal(parentEntry.subtasks[0].matchedSelf, false);
  assert.equal(parentEntry.subtasks[1].title, "Recent sub inside old parent");
  assert.equal(parentEntry.subtasks[1].matchedSelf, true);
  assert.deepEqual(parentEntry.subtasks[1].comments, [{ body: "Sub note" }]);

  assert.deepEqual(snapshot.routines, [
    {
      title: "Morning Routine",
      createdDate: "2026-12-23",
      steps: [
        {
          title: "Daily Routine Step",
          description: "Morning",
          createdDate: "2026-12-23",
          past7Days: {
            "2026-12-23": true,
            "2026-12-24": false,
            "2026-12-25": true,
          },
        },
      ],
    },
  ]);

  assert.deepEqual(snapshot.habits, [
    {
      name: "Read 20m",
      past7Days: {
        "2026-12-19": "none",
        "2026-12-20": "none",
        "2026-12-21": "none",
        "2026-12-22": "none",
        "2026-12-23": "none",
        "2026-12-24": "done",
        "2026-12-25": "none",
      },
    },
  ]);

  const compact = buildCompactWeeklyPayload(snapshot);
  assert.equal(compact.routines.length, 1);
  assert.equal(compact.routines[0].steps.length, 1);
  assert.equal(compact.habits.length, 1);
  assert.deepEqual(
    compact.items.find((i) => i.title === "Archived cat wont-do").comments,
    [{ body: "Dropped for Q1", replies: ["Confirmed with team"] }],
  );
  const compactParent = compact.items.find((i) => i.title === "Old parent container");
  assert.equal(compactParent.inWindow, false);
  assert.deepEqual(compactParent.comments, [{ body: "Parent context comment" }]);
  assert.equal(compactParent.subtasks.length, 2);
  assert.equal(compactParent.subtasks[0].inWindow, false);
  assert.equal(compactParent.subtasks[1].inWindow, true);
  const compactDoing = compact.items.find((i) => i.title === "Old moved to doing recently");
  assert.equal(compactDoing.createdAt, "2026-12-10T08:15");
  assert.equal(compactDoing.doingAt, "2026-12-21T10:05");

  // 8 matched items total: wont-do (1), doing (2), done (2), todo (3: multi-week + recent sub + active WS task)
  assert.deepEqual(snapshot.counts, {
    total: 8,
    todo: 3,
    doing: 2,
    done: 2,
    "wont-do": 1,
  });

  // activeScopes excludes archived workspace.
  assert.deepEqual(
    snapshot.activeScopes.map((s) => s.id),
    ["main", activeWs.id],
  );

  // createTaskInScope creates inside target active workspace without changing active scope.
  const createdInWs = createTaskInScope(activeWs.id, {
    title: "Plan idea in WS",
    description: "Follow up step",
  });
  assert.equal(createdInWs.ok, true);
  setActiveWorkspace(activeWs.id);
  assert.ok(getTasks().some((t) => t.title === "Plan idea in WS"));
  setActiveWorkspace(null);
});

test("AI payloads preserve full 150-char names, 1000-char descriptions, start/end dates in window, and non-truncated Review/Ask responses", async () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();
  setGeminiApiKey("ai-full-test-key");

  const reviewNow = localMs(2026, 12, 25, 14, 0);
  const oldDate = localMs(2026, 11, 15, 9, 0);
  const fullTitle = "T".repeat(NAME_MAX);
  const fullDesc = "D".repeat(DESC_MAX);

  // Older tasks with start-only or end-only inside the 7-day window are included regardless of status
  createTask({
    title: fullTitle,
    description: fullDesc,
    status: "todo",
    startDue: "2026-12-20T09:30",
    nowMs: oldDate,
  });
  createTask({
    title: "Old task ending in window",
    status: "wont-do",
    endDue: "2026-12-24T18:45",
    nowMs: oldDate,
  });

  const snapshot = getWeeklyReviewSnapshot(reviewNow);
  const compact = buildCompactWeeklyPayload(snapshot);
  assert.equal(compact.items.length, 2);
  assert.equal(compact.items[0].title.length, NAME_MAX);
  assert.equal(compact.items[0].description.length, DESC_MAX);
  assert.equal(compact.items[0].createdAt, "2026-11-15T09:00");
  assert.equal(compact.items[0].startDue, "2026-12-20T09:30");
  assert.equal(compact.items[1].endDue, "2026-12-24T18:45");

  // Describe subtask sends the full 1000-char parent description (not sliced at 400)
  const sentBodies = [];
  await draftTaskWithGemini({
    prompt: "Check child step",
    isSubtask: true,
    parentTask: {
      title: fullTitle,
      description: fullDesc,
      startDue: "2026-12-20T09:30",
      endDue: "2026-12-24T18:45",
    },
    fetchImpl: async (_url, opts) => {
      sentBodies.push(JSON.parse(opts.body));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: "completed",
          steps: [
            {
              type: "model_output",
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ title: fullTitle, description: fullDesc }),
                },
              ],
            },
          ],
        }),
      };
    },
  });
  const sentDraftInput = JSON.parse(sentBodies[0].input);
  assert.equal(sentDraftInput.parentTask.title.length, NAME_MAX);
  assert.equal(sentDraftInput.parentTask.description.length, DESC_MAX);

  // Task suggestions & Ask do not truncate long descriptions, reasons, sections, headings, points, or subpoints
  const longText = "X".repeat(2200);
  const longReason = "R".repeat(400);
  const suggestRes = await suggestTasksWithGemini({
    question: "Suggest next steps",
    snapshot,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        status: "completed",
        steps: [
          {
            type: "model_output",
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  suggestions: Array.from({ length: 7 }, (_, idx) => ({
                    kind: "task",
                    title: `Idea ${idx}`,
                    description: fullDesc,
                    targetScope: "main",
                    parentTaskId: "",
                    reason: longReason,
                  })),
                  emptyMessage: "",
                }),
              },
            ],
          },
        ],
      }),
    }),
  });
  assert.equal(suggestRes.suggestions.length, 7);
  assert.equal(suggestRes.suggestions[0].reason.length, 400);
  assert.equal(suggestRes.suggestions[0].description.length, DESC_MAX);

  const longHeading = "H".repeat(200);
  const longSub = "S".repeat(800);
  const askRes = await queryWeeklyTasksWithGemini({
    question: "Give me all details",
    snapshot,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        status: "completed",
        steps: [
          {
            type: "model_output",
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  summary: longText,
                  sections: Array.from({ length: 10 }, () => ({
                    heading: longHeading,
                    style: "bullets",
                    points: Array.from({ length: 22 }, () => ({
                      text: longText,
                      subpoints: Array.from({ length: 14 }, () => longSub),
                    })),
                  })),
                }),
              },
            ],
          },
        ],
      }),
    }),
  });
  assert.equal(askRes.summary.length, 2200);
  assert.equal(askRes.sections.length, 10);
  assert.equal(askRes.sections[0].heading.length, 200);
  assert.equal(askRes.sections[0].points.length, 22);
  assert.equal(askRes.sections[0].points[0].text.length, 2200);
  assert.equal(askRes.sections[0].points[0].subpoints.length, 14);
  assert.equal(askRes.sections[0].points[0].subpoints[0].length, 800);
});

test("single model selection shows clean names, Pacific-day usage tracking, and Suggest/Ask calls work accurately", async () => {
  globalThis.localStorage = createMemoryStorage();
  setGeminiApiKey("test-key-123");

  assert.equal(getSelectedGeminiModel(), DEFAULT_GEMINI_MODEL);
  assert.equal(DEFAULT_GEMINI_MODEL, "gemini-helium");
  assert.equal(setSelectedGeminiModel("models/gemini-4-neon").model, "gemini-4-neon");
  assert.equal(getSelectedGeminiModel(), "gemini-4-neon");

  // Curated options display clean model names without Free/Paid/Recommended tags
  assert.ok(GEMINI_MODEL_OPTIONS.length >= 5);
  for (const opt of GEMINI_MODEL_OPTIONS) {
    assert.doesNotMatch(opt.label, /Free|Paid|Recommended/i);
  }

  assert.equal(
    extractInteractionOutputText({
      steps: [
        { type: "thought", summary: [{ type: "text", text: "thinking..." }] },
        {
          type: "model_output",
          content: [{ type: "text", text: '{"title":"Ok","description":""}' }],
        },
      ],
    }),
    '{"title":"Ok","description":""}',
  );

  // Pacific-day usage tracking & RPD remaining math
  assert.equal(setDailyRequestLimit("50").limit, 50);
  assert.equal(getDailyRequestLimit(), 50);

  const day1 = Date.UTC(2026, 11, 25, 18, 0, 0); // 10:00 AM PT on Dec 25
  const day2 = Date.UTC(2026, 11, 26, 18, 0, 0); // 10:00 AM PT on Dec 26
  recordGeminiUsage({
    model: "gemini-4-neon",
    usage: {
      total_input_tokens: 120,
      total_output_tokens: 80,
      total_thought_tokens: 20,
      total_tool_use_tokens: 10,
      total_tokens: 230,
    },
    nowMs: day1,
  });
  const statsDay1 = getAiUsageStats(day1);
  assert.equal(statsDay1.pacificDay, getPacificDayKey(day1));
  assert.equal(statsDay1.todayRequests, 1);
  assert.equal(statsDay1.todayTotalTokens, 230);
  assert.equal(statsDay1.remainingToday, 49);

  // Next Pacific day rolls today* counters while preserving all-time totals
  const statsDay2 = getAiUsageStats(day2);
  assert.equal(statsDay2.todayRequests, 0);
  assert.equal(statsDay2.totalRequests, 1);
  assert.equal(statsDay2.totalTokens, 230);
  assert.equal(statsDay2.remainingToday, 50);

  const usageHtml = buildAiUsageSummaryHTML(statsDay1);
  assert.match(usageHtml, /Remaining today \(est\.\)/);
  assert.match(usageHtml, /49 \/ 50/);

  resetAiUsageStats();
  assert.equal(getAiUsageStats(day1).totalRequests, 0);

  // Single chosen model is used across Describe, Suggest task, AND Query
  const requests = [];
  const fakeFetch = async (url, opts) => {
    const parsedBody = JSON.parse(opts.body);
    requests.push({ url, opts, body: parsedBody });

    if (parsedBody.response_format?.schema?.properties?.sections) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: "v1_query",
          status: "completed",
          usage: {
            total_input_tokens: 300,
            total_output_tokens: 150,
            total_tool_use_tokens: 40,
            total_tokens: 490,
          },
          steps: [
            {
              type: "model_output",
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    summary: "Focus on **Auth refactor** first before starting new tasks.",
                    sections: [
                      {
                        heading: "Next steps",
                        style: "numbered",
                        points: [
                          {
                            text: "**Auth refactor** (`doing`): Finish PKCE flow.",
                            subpoints: ["Enable PKCE", "Rotate tokens"],
                          },
                        ],
                      },
                    ],
                  }),
                },
              ],
            },
          ],
        }),
      };
    }

    if (parsedBody.response_format?.schema?.properties?.title) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: "v1_1",
          status: "completed",
          usage: { total_input_tokens: 40, total_output_tokens: 20, total_tokens: 60 },
          steps: [
            {
              type: "model_output",
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    title: `${"A".repeat(NAME_MAX + 25)}\nmultiline`,
                    description: "Step 1\nStep 2",
                  }),
                },
              ],
            },
          ],
        }),
      };
    }

    return {
      ok: true,
      status: 200,
      json: async () => ({
        id: "v1_2",
        status: "completed",
        usage: { total_input_tokens: 80, total_output_tokens: 60, total_tokens: 140 },
        steps: [
          {
            type: "model_output",
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  suggestions: [
                    {
                      kind: "task",
                      title: "Finish API cleanup",
                      description: "Complete remaining endpoints",
                      targetScope: "ws-1",
                      parentTaskId: "",
                      reason: "Unblocks release",
                    },
                    {
                      kind: "subtask",
                      title: "Add PKCE unit test",
                      description: "Cover refresh flow",
                      targetScope: "ws-1",
                      parentTaskId: "task-parent-1",
                      reason: "Tests auth refactor",
                    },
                    {
                      kind: "task",
                      title: "Invalid scope fallback",
                      description: "Should fall back to main",
                      targetScope: "non-existent",
                      parentTaskId: "",
                      reason: "Keeps backlog clean",
                    },
                  ],
                  emptyMessage: "",
                }),
              },
            ],
          },
        ],
      }),
    };
  };

  const draft = await draftTaskWithGemini({
    prompt: "ship release notes",
    isSubtask: true,
    scopeName: "Workspace: Launch",
    parentTask: { title: "v3.6 Release", description: "Prepare rollout" },
    fetchImpl: fakeFetch,
  });
  assert.equal(draft.title.length, NAME_MAX);
  assert.equal(draft.description, "Step 1\nStep 2");
  assert.equal(requests[0].body.model, "gemini-4-neon");
  assert.equal(requests[0].url, "https://generativelanguage.googleapis.com/v1/interactions");
  assert.equal(requests[0].opts.headers["x-goog-api-key"], "test-key-123");
  assert.equal(requests[0].body.store, false);
  assert.equal(requests[0].body.response_format.mime_type, "application/json");

  const snapshot = {
    startDay: "2026-12-19",
    endDay: "2026-12-25",
    counts: { total: 2, todo: 1, doing: 1, done: 0, "wont-do": 0 },
    activeScopes: [
      { id: "main", name: "Main list" },
      { id: "ws-1", name: "Launch" },
    ],
    items: [
      {
        id: "task-parent-1",
        scopeId: "ws-1",
        scopeName: "Launch",
        archived: false,
        title: "Auth refactor",
        status: "doing",
      },
    ],
  };

  const suggested = await suggestTasksWithGemini({
    question: "What tasks should I add for auth and API cleanup?",
    snapshot,
    fetchImpl: fakeFetch,
  });
  assert.equal(requests[1].body.model, "gemini-4-neon");
  assert.equal(suggested.suggestions.length, 3);
  assert.equal(suggested.suggestions[0].kind, "task");
  assert.equal(suggested.suggestions[0].targetScope, "ws-1");
  assert.equal(suggested.suggestions[1].kind, "subtask");
  assert.equal(suggested.suggestions[1].parentTaskId, "task-parent-1");
  assert.equal(suggested.suggestions[1].parentTaskTitle, "Auth refactor");
  assert.equal(suggested.suggestions[2].targetScope, "main");
  assert.equal(suggested.suggestions[0].addedScopeId, null);

  const queryRes = await queryWeeklyTasksWithGemini({
    question: "How should I approach my auth refactor?",
    snapshot,
    fetchImpl: fakeFetch,
  });
  assert.equal(requests[2].body.model, "gemini-4-neon");
  assert.equal(requests[2].body.tools, undefined);
  assert.equal(requests[2].body.response_format.mime_type, "application/json");
  assert.ok(requests[2].body.response_format.schema.properties.sections);
  assert.match(queryRes.summary, /Auth refactor/);
  assert.equal(queryRes.sections.length, 1);
  assert.equal(queryRes.sections[0].heading, "Next steps");
  assert.equal(queryRes.sections[0].style, "numbered");
  assert.deepEqual(queryRes.sections[0].points[0].subpoints, [
    "Enable PKCE",
    "Rotate tokens",
  ]);

  saveCachedReviewQuery(queryRes);
  assert.equal(loadCachedReviewQuery().question, "How should I approach my auth refactor?");

  // Legacy cached Ask format ({ answer }) still loads cleanly for backward compatibility
  saveCachedReviewQuery({ question: "Legacy?", answer: "Old paragraph answer." });
  assert.equal(loadCachedReviewQuery().answer, "Old paragraph answer.");

  // Usage incremented across all 3 calls (60 + 140 + 490 = 690 tokens)
  const afterStats = getAiUsageStats();
  assert.equal(afterStats.todayRequests, 3);
  assert.equal(afterStats.todayTotalTokens, 690);

  saveCachedTaskSuggestions(suggested);
  const loaded = loadCachedTaskSuggestions();
  assert.equal(loaded.suggestions.length, 3);

  const updated = markCachedTaskSuggestionAdded(suggested.suggestions[0].id, {
    scopeId: "ws-1",
  });
  assert.equal(updated.suggestions[0].addedScopeId, "ws-1");

  // Missing key & HTTP errors surface clean messages
  setGeminiApiKey("");
  await assert.rejects(
    () => draftTaskWithGemini({ prompt: "test", fetchImpl: fakeFetch }),
    (err) => err.code === "MISSING_KEY",
  );
  setGeminiApiKey("bad-key");
  await assert.rejects(
    () =>
      draftTaskWithGemini({
        prompt: "test",
        fetchImpl: async () => ({
          ok: false,
          status: 429,
          json: async () => ({
            error: { message: "You exceeded your current quota", code: "too_many_requests" },
          }),
        }),
      }),
    /You exceeded your current quota/,
  );
  assert.ok(getAiUsageStats().lastRateLimitAt != null);
});

test("index.html and AI/Review HTML builders expose Ask + Suggest task toggle, header Gemini key button, multi-key #aiKeyView, fullscreen #aiDataPreviewSheet, Describe button, and XSS escaping", () => {
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  for (const id of [
    "homeAiBtn",
    "reviewView",
    "reviewBackBtn",
    "reviewInfoBtn",
    "reviewSuggestToggleBtn",
    "reviewAiKeyBtn",
    "reviewSnapshotCard",
    "reviewAskPanel",
    "reviewAskForm",
    "reviewAskInput",
    "reviewAskClearBtn",
    "reviewAskSubmitBtn",
    "reviewAskResult",
    "reviewPlanSection",
    "aiKeyView",
    "aiKeyBackBtn",
    "aiKeyDropdown",
    "aiKeyDropdownBtn",
    "aiKeyDropdownLabel",
    "aiKeyDropdownPanel",
    "aiKeyOptionsList",
    "aiKeyNewNameInput",
    "aiKeyNewInput",
    "aiKeyNewToggleBtn",
    "aiKeyAddBtn",
    "itemFormDescribeBtn",
    "aiModelSelect",
    "aiCustomModelRow",
    "aiCustomModelInput",
    "aiUsageInfoBtn",
    "aiUsageInfoNote",
    "aiUsageSummary",
    "aiRpdLimitInput",
    "resetAiUsageBtn",
    "saveAiKeyBtn",
    "viewAiDataBtn",
    "aiDataPreviewSheet",
    "closeAiDataPreviewSheet",
    "copyAiDataPreviewBtn",
    "aiDataPreviewPre",
  ]) {
    assert.ok(html.includes(`id="${id}"`), `Expected #${id} in index.html`);
  }

  for (const removedId of [
    "menuReviewBtn",
    "menuAiKeyBtn",
    "menuAiKeyStatus",
    "reviewAskTabBtn",
    "reviewTabBtn",
    "reviewReviewPanel",
    "reviewFeedbackCard",
    "reviewModelTabBtn",
    "reviewModelPanel",
    "aiKeySheet",
    "closeAiKeySheet",
    "aiModelRefreshBtn",
    "aiDataPreviewMeta",
  ]) {
    assert.equal(html.includes(`id="${removedId}"`), false, `Unexpected #${removedId} in index.html`);
  }

  // Verify #reviewView header holds Suggest task toggle and Gemini key button (no Review button)
  const reviewStart = html.indexOf('id="reviewView"');
  const reviewBodyIdx = html.indexOf('id="reviewBody"', reviewStart);
  const reviewHeadHtml = html.slice(reviewStart, reviewBodyIdx);
  assert.ok(reviewHeadHtml.includes('id="reviewSuggestToggleBtn"'));
  assert.ok(reviewHeadHtml.includes('id="reviewAiKeyBtn"'));

  // Verify Ask search bar and Suggest task plan section live inside #reviewAskPanel
  assert.match(html, /id="reviewAskInput"[\s\S]*?placeholder="ask about your tasks"/);
  const askPanelIdx = html.indexOf('id="reviewAskPanel"');
  const askResultIdx = html.indexOf('id="reviewAskResult"');
  const planIdx = html.indexOf('id="reviewPlanSection"');
  const aiKeyViewIdx = html.indexOf('id="aiKeyView"');
  assert.ok(askPanelIdx > 0 && askPanelIdx < askResultIdx && askResultIdx < planIdx && planIdx < aiKeyViewIdx);

  // Verify #aiKeyView uses top bar with Back & Save (no visible header title) and clean hairline sections
  const aiKeyBodyIdx = html.indexOf('class="ai-key-body"', aiKeyViewIdx);
  const aiKeyHeadHtml = html.slice(aiKeyViewIdx, aiKeyBodyIdx);
  assert.doesNotMatch(aiKeyHeadHtml, /<h1[^>]*class="view-top-title"/);
  assert.ok(aiKeyHeadHtml.includes('id="aiKeyBackBtn"'));
  assert.ok(aiKeyHeadHtml.includes('id="saveAiKeyBtn"'));

  // Verify #aiDataPreviewSheet uses full-screen edge-to-edge layout without meta filler text
  assert.ok(
    html.includes('class="sheet-backdrop is-fullscreen hidden" id="aiDataPreviewSheet"'),
  );
  const previewStart = html.indexOf('id="aiDataPreviewSheet"');
  const previewEnd = html.indexOf('id="dtSheet"', previewStart);
  const previewHtml = html.slice(previewStart, previewEnd);
  assert.match(previewHtml, /class="sheet is-fullscreen"/);
  assert.equal(previewHtml.includes('class="sheet-handle"'), false);

  const css = ["tokens.css", "base.css", "shell.css", "lists.css", "views.css", "sheets.css"]
    .map((file) => fs.readFileSync(path.join(rootDir, "css", file), "utf8"))
    .join("\n");
  const aiFieldBlock = css.match(/\.ai-field-input\s*\{[\s\S]*?\}/)?.[0] || "";
  const aiSelectBlock = css.match(/\.ai-model-select\s*\{[\s\S]*?\}/)?.[0] || "";
  const fullscreenSheetBlock = css.match(/\.sheet\.is-fullscreen\s*\{[\s\S]*?\}/)?.[0] || "";
  assert.match(css, /--text-lg:\s*1rem;/);
  assert.match(aiFieldBlock, /font-size:\s*var\(--text-base\)/);
  assert.match(aiFieldBlock, /color:\s*var\(--text\)/);
  assert.match(aiSelectBlock, /font-size:\s*var\(--text-base\)/);
  assert.match(aiSelectBlock, /color:\s*var\(--text\)/);
  assert.match(fullscreenSheetBlock, /width:\s*100%/);
  assert.match(fullscreenSheetBlock, /border-radius:\s*0/);

  // Verify Suggestion card typography & color tokens match the main app scale
  const reviewIdeaTitleBlock =
    css.match(/^\.review-idea-title\s*\{[\s\S]*?\}/m)?.[0] || "";
  assert.match(css, /--text-2xl:\s*1\.25rem;/);
  assert.match(reviewIdeaTitleBlock, /font-size:\s*var\(--text-2xl\)/);
  assert.match(reviewIdeaTitleBlock, /color:\s*var\(--text\)/);

  // Verify no stray closing </svg> before #statsMonthlySvg
  assert.equal(html.includes("</svg>\n            <svg\n              id=\"statsMonthlySvg\""), false);
  assert.equal(html.includes("</svg>\r\n            <svg\r\n              id=\"statsMonthlySvg\""), false);

  const formattedAnswer = formatDescriptiveAnswerHTML(
    "## Plan <script>alert(1)</script>\n\nDo **step one** now.\n- Item A\n- Item B",
  );
  assert.doesNotMatch(formattedAnswer, /<script>/);
  assert.match(formattedAnswer, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(formattedAnswer, /<strong>step one<\/strong>/);
  assert.match(formattedAnswer, /<ul><li>Item A<\/li><li>Item B<\/li><\/ul>/);

  const structuredAskHtml = buildAskResultHTML({
    question: "How to optimize?",
    model: "gemini-4-neon",
    askedAt: Date.now(),
    summary: "Focus on **PKCE** `auth` <script>alert(1)</script>.",
    sections: [
      {
        heading: "Completed <img src=x>",
        style: "bullets",
        points: [
          {
            text: "**API cleanup** — Done *today*.",
            subpoints: ["Cleaned `token` store", "Added `<safe>` check"],
          },
        ],
      },
      {
        heading: "Next steps",
        style: "numbered",
        points: [{ text: "Deploy to staging", subpoints: [] }],
      },
    ],
  });
  assert.doesNotMatch(structuredAskHtml, /<script>|<img/);
  assert.match(structuredAskHtml, /<p class="review-ask-summary">Focus on <strong>PKCE<\/strong> <code>auth<\/code> &lt;script&gt;alert\(1\)&lt;\/script&gt;\.<\/p>/);
  assert.match(structuredAskHtml, /<h2 class="stats-card-title">Completed &lt;img src=x&gt;<\/h2>/);
  assert.match(structuredAskHtml, /<ul class="review-ask-list"><li><span><strong>API cleanup<\/strong> — Done <em>today<\/em>\.<\/span><ul class="review-ask-sublist"><li>Cleaned <code>token<\/code> store<\/li><li>Added <code>&lt;safe&gt;<\/code> check<\/li><\/ul><\/li><\/ul>/);
  assert.match(structuredAskHtml, /<ol class="review-ask-list"><li><span>Deploy to staging<\/span><\/li><\/ol>/);
  assert.match(structuredAskHtml, /gemini-4-neon/);
  assert.match(structuredAskHtml, /data-review-ui="clear-query"/);

  // Legacy cached Ask results with { answer } continue rendering safely
  const askHtml = buildAskResultHTML({
    question: "How to optimize?",
    model: "gemini-4-neon",
    askedAt: Date.now(),
    answer: "First paragraph <script>alert(1)</script>.\n\nSecond paragraph with **PKCE**.",
  });
  assert.doesNotMatch(askHtml, /<script>/);
  assert.match(askHtml, /<p>First paragraph &lt;script&gt;alert\(1\)&lt;\/script&gt;\.<\/p>/);
  assert.match(askHtml, /<p>Second paragraph with <strong>PKCE<\/strong>\.<\/p>/);

  const askMissingKeyHtml = buildAskResultHTML(null, {
    error: "Connect your Gemini API key to ask about your tasks.",
    hasKey: false,
  });
  assert.match(askMissingKeyHtml, /Open Gemini API key/);
  assert.match(askMissingKeyHtml, /data-review-ui="key"/);

  const formStart = html.indexOf('id="itemFormSheet"');
  const formBodyStart = html.indexOf('class="sheet-body"', formStart);
  const formHeadHtml = html.slice(formStart, formBodyStart);
  assert.ok(formHeadHtml.includes('id="itemFormDescribeBtn"'));
  assert.match(formHeadHtml, /id="itemFormSheetTitle"[\s\S]*?class="sheet-title hidden"|class="sheet-title hidden"[\s\S]*?id="itemFormSheetTitle"/);

  const expectedStart = new Date(2026, 11, 19, 12, 0, 0, 0).toLocaleDateString(
    undefined,
    { month: "short", day: "numeric" },
  );
  const expectedEnd = new Date(2026, 11, 25, 12, 0, 0, 0).toLocaleDateString(
    undefined,
    { month: "short", day: "numeric" },
  );
  assert.equal(
    formatReviewDateRange("2026-12-19", "2026-12-25"),
    `${expectedStart} – ${expectedEnd}`,
  );

  const snapHtml = buildReviewSnapshotHTML({
    startDay: "2026-12-19",
    endDay: "2026-12-25",
    counts: { total: 4, todo: 1, doing: 1, done: 2, "wont-do": 0 },
  });
  assert.match(snapHtml, /Last 7 days/);
  assert.match(snapHtml, /<strong>4<\/strong> total/);

  // Task & subtask suggestions HTML builder escapes XSS and renders empty message cleanly
  const suggestHtml = buildTaskSuggestionsHTML(
    {
      model: "gemini-helium",
      askedAt: Date.now(),
      suggestions: [
        {
          id: "sug-1",
          kind: "task",
          title: "Plan <script>alert(1)</script>",
          description: "Desc <b>bold</b>",
          targetScope: "ws-1",
          parentTaskId: "",
          parentTaskTitle: "",
          reason: "Reason & focus",
          addedScopeId: null,
        },
        {
          id: "sug-2",
          kind: "subtask",
          title: "Verify token refresh",
          description: "",
          targetScope: "main",
          parentTaskId: "t-parent",
          parentTaskTitle: "Auth <Ops>",
          reason: "Subtask check",
          addedScopeId: "main",
          addedParentTitle: "Auth <Ops>",
        },
      ],
    },
    [
      { id: "main", name: "Main list" },
      { id: "ws-1", name: "Work <Ops>" },
    ],
  );
  assert.doesNotMatch(suggestHtml, /<script>/);
  assert.match(suggestHtml, /Plan &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(suggestHtml, /Work &lt;Ops&gt;/);
  assert.match(suggestHtml, /data-review-action="add" data-idea-id="sug-1"/);
  assert.match(suggestHtml, /data-review-action="edit-add" data-idea-id="sug-1"/);
  assert.match(suggestHtml, /Subtask · Auth &lt;Ops&gt;/);
  assert.match(suggestHtml, /Added to Auth &lt;Ops&gt;/);

  const emptySuggestHtml = buildTaskSuggestionsHTML({
    model: "gemini-helium",
    askedAt: Date.now(),
    suggestions: [],
    emptyMessage: "No tasks are relevant to that question.",
  });
  assert.match(emptySuggestHtml, /No tasks are relevant to that question\./);
  assert.doesNotMatch(emptySuggestHtml, /review-idea-card/);

  const optionsHtml = buildApiKeyOptionsHTML(
    [{ id: "k1", name: "Personal <1>", key: "AIza-1234567890" }],
    "k1",
  );
  assert.match(optionsHtml, /Personal &lt;1&gt;/);
  assert.match(optionsHtml, /AIza••••7890/);
  assert.match(optionsHtml, /data-key-action="delete"/);
  assert.match(optionsHtml, /data-key-action="edit"/);
  assert.ok(DESC_MAX === 1000 && NAME_MAX === 150);
});

test("taskSheet shows subtle Describe button in add modes, and aiSettingsView supports multi-key dropdown (add/switch/edit/confirmed delete), clean model list, and fullscreen JSON viewer", async () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();
  setReorderMode(true);

  const customCat = addCategory("Engineering", "#58b9dc").category;

  const makeEl = (extra = {}) => {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    return {
      isConnected: true,
      disabled: false,
      value: "",
      textContent: "",
      innerHTML: "",
      type: "text",
      rows: 4,
      maxLength: 1000,
      selectionStart: 0,
      dataset: {},
      classList: {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        toggle: (name, force) => {
          if (force === undefined) {
            if (classes.has(name)) classes.delete(name);
            else classes.add(name);
          } else if (force) {
            classes.add(name);
          } else {
            classes.delete(name);
          }
        },
        contains: (name) => classes.has(name),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      removeAttribute: (k) => attrs.delete(k),
      hasAttribute: (k) => attrs.has(k),
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      click: () => {
        for (const fn of listeners.get("click") || []) fn({ target: null });
      },
      dispatchClick: (target = null) => {
        for (const fn of listeners.get("click") || []) fn({ target });
      },
      focus: () => {},
      setSelectionRange: () => {},
      closest: () => null,
      contains: () => false,
      querySelector: () => makeEl(),
      ...extra,
    };
  };

  const sheetDialog = makeEl();
  const itemFormSheet = makeEl({ querySelector: () => sheetDialog });
  itemFormSheet.classList.add("hidden");
  const textPopoutSheet = makeEl();
  textPopoutSheet.classList.add("hidden");
  const confirmSheet = makeEl();
  confirmSheet.classList.add("hidden");
  const confirmOkBtn = makeEl();
  const confirmCancelBtn = makeEl();
  const aiKeyOptionsList = makeEl();

  const elements = new Map([
    ["itemFormSheet", itemFormSheet],
    ["closeItemFormSheet", makeEl()],
    ["itemFormSheetTitle", makeEl()],
    ["itemFormDescribeBtn", makeEl()],
    ["saveItemFormBtn", makeEl()],
    ["itemFormTitleLabel", makeEl()],
    ["itemFormCategoryRow", makeEl()],
    ["itemFormCategoryChips", makeEl()],
    ["itemFormTitleBtn", makeEl()],
    ["itemFormTitlePreview", makeEl()],
    ["itemFormTitleCount", makeEl()],
    ["itemFormStartBtn", makeEl()],
    ["itemFormStartText", makeEl()],
    ["itemFormEndBtn", makeEl()],
    ["itemFormEndText", makeEl()],
    ["itemFormDescBtn", makeEl()],
    ["itemFormDescPreview", makeEl()],
    ["itemFormDescCount", makeEl()],
    ["textPopoutSheet", textPopoutSheet],
    ["textPopoutCancelBtn", makeEl()],
    ["textPopoutDoneBtn", makeEl()],
    ["textPopoutTitle", makeEl()],
    ["textPopoutLabel", makeEl()],
    ["textPopoutInput", makeEl()],
    ["textPopoutCount", makeEl()],
    ["confirmSheet", confirmSheet],
    ["confirmOkBtn", confirmOkBtn],
    ["confirmCancelBtn", confirmCancelBtn],
    ["confirmMsg", makeEl()],
    ["aiKeyBackBtn", makeEl()],
    ["saveAiKeyBtn", makeEl()],
    ["aiKeyDropdown", makeEl()],
    ["aiKeyDropdownBtn", makeEl()],
    ["aiKeyDropdownLabel", makeEl()],
    ["aiKeyDropdownPanel", makeEl()],
    ["aiKeyOptionsList", aiKeyOptionsList],
    ["aiKeyNewNameInput", makeEl()],
    ["aiKeyNewInput", makeEl()],
    ["aiKeyNewToggleBtn", makeEl()],
    ["aiKeyAddBtn", makeEl()],
    ["aiModelSelect", makeEl()],
    ["aiCustomModelRow", makeEl()],
    ["aiCustomModelInput", makeEl()],
    ["aiUsageInfoBtn", makeEl()],
    ["aiUsageInfoNote", makeEl()],
    ["aiUsageSummary", makeEl()],
    ["aiRpdLimitInput", makeEl()],
    ["resetAiUsageBtn", makeEl()],
    ["viewAiDataBtn", makeEl()],
    ["aiDataPreviewSheet", makeEl()],
    ["closeAiDataPreviewSheet", makeEl()],
    ["copyAiDataPreviewBtn", makeEl()],
    ["aiDataPreviewPre", makeEl()],
    ["toast", makeEl()],
  ]);

  const prevDoc = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevFetch = globalThis.fetch;

  globalThis.HTMLElement = class {};
  globalThis.document = {
    getElementById: (id) => elements.get(id) || null,
    querySelector: () => null,
    addEventListener: () => {},
    activeElement: null,
  };
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      id: "v1_mock",
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                title: "Refactor auth flow",
                description: "1. Audit token storage\n2. Add retry guard",
              }),
            },
          ],
        },
      ],
    }),
  });

  try {
    let returnedTo = null;
    let openAiSettingsCount = 0;
    let settingsChangedCount = 0;
    initModalSheets();
    initAiSettingsView({
      onBack: (dest) => {
        returnedTo = dest;
      },
      onSettingsChanged: () => {
        settingsChangedCount += 1;
      },
    });
    initTaskSheets(() => {}, {
      onOpenAiSettings: () => {
        openAiSettingsCount += 1;
        setAiSettingsReturnHash("#todo");
        activateAiSettingsView();
      },
    });

    // 1. Describe without key closes form and opens #aiKeyView with clean model list (no Free/Paid optgroups)
    openAddTaskSheet({ categoryId: customCat.id });
    elements.get("itemFormDescribeBtn").click();
    assert.equal(openAiSettingsCount, 1);
    assert.equal(itemFormSheet.classList.contains("hidden"), true);

    const modelHtml = elements.get("aiModelSelect").innerHTML;
    assert.equal(modelHtml.includes("<optgroup"), false);
    assert.doesNotMatch(modelHtml, /Free|Paid|Recommended/i);

    // Dropdown starts open when unconfigured; adding 2 named keys lets user switch between them
    assert.equal(elements.get("aiKeyDropdownPanel").classList.contains("hidden"), false);
    assert.equal(elements.get("aiKeyNewInput").type, "password");
    elements.get("aiKeyNewToggleBtn").click();
    assert.equal(elements.get("aiKeyNewInput").type, "text");

    elements.get("aiKeyNewNameInput").value = "Personal";
    elements.get("aiKeyNewInput").value = "AIza-personal-key";
    elements.get("aiKeyAddBtn").click();
    assert.equal(getGeminiApiKey(), "AIza-personal-key");
    assert.equal(elements.get("aiKeyDropdownLabel").textContent, "Personal");

    elements.get("aiKeyDropdownBtn").click();
    elements.get("aiKeyNewNameInput").value = "Work";
    elements.get("aiKeyNewInput").value = "AIza-work-key";
    elements.get("aiKeyAddBtn").click();
    assert.equal(getGeminiApiKeys().length, 2);
    assert.equal(getGeminiApiKey(), "AIza-work-key");
    assert.equal(elements.get("aiKeyDropdownLabel").textContent, "Work");

    // Switching back to Personal inside dropdown options
    const [personalKey, workKey] = getGeminiApiKeys();
    aiKeyOptionsList.dispatchClick({
      closest: (sel) =>
        sel === "[data-key-action]"
          ? {
              getAttribute: (a) =>
                a === "data-key-action"
                  ? "select"
                  : a === "data-key-id"
                    ? personalKey.id
                    : null,
            }
          : null,
    });
    assert.equal(getGeminiApiKey(), "AIza-personal-key");
    assert.equal(elements.get("aiKeyDropdownLabel").textContent, "Personal");

    // Editing Work option inline & deleting Work option with confirmation
    elements.get("aiKeyDropdownBtn").click();
    aiKeyOptionsList.dispatchClick({
      closest: (sel) =>
        sel === "[data-key-action]"
          ? {
              getAttribute: (a) =>
                a === "data-key-action"
                  ? "edit"
                  : a === "data-key-id"
                    ? workKey.id
                    : null,
            }
          : null,
    });
    assert.match(aiKeyOptionsList.innerHTML, /data-edit-field="name"/);

    const editOptionMock = {
      querySelector: (sel) =>
        sel === '[data-edit-field="name"]'
          ? { value: "Work Updated" }
          : sel === '[data-edit-field="key"]'
            ? { value: "AIza-work-updated", focus: () => {} }
            : null,
    };
    aiKeyOptionsList.dispatchClick({
      closest: (sel) =>
        sel === "[data-key-action]"
          ? {
              getAttribute: (a) =>
                a === "data-key-action"
                  ? "save-edit"
                  : a === "data-key-id"
                    ? workKey.id
                    : null,
              closest: (s2) => (s2 === "[data-key-id]" ? editOptionMock : null),
            }
          : null,
    });
    assert.equal(
      getGeminiApiKeys().find((k) => k.id === workKey.id).name,
      "Work Updated",
    );

    // Delete asks confirmation first; cancelling preserves, confirming removes
    aiKeyOptionsList.dispatchClick({
      closest: (sel) =>
        sel === "[data-key-action]"
          ? {
              getAttribute: (a) =>
                a === "data-key-action"
                  ? "delete"
                  : a === "data-key-id"
                    ? workKey.id
                    : null,
            }
          : null,
    });
    assert.equal(confirmSheet.classList.contains("hidden"), false);
    confirmCancelBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(getGeminiApiKeys().length, 2);

    aiKeyOptionsList.dispatchClick({
      closest: (sel) =>
        sel === "[data-key-action]"
          ? {
              getAttribute: (a) =>
                a === "data-key-action"
                  ? "delete"
                  : a === "data-key-id"
                    ? workKey.id
                    : null,
            }
          : null,
    });
    confirmOkBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(getGeminiApiKeys().length, 1);

    elements.get("aiModelSelect").value = "gemini-4-carbon";
    elements.get("aiRpdLimitInput").value = "100";
    elements.get("saveAiKeyBtn").click();
    assert.equal(getSelectedGeminiModel(), "gemini-4-carbon");
    assert.equal(getDailyRequestLimit(), 100);
    assert.ok(settingsChangedCount >= 1);

    elements.get("aiKeyBackBtn").click();
    assert.equal(returnedTo, "#todo");

    // 2. Add task mode shows Describe button and hides static "New task" title
    openAddTaskSheet({ categoryId: customCat.id });
    assert.equal(elements.get("itemFormDescribeBtn").classList.contains("hidden"), false);
    assert.equal(elements.get("itemFormSheetTitle").classList.contains("hidden"), true);
    assert.match(elements.get("itemFormDescribeBtn").innerHTML, /Describe task/);

    // Describe task flow populates title & description without altering customCat
    elements.get("itemFormDescribeBtn").click();
    assert.equal(textPopoutSheet.classList.contains("hidden"), false);
    elements.get("textPopoutInput").value = "clean up auth tokens";
    elements.get("textPopoutDoneBtn").click();

    await new Promise((resolve) => setTimeout(resolve, 15));

    assert.equal(elements.get("itemFormTitlePreview").textContent, "Refactor auth flow");
    assert.equal(
      elements.get("itemFormDescPreview").textContent,
      "1. Audit token storage\n2. Add retry guard",
    );

    elements.get("saveItemFormBtn").click();
    const created = getTasks()[0];
    assert.equal(created.title, "Refactor auth flow");
    assert.equal(created.description, "1. Audit token storage\n2. Add retry guard");
    assert.equal(created.categoryId, customCat.id);

    // 3. Edit mode restores static title and hides Describe button
    openEditSheet({ kind: "task", taskId: created.id });
    assert.equal(elements.get("itemFormDescribeBtn").classList.contains("hidden"), true);
    assert.equal(elements.get("itemFormSheetTitle").classList.contains("hidden"), false);
    assert.equal(elements.get("itemFormSheetTitle").textContent, "Edit task");

    // 4. Add subtask mode shows "Describe subtask" button
    openAddSubtaskSheet(created.id);
    assert.equal(elements.get("itemFormDescribeBtn").classList.contains("hidden"), false);
    assert.equal(elements.get("itemFormSheetTitle").classList.contains("hidden"), true);
    assert.match(elements.get("itemFormDescribeBtn").innerHTML, /Describe subtask/);

    // 5. View AI data opens full-screen JSON without meta filler
    elements.get("aiDataPreviewSheet").classList.add("hidden");
    activateAiSettingsView();
    elements.get("viewAiDataBtn").click();
    assert.equal(elements.get("aiDataPreviewSheet").classList.contains("hidden"), false);
    const previewJson = JSON.parse(elements.get("aiDataPreviewPre").textContent);
    assert.ok(Array.isArray(previewJson.items));
    assert.ok(Array.isArray(previewJson.routines));
    assert.ok(Array.isArray(previewJson.habits));
    elements.get("closeAiDataPreviewSheet").click();
  } finally {
    globalThis.document = prevDoc;
    globalThis.HTMLElement = prevHTMLElement;
    globalThis.fetch = prevFetch;
  }
});

test("reviewView runs Ask by default, toggling Suggest task ON auto-runs task/subtask suggestions without text review, handles empty relevance, and wires header Key button", async () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  setGeminiApiKey("AIza-review-key");
  setSelectedGeminiModel("gemini-helium");
  const ws = createWorkspace({ name: "Side Project" }).workspace;
  const mainTask = createTask({ title: "Main weekly task" }).task;

  let suggestCounter = 0;
  let queryCounter = 0;
  let returnEmptyNextSuggest = false;
  const makeEl = () => {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    return {
      isConnected: true,
      disabled: false,
      type: "text",
      value: "",
      placeholder: "",
      textContent: "",
      innerHTML: "",
      rows: 4,
      maxLength: 1000,
      selectionStart: 0,
      classList: {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        toggle: (name, force) => {
          if (force === undefined) {
            if (classes.has(name)) classes.delete(name);
            else classes.add(name);
          } else if (force) {
            classes.add(name);
          } else {
            classes.delete(name);
          }
        },
        contains: (name) => classes.has(name),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      removeAttribute: (k) => attrs.delete(k),
      hasAttribute: (k) => attrs.has(k),
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      click: () => {
        for (const fn of listeners.get("click") || []) fn({ target: null });
      },
      dispatchClick: (target = null) => {
        for (const fn of listeners.get("click") || []) fn({ target });
      },
      dispatchEvent: (evName, payload = {}) => {
        for (const fn of listeners.get(evName) || []) {
          fn({ preventDefault: () => {}, target: null, ...payload });
        }
      },
      focus: () => {},
      setSelectionRange: () => {},
      closest: () => null,
      contains: () => false,
      querySelector: () => makeEl(),
    };
  };

  const reviewBackBtn = makeEl();
  const reviewInfoBtn = makeEl();
  const reviewSuggestToggleBtn = makeEl();
  const reviewAiKeyBtn = makeEl();
  const reviewBody = makeEl();
  const reviewSnapshotCard = makeEl();
  reviewSnapshotCard.classList.add("hidden");

  const reviewAskPanel = makeEl();
  reviewAskPanel.classList.add("is-empty");
  const reviewAskForm = makeEl();
  const reviewAskInput = makeEl();
  const reviewAskClearBtn = makeEl();
  reviewAskClearBtn.classList.add("hidden");
  const reviewAskSubmitBtn = makeEl();
  const reviewAskResult = makeEl();
  reviewAskResult.classList.add("hidden");
  const reviewPlanSection = makeEl();
  reviewPlanSection.classList.add("hidden");

  const elements = new Map([
    ["reviewBackBtn", reviewBackBtn],
    ["reviewInfoBtn", reviewInfoBtn],
    ["reviewSuggestToggleBtn", reviewSuggestToggleBtn],
    ["reviewAiKeyBtn", reviewAiKeyBtn],
    ["reviewBody", reviewBody],
    ["reviewSnapshotCard", reviewSnapshotCard],
    ["reviewAskPanel", reviewAskPanel],
    ["reviewAskForm", reviewAskForm],
    ["reviewAskInput", reviewAskInput],
    ["reviewAskClearBtn", reviewAskClearBtn],
    ["reviewAskSubmitBtn", reviewAskSubmitBtn],
    ["reviewAskResult", reviewAskResult],
    ["reviewPlanSection", reviewPlanSection],
    ["toast", makeEl()],
  ]);

  const prevDoc = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevFetch = globalThis.fetch;
  globalThis.HTMLElement = class {};
  globalThis.document = {
    getElementById: (id) => elements.get(id) || null,
    querySelector: () => null,
    addEventListener: () => {},
    activeElement: null,
  };
  globalThis.fetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.response_format?.schema?.properties?.sections) {
      queryCounter += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: `v1_q_${queryCounter}`,
          status: "completed",
          usage: { total_input_tokens: 100, total_output_tokens: 50, total_tokens: 150 },
          steps: [
            {
              type: "model_output",
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    summary: "Prioritize **Main weekly task** first.",
                    sections: [
                      {
                        heading: "Action plan",
                        style: "numbered",
                        points: [
                          {
                            text: "**Main weekly task** (`todo`): Start today.",
                            subpoints: ["Break into small steps"],
                          },
                        ],
                      },
                    ],
                  }),
                },
              ],
            },
          ],
        }),
      };
    }

    suggestCounter += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        id: `v1_sug_${suggestCounter}`,
        status: "completed",
        usage: { total_input_tokens: 80, total_output_tokens: 40, total_tokens: 120 },
        steps: [
          {
            type: "model_output",
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  returnEmptyNextSuggest
                    ? {
                        suggestions: [],
                        emptyMessage: "No tasks or subtasks are relevant to your question.",
                      }
                    : {
                        suggestions: [
                          {
                            kind: "task",
                            title: `Direct add task #${suggestCounter}`,
                            description: "Add right into workspace",
                            targetScope: ws.id,
                            parentTaskId: "",
                            reason: "Matches your question",
                          },
                          {
                            kind: "subtask",
                            title: `Suggested sub #${suggestCounter}`,
                            description: "Child step for main task",
                            targetScope: "main",
                            parentTaskId: mainTask.id,
                            reason: "Breaks down Main weekly task",
                          },
                          {
                            kind: "task",
                            title: `Edit add task #${suggestCounter}`,
                            description: "Open form before saving",
                            targetScope: "main",
                            parentTaskId: "",
                            reason: "Needs schedule",
                          },
                        ],
                        emptyMessage: "",
                      },
                ),
              },
            ],
          },
        ],
      }),
    };
  };

  let dataChangedCount = 0;
  let editPayload = null;
  let openAiSettingsCount = 0;
  try {
    initReviewView({
      onBackHome: () => {},
      onOpenAiSettings: () => {
        openAiSettingsCount += 1;
      },
      onEditAndAddIdea: (payload) => {
        editPayload = payload;
      },
      onDataChanged: () => {
        dataChangedCount += 1;
      },
    });
    activateReviewView();

    // Default mode is Ask (Suggest task toggle OFF)
    assert.equal(reviewSuggestToggleBtn.getAttribute("aria-pressed"), "false");
    assert.equal(reviewSuggestToggleBtn.classList.contains("is-active"), false);
    assert.equal(reviewAskPanel.classList.contains("is-empty"), true);
    assert.equal(reviewPlanSection.classList.contains("hidden"), true);

    // Header Key button opens Gemini key settings
    reviewAiKeyBtn.dispatchClick();
    assert.equal(openAiSettingsCount, 1);

    // Last 7 days snapshot toggles via header info icon
    assert.equal(reviewSnapshotCard.classList.contains("hidden"), true);
    reviewInfoBtn.dispatchClick();
    assert.equal(reviewSnapshotCard.classList.contains("hidden"), false);
    reviewInfoBtn.dispatchClick();
    assert.equal(reviewSnapshotCard.classList.contains("hidden"), true);

    // Ask query submits and displays structured sections
    reviewAskInput.value = "What should I tackle first?";
    reviewAskInput.dispatchEvent("input");
    assert.equal(reviewAskClearBtn.classList.contains("hidden"), false);
    reviewAskForm.dispatchEvent("submit");
    await new Promise((resolve) => setTimeout(resolve, 15));

    assert.equal(queryCounter, 1);
    assert.equal(reviewAskResult.classList.contains("hidden"), false);
    assert.match(
      reviewAskResult.innerHTML,
      /<p class="review-ask-summary">Prioritize <strong>Main weekly task<\/strong> first\.<\/p>/,
    );

    // Toggling Suggest task ON automatically runs task/subtask suggestions for the asked question right away
    reviewSuggestToggleBtn.dispatchClick();
    await new Promise((resolve) => setTimeout(resolve, 15));

    assert.equal(suggestCounter, 1);
    assert.equal(reviewSuggestToggleBtn.getAttribute("aria-pressed"), "true");
    assert.equal(reviewSuggestToggleBtn.classList.contains("is-active"), true);
    assert.equal(reviewAskResult.classList.contains("hidden"), true);
    assert.equal(reviewPlanSection.classList.contains("hidden"), false);
    assert.match(reviewPlanSection.innerHTML, /Direct add task #1/);
    assert.match(reviewPlanSection.innerHTML, /Subtask · Main weekly task/);

    // "+ Add" on workspace task suggestion
    const sugTask = loadCachedTaskSuggestions().suggestions[0];
    reviewBody.dispatchClick({
      closest: (sel) =>
        sel === "[data-review-action]"
          ? {
              getAttribute: (attr) =>
                attr === "data-review-action"
                  ? "add"
                  : attr === "data-idea-id"
                    ? sugTask.id
                    : null,
            }
          : null,
    });
    assert.equal(dataChangedCount, 1);
    setActiveWorkspace(ws.id);
    assert.ok(getTasks().some((t) => t.title === "Direct add task #1"));
    setActiveWorkspace(null);

    // "+ Add" on subtask suggestion attaches directly under parent task (even with reorder mode off)
    const sugSub = loadCachedTaskSuggestions().suggestions[1];
    reviewBody.dispatchClick({
      closest: (sel) =>
        sel === "[data-review-action]"
          ? {
              getAttribute: (attr) =>
                attr === "data-review-action"
                  ? "add"
                  : attr === "data-idea-id"
                    ? sugSub.id
                    : null,
            }
          : null,
    });
    assert.equal(dataChangedCount, 2);
    assert.ok(
      getTaskById(mainTask.id).subs.some((s) => s.title === "Suggested sub #1"),
    );

    // "Edit & Add" on third task suggestion
    const sugEdit = loadCachedTaskSuggestions().suggestions[2];
    reviewBody.dispatchClick({
      closest: (sel) =>
        sel === "[data-review-action]"
          ? {
              getAttribute: (attr) =>
                attr === "data-review-action"
                  ? "edit-add"
                  : attr === "data-idea-id"
                    ? sugEdit.id
                    : null,
            }
          : null,
    });
    assert.equal(editPayload.title, "Edit add task #1");
    assert.equal(editPayload.kind, "task");
    editPayload.onIdeaAdded("main");
    assert.equal(loadCachedTaskSuggestions().suggestions[2].addedScopeId, "main");

    // When no tasks are relevant to the question asked, displays clean message with no cards
    returnEmptyNextSuggest = true;
    reviewAskInput.value = "What is the weather in Tokyo?";
    reviewAskForm.dispatchEvent("submit");
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(suggestCounter, 2);
    assert.match(
      reviewPlanSection.innerHTML,
      /No tasks or subtasks are relevant to your question\./,
    );
    assert.doesNotMatch(reviewPlanSection.innerHTML, /review-idea-card/);

    // Toggling Suggest task OFF returns to Ask results; submitting without key opens key CTA
    reviewSuggestToggleBtn.dispatchClick();
    assert.equal(reviewSuggestToggleBtn.getAttribute("aria-pressed"), "false");
    assert.equal(reviewPlanSection.classList.contains("hidden"), true);
    assert.equal(reviewAskResult.classList.contains("hidden"), false);

    setGeminiApiKey("");
    reviewBody.dispatchClick({
      closest: (sel) =>
        sel === "[data-review-ui]"
          ? { getAttribute: () => "clear-query" }
          : null,
    });
    assert.equal(reviewAskResult.classList.contains("hidden"), true);
    assert.equal(loadCachedReviewQuery(), null);

    reviewAskInput.value = "What should I do next?";
    reviewAskSubmitBtn.dispatchClick();
    assert.equal(reviewAskResult.classList.contains("hidden"), false);
    assert.match(reviewAskResult.innerHTML, /Open Gemini API key/);
    reviewBody.dispatchClick({
      closest: (sel) =>
        sel === "[data-review-ui]"
          ? { getAttribute: () => "key" }
          : null,
    });
    assert.equal(openAiSettingsCount, 2);
  } finally {
    deactivateReviewView();
    globalThis.document = prevDoc;
    globalThis.HTMLElement = prevHTMLElement;
    globalThis.fetch = prevFetch;
  }
});
