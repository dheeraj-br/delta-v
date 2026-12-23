/**
 * Dedicated Habit Chain tracker view: calendar/week grid math, streak computation,
 * status cycling, and interactive tracker card rendering matching the delta-v shell.
 */

import { HABIT_DEFAULT_COLOR } from "./constants.js";
import { toast } from "./sheets/modalSheets.js";
import { cycleHabitDayStatus, getHabitById } from "./store.js";
import { $, esc } from "./utils.js";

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

let initialized = false;
let activeHabitId = null;

/** Format a local Date as `"YYYY-MM-DD"`. */
export function isoDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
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
export function normalizeNodeStatus(status) {
  if (status === true || status === "done") return "done";
  if (status === "skipped" || status === "wont") return status;
  return null;
}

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

/** Compute the active consecutive `"done"` streak ending today or yesterday. */
export function currentStreak(done, now = new Date()) {
  if (!done || typeof done !== "object") return 0;
  // Only completed ("done") days count toward active streaks.
  const dates = Object.keys(done)
    .filter((k) => normalizeNodeStatus(done[k]) === "done")
    .sort();
  if (!dates.length) return 0;

  const todayKey = isoDate(now);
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

/** Count `done`, `skipped`, and `wont` entries inside `anchor`'s calendar month. */
export function getMonthStatusCounts(done, anchor = new Date()) {
  const map = done && typeof done === "object" ? done : {};
  const dates = monthCells(anchor).filter(Boolean);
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

function getStatusColor(habitColor, status) {
  if (status === "done") return habitColor;
  return STATUS_META[status]?.color || null;
}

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

function renderLinkHTML(sideClass, color) {
  if (!color) return "";
  return `<span class="habit-link ${sideClass}" style="background:${esc(color)};color:${esc(color)}" aria-hidden="true"></span>`;
}

function renderNodeButtonHTML({ habitId, date, status, today, variantClass }) {
  const label = status ? STATUS_META[status]?.label || "Done" : "Unset";
  const isToday = date === today;
  const statusClass = status ? `is-${status}` : "is-unset";
  const todayClass = isToday ? "is-today" : "";
  const styleAttr =
    status && getNodeInlineStyle(variantClass.habitColor, status)
      ? ` style="${esc(getNodeInlineStyle(variantClass.habitColor, status))}"`
      : "";
  const dayNum = Number(date.slice(-2));

  return `<button type="button" data-habit-toggle="${esc(habitId)}" data-date="${esc(date)}" title="${esc(label)}" aria-label="${esc(`${date}: ${label}`)}" class="habit-chain-node ${variantClass.sizeClass} ${statusClass} ${todayClass}"${styleAttr}>${dayNum}</button>`;
}

function renderMonthGridHTML(habit, done, today, anchor) {
  const habitColor = habit.color || HABIT_DEFAULT_COLOR;
  const headers = MONTH_WEEKDAY_HEADERS.map(
    (name) => `<div class="habit-month-col-head">${name}</div>`,
  ).join("");

  const cells = monthCells(anchor);
  const tiles = cells
    .map((date, i) => {
      if (!date) return '<div class="habit-month-blank"></div>';
      const status = normalizeNodeStatus(done[date]);
      const nodeColor = getStatusColor(habitColor, status);
      const prevDate = i > 0 ? cells[i - 1] : null;
      const nextDate = i < cells.length - 1 ? cells[i + 1] : null;
      const prevStatus = prevDate ? normalizeNodeStatus(done[prevDate]) : null;
      const nextStatus = nextDate ? normalizeNodeStatus(done[nextDate]) : null;
      const leftColor = nodeColor && prevStatus === status ? nodeColor : null;
      const rightColor = nodeColor && nextStatus === status ? nodeColor : null;

      return `<div class="habit-chain-cell is-month">
        ${renderLinkHTML("is-left", leftColor)}
        ${renderLinkHTML("is-right", rightColor)}
        ${renderNodeButtonHTML({
          habitId: habit.id,
          date,
          status,
          today,
          variantClass: { sizeClass: "is-month", habitColor },
        })}
      </div>`;
    })
    .join("");

  return `<div class="habit-month-grid">${headers}${tiles}</div>`;
}

function renderWeekGridHTML(habit, done, today, anchor) {
  const habitColor = habit.color || HABIT_DEFAULT_COLOR;
  const dates = weekDates(anchor);

  return `<div class="habit-week-grid">${dates
    .map((date, i) => {
      const status = normalizeNodeStatus(done[date]);
      const nodeColor = getStatusColor(habitColor, status);
      const prevStatus =
        i > 0 ? normalizeNodeStatus(done[dates[i - 1]]) : null;
      const nextStatus =
        i < 6 ? normalizeNodeStatus(done[dates[i + 1]]) : null;
      const leftColor = nodeColor && prevStatus === status ? nodeColor : null;
      const rightColor = nodeColor && nextStatus === status ? nodeColor : null;

      return `<div class="habit-week-col">
        <span class="habit-week-col-head">${WEEK_DAY_LABELS[i]}</span>
        <div class="habit-chain-cell is-week">
          ${renderLinkHTML("is-left", leftColor)}
          ${renderLinkHTML("is-right", rightColor)}
          ${renderNodeButtonHTML({
            habitId: habit.id,
            date,
            status,
            today,
            variantClass: { sizeClass: "is-week", habitColor },
          })}
        </div>
      </div>`;
    })
    .join("")}</div>`;
}

/** Build HTML markup for a single dedicated habit chain tracker card. */
export function renderHabitTrackerHTML(habit, anchor = new Date()) {
  const habitColor = habit.color || HABIT_DEFAULT_COLOR;
  const done = habit.done || {};
  const today = isoDate(anchor);
  const monthLabel = anchor.toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });
  const counts = getMonthStatusCounts(done, anchor);
  const streak = currentStreak(done, anchor);
  const streakLabel = streak === 1 ? "day streak" : "days streak";

  return `<section class="habit-tracker-card">
    <div class="habit-tracker-layout">
      <div class="habit-tracker-section">
        <div class="habit-surface-panel">
          <div class="habit-panel-head">
            <h3 class="habit-panel-title">${esc(monthLabel)}</h3>
          </div>
          ${renderMonthGridHTML(habit, done, today, anchor)}
        </div>
        <div class="habit-pills">
          <span class="habit-pill is-done">
            <span class="habit-pill-dot" aria-hidden="true"></span>${counts.done} done
          </span>
          <span class="habit-pill is-skipped">
            <span class="habit-pill-dot" aria-hidden="true"></span>${counts.skipped} skipped
          </span>
          <span class="habit-pill is-wont">
            <span class="habit-pill-dot" aria-hidden="true"></span>${counts.wont} won't do
          </span>
        </div>
      </div>

      <div class="habit-tracker-section">
        <div class="habit-surface-panel">
          <div class="habit-panel-head">
            <h3 class="habit-panel-title">Week</h3>
          </div>
          ${renderWeekGridHTML(habit, done, today, anchor)}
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

function renderActiveHabit(now = new Date()) {
  if (!activeHabitId) return;
  const habit = getHabitById(activeHabitId);
  const container = $("habitTrackerContainer");
  const titleEl = $("habitDetailTitle");
  if (!container) return;

  if (!habit) {
    if (titleEl) titleEl.textContent = "";
    container.innerHTML = "";
    return;
  }

  if (titleEl) titleEl.textContent = habit.name;
  container.innerHTML = renderHabitTrackerHTML(habit, now);
}

/** Initialize click delegation for the dedicated habit tracker view once. */
export function initHabitTrackerView() {
  if (initialized) return;
  const container = $("habitTrackerContainer");
  if (!container) return;

  initialized = true;
  container.addEventListener("click", (e) => {
    const toggle = e.target.closest("[data-habit-toggle]");
    if (!toggle) return;
    const habitId = toggle.dataset.habitToggle;
    const dateKey = toggle.dataset.date;
    if (!habitId || !dateKey) return;

    const res = cycleHabitDayStatus(habitId, dateKey);
    if (!res.ok) {
      toast(res.error);
      return;
    }
    renderActiveHabit(new Date());
  });
}

/** Activate the dedicated habit tracker view for `habitId`. */
export function activateHabitTrackerView(habitId) {
  activeHabitId = habitId;
  renderActiveHabit(new Date());
}

/** Clear active habit tracking state when leaving `#habitDetailView`. */
export function deactivateHabitTrackerView() {
  activeHabitId = null;
  const container = $("habitTrackerContainer");
  if (container) container.innerHTML = "";
  const titleEl = $("habitDetailTitle");
  if (titleEl) titleEl.textContent = "";
}

/** Re-render the open habit tracker view if currently visible (e.g. after rename or sync). */
export function refreshHabitTrackerView() {
  if (!activeHabitId) return;
  renderActiveHabit(new Date());
}
