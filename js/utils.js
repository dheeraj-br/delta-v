/**
 * Pure utility helpers: DOM lookup, XSS escaping, text normalization,
 * date/time formatting, and parent-subtask schedule validation.
 */

import { NAME_MAX } from "./constants.js";

/** Shorthand element lookup by ID. */
export const $ = (id) => document.getElementById(id);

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

/** Format a timestamp (ms) into YYYY-MM-DD local calendar day string. */
export function toDayStr(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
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
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Parse a local `YYYY-MM-DDTHH:mm` string into epoch ms, or null if invalid/empty. */
export function parseLocalInput(val) {
  if (!val || typeof val !== "string") return null;
  const ms = new Date(val).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/** Return sortable timestamp for an item (earliest of startDue / endDue, or Infinity). */
export function dueTime(item) {
  const val = item?.startDue || item?.endDue || "";
  const ms = parseLocalInput(val);
  return ms == null ? Infinity : ms;
}

/**
 * Return the effective sortable timestamp for a main task.
 * Considers both the task's own schedule and all of its subtasks' schedules.
 */
export function effectiveTaskDueTime(task) {
  let min = dueTime(task);
  if (Array.isArray(task?.subs)) {
    for (const sub of task.subs) {
      const subTime = dueTime(sub);
      if (subTime < min) min = subTime;
    }
  }
  return min;
}

/** Return true if a task has a timestamp itself or via any subtask. */
export function isTaskTimestampLocked(task) {
  return effectiveTaskDueTime(task) < Infinity;
}

/** Return true if a subtask has its own timestamp. */
export function isSubtaskTimestampLocked(sub) {
  return dueTime(sub) < Infinity;
}

/**
 * Preserve unscheduled items at their current slot indices while ensuring all
 * timestamped items appear in chronological order across the timestamped slots.
 */
export function normalizeInterleavedOrder(items, getTime) {
  const list = Array.isArray(items) ? [...items] : [];
  const lockedIndices = [];
  const lockedItems = [];

  // Record which array positions hold scheduled items so unscheduled items keep their slots.
  for (let i = 0; i < list.length; i++) {
    if (getTime(list[i]) < Infinity) {
      lockedIndices.push(i);
      lockedItems.push(list[i]);
    }
  }

  // Sort only the scheduled items chronologically.
  lockedItems.sort((a, b) => {
    const ta = getTime(a);
    const tb = getTime(b);
    if (ta === tb) return 0;
    return ta < tb ? -1 : 1;
  });

  // Write the sorted scheduled items back into the original scheduled positions.
  for (let i = 0; i < lockedIndices.length; i++) {
    list[lockedIndices[i]] = lockedItems[i];
  }

  return list;
}

/** Format a Date into short weekday + month + day string. */
function formatDayShort(date) {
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

/** Human-readable date + time label matching the original Delta-v formatting. */
export function dateLabel(val) {
  const ms = parseLocalInput(val);
  if (ms == null) return "";
  const d = new Date(ms);
  return `${formatDayShort(d)} · ${formatTimeShort(d)}`;
}

/** Human-readable start/end schedule summary for task and subtask list rows. */
export function rangeLabel(item) {
  const s = item?.startDue || "";
  const e = item?.endDue || "";
  if (!s && !e) return "No planned dates";
  if (s && !e) return dateLabel(s);
  if (!s && e) return `Ends ${dateLabel(e)}`;

  const ds = new Date(s);
  const de = new Date(e);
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

/** Validate that an optional start/end pair has End >= Start. */
export function validateStartEnd(startStr, endStr) {
  const s = parseLocalInput(startStr);
  const e = parseLocalInput(endStr);
  if (s != null && e != null && e < s) {
    return { valid: false, message: "End must be after start" };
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

  const pStart = parseLocalInput(parent.startDue);
  const pEnd = parseLocalInput(parent.endDue);
  const sStart = parseLocalInput(subStartStr);
  const sEnd = parseLocalInput(subEndStr);

  if (pStart != null) {
    if (sStart != null && sStart < pStart) {
      return {
        valid: false,
        message: "Subtask start cannot be before main task start",
      };
    }
    if (sEnd != null && sEnd < pStart) {
      return {
        valid: false,
        message: "Subtask end cannot be before main task start",
      };
    }
  }

  if (pEnd != null) {
    if (sStart != null && sStart > pEnd) {
      return {
        valid: false,
        message: "Subtask start cannot be after main task end",
      };
    }
    if (sEnd != null && sEnd > pEnd) {
      return {
        valid: false,
        message: "Subtask end cannot be after main task end",
      };
    }
  }

  return { valid: true, message: "" };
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
    const sStart = parseLocalInput(sub.startDue);
    const sEnd = parseLocalInput(sub.endDue);

    if (pStart != null) {
      if ((sStart != null && sStart < pStart) || (sEnd != null && sEnd < pStart)) {
        return {
          valid: false,
          message: `Subtask "${sub.title}" starts before this time`,
        };
      }
    }

    if (pEnd != null) {
      if ((sStart != null && sStart > pEnd) || (sEnd != null && sEnd > pEnd)) {
        return {
          valid: false,
          message: `Subtask "${sub.title}" ends after this time`,
        };
      }
    }
  }

  return { valid: true, message: "" };
}
