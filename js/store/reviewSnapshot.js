/**
 * Rolling 7-day activity snapshot builder for Weekly AI Review & Ask.
 */

import {
  REVIEW_WINDOW_DAYS,
  UNCATEGORIZED_NAME,
} from "../constants.js";
import {
  normalizeHabitStatus,
  normalizeTaskStatus,
  parseLocalInput,
  shiftDay,
  toDayStr,
  toLocalInput,
} from "../utils.js";
import {
  getHabitsRef,
  getMainScope,
  getRoutinesRef,
  getWorkspacesRef,
  normalizeOptionalTimestamp,
} from "./state.js";
import { getActiveWorkspaces } from "./workspaces.js";

/** Compute local inclusive `[startMs, endMs]` bounds for a `YYYY-MM-DD` day string. */
function localDayBoundsMs(dayStr) {
  const [y, m, d] = dayStr.split("-").map(Number);
  return {
    startMs: new Date(y, m - 1, d, 0, 0, 0, 0).getTime(),
    endMs: new Date(y, m - 1, d, 23, 59, 59, 999).getTime(),
  };
}

/** Format an optional epoch ms timestamp as local `YYYY-MM-DDTHH:mm` (with hours & minutes). */
function formatAiTimestamp(rawTs) {
  const ts = normalizeOptionalTimestamp(rawTs);
  return ts != null ? toLocalInput(ts) : "";
}

/** Serialize task or subtask comments and replies in full for AI context. */
function serializeCommentsForAi(rawComments) {
  if (!Array.isArray(rawComments) || rawComments.length === 0) return [];
  const out = [];
  for (const comment of rawComments) {
    const body = String(comment?.body ?? "").trim();
    if (!body) continue;
    const replies = Array.isArray(comment.replies)
      ? comment.replies
          .map((reply) => String(reply?.body ?? "").trim())
          .filter(Boolean)
      : [];
    out.push({
      body,
      ...(replies.length > 0 ? { replies } : {}),
    });
  }
  return out;
}

/** Serialize shared fields for a task or subtask with full text and exact timestamps. */
function serializeItemFields(item, status, matchedSelf) {
  return {
    id: item.id,
    title: item.title,
    description: item.description || "",
    status,
    matchedSelf,
    createdAt: formatAiTimestamp(item.createdAt),
    doingAt: status === "doing" ? formatAiTimestamp(item.doingAt) : "",
    completedAt: status === "done" ? formatAiTimestamp(item.completedAt) : "",
    startDue: item.startDue || "",
    endDue: item.endDue || "",
    comments: serializeCommentsForAi(item.comments),
  };
}

/**
 * Build a complete 7-day snapshot across Main list and Workspaces
 * (including archived items), covering:
 * - all tasks/subtasks currently in `doing` (in progress) regardless of age
 * - tasks/subtasks created or completed in the past 7 days
 * - tasks/subtasks whose planned start/end dates or spanning range overlap the past 7 days
 * - full parent + all subtasks + all comments/replies whenever any task or subtask matches
 * - all Routine Cards' past 7-day completion states and all Habit Chains' past 7-day statuses.
 */
