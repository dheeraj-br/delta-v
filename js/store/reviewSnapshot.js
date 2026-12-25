/**
 * Rolling 7-day activity snapshot builder for Weekly AI Review & Ask.
 */

import {
  COMMENT_MAX,
  REVIEW_WINDOW_DAYS,
  UNCATEGORIZED_NAME,
} from "../constants.js";
import {
  normalizeHabitStatus,
  normalizeMultiline,
  normalizeTaskStatus,
  parseLocalInput,
  shiftDay,
  toDayStr,
} from "../utils.js";
import {
  getCardsRef,
  getHabitsRef,
  getMainScope,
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

/** Serialize task or subtask comments and replies concisely for AI context. */
function serializeCommentsForAi(rawComments) {
  if (!Array.isArray(rawComments) || rawComments.length === 0) return [];
  const out = [];
  for (const comment of rawComments) {
    const body = normalizeMultiline(comment?.body, COMMENT_MAX);
    if (!body) continue;
    const replies = Array.isArray(comment.replies)
      ? comment.replies
          .map((reply) => normalizeMultiline(reply?.body, COMMENT_MAX))
          .filter(Boolean)
      : [];
    out.push({
      body,
      ...(replies.length > 0 ? { replies } : {}),
    });
  }
  return out;
}

/**
 * Build a privacy-trimmed snapshot of the past 7 days across Main list and Workspaces
 * (including archived items), covering tasks/subtasks created or moved to `doing`/`done`
 * in the last 7 days, all Routine Cards' 7-day states, and all Habit Chains' 7-day statuses.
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
    const createdAt = normalizeOptionalTimestamp(item.createdAt);
    const doingAt = normalizeOptionalTimestamp(item.doingAt);
    const completedAt = normalizeOptionalTimestamp(item.completedAt);
    const itemStartMs = parseLocalInput(item.startDue);
    const itemEndMs = parseLocalInput(item.endDue);

    if (
      createdAt != null &&
      createdAt >= windowStartMs &&
      createdAt <= windowEndMs
    ) {
      return true;
    }
    if (status === "doing") {
      if (doingAt != null) {
        return doingAt >= windowStartMs && doingAt <= windowEndMs;
      }
      if (itemStartMs != null) {
        const startDayStr = toDayStr(itemStartMs);
        if (startDayStr >= startDay && startDayStr <= endDay) return true;
      }
    }
    if (status === "done") {
      const completedInWindow =
        completedAt != null &&
        completedAt >= windowStartMs &&
        completedAt <= windowEndMs;
      const endDayStr = itemEndMs != null ? toDayStr(itemEndMs) : "";
      const endInWindow =
        Boolean(endDayStr) && endDayStr >= startDay && endDayStr <= endDay;
      if (completedInWindow || endInWindow) return true;
    }

    // Legacy fallback for pre-existing items created before timestamps existed.
    if (
      createdAt == null &&
      doingAt == null &&
      completedAt == null &&
      (itemStartMs != null || itemEndMs != null)
    ) {
      const a = itemStartMs != null ? toDayStr(itemStartMs) : toDayStr(itemEndMs);
      const b = itemEndMs != null ? toDayStr(itemEndMs) : a;
      const spanStart = a <= b ? a : b;
      const spanEnd = a <= b ? b : a;
      return spanEnd >= startDay && spanStart <= endDay;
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
      const matchedSubs = Array.isArray(task.subs)
        ? task.subs.filter((sub) => matchesWeeklyItem(sub))
        : [];
      if (!taskMatched && matchedSubs.length === 0) continue;

      const taskStatus = normalizeTaskStatus(task.status, task.done);
      if (taskMatched) {
        counts.total += 1;
        counts[taskStatus] = (counts[taskStatus] || 0) + 1;
      }

      const serializedSubs = matchedSubs.map((sub) => {
        const subStatus = normalizeTaskStatus(sub.status, sub.done);
        counts.total += 1;
        counts[subStatus] = (counts[subStatus] || 0) + 1;
        return {
          id: sub.id,
          title: sub.title,
          description: sub.description || "",
          status: subStatus,
          createdDay: sub.createdAt != null ? toDayStr(sub.createdAt) : "",
          doingDay: sub.doingAt != null ? toDayStr(sub.doingAt) : "",
          completedDay: sub.completedAt != null ? toDayStr(sub.completedAt) : "",
          startDue: sub.startDue || "",
          endDue: sub.endDue || "",
          comments: serializeCommentsForAi(sub.comments),
        };
      });

      const cat = categoriesById.get(task.categoryId);
      const categoryName = cat?.name || task.category || UNCATEGORIZED_NAME;
      const archivedCategory = Boolean(cat?.archived);

      items.push({
        id: task.id,
        scopeId: entry.scopeId,
        scopeName: entry.scopeName,
        archived: entry.archivedWorkspace || archivedCategory,
        archivedWorkspace: entry.archivedWorkspace,
        archivedCategory,
        category: categoryName,
        ...(cat?.limit != null ? { categoryLimit: cat.limit } : {}),
        title: task.title,
        description: task.description || "",
        status: taskStatus,
        matchedSelf: taskMatched,
        createdDay: task.createdAt != null ? toDayStr(task.createdAt) : "",
        doingDay: task.doingAt != null ? toDayStr(task.doingAt) : "",
        completedDay: task.completedAt != null ? toDayStr(task.completedAt) : "",
        startDue: task.startDue || "",
        endDue: task.endDue || "",
        comments: taskMatched ? serializeCommentsForAi(task.comments) : [],
        subtasks: serializedSubs,
      });
    }
  }

  const snapshotCards = getCardsRef().map((card) => {
    const past7Days = {};
    for (const dayKey of daysInWindow) {
      if (card.createdDate && dayKey < card.createdDate) continue;
      past7Days[dayKey] = card.done?.[dayKey] === true;
    }
    return {
      title: card.title,
      ...(card.description ? { description: card.description } : {}),
      createdDate: card.createdDate,
      todayDone: card.done?.[endDay] === true,
      past7Days,
    };
  });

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
    cards: snapshotCards,
    habits: snapshotHabits,
    activeScopes: [
      { id: "main", name: "Main list" },
      ...getActiveWorkspaces().map((ws) => ({ id: ws.id, name: ws.name })),
    ],
  };
}
