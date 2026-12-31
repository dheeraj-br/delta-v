/**
 * Dedicated Habit Chain tracker view: calendar/week grid math, streak computation,
 * status cycling, and interactive tracker card rendering matching the delta-v shell.
 */

import { HABIT_DEFAULT_COLOR } from "./constants.js";
import { toast } from "./sheets/modalSheets.js";
import { cycleHabitDayStatus, getHabitById, getHabits } from "./store.js";
import { $, esc, normalizeHabitStatus, toDayStr } from "./utils.js";

const MONTH_WEEKDAY_HEADERS = Object.freeze([
  "M",
  "T",
  "W",
  "T",
  "F",
  "S",
  "S",
]);
const WEEK_DAY_LABELS = Object.freeze([
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
  "Sun",
]);
const OVERVIEW_WEEK_LABELS = Object.freeze([
  "Mo",
  "Tu",
  "We",
  "Th",
  "Fr",
  "Sa",
  "Su",
]);

const STATUS_META = Object.freeze({
  done: Object.freeze({ label: "Done" }),
  skipped: Object.freeze({ label: "Skipped" }),
  wont: Object.freeze({ label: "Won't do" }),
});

let boundContainer = null;
let visibilityBound = false;
let activeHabitId = null;
let renderedDayKey = null;
let midnightTimerId = null;

let historyInitialized = false;
let historyActive = false;
let historyMode = "weekly"; // "weekly" | "monthly"
let historyDayKey = null;
let historyMidnightTimerId = null;

/** Format a local Date as `"YYYY-MM-DD"`. */
export function isoDate(date) {
  return toDayStr(date.getTime());
}

/** Return a new local Date shifted by `n` calendar days. */
export function addDays(date, n) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
}

/** Parse a `"YYYY-MM-DD"` string into a local Date. */
export function parseIsoDate(str) {
  const [y, m, d] = str.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** Normalize a stored day status value (`true` -> `"done"`). */
export const normalizeNodeStatus = normalizeHabitStatus;

/** Return the 7 Monday–Sunday `"YYYY-MM-DD"` keys for `anchor`'s week. */
export function weekDates(anchor) {
  const d = anchor.getDay();
  const monday = addDays(anchor, d === 0 ? -6 : 1 - d);
  return Array.from({ length: 7 }, (_, i) => isoDate(addDays(monday, i)));
}

/** Return Monday-first month grid cells (`null` for leading blanks, `"YYYY-MM-DD"` for days). */
export function monthCells(anchor) {
  const y = anchor.getFullYear();
  const m = anchor.getMonth();
  const firstDay = new Date(y, m, 1).getDay();
  const blanks = firstDay === 0 ? 6 : firstDay - 1;
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  return [
    ...Array.from({ length: blanks }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) =>
      isoDate(new Date(y, m, i + 1)),
    ),
  ];
}

/** Compute the active consecutive `"done"` streak ending today or yesterday (ignoring future dates). */
export function currentStreak(done, now = new Date()) {
  if (!done || typeof done !== "object") return 0;
  const todayKey = isoDate(now);
  // Only completed ("done") days up through today count toward active streaks.
  const dates = Object.keys(done)
    .filter(
      (k) =>
        /^\d{4}-\d{2}-\d{2}$/.test(k) &&
        k <= todayKey &&
        normalizeNodeStatus(done[k]) === "done",
    )
    .sort();
  if (!dates.length) return 0;

  const yesterdayKey = isoDate(addDays(now, -1));
  const latestKey = dates[dates.length - 1];
  if (latestKey !== todayKey && latestKey !== yesterdayKey) return 0;

  let cursor = parseIsoDate(latestKey);
  let streak = 0;
  while (normalizeNodeStatus(done[isoDate(cursor)]) === "done") {
    streak += 1;
    cursor = addDays(cursor, -1);
  }
  return streak;
}

