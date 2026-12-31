/**
 * Pure utility helpers: DOM lookup, XSS escaping, text normalization,
 * date/time formatting, motion preferences, and schedule validation.
 */

import { NAME_MAX, TASK_PRIORITY_META, TASK_STATUS_META } from "./constants.js";

/** Shorthand element lookup by ID. */
export const $ = (id) => document.getElementById(id);

/** Return true when the user has enabled reduced motion in system/browser settings. */
export function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches)
  );
}

/** Return `"auto"` when reduced motion is preferred, otherwise `"smooth"`. */
export function getScrollBehavior() {
  return prefersReducedMotion() ? "auto" : "smooth";
}

/** Escape untrusted text before inserting into HTML templates. */
export function esc(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (ch) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[ch],
  );
}

/** Generate a unique ID using Web Crypto when available, with a safe fallback. */
export function generateId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

/** Strip line breaks and clamp length for single-line titles and category names. */
export function normalizeSingleLine(text, max = NAME_MAX) {
  return String(text ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, max);
}

/** Trim and clamp length while preserving user line breaks in descriptions. */
export function normalizeMultiline(text, max) {
  return String(text ?? "")
    .trim()
    .slice(0, max);
}

/** Zero-pad a number to at least two digits. */
export function pad2(value) {
  return String(value).padStart(2, "0");
}

/** Update a live character counter badge and its warning/full color classes. */
export function updateCharCount(countEl, value, max) {
  if (!countEl) return;
  const len = String(value ?? "").length;
  countEl.textContent = `${len} / ${max}`;
  countEl.classList.toggle("full", len >= max);
  countEl.classList.toggle(
    "near",
    len >= Math.floor(max * 0.85) && len < max,
  );
}

/** Update a clickable field preview label, muted empty styling, and live character counter. */
export function syncFieldPreview(previewEl, countEl, value, placeholder, max) {
  const text = String(value ?? "");
  if (previewEl) {
    if (text.trim()) {
      previewEl.textContent = text;
      previewEl.classList.remove("empty-val");
    } else {
      previewEl.textContent = placeholder;
      previewEl.classList.add("empty-val");
    }
  }
  updateCharCount(countEl, text, max);
}

/** Format a timestamp (ms) into YYYY-MM-DD local calendar day string. */
export function toDayStr(ms = Date.now()) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Shift a YYYY-MM-DD string by `delta` calendar days. */
export function shiftDay(dayStr, delta) {
  const [y, m, d] = dayStr.split("-").map(Number);
  return toDayStr(new Date(y, m - 1, d + delta, 12, 0, 0, 0).getTime());
}

