/**
 * Dedicated Habit Chain tracker view: calendar/week grid math, streak computation,
 * status cycling, and interactive tracker card rendering matching the delta-v shell.
 */

import { HABIT_DEFAULT_COLOR } from "./constants.js";
import { toast } from "./sheets/modalSheets.js";
import { cycleHabitDayStatus, getHabitById } from "./store.js";
import { $, esc, normalizeHabitStatus, pad2 } from "./utils.js";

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

const STATUS_META = Object.freeze({
  done: Object.freeze({
    label: "Done",
    color: null,
    text: "#020617",
    border: null,
  }),
  skipped: Object.freeze({
    label: "Skipped",
    color: "#f59e0b",
    text: "#020617",
    border: "#f59e0b",
  }),
  wont: Object.freeze({
    label: "Won't do",
    color: "#f43f5e",
    text: "#fff1f2",
    border: "#f43f5e",
  }),
});

let boundContainer = null;
let visibilityBound = false;
let activeHabitId = null;
let renderedDayKey = null;
let midnightTimerId = null;

/** Format a local Date as `"YYYY-MM-DD"`. */
export function isoDate(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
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

/** Resolve the active fill color for a habit day status. */
function getStatusColor(habitColor, status) {
  if (status === "done") return habitColor;
  return STATUS_META[status]?.color || null;
}

/** Compute left and right connector line colors when adjacent active days share the same status. */
function getAdjacentLinkColors(
  habitColor,
  done,
  today,
  prevDate,
  status,
  nextDate,
  { minDate = "", twoStateOnly = false } = {},
) {
  const nodeColor = getStatusColor(habitColor, status);
  if (!nodeColor) return { leftColor: null, rightColor: null };
  const readDayStatus = (dayKey) => {
    if (!dayKey || dayKey > today) return null;
    const st = normalizeNodeStatus(done[dayKey]);
    if (twoStateOnly && st !== "done") return null;
    if (minDate && dayKey < minDate && st !== "done") return null;
    return st;
  };
  return {
    leftColor: readDayStatus(prevDate) === status ? nodeColor : null,
    rightColor: readDayStatus(nextDate) === status ? nodeColor : null,
  };
}

/** Build inline fill/border/glow CSS declarations for a styled habit day node. */
function getNodeInlineStyle(habitColor, status) {
  if (status === "done") {
    return `background:${habitColor};color:#020617;border-color:${habitColor};--node-glow:0 6px 18px -6px ${habitColor}99`;
  }
  const meta = STATUS_META[status];
  if (meta) {
    return `background:${meta.color};color:${meta.text};border-color:${meta.border};--node-glow:0 6px 18px -6px ${meta.color}88`;
  }
  return "";
}

/** Render a horizontal chain link stub connecting adjacent days of matching status. */
function renderLinkHTML(sideClass, color) {
  if (!color) return "";
  return `<span class="habit-link ${sideClass}" style="background:${esc(color)};color:${esc(color)}" aria-hidden="true"></span>`;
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
  habitColor,
  interactive = true,
}) {
  const label = isFuture
    ? "Future date"
    : isPreCreate
      ? "Before creation"
      : status
        ? STATUS_META[status]?.label || "Done"
        : "Unset";
  const isToday = date === today;
  const statusClass = isFuture
    ? "is-future"
    : isPreCreate
      ? "is-precreate"
      : status
        ? `is-${status}`
        : "is-unset";
  const todayClass = isToday ? "is-today" : "";
  const styleStr =
    !isFuture && !isPreCreate && status
      ? getNodeInlineStyle(habitColor, status)
      : "";
  const styleAttr = styleStr ? ` style="${esc(styleStr)}"` : "";
  const dayNum = Number(date.slice(-2));

  if (!interactive) {
    return `<span title="${esc(label)}" aria-label="${esc(`${date}: ${label}`)}" class="habit-chain-node is-readonly ${sizeClass} ${statusClass} ${todayClass}"${styleAttr}>${dayNum}</span>`;
  }

  const toggleAttrs = isFuture
    ? "disabled"
    : `data-habit-toggle="${esc(habitId)}" data-date="${esc(date)}" data-grid="${esc(grid)}"`;

  return `<button type="button" ${toggleAttrs} title="${esc(label)}" aria-label="${esc(`${date}: ${label}`)}" class="habit-chain-node ${sizeClass} ${statusClass} ${todayClass}"${styleAttr}>${dayNum}</button>`;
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
  const { interactive = true, minDate = "", twoStateOnly = false } = options;
  const habitColor = item.color || HABIT_DEFAULT_COLOR;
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
      const { leftColor, rightColor } = getAdjacentLinkColors(
        habitColor,
        done,
        today,
        prevDate,
        status,
        nextDate,
        { minDate, twoStateOnly },
      );

      return `<div class="habit-chain-cell is-month">
        ${renderLinkHTML("is-left", leftColor)}
        ${renderLinkHTML("is-right", rightColor)}
        ${renderDayNodeHTML({
          habitId: item.id,
          date,
          status,
          today,
          isFuture,
          isPreCreate,
          grid: "month",
          sizeClass: "is-month",
          habitColor,
          interactive,
        })}
      </div>`;
    })
    .join("");

  return `<div class="habit-month-grid">${headers}${tiles}</div>`;
}