/** Count `done`, `skipped`, and `wont` entries inside `anchor`'s calendar month up through `anchor`. */
export function getMonthStatusCounts(done, anchor = new Date()) {
  const map = done && typeof done === "object" ? done : {};
  const todayKey = isoDate(anchor);
  const dates = monthCells(anchor).filter((d) => d && d <= todayKey);
  let doneCount = 0;
  let skippedCount = 0;
  let wontCount = 0;

  for (const d of dates) {
    const status = normalizeNodeStatus(map[d]);
    if (status === "done") doneCount += 1;
    else if (status === "skipped") skippedCount += 1;
    else if (status === "wont") wontCount += 1;
  }

  return {
    done: doneCount,
    skipped: skippedCount,
    wont: wontCount,
  };
}

/** Compute left and right connector line statuses when adjacent active days share the same status. */
function getAdjacentLinkStatuses(
  done,
  today,
  prevDate,
  status,
  nextDate,
  { minDate = "", twoStateOnly = false } = {},
) {
  if (!status || !STATUS_META[status]) {
    return { leftStatus: null, rightStatus: null };
  }
  const readDayStatus = (dayKey) => {
    if (!dayKey || dayKey > today) return null;
    const st = normalizeNodeStatus(done[dayKey]);
    if (twoStateOnly && st !== "done") return null;
    if (minDate && dayKey < minDate && st !== "done") return null;
    return st;
  };
  return {
    leftStatus: readDayStatus(prevDate) === status ? status : null,
    rightStatus: readDayStatus(nextDate) === status ? status : null,
  };
}

/** Render a horizontal chain link stub connecting adjacent days of matching status. */
function renderLinkHTML(sideClass, status) {
  if (!status) return "";
  return `<span class="habit-link ${sideClass} is-${esc(status)}" aria-hidden="true"></span>`;
}

/** Render a single calendar day node as an interactive button or read-only badge. */
function renderDayNodeHTML({
  habitId,
  date,
  status,
  today,
  isFuture,
  isPreCreate = false,
  grid,
  sizeClass,
  interactive = true,
  statusLabels = null,
}) {
  const statusLabel = status
    ? statusLabels?.[status] || STATUS_META[status]?.label || "Done"
    : "Unset";
  const label = isFuture
    ? "Future date"
    : isPreCreate
      ? "Before creation"
      : statusLabel;
  const isToday = date === today;
  const statusClass = isFuture
    ? "is-future"
    : isPreCreate
      ? "is-precreate"
      : status
        ? `is-${status}`
        : "is-unset";
  const todayClass = isToday ? "is-today" : "";
  const dayNum = Number(date.slice(-2));

  if (!interactive) {
    return `<span title="${esc(label)}" aria-label="${esc(`${date}: ${label}`)}" class="habit-chain-node is-readonly ${sizeClass} ${statusClass} ${todayClass}">${dayNum}</span>`;
  }

  const toggleAttrs = isFuture
    ? "disabled"
    : `data-habit-toggle="${esc(habitId)}" data-date="${esc(date)}" data-grid="${esc(grid)}"`;

  return `<button type="button" ${toggleAttrs} title="${esc(label)}" aria-label="${esc(`${date}: ${label}`)}" class="habit-chain-node ${sizeClass} ${statusClass} ${todayClass}">${dayNum}</button>`;
}

/** Resolve day status while honoring future dates, pre-creation neutrality, and mode constraints. */
function resolveCalendarDayState(done, date, today, { minDate = "", twoStateOnly = false } = {}) {
  const isFuture = date > today;
  if (isFuture) return { isFuture: true, isPreCreate: false, status: null };
  const rawStatus = normalizeNodeStatus(done[date]);
  const status = twoStateOnly ? (rawStatus === "done" ? "done" : null) : rawStatus;
  const isPreCreate = Boolean(minDate) && date < minDate && status !== "done";
  return {
    isFuture: false,
    isPreCreate,
    status: isPreCreate ? null : status,
  };
}

