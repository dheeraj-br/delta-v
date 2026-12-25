import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildCompactWeeklyPayload,
  classifyGeminiModelTier,
  draftTaskWithGemini,
  extractInteractionOutputText,
  fetchAvailableGeminiModels,
  generateWeeklyReviewWithGemini,
  getAiUsageStats,
  getDailyRequestLimit,
  getGeminiApiKey,
  getPacificDayKey,
  getSelectedGeminiModel,
  hasGeminiApiKey,
  loadCachedReviewQuery,
  loadCachedWeeklyReview,
  markCachedReviewIdeaAdded,
  queryWeeklyTasksWithGemini,
  recordGeminiUsage,
  resetAiUsageStats,
  saveCachedReviewQuery,
  saveCachedWeeklyReview,
  setDailyRequestLimit,
  setGeminiApiKey,
  setSelectedGeminiModel,
} from "../js/ai.js";
import {
  AI_API_KEY_STORAGE_KEY,
  AI_MODEL_STORAGE_KEY,
  AI_QUERY_STORAGE_KEY,
  AI_REVIEW_STORAGE_KEY,
  AI_RPD_LIMIT_STORAGE_KEY,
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
  buildReviewFeedbackHTML,
  buildReviewPlanHTML,
  buildReviewSnapshotHTML,
  deactivateReviewView,
  formatDescriptiveAnswerHTML,
  formatReviewDateRange,
  initReviewView,
} from "../js/review.js";
import {
  buildAiUsageSummaryHTML,
  initAiKeySheet,
  openGeminiApiKeySheet,
} from "../js/sheets/aiKeySheet.js";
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
  convertTaskToSubtask,
  createCard,
  createHabit,
  createSubtask,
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
  toggleCardDone,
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