/** Format a timestamp (ms) into local `YYYY-MM-DDTHH:mm` string for schedule storage. */
export function toLocalInput(ms) {
  if (ms == null) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Parse a local `YYYY-MM-DDTHH:mm` string into epoch ms, or null if invalid/empty. */
export function parseLocalInput(val) {
  if (!val || typeof val !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(val);
  if (!match) return null;
  const [, y, m, d, hh, mm] = match.map(Number);
  const date = new Date(y, m - 1, d, hh, mm, 0, 0);
  if (
    date.getFullYear() !== y ||
    date.getMonth() !== m - 1 ||
    date.getDate() !== d ||
    date.getHours() !== hh ||
    date.getMinutes() !== mm
  ) {
    return null;
  }
  return date.getTime();
}

/** Format a duration pill label between two epoch millisecond timestamps. */
export function formatDurationLabel(startMs, endMs) {
  const diffMs = Math.max(0, endMs - startMs);
  const totalMins = Math.round(diffMs / 60000);
  if (totalMins < 60) {
    return `${totalMins} ${totalMins === 1 ? "min" : "mins"}`;
  }
  if (totalMins < 1440) {
    const hrs = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    if (mins === 0) return `${hrs} ${hrs === 1 ? "hr" : "hrs"}`;
    return `${hrs}h ${mins}m`;
  }
  const days = Math.floor(totalMins / 1440);
  const remHrs = Math.floor((totalMins % 1440) / 60);
  if (remHrs === 0) return `${days} ${days === 1 ? "day" : "days"}`;
  return `${days}d ${remHrs}h`;
}

/** Format a Date into short weekday + month + day string. */
export function formatDayShort(date) {
  return date.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

/** Format a Date into short local time (hour + minute). */
function formatTimeShort(date) {
  return date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Human-readable date + time label matching the delta-v formatting. */
export function dateLabel(val) {
  const ms = parseLocalInput(val);
  if (ms == null) return "";
  const d = new Date(ms);
  return `${formatDayShort(d)} · ${formatTimeShort(d)}`;
}

/** Human-readable start/end schedule summary for task and subtask list rows. */
export function rangeLabel(item) {
  const s = parseLocalInput(item?.startDue) != null ? item.startDue : "";
  const e = parseLocalInput(item?.endDue) != null ? item.endDue : "";
  if (!s && !e) return "No planned dates";
  if (s && !e) return dateLabel(s);
  if (!s && e) return `Ends ${dateLabel(e)}`;

  const ds = new Date(parseLocalInput(s));
  const de = new Date(parseLocalInput(e));
  const sameDay =
    ds.getFullYear() === de.getFullYear() &&
    ds.getMonth() === de.getMonth() &&
    ds.getDate() === de.getDate();

  if (sameDay) {
    // Collapse repeated date when start and end fall on the same local calendar day.
    return `${formatDayShort(ds)} · ${formatTimeShort(ds)} – ${formatTimeShort(de)}`;
  }
  return `${dateLabel(s)} → ${dateLabel(e)}`;
}

const STATUS_ALIASES = Object.freeze({
  todo: "todo",
  "to-do": "todo",
  "to do": "todo",
  doing: "doing",
  done: "done",
  "wont-do": "wont-do",
  "wont do": "wont-do",
  "won't do": "wont-do",
  wont: "wont-do",
  wontdo: "wont-do",
});

/** Map semantic countdown states to their CSS modifier class on `.due`. */
export const COUNTDOWN_STATE_CLASSES = Object.freeze({
  late: "is-late",
  empty: "is-empty",
  done: "is-done",
  "wont-do": "is-wont",
  doing: "is-doing",
});

/** Parse a raw task/subtask status string into a canonical status key, or null if unrecognized. */
export function parseTaskStatus(rawStatus) {
  const normalized = String(rawStatus ?? "")
    .trim()
    .toLowerCase();
  return STATUS_ALIASES[normalized] || null;
}

/** Normalize a raw habit day status value (`"done" | "skipped" | "wont" | null`). */
export function normalizeHabitStatus(val) {
  if (val === true || val === "done") return "done";
  if (val === "skipped" || val === "wont") return val;
  return null;
}

/** Normalize a task/subtask status with fallback to the legacy boolean `done` flag. */
export function normalizeTaskStatus(rawStatus, rawDone = false) {
  return parseTaskStatus(rawStatus) || (rawDone ? "done" : "todo");
}

/** Resolve display label, canonical key, and accent hex color for a task/subtask status. */
export function getTaskStatusMeta(rawStatus, rawDone = false) {
  const key = normalizeTaskStatus(rawStatus, rawDone);
  return TASK_STATUS_META[key];
}

const PRIORITY_ALIASES = Object.freeze({
  high: "high",
  "high priority": "high",
  medium: "medium",
  "medium priority": "medium",
  none: "none",
  normal: "none",
  low: "none",
});

/** Parse a raw priority string into `"high" | "medium" | "none"`, or null if unrecognized. */
export function parseTaskPriority(rawPriority) {
  const normalized = String(rawPriority ?? "")
    .trim()
    .toLowerCase();
  return PRIORITY_ALIASES[normalized] || null;
}

/** Normalize a task/subtask priority with fallback to `"none"`. */
export function normalizeTaskPriority(rawPriority) {
  return parseTaskPriority(rawPriority) || "none";
}

/** Resolve priority key and display label for a task or subtask. */
export function getTaskPriorityMeta(rawPriority) {
  return TASK_PRIORITY_META[normalizeTaskPriority(rawPriority)];
}

/** Format a unit with singular/plural noun and optional secondary unit. */
function formatUnitPair(
  primaryVal,
  primaryUnit,
  secondaryVal,
  secondaryUnit,
  includeZeroSecondary = false,
) {
  const primary = `${primaryVal} ${primaryVal === 1 ? primaryUnit : `${primaryUnit}s`}`;
  if (!includeZeroSecondary && !secondaryVal) return primary;
  const secondary = `${secondaryVal} ${secondaryVal === 1 ? secondaryUnit : `${secondaryUnit}s`}`;
  return `${primary} and ${secondary}`;
}

/** Format a millisecond duration into human-readable days/hours/minutes for task countdowns. */
export function formatCountdownDuration(absMs) {
  const totalMinutes = Math.floor(Math.max(0, absMs) / 60000);
  if (totalMinutes < 1) {
    return "less than a minute";
  }

  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const mins = totalMinutes % 60;

  if (days > 0) return formatUnitPair(days, "day", hours, "hour", true);
  if (hours > 0) return formatUnitPair(hours, "hour", mins, "minute");
  return formatUnitPair(totalMinutes, "minute", 0, "");
}

/**
 * Compute the footer summary label and semantic state for a task or subtask row.
 * Uses minute-aligned current time so minute-precision schedules stay exact at minute rollovers.
 */
export function getTaskCountdown(item, nowMs = Date.now()) {
  const status = normalizeTaskStatus(item?.status, item?.done);
  const startMs = parseLocalInput(item?.startDue);
  const endMs = parseLocalInput(item?.endDue);
  const hasSchedule = startMs != null || endMs != null;

  if (status === "doing") {
    return { label: "In progress", state: "doing" };
  }

  if (status === "done" || status === "wont-do") {
    return {
      label: rangeLabel(item),
      state: hasSchedule ? status : "empty",
    };
  }

  if (!hasSchedule) {
    return { label: "No planned dates", state: "empty" };
  }

  const nowMinMs = Math.floor(nowMs / 60000) * 60000;
  const targetMs = startMs != null ? startMs : endMs;
  const diffMs = targetMs - nowMinMs;

  if (diffMs > 0) {
    return {
      label: `${formatCountdownDuration(diffMs)} left`,
      state: "upcoming",
    };
  }

  const elapsedMs = -diffMs;
  return {
    label:
      elapsedMs < 60000
        ? "less than a minute late"
        : `${formatCountdownDuration(elapsedMs)} late`,
    state: "late",
  };
}

/** Validate that an optional start/end pair has End >= Start. */
export function validateStartEnd(startStr, endStr) {
  const s = parseLocalInput(startStr);
  const e = parseLocalInput(endStr);
  if (s != null && e != null && e < s) {
    return { valid: false, message: "End cannot be before start" };
  }
  return { valid: true, message: "" };
}

/** Check whether optional subtask start/end timestamps fall within optional parent bounds. */
function checkRangeWithinBounds(pStart, pEnd, sStart, sEnd, messages) {
  if (pStart != null) {
    if (sStart != null && sStart < pStart) {
      return { valid: false, message: messages.startBefore };
    }
    if (sEnd != null && sEnd < pStart) {
      return { valid: false, message: messages.endBefore };
    }
  }

  if (pEnd != null) {
    if (sStart != null && sStart > pEnd) {
      return { valid: false, message: messages.startAfter };
    }
    if (sEnd != null && sEnd > pEnd) {
      return { valid: false, message: messages.endAfter };
    }
  }

  return { valid: true, message: "" };
}

/**
 * Validate a subtask's schedule against both its own range and its parent task's
 * scheduled start/end boundaries.
 */
export function validateSubtaskAgainstParent(parent, subStartStr, subEndStr) {
  const ownCheck = validateStartEnd(subStartStr, subEndStr);
  if (!ownCheck.valid) return ownCheck;

  if (!parent) return { valid: true, message: "" };

  return checkRangeWithinBounds(
    parseLocalInput(parent.startDue),
    parseLocalInput(parent.endDue),
    parseLocalInput(subStartStr),
    parseLocalInput(subEndStr),
    {
      startBefore: "Subtask start cannot be before main task start",
      endBefore: "Subtask end cannot be before main task start",
      startAfter: "Subtask start cannot be after main task end",
      endAfter: "Subtask end cannot be after main task end",
    },
  );
}

/**
 * Validate that updating a parent task's schedule does not leave any existing
 * subtask outside the parent's start/end bounds.
 */
export function validateParentAgainstSubtasks(
  parentStartStr,
  parentEndStr,
  subs = [],
) {
  const ownCheck = validateStartEnd(parentStartStr, parentEndStr);
  if (!ownCheck.valid) return ownCheck;

  const pStart = parseLocalInput(parentStartStr);
  const pEnd = parseLocalInput(parentEndStr);

  for (const sub of subs) {
    const check = checkRangeWithinBounds(
      pStart,
      pEnd,
      parseLocalInput(sub.startDue),
      parseLocalInput(sub.endDue),
      {
        startBefore: `Subtask "${sub.title}" starts before this time`,
        endBefore: `Subtask "${sub.title}" ends before this time`,
        startAfter: `Subtask "${sub.title}" starts after this time`,
        endAfter: `Subtask "${sub.title}" ends after this time`,
      },
    );
    if (!check.valid) return check;
  }

  return { valid: true, message: "" };
}

/** Create a single-flight async guard that ignores overlapping invocations until completion. */
export function createAsyncLock() {
  let busy = false;
  const run = async (fn) => {
    if (busy) return undefined;
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
    }
  };
  run.isLocked = () => busy;
  return run;
}