/** Render the Monday-first monthly calendar grid with intra-row chain connectors. */
function renderMonthGridHTML(item, done, today, anchor, options = {}) {
  const {
    interactive = true,
    minDate = "",
    twoStateOnly = false,
    statusLabels = null,
  } = options;
  const headers = MONTH_WEEKDAY_HEADERS.map(
    (name) => `<div class="habit-month-col-head">${name}</div>`,
  ).join("");

  const cells = monthCells(anchor);
  const tiles = cells
    .map((date, i) => {
      if (!date) return '<div class="habit-month-blank"></div>';
      const { isFuture, isPreCreate, status } = resolveCalendarDayState(
        done,
        date,
        today,
        { minDate, twoStateOnly },
      );
      // Suppress connectors across Sunday -> Monday row wraps so chains stay visually linear.
      const prevDate = i > 0 && i % 7 !== 0 ? cells[i - 1] : null;
      const nextDate =
        i < cells.length - 1 && i % 7 !== 6 ? cells[i + 1] : null;
      const { leftStatus, rightStatus } = getAdjacentLinkStatuses(
        done,
        today,
        prevDate,
        status,
        nextDate,
        { minDate, twoStateOnly },
      );

      return `<div class="habit-chain-cell is-month">
        ${renderLinkHTML("is-left", leftStatus)}
        ${renderLinkHTML("is-right", rightStatus)}
        ${renderDayNodeHTML({
          habitId: item.id,
          date,
          status,
          today,
          isFuture,
          isPreCreate,
          grid: "month",
          sizeClass: "is-month",
          interactive,
          statusLabels,
        })}
      </div>`;
    })
    .join("");

  return `<div class="habit-month-grid">${headers}${tiles}</div>`;
}

/** Render the current Monday–Sunday week strip with horizontal chain connectors. */
export function renderWeekGridHTML(item, done, today, anchor, options = {}) {
  const {
    interactive = true,
    minDate = "",
    twoStateOnly = false,
    statusLabels = null,
  } = options;
  const dates = weekDates(anchor);

  return `<div class="habit-week-grid">${dates
    .map((date, i) => {
      const { isFuture, isPreCreate, status } = resolveCalendarDayState(
        done,
        date,
        today,
        { minDate, twoStateOnly },
      );
      const prevDate = i > 0 ? dates[i - 1] : null;
      const nextDate = i < 6 ? dates[i + 1] : null;
      const { leftStatus, rightStatus } = getAdjacentLinkStatuses(
        done,
        today,
        prevDate,
        status,
        nextDate,
        { minDate, twoStateOnly },
      );

      return `<div class="habit-week-col">
        <span class="habit-week-col-head">${WEEK_DAY_LABELS[i]}</span>
        <div class="habit-chain-cell is-week">
          ${renderLinkHTML("is-left", leftStatus)}
          ${renderLinkHTML("is-right", rightStatus)}
          ${renderDayNodeHTML({
            habitId: item.id,
            date,
            status,
            today,
            isFuture,
            isPreCreate,
            grid: "week",
            sizeClass: "is-week",
            interactive,
            statusLabels,
          })}
        </div>
      </div>`;
    })
    .join("")}</div>`;
}

/** Shared builder for Habit and read-only Routine History Monthly/Weekly tracker cards. */
function buildTrackerCardHTML(item, anchor = new Date(), options = {}) {
  const {
    interactive = true,
    minDate = "",
    twoStateOnly = false,
    showAllStatusPills = true,
    statusLabels = null,
    pillLabels = null,
  } = options;
  const habitColor = item.color || HABIT_DEFAULT_COLOR;
  const done = item.done || {};
  const today = isoDate(anchor);
  const monthLabel = anchor.toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });
  const counts = getMonthStatusCounts(done, anchor);
  const streak = currentStreak(done, anchor);
  const streakLabel = streak === 1 ? "day streak" : "days streak";
  const donePillText = pillLabels?.done || "done";
  const skippedPillText = pillLabels?.skipped || "skipped";
  const wontPillText = pillLabels?.wont || "won't do";

  const pillsHTML = showAllStatusPills
    ? `<span class="habit-pill is-done">
            <span class="habit-pill-dot" aria-hidden="true"></span>${counts.done} ${donePillText}
          </span>
          <span class="habit-pill is-skipped">
            <span class="habit-pill-dot" aria-hidden="true"></span>${counts.skipped} ${skippedPillText}
          </span>
          <span class="habit-pill is-wont">
            <span class="habit-pill-dot" aria-hidden="true"></span>${counts.wont} ${wontPillText}
          </span>`
    : `<span class="habit-pill is-done">
            <span class="habit-pill-dot" aria-hidden="true"></span>${counts.done} ${donePillText}
          </span>`;

  return `<section class="habit-tracker-card" style="--habit-accent:${esc(habitColor)}">
    <div class="habit-tracker-layout">
      <div class="habit-tracker-section">
        <div class="habit-surface-panel">
          <div class="habit-panel-head">
            <h3 class="habit-panel-title">${esc(monthLabel)}</h3>
          </div>
          ${renderMonthGridHTML(item, done, today, anchor, { interactive, minDate, twoStateOnly, statusLabels })}
        </div>
        <div class="habit-pills">
          ${pillsHTML}
        </div>
      </div>

      <div class="habit-tracker-section">
        <div class="habit-surface-panel">
          <div class="habit-panel-head">
            <h3 class="habit-panel-title">Week</h3>
          </div>
          ${renderWeekGridHTML(item, done, today, anchor, { interactive, minDate, twoStateOnly, statusLabels })}
        </div>
        <div class="habit-streak-row">
          <span class="habit-streak-pill">
            <span class="habit-streak-dot" aria-hidden="true"></span>${streak} ${streakLabel}
          </span>
        </div>
      </div>
    </div>
  </section>`;
}