test("BYOK API key stays isolated from STORAGE_KEYS and exportState backups", () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  assert.equal(STORAGE_KEYS.includes(AI_API_KEY_STORAGE_KEY), false);
  assert.equal(STORAGE_KEYS.includes(AI_MODEL_STORAGE_KEY), false);
  assert.equal(STORAGE_KEYS.includes(AI_RPD_LIMIT_STORAGE_KEY), false);
  assert.equal(STORAGE_KEYS.includes(AI_USAGE_STORAGE_KEY), false);
  assert.equal(STORAGE_KEYS.includes(AI_REVIEW_STORAGE_KEY), false);
  assert.equal(STORAGE_KEYS.includes(AI_QUERY_STORAGE_KEY), false);
  assert.equal(hasGeminiApiKey(), false);
  assert.equal(getSelectedGeminiModel(), DEFAULT_GEMINI_MODEL);

  const saved = setGeminiApiKey("  AIza-test-secret-key  ");
  assert.equal(saved.ok, true);
  assert.equal(saved.hasKey, true);
  assert.equal(getGeminiApiKey(), "AIza-test-secret-key");

  const backupJson = JSON.stringify(exportState());
  assert.equal(backupJson.includes("AIza-test-secret-key"), false);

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

test("getWeeklyReviewSnapshot filters rolling 7 days across createdAt/doingAt/completedAt, comments, cards, and habit chains", () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  const reviewNow = localMs(2026, 12, 25, 14, 0); // Window: Dec 19 .. Dec 25
  const dec21Ms = localMs(2026, 12, 21, 10, 0);
  const dec23Ms = localMs(2026, 12, 23, 10, 0);
  const olderDate = localMs(2026, 12, 10, 10, 0);

  // Routine card created on Dec 23 -> past7Days only includes Dec 23..Dec 25 (Dec 19..22 stay neutral/omitted).
  const card = createCard({ title: "Daily Routine Card", description: "Morning" }, dec23Ms).card;
  toggleCardDone(card.id, true, dec23Ms);
  toggleCardDone(card.id, true, reviewNow);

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

  // 2b. Old task (> 7 days) that has been sitting in doing > 7 days without recent move -> excluded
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

  // 5. Old parent task with a subtask created inside the last 7 days -> only subtask counted
  setReorderMode(true);
  const oldParent = createTask({
    title: "Old parent container",
    categoryId: activeCat.id,
    status: "todo",
    nowMs: olderDate,
  }).task;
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
  assert.ok(titles.includes("Old finished recently"));
  assert.ok(titles.includes("Old parent container"));
  assert.ok(titles.includes("Active WS recent task"));
  assert.ok(titles.includes("Archived WS recent task"));
  assert.equal(titles.includes("Old untouched todo"), false);
  assert.equal(titles.includes("Stale doing task"), false);

  const wontDoEntry = snapshot.items.find((i) => i.title === "Archived cat wont-do");
  assert.deepEqual(wontDoEntry.comments, [
    { body: "Dropped for Q1", replies: ["Confirmed with team"] },
  ]);

  const doingEntry = snapshot.items.find(
    (i) => i.title === "Old moved to doing recently",
  );
  assert.equal(doingEntry.categoryLimit, 10);
  assert.equal(doingEntry.doingDay, "2026-12-21");

  const parentEntry = snapshot.items.find((i) => i.title === "Old parent container");
  assert.equal(parentEntry.matchedSelf, false);
  assert.equal(parentEntry.subtasks.length, 1);
  assert.equal(parentEntry.subtasks[0].title, "Recent sub inside old parent");
  assert.deepEqual(parentEntry.subtasks[0].comments, [{ body: "Sub note" }]);

  assert.deepEqual(snapshot.cards, [
    {
      title: "Daily Routine Card",
      description: "Morning",
      createdDate: "2026-12-23",
      todayDone: true,
      past7Days: {
        "2026-12-23": true,
        "2026-12-24": false,
        "2026-12-25": true,
      },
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
  assert.equal(compact.cards.length, 1);
  assert.equal(compact.habits.length, 1);
  assert.deepEqual(
    compact.items.find((i) => i.title === "Archived cat wont-do").comments,
    [{ body: "Dropped for Q1", replies: ["Confirmed with team"] }],
  );

  // 6 matched items total: wont-do (1), doing (1), done (2), todo (2: recent sub + active WS task)
  assert.deepEqual(snapshot.counts, {
    total: 6,
    todo: 2,
    doing: 1,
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

test("single model selection, Pacific-day usage tracking, RPD remaining calculation, and query with Google Search grounding work accurately", async () => {
  globalThis.localStorage = createMemoryStorage();
  setGeminiApiKey("test-key-123");

  assert.equal(getSelectedGeminiModel(), DEFAULT_GEMINI_MODEL);
  assert.equal(DEFAULT_GEMINI_MODEL, "gemini-helium");
  assert.equal(setSelectedGeminiModel("models/gemini-4-neon").model, "gemini-4-neon");
  assert.equal(getSelectedGeminiModel(), "gemini-4-neon");

  // Curated options list Free-tier models first and mark Paid-tier models clearly while keeping them selectable
  const firstPaidIdx = GEMINI_MODEL_OPTIONS.findIndex((m) => m.tier === "paid");
  const lastFreeIdx = GEMINI_MODEL_OPTIONS.findLastIndex((m) => m.tier === "free");
  assert.ok(lastFreeIdx >= 0 && firstPaidIdx > lastFreeIdx);
  for (const paidOpt of GEMINI_MODEL_OPTIONS.filter((m) => m.tier === "paid")) {
    assert.match(paidOpt.label, /\[Paid tier\]/);
  }
  assert.equal(classifyGeminiModelTier("gemini-helium"), "free");
  assert.equal(classifyGeminiModelTier("gemini-4-neon"), "paid");

  // Live models fetch filters deprecated/non-text/image models and sorts Free before Paid
  const loadedModels = await fetchAvailableGeminiModels({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        models: [
          {
            name: "models/gemini-4-pro-preview",
            displayName: "Gemini 4 Pro Preview",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/gemini-4-custom-flash",
            displayName: "Gemini 4 Custom Flash",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/gemini-4-neon-image",
            displayName: "Neon Image",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/gemini-2.5-flash",
            displayName: "Legacy 2.5",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/gemini-embedding-2",
            displayName: "Embedding",
            supportedGenerationMethods: ["embedContent"],
          },
        ],
      }),
    }),
  });
  const freeFlashLoaded = loadedModels.find((m) => m.id === "gemini-4-custom-flash");
  const paidProLoaded = loadedModels.find((m) => m.id === "gemini-4-pro-preview");
  assert.ok(freeFlashLoaded && freeFlashLoaded.tier === "free");
  assert.ok(paidProLoaded && paidProLoaded.tier === "paid");
  assert.match(paidProLoaded.label, /\[Paid tier\]/);
  assert.ok(
    loadedModels.indexOf(freeFlashLoaded) < loadedModels.indexOf(paidProLoaded),
  );
  assert.equal(loadedModels.some((m) => m.id === "gemini-4-neon-image"), false);
  assert.equal(loadedModels.some((m) => m.id === "gemini-2.5-flash"), false);
  assert.equal(loadedModels.some((m) => m.id === "gemini-embedding-2"), false);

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

  // Single chosen model is used across Describe, Review, AND Query (no paid google_search tool)
  const requests = [];
  const fakeFetch = async (url, opts) => {
    const parsedBody = JSON.parse(opts.body);
    requests.push({ url, opts, body: parsedBody });

    if (parsedBody.response_format?.schema?.properties?.answer) {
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
                    answer:
                      "## Recommendation\n\nFocus on **Auth refactor** first.\n- Enable PKCE\n- Rotate tokens",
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
                  summary: "Solid week overall.",
                  highlights: ["Closed two items", "One item still doing"],
                  nextPlanIdeas: [
                    {
                      title: "Finish API cleanup",
                      description: "Complete remaining endpoints",
                      targetScope: "ws-1",
                      reason: "Unblocks release",
                    },
                    {
                      title: "Invalid scope fallback",
                      description: "Should fall back to main",
                      targetScope: "non-existent",
                      reason: "Keeps backlog clean",
                    },
                  ],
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
    items: [],
  };

  const review = await generateWeeklyReviewWithGemini({
    snapshot,
    fetchImpl: fakeFetch,
  });
  assert.equal(requests[1].body.model, "gemini-4-neon");
  assert.equal(review.summary, "Solid week overall.");
  assert.equal(review.nextPlanIdeas.length, 2);
  assert.equal(review.nextPlanIdeas[0].targetScope, "ws-1");
  assert.equal(review.nextPlanIdeas[1].targetScope, "main");
  assert.equal(review.nextPlanIdeas[0].addedScopeId, null);

  const queryRes = await queryWeeklyTasksWithGemini({
    question: "How should I approach my auth refactor?",
    snapshot,
    fetchImpl: fakeFetch,
  });
  assert.equal(requests[2].body.model, "gemini-4-neon");
  assert.equal(requests[2].body.tools, undefined);
  assert.equal(requests[2].body.response_format.mime_type, "application/json");
  assert.match(queryRes.answer, /Auth refactor/);

  saveCachedReviewQuery(queryRes);
  assert.equal(loadCachedReviewQuery().question, "How should I approach my auth refactor?");

  // Usage incremented across all 3 calls (60 + 140 + 490 = 690 tokens)
  const afterStats = getAiUsageStats();
  assert.equal(afterStats.todayRequests, 3);
  assert.equal(afterStats.todayTotalTokens, 690);

  saveCachedWeeklyReview(review);
  const loaded = loadCachedWeeklyReview();
  assert.equal(loaded.summary, "Solid week overall.");

  const updated = markCachedReviewIdeaAdded(review.nextPlanIdeas[0].id, "ws-1");
  assert.equal(updated.nextPlanIdeas[0].addedScopeId, "ws-1");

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

test("index.html and review HTML builders expose 3-screen Review view (Ask/Review/Model), Describe button, API key sheet, and XSS escaping", () => {
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  for (const id of [
    "reviewView",
    "reviewBackBtn",
    "reviewInfoBtn",
    "reviewAskTabBtn",
    "reviewTabBtn",
    "reviewModelTabBtn",
    "reviewSnapshotCard",
    "reviewAskPanel",
    "reviewAskForm",
    "reviewAskInput",
    "reviewAskClearBtn",
    "reviewAskSubmitBtn",
    "reviewAskResult",
    "reviewReviewPanel",
    "reviewFeedbackCard",
    "reviewPlanSection",
    "reviewModelPanel",
    "reviewAiSaveBtn",
    "reviewAiKeyInput",
    "reviewAiKeyToggleBtn",
    "reviewAiModelSelect",
    "reviewAiModelRefreshBtn",
    "reviewAiCustomModelRow",
    "reviewAiCustomModelInput",
    "reviewAiUsageSummary",
    "reviewAiRpdLimitInput",
    "reviewResetAiUsageBtn",
    "reviewAiDataBtn",
    "menuReviewBtn",
    "menuAiKeyBtn",
    "menuAiKeyStatus",
    "itemFormDescribeBtn",
    "aiKeySheet",
    "aiKeyInput",
    "aiKeyToggleBtn",
    "aiModelSelect",
    "aiModelRefreshBtn",
    "aiCustomModelRow",
    "aiCustomModelInput",
    "aiUsageSummary",
    "aiRpdLimitInput",
    "resetAiUsageBtn",
    "saveAiKeyBtn",
    "viewAiDataBtn",
    "aiDataPreviewSheet",
    "closeAiDataPreviewSheet",
    "copyAiDataPreviewBtn",
    "aiDataPreviewMeta",
    "aiDataPreviewPre",
  ]) {
    assert.ok(html.includes(`id="${id}"`), `Expected #${id} in index.html`);
  }

  // Verify Ask, Review, and Model buttons appear in that order in #reviewView header
  const askTabIdx = html.indexOf('id="reviewAskTabBtn"');
  const reviewTabIdx = html.indexOf('id="reviewTabBtn"');
  const modelTabIdx = html.indexOf('id="reviewModelTabBtn"');
  assert.ok(askTabIdx > 0 && askTabIdx < reviewTabIdx && reviewTabIdx < modelTabIdx);

  // Verify Ask search bar uses exact placeholder and lives in its own panel separate from Review & Model
  assert.match(html, /id="reviewAskInput"[\s\S]*?placeholder="ask about your tasks"/);
  const askPanelIdx = html.indexOf('id="reviewAskPanel"');
  const reviewPanelIdx = html.indexOf('id="reviewReviewPanel"');
  const modelPanelIdx = html.indexOf('id="reviewModelPanel"');
  assert.ok(askPanelIdx > 0 && askPanelIdx < reviewPanelIdx && reviewPanelIdx < modelPanelIdx);
  const feedbackIdx = html.indexOf('id="reviewFeedbackCard"');
  const planIdx = html.indexOf('id="reviewPlanSection"');
  assert.ok(feedbackIdx > reviewPanelIdx && feedbackIdx < planIdx && planIdx < modelPanelIdx);

  // Verify Gemini API key screen headers remove title text and CSS aligns font size/color
  const modelHeadEnd = html.indexOf('class="card-group"', modelPanelIdx);
  const modelHeadHtml = html.slice(modelPanelIdx, modelHeadEnd);
  assert.doesNotMatch(modelHeadHtml, /Gemini API key/);
  const aiSheetStart = html.indexOf('id="aiKeySheet"');
  const aiSheetBody = html.indexOf('class="sheet-body"', aiSheetStart);
  const aiSheetHeadHtml = html.slice(aiSheetStart, aiSheetBody);
  assert.doesNotMatch(aiSheetHeadHtml, /<span[^>]*class="sheet-title"/);

  const css = ["tokens.css", "base.css", "shell.css", "lists.css", "views.css", "sheets.css"]
    .map((file) => fs.readFileSync(path.join(rootDir, "css", file), "utf8"))
    .join("\n");
  const aiInputBlock = css.match(/\.ai-key-input\s*\{[\s\S]*?\}/)?.[0] || "";
  const aiSelectBlock = css.match(/\.ai-model-select\s*\{[\s\S]*?\}/)?.[0] || "";
  assert.match(css, /--text-lg:\s*1rem;/);
  assert.match(aiInputBlock, /font-size:\s*var\(--text-lg\)/);
  assert.match(aiInputBlock, /color:\s*var\(--text\)/);
  assert.match(aiSelectBlock, /font-size:\s*var\(--text-lg\)/);
  assert.match(aiSelectBlock, /color:\s*var\(--text\)/);

  // Verify Review section typography & color tokens match the main app scale
  const reviewIdeaTitleBlock =
    css.match(/^\.review-idea-title\s*\{[\s\S]*?\}/m)?.[0] || "";
  const reviewSectionHeadBlock =
    css.match(/^#reviewView \.stats-card-title\s*\{[\s\S]*?\}/m)?.[0] || "";
  const reviewSummaryBlock =
    css.match(/^\.review-summary-text\s*\{[\s\S]*?\}/m)?.[0] || "";
  assert.match(css, /--text-2xl:\s*1\.25rem;/);
  assert.match(css, /--text-sm:\s*0\.8125rem;/);
  assert.match(css, /--text-base:\s*0\.9375rem;/);
  assert.match(reviewIdeaTitleBlock, /font-size:\s*var\(--text-2xl\)/);
  assert.match(reviewIdeaTitleBlock, /color:\s*var\(--text\)/);
  assert.match(reviewSectionHeadBlock, /font-size:\s*var\(--text-sm\)/);
  assert.match(reviewSectionHeadBlock, /color:\s*var\(--muted\)/);
  assert.match(reviewSummaryBlock, /font-size:\s*var\(--text-base\)/);
  assert.match(reviewSummaryBlock, /color:\s*var\(--text\)/);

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

  const askHtml = buildAskResultHTML({
    question: "How to optimize?",
    model: "gemini-4-neon",
    askedAt: Date.now(),
    answer: "First paragraph <script>alert(1)</script>.\n\nSecond paragraph with **PKCE**.",
  });
  assert.doesNotMatch(askHtml, /<script>/);
  assert.match(askHtml, /<p>First paragraph &lt;script&gt;alert\(1\)&lt;\/script&gt;\.<\/p>/);
  assert.match(askHtml, /<p>Second paragraph with <strong>PKCE<\/strong>\.<\/p>/);
  assert.match(askHtml, /gemini-4-neon/);
  assert.match(askHtml, /data-review-ui="clear-query"/);

  const askMissingKeyHtml = buildAskResultHTML(null, {
    error: "Connect your Gemini API key in Model to ask about your tasks.",
    hasKey: false,
  });
  assert.match(askMissingKeyHtml, /Open Model/);
  assert.match(askMissingKeyHtml, /data-review-ui="model"/);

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

  const emptyKeyHtml = buildReviewFeedbackHTML(null, { hasKey: false });
  assert.match(emptyKeyHtml, /Set Gemini API key/);

  const planHtml = buildReviewPlanHTML(
    {
      nextPlanIdeas: [
        {
          id: "idea-1",
          title: "Plan <script>alert(1)</script>",
          description: "Desc <b>bold</b>",
          targetScope: "ws-1",
          reason: "Reason & focus",
          addedScopeId: null,
        },
        {
          id: "idea-2",
          title: "Already added idea",
          description: "",
          targetScope: "main",
          reason: "",
          addedScopeId: "main",
        },
      ],
    },
    [
      { id: "main", name: "Main list" },
      { id: "ws-1", name: "Work <Ops>" },
    ],
  );
  assert.doesNotMatch(planHtml, /<script>/);
  assert.match(planHtml, /Plan &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(planHtml, /Work &lt;Ops&gt;/);
  assert.match(planHtml, /data-review-action="add" data-idea-id="idea-1"/);
  assert.match(planHtml, /data-review-action="edit-add" data-idea-id="idea-1"/);
  assert.match(planHtml, /Added to Main list/);
  assert.ok(DESC_MAX === 1000 && NAME_MAX === 150);
});

test("taskSheet shows subtle Describe button in add modes, fills title & description without altering category, and aiKeySheet saves/toggles/removes keys", async () => {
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
  const aiKeySheet = makeEl();
  aiKeySheet.classList.add("hidden");
  const confirmSheet = makeEl();
  confirmSheet.classList.add("hidden");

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
    ["confirmOkBtn", makeEl()],
    ["confirmCancelBtn", makeEl()],
    ["confirmMsg", makeEl()],
    ["aiKeySheet", aiKeySheet],
    ["closeAiKeySheet", makeEl()],
    ["saveAiKeyBtn", makeEl()],
    ["viewAiDataBtn", makeEl()],
    ["aiDataPreviewSheet", makeEl()],
    ["closeAiDataPreviewSheet", makeEl()],
    ["copyAiDataPreviewBtn", makeEl()],
    ["aiDataPreviewMeta", makeEl()],
    ["aiDataPreviewPre", makeEl()],
    ["aiKeyInput", makeEl()],
    ["aiKeyToggleBtn", makeEl()],
    ["aiModelSelect", makeEl()],
    ["aiModelRefreshBtn", makeEl()],
    ["aiCustomModelRow", makeEl()],
    ["aiCustomModelInput", makeEl()],
    ["aiUsageSummary", makeEl()],
    ["aiRpdLimitInput", makeEl()],
    ["resetAiUsageBtn", makeEl()],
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
    initModalSheets();
    initAiKeySheet();
    initTaskSheets(() => {});

    // 1. Key sheet groups Free-tier and Paid-tier models clearly, reveals, and allows selecting Paid tier
    openGeminiApiKeySheet();
    const modelHtml = elements.get("aiModelSelect").innerHTML;
    const freeGroupIdx = modelHtml.indexOf('<optgroup label="Free tier">');
    const paidGroupIdx = modelHtml.indexOf('<optgroup label="Paid tier">');
    assert.ok(freeGroupIdx !== -1 && paidGroupIdx > freeGroupIdx);
    assert.match(modelHtml, /\[Paid tier\]/);
    assert.equal(aiKeySheet.classList.contains("hidden"), false);
    assert.equal(elements.get("aiKeyInput").type, "password");
    elements.get("aiKeyToggleBtn").click();
    assert.equal(elements.get("aiKeyInput").type, "text");
    elements.get("aiKeyInput").value = "AIza-local-browser-key";
    elements.get("aiModelSelect").value = "gemini-4-carbon";
    elements.get("aiRpdLimitInput").value = "100";
    elements.get("saveAiKeyBtn").click();
    assert.equal(getGeminiApiKey(), "AIza-local-browser-key");
    assert.equal(getSelectedGeminiModel(), "gemini-4-carbon");
    assert.equal(getDailyRequestLimit(), 100);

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

    // 5. View AI data popup & clearing key via empty Save on aiKeySheet
    elements.get("aiDataPreviewSheet").classList.add("hidden");
    openGeminiApiKeySheet();
    elements.get("viewAiDataBtn").click();
    assert.equal(elements.get("aiDataPreviewSheet").classList.contains("hidden"), false);
    assert.match(elements.get("aiDataPreviewMeta").textContent, /KB sent/);
    const previewJson = JSON.parse(elements.get("aiDataPreviewPre").textContent);
    assert.ok(Array.isArray(previewJson.items));
    assert.ok(Array.isArray(previewJson.cards));
    assert.ok(Array.isArray(previewJson.habits));
    elements.get("closeAiDataPreviewSheet").click();

    elements.get("aiKeyInput").value = "";
    elements.get("saveAiKeyBtn").click();
    assert.equal(hasGeminiApiKey(), false);
  } finally {
    globalThis.document = prevDoc;
    globalThis.HTMLElement = prevHTMLElement;
    globalThis.fetch = prevFetch;
  }
});

test("reviewView separates Ask, Review, and Model screens, supports search replies in paragraphs, repeated Review runs, + Add / Edit & Add, and inline Model settings", async () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  setGeminiApiKey("AIza-review-key");
  setSelectedGeminiModel("gemini-helium");
  const ws = createWorkspace({ name: "Side Project" }).workspace;
  createTask({ title: "Main weekly task" });

  let runCounter = 0;
  let queryCounter = 0;
  const makeEl = () => {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    return {
      isConnected: true,
      disabled: false,
      type: "text",
      value: "",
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
  const reviewAskTabBtn = makeEl();
  const reviewTabBtn = makeEl();
  const reviewModelTabBtn = makeEl();
  const reviewBody = makeEl();
  const reviewSnapshotCard = makeEl();
  reviewSnapshotCard.classList.add("hidden");

  const reviewAskPanel = makeEl();
  reviewAskPanel.classList.add("hidden", "is-empty");
  const reviewAskForm = makeEl();
  const reviewAskInput = makeEl();
  const reviewAskClearBtn = makeEl();
  reviewAskClearBtn.classList.add("hidden");
  const reviewAskSubmitBtn = makeEl();
  const reviewAskResult = makeEl();
  reviewAskResult.classList.add("hidden");

  const reviewReviewPanel = makeEl();
  const reviewFeedbackCard = makeEl();
  const reviewPlanSection = makeEl();

  const reviewModelPanel = makeEl();
  reviewModelPanel.classList.add("hidden");
  const reviewAiSaveBtn = makeEl();
  const reviewAiKeyInput = makeEl();
  const reviewAiKeyToggleBtn = makeEl();
  const reviewAiModelSelect = makeEl();
  const reviewAiModelRefreshBtn = makeEl();
  const reviewAiCustomModelRow = makeEl();
  const reviewAiCustomModelInput = makeEl();
  const reviewAiUsageSummary = makeEl();
  const reviewAiRpdLimitInput = makeEl();
  const reviewResetAiUsageBtn = makeEl();
  const reviewAiDataBtn = makeEl();
  const aiDataPreviewSheet = makeEl();
  aiDataPreviewSheet.classList.add("hidden");
  const aiDataPreviewMeta = makeEl();
  const aiDataPreviewPre = makeEl();
  const toastEl = makeEl();

  const elements = new Map([
    ["reviewBackBtn", reviewBackBtn],
    ["reviewInfoBtn", reviewInfoBtn],
    ["reviewAskTabBtn", reviewAskTabBtn],
    ["reviewTabBtn", reviewTabBtn],
    ["reviewModelTabBtn", reviewModelTabBtn],
    ["reviewBody", reviewBody],
    ["reviewSnapshotCard", reviewSnapshotCard],
    ["reviewAskPanel", reviewAskPanel],
    ["reviewAskForm", reviewAskForm],
    ["reviewAskInput", reviewAskInput],
    ["reviewAskClearBtn", reviewAskClearBtn],
    ["reviewAskSubmitBtn", reviewAskSubmitBtn],
    ["reviewAskResult", reviewAskResult],
    ["reviewReviewPanel", reviewReviewPanel],
    ["reviewFeedbackCard", reviewFeedbackCard],
    ["reviewPlanSection", reviewPlanSection],
    ["reviewModelPanel", reviewModelPanel],
    ["reviewAiSaveBtn", reviewAiSaveBtn],
    ["reviewAiKeyInput", reviewAiKeyInput],
    ["reviewAiKeyToggleBtn", reviewAiKeyToggleBtn],
    ["reviewAiModelSelect", reviewAiModelSelect],
    ["reviewAiModelRefreshBtn", reviewAiModelRefreshBtn],
    ["reviewAiCustomModelRow", reviewAiCustomModelRow],
    ["reviewAiCustomModelInput", reviewAiCustomModelInput],
    ["reviewAiUsageSummary", reviewAiUsageSummary],
    ["reviewAiRpdLimitInput", reviewAiRpdLimitInput],
    ["reviewResetAiUsageBtn", reviewResetAiUsageBtn],
    ["reviewAiDataBtn", reviewAiDataBtn],
    ["aiDataPreviewSheet", aiDataPreviewSheet],
    ["closeAiDataPreviewSheet", makeEl()],
    ["copyAiDataPreviewBtn", makeEl()],
    ["aiDataPreviewMeta", aiDataPreviewMeta],
    ["aiDataPreviewPre", aiDataPreviewPre],
    ["toast", toastEl],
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
    if (body.response_format?.schema?.properties?.answer) {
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
                    answer:
                      "First paragraph about **Main weekly task**.\n\nSecond paragraph with follow-up advice.",
                  }),
                },
              ],
            },
          ],
        }),
      };
    }

    runCounter += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        id: `v1_rev_${runCounter}`,
        status: "completed",
        usage: { total_input_tokens: 80, total_output_tokens: 40, total_tokens: 120 },
        steps: [
          {
            type: "model_output",
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  summary: `Review pass #${runCounter}`,
                  highlights: ["Steady progress"],
                  nextPlanIdeas: [
                    {
                      title: `Direct add idea #${runCounter}`,
                      description: "Add right into workspace",
                      targetScope: ws.id,
                      reason: "Keep momentum",
                    },
                    {
                      title: `Edit add idea #${runCounter}`,
                      description: "Open form before saving",
                      targetScope: "main",
                      reason: "Needs dates",
                    },
                  ],
                }),
              },
            ],
          },
        ],
      }),
    };
  };

  let dataChangedCount = 0;
  let editPayload = null;
  let settingsChangedCount = 0;
  try {
    initReviewView({
      onBackHome: () => {},
      onEditAndAddIdea: (payload) => {
        editPayload = payload;
      },
      onDataChanged: () => {
        dataChangedCount += 1;
      },
      onSettingsChanged: () => {
        settingsChangedCount += 1;
      },
    });
    activateReviewView();

    // Default screen is Review; Ask and Model panels start hidden
    assert.equal(reviewTabBtn.classList.contains("is-active"), true);
    assert.equal(reviewReviewPanel.classList.contains("hidden"), false);
    assert.equal(reviewAskPanel.classList.contains("hidden"), true);
    assert.equal(reviewModelPanel.classList.contains("hidden"), true);
    assert.match(reviewFeedbackCard.innerHTML, /Run review/);

    // Last 7 days snapshot toggles via header info icon
    assert.equal(reviewSnapshotCard.classList.contains("hidden"), true);
    assert.equal(reviewInfoBtn.getAttribute("aria-expanded"), "false");
    reviewInfoBtn.dispatchClick();
    assert.equal(reviewSnapshotCard.classList.contains("hidden"), false);
    assert.equal(reviewInfoBtn.getAttribute("aria-expanded"), "true");
    assert.match(reviewSnapshotCard.innerHTML, /Last 7 days/);
    reviewInfoBtn.dispatchClick();
    assert.equal(reviewSnapshotCard.classList.contains("hidden"), true);

    // 1. Pressing Ask opens a screen with just the empty search bar; Review & Model are hidden
    reviewAskTabBtn.dispatchClick();
    assert.equal(reviewAskTabBtn.classList.contains("is-active"), true);
    assert.equal(reviewTabBtn.classList.contains("is-active"), false);
    assert.equal(reviewAskPanel.classList.contains("hidden"), false);
    assert.equal(reviewAskPanel.classList.contains("is-empty"), true);
    assert.equal(reviewAskResult.classList.contains("hidden"), true);
    assert.equal(reviewReviewPanel.classList.contains("hidden"), true);
    assert.equal(reviewModelPanel.classList.contains("hidden"), true);

    // Typing shows clear button; submitting renders paragraph reply below search bar
    reviewAskInput.value = "What should I tackle first?";
    reviewAskInput.dispatchEvent("input");
    assert.equal(reviewAskClearBtn.classList.contains("hidden"), false);
    reviewAskForm.dispatchEvent("submit");
    await new Promise((resolve) => setTimeout(resolve, 15));

    assert.equal(queryCounter, 1);
    assert.equal(reviewAskPanel.classList.contains("is-empty"), false);
    assert.equal(reviewAskResult.classList.contains("hidden"), false);
    assert.match(
      reviewAskResult.innerHTML,
      /<p>First paragraph about <strong>Main weekly task<\/strong>\.<\/p>/,
    );
    assert.match(
      reviewAskResult.innerHTML,
      /<p>Second paragraph with follow-up advice\.<\/p>/,
    );
    assert.equal(loadCachedReviewQuery().question, "What should I tackle first?");

    // Clear button inside search bar clears text without dropping reply
    reviewAskClearBtn.dispatchClick();
    assert.equal(reviewAskInput.value, "");
    assert.equal(reviewAskClearBtn.classList.contains("hidden"), true);
    assert.equal(reviewAskResult.classList.contains("hidden"), false);

    // 2. Pressing Review switches back to Review feedback & Next plan ideas
    reviewTabBtn.dispatchClick();
    assert.equal(reviewTabBtn.classList.contains("is-active"), true);
    assert.equal(reviewReviewPanel.classList.contains("hidden"), false);
    assert.equal(reviewAskPanel.classList.contains("hidden"), true);
    assert.equal(reviewModelPanel.classList.contains("hidden"), true);

    // Run review from card CTA
    reviewBody.dispatchClick({
      closest: (sel) =>
        sel === "[data-review-ui]" ? { getAttribute: () => "run" } : null,
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(runCounter, 1);
    assert.match(reviewFeedbackCard.innerHTML, /Review pass #1/);
    assert.match(reviewFeedbackCard.innerHTML, /Re-run/);
    assert.match(reviewPlanSection.innerHTML, /Direct add idea #1/);

    // Re-run review from card header button
    reviewBody.dispatchClick({
      closest: (sel) =>
        sel === "[data-review-ui]" ? { getAttribute: () => "run" } : null,
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(runCounter, 2);
    assert.match(reviewFeedbackCard.innerHTML, /Review pass #2/);
    assert.match(reviewPlanSection.innerHTML, /Direct add idea #2/);

    // "+ Add" on first idea
    const idea1 = loadCachedWeeklyReview().nextPlanIdeas[0];
    reviewBody.dispatchClick({
      closest: (sel) =>
        sel === "[data-review-action]"
          ? {
              getAttribute: (attr) =>
                attr === "data-review-action"
                  ? "add"
                  : attr === "data-idea-id"
                    ? idea1.id
                    : null,
            }
          : null,
    });
    assert.equal(dataChangedCount, 1);
    assert.equal(loadCachedWeeklyReview().nextPlanIdeas[0].addedScopeId, ws.id);
    setActiveWorkspace(ws.id);
    assert.ok(getTasks().some((t) => t.title === "Direct add idea #2"));
    setActiveWorkspace(null);

    // "Edit & Add" on second idea
    const idea2 = loadCachedWeeklyReview().nextPlanIdeas[1];
    reviewBody.dispatchClick({
      closest: (sel) =>
        sel === "[data-review-action]"
          ? {
              getAttribute: (attr) =>
                attr === "data-review-action"
                  ? "edit-add"
                  : attr === "data-idea-id"
                    ? idea2.id
                    : null,
            }
          : null,
    });
    assert.equal(editPayload.title, "Edit add idea #2");
    assert.equal(editPayload.targetScope, "main");
    editPayload.onIdeaAdded("main");
    assert.equal(loadCachedWeeklyReview().nextPlanIdeas[1].addedScopeId, "main");

    // 3. Pressing Model opens the inline Gemini API key section in the screen
    reviewModelTabBtn.dispatchClick();
    assert.equal(reviewModelTabBtn.classList.contains("is-active"), true);
    assert.equal(reviewModelPanel.classList.contains("hidden"), false);
    assert.equal(reviewAskPanel.classList.contains("hidden"), true);
    assert.equal(reviewReviewPanel.classList.contains("hidden"), true);
    assert.equal(reviewAiKeyInput.value, "AIza-review-key");
    assert.equal(reviewAiKeyInput.type, "password");
    assert.match(reviewAiUsageSummary.innerHTML, /3 req · 390 tok/);

    reviewAiKeyToggleBtn.dispatchClick();
    assert.equal(reviewAiKeyInput.type, "text");
    reviewAiKeyInput.value = "AIza-updated-inline-key";
    reviewAiModelSelect.value = "gemini-4-neon";
    reviewAiRpdLimitInput.value = "80";
    reviewAiSaveBtn.dispatchClick();
    assert.equal(getGeminiApiKey(), "AIza-updated-inline-key");
    assert.equal(getSelectedGeminiModel(), "gemini-4-neon");
    assert.equal(getDailyRequestLimit(), 80);
    assert.ok(settingsChangedCount >= 1);

    // View AI data from Model tab opens structured JSON preview popup; empty key Save clears key
    reviewAiDataBtn.dispatchClick();
    assert.equal(aiDataPreviewSheet.classList.contains("hidden"), false);
    const modelPreviewJson = JSON.parse(aiDataPreviewPre.textContent);
    assert.ok(Array.isArray(modelPreviewJson.items));
    assert.ok(Array.isArray(modelPreviewJson.cards));
    assert.ok(Array.isArray(modelPreviewJson.habits));
    elements.get("closeAiDataPreviewSheet").dispatchClick();

    reviewAiKeyInput.value = "";
    reviewAiSaveBtn.dispatchClick();
    assert.equal(hasGeminiApiKey(), false);

    // Switching back to Ask and clearing cached reply restores clean empty search bar
    reviewAskTabBtn.dispatchClick();
    reviewBody.dispatchClick({
      closest: (sel) =>
        sel === "[data-review-ui]"
          ? { getAttribute: () => "clear-query" }
          : null,
    });
    assert.equal(reviewAskResult.classList.contains("hidden"), true);
    assert.equal(reviewAskPanel.classList.contains("is-empty"), true);
    assert.equal(loadCachedReviewQuery(), null);

    // Submitting on Ask without an API key prompts to open Model and switches on tap
    reviewAskInput.value = "What should I do next?";
    reviewAskSubmitBtn.dispatchClick();
    assert.equal(reviewAskResult.classList.contains("hidden"), false);
    assert.match(reviewAskResult.innerHTML, /Open Model/);
    assert.equal(reviewAskInput.value, "What should I do next?");
    reviewBody.dispatchClick({
      closest: (sel) =>
        sel === "[data-review-ui]"
          ? { getAttribute: () => "model" }
          : null,
    });
    assert.equal(reviewModelPanel.classList.contains("hidden"), false);
    assert.equal(reviewModelTabBtn.classList.contains("is-active"), true);
  } finally {
    deactivateReviewView();
    globalThis.document = prevDoc;
    globalThis.HTMLElement = prevHTMLElement;
    globalThis.fetch = prevFetch;
  }
});