/** Render the current Monday–Sunday week strip with horizontal chain connectors. */
function renderWeekGridHTML(item, done, today, anchor, options = {}) {
  const { interactive = true, minDate = "", twoStateOnly = false } = options;
  const habitColor = item.color || HABIT_DEFAULT_COLOR;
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
      const { leftColor, rightColor } = getAdjacentLinkColors(
        habitColor,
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
          ${renderLinkHTML("is-left", leftColor)}
          ${renderLinkHTML("is-right", rightColor)}
          ${renderDayNodeHTML({
            habitId: item.id,
            date,
            status,
            today,
            isFuture,
            isPreCreate,
            grid: "week",
            sizeClass: "is-week",
            habitColor,
            interactive,
          })}
        </div>
      </div>`;
    })
    .join("")}</div>`;
}

/** Shared builder for Habit and read-only Card History Monthly/Weekly tracker cards. */
function buildTrackerCardHTML(item, anchor = new Date(), options = {}) {
  const {
    interactive = true,
    minDate = "",
    twoStateOnly = false,
    showAllStatusPills = true,
  } = options;
  const habitColor = item.color || HABIT_DEFAULT_COLOR;
  const done = item.done || {};
  const today = isoDate(anchor);
  const monthLabel = anchor.toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });
  const counts = getMonthStatusCounts(done, anchor);
  const streak = currentStreak(done, anchor);
  const streakLabel = streak === 1 ? "day streak" : "days streak";

  const pillsHTML = showAllStatusPills
    ? `<span class="habit-pill is-done">
            <span class="habit-pill-dot" aria-hidden="true"></span>${counts.done} done
          </span>
          <span class="habit-pill is-skipped">
            <span class="habit-pill-dot" aria-hidden="true"></span>${counts.skipped} skipped
          </span>
          <span class="habit-pill is-wont">
            <span class="habit-pill-dot" aria-hidden="true"></span>${counts.wont} won't do
          </span>`
    : `<span class="habit-pill is-done">
            <span class="habit-pill-dot" aria-hidden="true"></span>${counts.done} done
          </span>`;

  return `<section class="habit-tracker-card">
    <div class="habit-tracker-layout">
      <div class="habit-tracker-section">
        <div class="habit-surface-panel">
          <div class="habit-panel-head">
            <h3 class="habit-panel-title">${esc(monthLabel)}</h3>
          </div>
          ${renderMonthGridHTML(item, done, today, anchor, { interactive, minDate, twoStateOnly })}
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
          ${renderWeekGridHTML(item, done, today, anchor, { interactive, minDate, twoStateOnly })}
        </div>
        <div class="habit-streak-row">
          <span class="habit-streak-pill">
            <span class="habit-streak-dot" style="background:${esc(habitColor)}" aria-hidden="true"></span>${streak} ${streakLabel}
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

/** Build non-editable Monthly/Weekly tracker HTML for a routine card's history view. */
export function renderCardHistoryTrackerHTML(card, anchor = new Date()) {
  return buildTrackerCardHTML(
    {
      id: card?.id || "",
      color: HABIT_DEFAULT_COLOR,
      done: card?.done || {},
    },
    anchor,
    {
      interactive: false,
      minDate: card?.createdDate || "",
      twoStateOnly: true,
      showAllStatusPills: false,
    },
  );
}

/** Cancel the pending midnight rollover timeout if scheduled. */
function clearMidnightTimer() {
  if (midnightTimerId !== null) {
    clearTimeout(midnightTimerId);
    midnightTimerId = null;
  }
}

/** Schedule an automatic re-render shortly after local midnight so "today" advances cleanly. */
function scheduleMidnightRefresh() {
  clearMidnightTimer();
  if (!activeHabitId || typeof setTimeout !== "function") return;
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
  const delayMs = Math.max(1000, nextMidnight.getTime() - now.getTime());

  midnightTimerId = setTimeout(() => {
    midnightTimerId = null;
    if (!activeHabitId) return;
    renderActiveHabit(new Date());
    scheduleMidnightRefresh();
  }, delayMs);
  midnightTimerId.unref?.();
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

  if (
    !visibilityBound &&
    typeof document !== "undefined" &&
    typeof document.addEventListener === "function"
  ) {
    visibilityBound = true;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        clearMidnightTimer();
        return;
      }
      if (!activeHabitId) return;
      const now = new Date();
      if (isoDate(now) !== renderedDayKey) {
        renderActiveHabit(now);
      }
      scheduleMidnightRefresh();
    });
  }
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