/** Build HTML markup for a single dedicated habit chain tracker card. */
export function renderHabitTrackerHTML(habit, anchor = new Date()) {
  return buildTrackerCardHTML(habit, anchor, {
    interactive: true,
    minDate: "",
    twoStateOnly: false,
    showAllStatusPills: true,
  });
}

/** Build non-editable Monthly/Weekly tracker HTML for an individual routine step. */
export function renderRoutineStepHistoryTrackerHTML(step, anchor = new Date()) {
  const todayKey = isoDate(anchor);
  const derivedDone = {};
  if (step?.done && typeof step.done === "object") {
    for (const [k, v] of Object.entries(step.done)) {
      if (v === true && /^\d{4}-\d{2}-\d{2}$/.test(k) && k <= todayKey) {
        derivedDone[k] = true;
      }
    }
  }

  return buildTrackerCardHTML(
    {
      id: step?.id || "",
      color: HABIT_DEFAULT_COLOR,
      done: derivedDone,
    },
    anchor,
    {
      interactive: false,
      minDate: step?.createdDate || "",
      twoStateOnly: true,
      showAllStatusPills: false,
    },
  );
}

/**
 * Build non-editable consolidated Monthly/Weekly tracker HTML for a routine's History menu:
 * - green ("done"): all active steps completed
 * - yellow ("skipped"): some (1..n-1) active steps completed
 * - red ("wont"): none (0) active steps completed
 */