export function getWeeklyReviewSnapshot(nowMs = Date.now()) {
  const ts = normalizeOptionalTimestamp(nowMs) ?? Date.now();
  const endDay = toDayStr(ts);
  const startDay = shiftDay(endDay, -(REVIEW_WINDOW_DAYS - 1));
  const { startMs: windowStartMs } = localDayBoundsMs(startDay);
  const { endMs: windowEndMs } = localDayBoundsMs(endDay);

  const daysInWindow = [];
  for (let offset = 0; offset < REVIEW_WINDOW_DAYS; offset++) {
    daysInWindow.push(shiftDay(startDay, offset));
  }

  const matchesWeeklyItem = (item) => {
    if (!item || typeof item !== "object") return false;
    const status = normalizeTaskStatus(item.status, item.done);

    // Include every item currently in progress regardless of when it was moved.
    if (status === "doing") {
      return true;
    }

    const createdAt = normalizeOptionalTimestamp(item.createdAt);
    if (
      createdAt != null &&
      createdAt >= windowStartMs &&
      createdAt <= windowEndMs
    ) {
      return true;
    }

    const completedAt = normalizeOptionalTimestamp(item.completedAt);
    if (
      status === "done" &&
      completedAt != null &&
      completedAt >= windowStartMs &&
      completedAt <= windowEndMs
    ) {
      return true;
    }

    const itemStartMs = parseLocalInput(item.startDue);
    const itemEndMs = parseLocalInput(item.endDue);
    if (itemStartMs != null || itemEndMs != null) {
      const a = itemStartMs != null ? itemStartMs : itemEndMs;
      const b = itemEndMs != null ? itemEndMs : itemStartMs;
      const spanStart = Math.min(a, b);
      const spanEnd = Math.max(a, b);
      if (spanEnd >= windowStartMs && spanStart <= windowEndMs) {
        return true;
      }
    }

    return false;
  };

  const counts = {
    total: 0,
    todo: 0,
    doing: 0,
    done: 0,
    "wont-do": 0,
  };

  const mainScope = getMainScope();
  const scopeEntries = [
    {
      scopeId: "main",
      scopeName: "Main list",
      archivedWorkspace: false,
      tasks: mainScope.tasks,
      categories: mainScope.categories,
    },
    ...getWorkspacesRef().map((ws) => ({
      scopeId: ws.id,
      scopeName: ws.name,
      archivedWorkspace: Boolean(ws.archived),
      tasks: ws.tasks,
      categories: ws.categories,
    })),
  ];

  const items = [];
  for (const entry of scopeEntries) {
    const categoriesById = new Map(entry.categories.map((c) => [c.id, c]));
    for (const task of entry.tasks) {
      const taskMatched = matchesWeeklyItem(task);
      const allSubs = Array.isArray(task.subs) ? task.subs : [];
      const subMatches = allSubs.map((sub) => matchesWeeklyItem(sub));
      if (!taskMatched && !subMatches.some(Boolean)) continue;

      const taskStatus = normalizeTaskStatus(task.status, task.done);
      if (taskMatched) {
        counts.total += 1;
        counts[taskStatus] = (counts[taskStatus] || 0) + 1;
      }

      const serializedSubs = allSubs.map((sub, idx) => {
        const subMatched = subMatches[idx];
        const subStatus = normalizeTaskStatus(sub.status, sub.done);
        if (subMatched) {
          counts.total += 1;
          counts[subStatus] = (counts[subStatus] || 0) + 1;
        }
        return serializeItemFields(sub, subStatus, subMatched);
      });

      const cat = categoriesById.get(task.categoryId);
      const categoryName = cat?.name || task.category || UNCATEGORIZED_NAME;
      const archivedCategory = Boolean(cat?.archived);

      items.push({
        scopeId: entry.scopeId,
        scopeName: entry.scopeName,
        archived: entry.archivedWorkspace || archivedCategory,
        archivedWorkspace: entry.archivedWorkspace,
        archivedCategory,
        category: categoryName,
        ...(cat?.limit != null ? { categoryLimit: cat.limit } : {}),
        ...serializeItemFields(task, taskStatus, taskMatched),
        subtasks: serializedSubs,
      });
    }
  }

  const snapshotRoutines = getRoutinesRef().map((routine) => ({
    title: routine.title,
    createdDate: routine.createdDate,
    steps: (routine.steps || []).map((step) => {
      const past7Days = {};
      for (const dayKey of daysInWindow) {
        if (step.createdDate && dayKey < step.createdDate) continue;
        past7Days[dayKey] = step.done?.[dayKey] === true;
      }
      return {
        title: step.title,
        ...(step.description ? { description: step.description } : {}),
        createdDate: step.createdDate,
        past7Days,
      };
    }),
  }));

  const snapshotHabits = getHabitsRef().map((habit) => {
    const past7Days = {};
    for (const dayKey of daysInWindow) {
      past7Days[dayKey] = normalizeHabitStatus(habit.done?.[dayKey]) || "none";
    }
    return {
      name: habit.name,
      past7Days,
    };
  });

  return {
    startDay,
    endDay,
    counts,
    items,
    routines: snapshotRoutines,
    habits: snapshotHabits,
    activeScopes: [
      { id: "main", name: "Main list" },
      ...getActiveWorkspaces().map((ws) => ({ id: ws.id, name: ws.name })),
    ],
  };
}