export function renderRoutineHistoryTrackerHTML(routine, anchor = new Date()) {
  const todayKey = isoDate(anchor);
  const steps = Array.isArray(routine?.steps) ? routine.steps : [];
  const derivedStatus = {};
  const stepDates = steps
    .map((s) => s?.createdDate)
    .filter((d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  const minDate = stepDates[0] || routine?.createdDate || "";

  if (steps.length > 0) {
    const candidateDates = new Set([
      ...weekDates(anchor),
      ...monthCells(anchor).filter(Boolean),
    ]);
    for (const step of steps) {
      if (!step?.done || typeof step.done !== "object") continue;
      for (const [k, v] of Object.entries(step.done)) {
        if (v === true && /^\d{4}-\d{2}-\d{2}$/.test(k)) {
          candidateDates.add(k);
        }
      }
    }

    for (const dayKey of candidateDates) {
      if (dayKey > todayKey) continue;
      const activeStepsOnDay = steps.filter(
        (step) =>
          (!step.createdDate || step.createdDate <= dayKey) ||
          step.done?.[dayKey] === true,
      );
      if (activeStepsOnDay.length === 0) continue;

      const doneCount = activeStepsOnDay.filter(
        (step) => step.done?.[dayKey] === true,
      ).length;
      if (doneCount === activeStepsOnDay.length) {
        derivedStatus[dayKey] = "done";
      } else if (doneCount > 0) {
        derivedStatus[dayKey] = "skipped";
      } else {
        derivedStatus[dayKey] = "wont";
      }
    }
  }

  return buildTrackerCardHTML(
    {
      id: routine?.id || "",
      color: HABIT_DEFAULT_COLOR,
      done: derivedStatus,
    },
    anchor,
    {
      interactive: false,
      minDate,
      twoStateOnly: false,
      showAllStatusPills: true,
      statusLabels: {
        done: "Done",
        skipped: "Partial",
        wont: "Missed",
      },
      pillLabels: {
        done: "done",
        skipped: "partial",
        wont: "missed",
      },
    },
  );
}

/** Render a single read-only day square for the combined Habits History views. */
function renderOverviewSquareHTML(habitName, date, status, isFuture, sizeClass) {
  const label = isFuture
    ? "Future date"
    : status
      ? STATUS_META[status]?.label || "Done"
      : "Unset";
  const statusClass = isFuture
    ? "is-future"
    : status
      ? `is-${status}`
      : "is-unset";

  return `<span class="habit-overview-square ${sizeClass} ${statusClass}" title="${esc(label)}" aria-label="${esc(`${habitName} — ${date}: ${label}`)}"></span>`;
}

/** Build read-only combined Weekly view HTML for all habit chains (Mo–Su, no badges, no wrapping). */
export function renderHabitsWeeklyHistoryHTML(habits, anchor = new Date()) {
  if (!Array.isArray(habits) || habits.length === 0) {
    return '<div class="empty">No habit chains yet. Tap <strong>+</strong> to add your first habit chain.</div>';
  }

  const today = isoDate(anchor);
  const dates = weekDates(anchor);
  const headHTML = `<div class="habit-weekly-head">
    <span class="habit-weekly-head-spacer" aria-hidden="true"></span>
    ${OVERVIEW_WEEK_LABELS.map((day) => `<span class="habit-weekly-col-head">${day}</span>`).join("")}
  </div>`;

  const rowsHTML = habits
    .map((habit) => {
      const done = habit?.done || {};
      const name = String(habit?.name ?? "");
      const cellsHTML = dates
        .map((date) => {
          const isFuture = date > today;
          const status = isFuture ? null : normalizeNodeStatus(done[date]);
          return renderOverviewSquareHTML(name, date, status, isFuture, "is-week");
        })
        .join("");

      return `<div class="habit-weekly-row">
        <span class="habit-weekly-name" title="${esc(name)}">${esc(name)}</span>
        ${cellsHTML}
      </div>`;
    })
    .join("");

  return `<div class="habit-weekly-table">${headHTML}${rowsHTML}</div>`;
}

/** Build read-only combined Monthly view HTML (2-column grid, current month only, no badges, no wrapping). */
export function renderHabitsMonthlyHistoryHTML(habits, anchor = new Date()) {
  if (!Array.isArray(habits) || habits.length === 0) {
    return '<div class="empty">No habit chains yet. Tap <strong>+</strong> to add your first habit chain.</div>';
  }

  const today = isoDate(anchor);
  const cells = monthCells(anchor);
  const monthLabel = anchor.toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });

  const cardsHTML = habits
    .map((habit) => {
      const done = habit?.done || {};
      const name = String(habit?.name ?? "");
      const squaresHTML = cells
        .map((date) => {
          if (!date) {
            return '<span class="habit-overview-blank" aria-hidden="true"></span>';
          }
          const isFuture = date > today;
          const status = isFuture ? null : normalizeNodeStatus(done[date]);
          return renderOverviewSquareHTML(name, date, status, isFuture, "is-month");
        })
        .join("");

      return `<article class="habit-monthly-card">
        <h2 class="habit-monthly-name" title="${esc(name)}">${esc(name)}</h2>
        <div class="habit-monthly-cells">${squaresHTML}</div>
      </article>`;
    })
    .join("");

  return `<div class="habit-monthly-wrap">
    <div class="habit-monthly-caption">${esc(monthLabel)}</div>
    <div class="habit-monthly-grid">${cardsHTML}</div>
  </div>`;
}

/** Cancel the pending midnight rollover timeout for the single-habit tracker. */
function clearMidnightTimer() {
  if (midnightTimerId !== null) {
    clearTimeout(midnightTimerId);
    midnightTimerId = null;
  }
}

/** Cancel the pending midnight rollover timeout for the combined history view. */
function clearHistoryMidnightTimer() {
  if (historyMidnightTimerId !== null) {
    clearTimeout(historyMidnightTimerId);
    historyMidnightTimerId = null;
  }
}

/** Schedule an automatic re-render shortly after local midnight when a view is active. */
function scheduleNextMidnight(isStillActive, getTimerId, setTimerId, onMidnight) {
  const prevId = getTimerId();
  if (prevId !== null) {
    clearTimeout(prevId);
    setTimerId(null);
  }
  if (!isStillActive() || typeof setTimeout !== "function") return;
  if (typeof document !== "undefined" && document.hidden) return;

  const now = new Date();
  const nextMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    0,
    50,
  );
  const targetMs = nextMidnight.getTime();
  const arm = () => {
    if (!isStillActive()) {
      setTimerId(null);
      return;
    }
    const remainingMs = targetMs - Date.now();
    if (remainingMs > 25) {
      const id = setTimeout(arm, remainingMs);
      id.unref?.();
      setTimerId(id);
      return;
    }
    setTimerId(null);
    onMidnight(new Date());
    scheduleNextMidnight(isStillActive, getTimerId, setTimerId, onMidnight);
  };

  const id = setTimeout(arm, Math.max(1000, targetMs - now.getTime()));
  id.unref?.();
  setTimerId(id);
}

/** Schedule an automatic re-render shortly after local midnight so "today" advances cleanly. */
function scheduleMidnightRefresh() {
  scheduleNextMidnight(
    () => Boolean(activeHabitId),
    () => midnightTimerId,
    (id) => {
      midnightTimerId = id;
    },
    (now) => renderActiveHabit(now),
  );
}

/** Schedule midnight refresh for the combined Habits History view. */
function scheduleHistoryMidnightRefresh() {
  scheduleNextMidnight(
    () => historyActive,
    () => historyMidnightTimerId,
    (id) => {
      historyMidnightTimerId = id;
    },
    (now) => renderHabitsHistory(now),
  );
}

/** Render the combined Habits History view in its active weekly or monthly mode. */
function renderHabitsHistory(now = new Date()) {
  if (!historyActive) return;
  const container = $("habitsHistoryContainer");
  const toggleBtn = $("habitsHistoryToggleBtn");
  const isMonthly = historyMode === "monthly";

  if (toggleBtn) {
    toggleBtn.textContent = isMonthly ? "Weekly" : "Monthly";
    toggleBtn.setAttribute("aria-pressed", String(isMonthly));
    toggleBtn.setAttribute(
      "aria-label",
      isMonthly ? "Show weekly view" : "Show monthly view",
    );
  }

  if (!container) return;
  historyDayKey = isoDate(now);
  const habits = getHabits();
  container.innerHTML = isMonthly
    ? renderHabitsMonthlyHistoryHTML(habits, now)
    : renderHabitsWeeklyHistoryHTML(habits, now);
}

/** Bind shared visibility / focus day-rollover listeners once. */
function bindDayRolloverListeners() {
  if (
    visibilityBound ||
    typeof document === "undefined" ||
    typeof document.addEventListener !== "function"
  ) {
    return;
  }
  visibilityBound = true;
  const syncDayRollover = () => {
    if (document.hidden) {
      clearMidnightTimer();
      clearHistoryMidnightTimer();
      return;
    }
    const now = new Date();
    const todayKey = isoDate(now);
    if (activeHabitId) {
      if (todayKey !== renderedDayKey) renderActiveHabit(now);
      scheduleMidnightRefresh();
    }
    if (historyActive) {
      if (todayKey !== historyDayKey) renderHabitsHistory(now);
      scheduleHistoryMidnightRefresh();
    }
  };
  document.addEventListener("visibilitychange", syncDayRollover);
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("focus", syncDayRollover);
    window.addEventListener("pageshow", syncDayRollover);
  }
}

/** Render the active habit tracker card and preserve keyboard focus across day-button updates. */
function renderActiveHabit(now = new Date()) {
  if (!activeHabitId) return;
  const habit = getHabitById(activeHabitId);
  const container = $("habitTrackerContainer");
  if (!container) return;

  if (!habit) {
    renderedDayKey = null;
    container.innerHTML = "";
    return;
  }

  let focusCoords = null;
  const activeEl =
    typeof document !== "undefined" ? document.activeElement : null;
  if (
    activeEl &&
    typeof container.contains === "function" &&
    container.contains(activeEl) &&
    activeEl.dataset?.habitToggle &&
    activeEl.dataset?.date &&
    activeEl.dataset?.grid
  ) {
    focusCoords = {
      date: activeEl.dataset.date,
      grid: activeEl.dataset.grid,
    };
  }

  renderedDayKey = isoDate(now);
  container.innerHTML = renderHabitTrackerHTML(habit, now);

  if (focusCoords && typeof container.querySelector === "function") {
    const target = container.querySelector(
      `[data-habit-toggle][data-grid="${focusCoords.grid}"][data-date="${focusCoords.date}"]`,
    );
    target?.focus?.({ preventScroll: true });
  }
}

/** Initialize click delegation and day-rollover listeners for the habit tracker view. */
export function initHabitTrackerView() {
  const container = $("habitTrackerContainer");
  if (!container) return;

  if (boundContainer !== container) {
    boundContainer = container;
    container.addEventListener("click", (e) => {
      const toggle = e.target.closest("[data-habit-toggle]");
      if (!toggle || toggle.disabled) return;
      const habitId = toggle.dataset.habitToggle;
      const dateKey = toggle.dataset.date;
      if (!habitId || !dateKey) return;

      const todayKey = isoDate(new Date());
      if (dateKey > todayKey) {
        renderActiveHabit(new Date());
        return;
      }

      const res = cycleHabitDayStatus(habitId, dateKey, todayKey);
      if (!res.ok) {
        toast(res.error);
        return;
      }
      renderActiveHabit(new Date());
    });
  }

  bindDayRolloverListeners();
}

/** Initialize header toggle listener and rollover handlers for `#habitsHistoryView`. */
export function initHabitsHistoryView() {
  if (historyInitialized) return;
  historyInitialized = true;
  $("habitsHistoryToggleBtn")?.addEventListener("click", () => {
    if (!historyActive) return;
    historyMode = historyMode === "weekly" ? "monthly" : "weekly";
    renderHabitsHistory(new Date());
  });
  bindDayRolloverListeners();
}

/** Activate the combined Habits History view (always starting in Weekly mode). */
export function activateHabitsHistoryView() {
  historyActive = true;
  historyMode = "weekly";
  renderHabitsHistory(new Date());
  scheduleHistoryMidnightRefresh();
}

/** Clear active combined Habits History state and timer when leaving `#habitsHistoryView`. */
export function deactivateHabitsHistoryView() {
  historyActive = false;
  historyMode = "weekly";
  historyDayKey = null;
  clearHistoryMidnightTimer();
  const container = $("habitsHistoryContainer");
  if (container) container.innerHTML = "";
}

/** Re-render the combined Habits History view if currently visible. */
export function refreshHabitsHistoryView() {
  if (!historyActive) return;
  renderHabitsHistory(new Date());
}

/** Activate the dedicated habit tracker view for `habitId`. */
export function activateHabitTrackerView(habitId) {
  activeHabitId = habitId;
  renderActiveHabit(new Date());
  scheduleMidnightRefresh();
}

/** Clear active habit tracking state and midnight timer when leaving `#habitDetailView`. */
export function deactivateHabitTrackerView() {
  activeHabitId = null;
  renderedDayKey = null;
  clearMidnightTimer();
  const container = $("habitTrackerContainer");
  if (container) container.innerHTML = "";
}

/** Re-render the open habit tracker view if currently visible (e.g. after rename or sync). */
export function refreshHabitTrackerView() {
  if (!activeHabitId) return;
  renderActiveHabit(new Date());
}
