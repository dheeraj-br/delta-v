/**
 * Todo list completion stats view: pure daily/monthly task & subtask aggregation,
 * completion band classification, and synchronized Daily + Monthly chart rendering.
 */

import { getRoutines, getTasks } from "./store.js";
import {
  $,
  esc,
  normalizeTaskStatus,
  pad2,
  parseLocalInput,
  shiftDay,
  toDayStr,
} from "./utils.js";

const DAILY_WINDOW_DAYS = 7;

let initialized = false;
let isActive = false;
let selectedMonthlyIdx = null;
let lastMonthlyStats = null;
let resizeObserver = null;

/** Format a `YYYY-MM-DD` string into a short weekday + day-of-month label (e.g. `"Wed 23"`). */
function formatDailyAxisLabel(dayStr) {
  const [y, m, d] = dayStr.split("-").map(Number);
  const date = new Date(y, m - 1, d, 12, 0, 0, 0);
  const weekday = date.toLocaleDateString(undefined, { weekday: "short" });
  return `${weekday} ${d}`;
}

/**
 * Resolve the inclusive local calendar-day span `[startDay, endDay]` for a task or subtask.
 * Returns null when neither `startDue` nor `endDue` contains a valid date.
 */
export function getItemDaySpan(item) {
  const startMs = parseLocalInput(item?.startDue);
  const endMs = parseLocalInput(item?.endDue);
  if (startMs == null && endMs == null) return null;

  const a = startMs != null ? toDayStr(startMs) : toDayStr(endMs);
  const b = endMs != null ? toDayStr(endMs) : a;
  return a <= b ? { startDay: a, endDay: b } : { startDay: b, endDay: a };
}

/** Accumulate a scheduled task or subtask into matching day buckets inside the active window. */
function accumulateItemIntoBuckets(
  buckets,
  item,
  windowStartDay,
  windowEndDay,
) {
  const span = getItemDaySpan(item);
  if (!span) return;

  const fromDay =
    span.startDay > windowStartDay ? span.startDay : windowStartDay;
  const toDay = span.endDay < windowEndDay ? span.endDay : windowEndDay;
  if (fromDay > toDay) return;

  const isDone =
    item?.status !== undefined
      ? normalizeTaskStatus(item.status, item.done) === "done"
      : Boolean(item?.done);
  for (let day = fromDay; day <= toDay; day = shiftDay(day, 1)) {
    const bucket = buckets.get(day);
    if (!bucket) break;
    bucket.planned += 1;
    if (isDone) bucket.done += 1;
  }
}

/**
 * Merge routines' steps (`createdDate` + `done` map) into existing day buckets.
 * Days before `step.createdDate` and future days (`> todayStr`) remain neutral (0 planned)
 * unless explicitly marked done.
 */
function accumulateRoutinesIntoBuckets(buckets, routinesList, todayStr) {
  const list = Array.isArray(routinesList)
    ? routinesList
    : routinesList &&
        typeof routinesList === "object" &&
        Array.isArray(routinesList.routines)
      ? routinesList.routines
      : [];
  if (list.length === 0) return;

  const items = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    if (Array.isArray(entry.steps)) {
      for (const step of entry.steps) {
        if (step && typeof step === "object") items.push(step);
      }
    } else if ("done" in entry || "createdDate" in entry) {
      items.push(entry);
    }
  }

  for (const item of items) {
    const createdDate =
      typeof item.createdDate === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(item.createdDate)
        ? item.createdDate
        : "";
    const doneMap =
      item.done && typeof item.done === "object" ? item.done : {};

    for (const [dayStr, bucket] of buckets) {
      const isDone = doneMap[dayStr] === true || doneMap[dayStr] === "done";
      const afterCreated = !createdDate || dayStr >= createdDate;
      const upToToday = !todayStr || dayStr <= todayStr;
      if (!(afterCreated && upToToday) && !isDone) continue;

      bucket.planned += 1;
      if (isDone) bucket.done += 1;
    }
  }
}

/**
 * Aggregate planned and done counts per calendar day across top-level tasks,
 * subtasks, and optional routines for the requested `days` list.
 */
export function buildDayBuckets(
  tasks,
  days,
  routines = null,
  todayStr = null,
) {
  const buckets = new Map();
  for (const day of days) {
    buckets.set(day, { planned: 0, done: 0 });
  }
  if (!days.length) return buckets;

  if (Array.isArray(tasks)) {
    const first = days[0];
    const last = days[days.length - 1];
    const windowStartDay = first <= last ? first : last;
    const windowEndDay = first <= last ? last : first;

    for (const task of tasks) {
      if (!task || typeof task !== "object") continue;
      accumulateItemIntoBuckets(buckets, task, windowStartDay, windowEndDay);
      if (Array.isArray(task.subs)) {
        for (const sub of task.subs) {
          if (!sub || typeof sub !== "object") continue;
          accumulateItemIntoBuckets(buckets, sub, windowStartDay, windowEndDay);
        }
      }
    }
  }

  accumulateRoutinesIntoBuckets(buckets, routines, todayStr);
  return buckets;
}

/**
 * Classify completion ratio into semantic color bands matching the stats graphs:
 * - >= 100%: on-track (green)
 * - >= 50%:  caution  (amber)
 * - >= 25%:  warning  (coral)
 * - < 25%:   critical (red)
 */
export function classifyCompletion(done, planned) {
  const ratio = planned > 0 ? done / planned : 1;
  const deltaPct = Math.round((ratio - 1) * 100);

  if (ratio >= 1) return { band: "on-track", deltaPct };
  if (ratio >= 0.5) return { band: "caution", deltaPct };
  if (ratio >= 0.25) return { band: "warning", deltaPct };
  return { band: "critical", deltaPct };
}

/** Compute average planned, average done, and chart y-scale maximum for a day series. */
function summarizeSeries(items, isDoneEligible = () => true) {
  let totalPlanned = 0;
  let plannedDays = 0;
  let totalDone = 0;
  let doneDays = 0;
  let maxVal = 1;

  for (const item of items) {
    if (item.planned > maxVal) maxVal = item.planned;
    if (item.done > maxVal) maxVal = item.done;

    if (item.planned > 0) {
      totalPlanned += item.planned;
      plannedDays += 1;
      if (isDoneEligible(item)) {
        totalDone += item.done;
        doneDays += 1;
      }
    }
  }

  return {
    avgPlanned: plannedDays > 0 ? totalPlanned / plannedDays : 0,
    avgDone: doneDays > 0 ? totalDone / doneDays : 0,
    maxVal,
  };
}

/** Build the rolling 7-day (weekly) completion series ending on `now`'s local calendar day. */
export function buildDailyStats(tasks, now = new Date(), routines = null) {
  const todayStr = toDayStr(now.getTime());
  const days = [];
  for (let i = 0; i < DAILY_WINDOW_DAYS; i++) {
    days.push(shiftDay(todayStr, -i));
  }

  const buckets = buildDayBuckets(tasks, days, routines, todayStr);
  const items = days.map((dayStr, idx) => {
    const counts = buckets.get(dayStr) || { planned: 0, done: 0 };
    return {
      dayStr,
      label: formatDailyAxisLabel(dayStr),
      isToday: idx === 0,
      planned: counts.planned,
      done: counts.done,
    };
  });

  return {
    items,
    ...summarizeSeries(items),
  };
}

/** Build the current calendar month's day-by-day completion series. */
export function buildMonthlyStats(tasks, now = new Date(), routines = null) {
  const year = now.getFullYear();
  const monthIndex = now.getMonth();
  const todayDay = now.getDate();
  const todayStr = toDayStr(now.getTime());
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const monthShort = now.toLocaleDateString(undefined, { month: "short" });
  const monthPrefix = `${year}-${pad2(monthIndex + 1)}`;

  const days = [];
  for (let dayNum = 1; dayNum <= daysInMonth; dayNum++) {
    days.push(`${monthPrefix}-${pad2(dayNum)}`);
  }

  const buckets = buildDayBuckets(tasks, days, routines, todayStr);
  const items = days.map((dayStr, idx) => {
    const dayNum = idx + 1;
    const counts = buckets.get(dayStr) || { planned: 0, done: 0 };
    return {
      dayStr,
      dayNum,
      label: `${monthShort} ${dayNum}`,
      isToday: dayNum === todayDay,
      planned: counts.planned,
      done: counts.done,
    };
  });

  return {
    items,
    todayDay,
    ...summarizeSeries(
      items,
      (item) => item.dayNum <= todayDay || item.done > 0,
    ),
  };
}

/** Determine whether a day number label should render on the Monthly x-axis. */
export function shouldShowMonthlyLabel(dayNum, idx, todayDay, width) {
  if (width >= 540) return true;
  if (dayNum === todayDay) return true;
  if (Math.abs(dayNum - todayDay) === 1) return false;
  return idx % 2 === 0;
}

/** Update the done/planned average legend labels on a stats card header. */
function syncLegendPills(doneEl, planEl, { avgDone, avgPlanned }) {
  if (doneEl) doneEl.textContent = `done ${avgDone.toFixed(1)}`;
  if (planEl) planEl.textContent = `plan ${avgPlanned.toFixed(1)}`;
}

/** Render the 7-day rolling horizontal bar chart and average baseline lines. */
function renderDaily(tasks, now, routines) {
  const listEl = $("statsDailyList");
  const doneLegendEl = $("statsDailyDoneLegend");
  const planLegendEl = $("statsDailyPlanLegend");
  if (!listEl) return;

  const stats = buildDailyStats(tasks, now, routines);
  const { items, avgDone, avgPlanned, maxVal } = stats;
  syncLegendPills(doneLegendEl, planLegendEl, stats);

  const avgDonePct = Math.min(100, Math.max(0, (avgDone / maxVal) * 100));
  const avgPlanPct = Math.min(100, Math.max(0, (avgPlanned / maxVal) * 100));

  const rowsHtml = items
    .map((item, idx) => {
      const risk = classifyCompletion(item.done, item.planned);
      const pct = Math.min(100, Math.max(0, (item.done / maxVal) * 100));
      const planPct = Math.min(100, Math.max(0, (item.planned / maxVal) * 100));
      const shortfallPct = Math.max(0, planPct - pct);

      const fillHtml =
        item.done > 0
          ? `<div class="stats-track-fill is-${risk.band}" style="width:${pct}%"></div>`
          : "";
      const shortfallHtml =
        shortfallPct > 0
          ? `<div class="stats-track-shortfall" style="left:${pct}%; width:${shortfallPct}%"></div>`
          : "";

      return `
        <div class="stats-daily-row" data-daily-idx="${idx}">
          <div class="stats-daily-meta">
            <span class="stats-daily-label${item.isToday ? " is-today" : ""}">${esc(item.label)}</span>
            <span class="stats-daily-counts">plan ${item.planned} · act ${item.done}</span>
          </div>
          <div class="stats-track">
            ${fillHtml}
            ${shortfallHtml}
          </div>
        </div>
      `;
    })
    .join("");

  const planLineHtml =
    avgPlanned > 0
      ? `<div class="stats-avg-line is-plan" style="left:${avgPlanPct}%"></div>`
      : "";
  const doneLineHtml =
    avgDone > 0
      ? `<div class="stats-avg-line is-done" style="left:${avgDonePct}%"></div>`
      : "";

  const overlayHtml =
    planLineHtml || doneLineHtml
      ? `
    <div class="stats-daily-overlay" aria-hidden="true">
      <div class="stats-daily-overlay-inner">
        ${planLineHtml}
        ${doneLineHtml}
      </div>
    </div>
  `
      : "";

  listEl.innerHTML = rowsHtml + overlayHtml;
}

/** Toggle between the monthly average legend and the selected day's planned vs actual readout. */
function updateMonthlyHeader(stats) {
  const legendEl = $("statsMonthlyLegend");
  const doneLegendEl = $("statsMonthlyDoneLegend");
  const planLegendEl = $("statsMonthlyPlanLegend");
  const readoutEl = $("statsMonthlyReadout");

  syncLegendPills(doneLegendEl, planLegendEl, stats);

  const selectedItem =
    selectedMonthlyIdx != null && stats.items[selectedMonthlyIdx]
      ? stats.items[selectedMonthlyIdx]
      : null;

  if (selectedItem) {
    legendEl?.classList.add("hidden");
    if (readoutEl) {
      readoutEl.textContent = `${selectedItem.planned} planned vs ${selectedItem.done} actual`;
      readoutEl.classList.remove("hidden");
    }
  } else {
    selectedMonthlyIdx = null;
    readoutEl?.classList.add("hidden");
    if (readoutEl) readoutEl.textContent = "";
    legendEl?.classList.remove("hidden");
  }
}

/** Build the monthly completion SVG inner markup and viewBox dimensions. */
export function buildMonthlySvgMarkup(
  stats,
  { width = 380, height = 216, compact = false, selectedIdx = null } = {},
) {
  const safeW = Math.max(compact ? 140 : 260, Math.round(width));
  const safeH = Math.max(compact ? 72 : 180, Math.round(height));
  const isFullWidthCompact = compact && safeW >= 260;
  const pad = compact
    ? isFullWidthCompact
      ? { top: 10, right: 12, bottom: 22, left: 12 }
      : { top: 8, right: 8, bottom: 18, left: 8 }
    : { top: 16, right: 14, bottom: 26, left: 14 };
  const plotW = Math.max(1, safeW - pad.left - pad.right);
  const plotH = Math.max(1, safeH - pad.top - pad.bottom);

  const { items, todayDay, avgDone, avgPlanned, maxVal } = stats;
  const n = items.length;
  const avgY = pad.top + plotH - (avgDone / maxVal) * plotH;
  const avgPlanY = pad.top + plotH - (avgPlanned / maxVal) * plotH;
  const step = plotW / n;
  const barW = compact
    ? isFullWidthCompact
      ? Math.max(3.5, Math.min(14, step * 0.76))
      : Math.max(2.5, Math.min(8, step * 0.72))
    : Math.max(4, Math.min(18, step * 0.78));
  const minBarH = compact && !isFullWidthCompact ? 2 : 3;
  const barRx = compact && !isFullWidthCompact ? 1.2 : 2;

  const gridSvg = [0, 0.5, 1]
    .map((t) => {
      const y = pad.top + plotH * (1 - t);
      return `<line class="stats-svg-grid" x1="${pad.left}" y1="${y}" x2="${safeW - pad.right}" y2="${y}" />`;
    })
    .join("");

  const planBaselineSvg =
    avgPlanned > 0
      ? `<line class="stats-svg-avg-plan" x1="${pad.left}" y1="${avgPlanY}" x2="${safeW - pad.right}" y2="${avgPlanY}" />`
      : "";
  const doneBaselineSvg =
    avgDone > 0
      ? `<line class="stats-svg-avg-done" x1="${pad.left}" y1="${avgY}" x2="${safeW - pad.right}" y2="${avgY}" />`
      : "";
  const baselineSvg = planBaselineSvg + doneBaselineSvg;

  let barsSvg = "";
  let labelsSvg = "";

  items.forEach((item, idx) => {
    const x = pad.left + idx * step + step / 2;
    const rawH = item.done > 0 ? (item.done / maxVal) * plotH : 0;
    const h = item.done > 0 ? Math.max(minBarH, rawH) : 0;
    const y = pad.top + plotH - h;
    const risk = classifyCompletion(item.done, item.planned);

    if (compact) {
      barsSvg += `<rect
        class="stats-svg-bar is-${risk.band}"
        x="${x - barW / 2}"
        y="${y}"
        width="${barW}"
        height="${h}"
        rx="${barRx}"
      />`;
      const showTick = isFullWidthCompact
        ? shouldShowMonthlyLabel(item.dayNum, idx, todayDay, safeW)
        : item.dayNum === todayDay ||
          ((item.dayNum === 1 || item.dayNum === n) &&
            Math.abs(item.dayNum - todayDay) > 2);
      if (showTick) {
        labelsSvg += `<text class="stats-svg-label${item.isToday ? " is-today" : ""}" x="${x}" y="${safeH - (isFullWidthCompact ? 5 : 4)}" text-anchor="middle">${item.dayNum}</text>`;
      }
      return;
    }

    const isSelected = selectedIdx === idx;
    const ariaLabel = `${item.label}: ${item.planned} planned, ${item.done} actual`;
    const selectedGuide = isSelected
      ? `<line class="stats-svg-select-guide" x1="${x}" y1="${pad.top}" x2="${x}" y2="${pad.top + plotH}" />`
      : "";

    barsSvg += `
      <g
        class="stats-svg-bar-group${isSelected ? " is-selected" : ""}"
        data-m-idx="${idx}"
        tabindex="0"
        role="button"
        aria-pressed="${isSelected ? "true" : "false"}"
        aria-label="${esc(ariaLabel)}"
      >
        <title>${esc(`${item.label}: planned ${item.planned} / actual ${item.done}`)}</title>
        <rect
          class="stats-svg-hit"
          x="${pad.left + idx * step}"
          y="${pad.top}"
          width="${step}"
          height="${plotH}"
          rx="3"
        />
        ${selectedGuide}
        <rect
          class="stats-svg-bar is-${risk.band}${isSelected ? " is-selected" : ""}"
          x="${x - barW / 2}"
          y="${y}"
          width="${barW}"
          height="${h}"
          rx="${barRx}"
        />
      </g>
    `;

    if (shouldShowMonthlyLabel(item.dayNum, idx, todayDay, safeW)) {
      labelsSvg += `<text class="stats-svg-label${item.isToday ? " is-today" : ""}" x="${x}" y="${safeH - 6}" text-anchor="middle">${item.dayNum}</text>`;
    }
  });

  return {
    viewBox: `0 0 ${safeW} ${safeH}`,
    markup: gridSvg + baselineSvg + barsSvg + labelsSvg,
  };
}

/** Render the responsive SVG monthly column chart and interactive bar hit targets. */
function renderMonthlySvg(stats) {
  const svg = $("statsMonthlySvg");
  if (!svg) return;

  const rect = svg.getBoundingClientRect();
  const { viewBox, markup } = buildMonthlySvgMarkup(stats, {
    width: rect.width || 380,
    height: rect.height || 216,
    compact: false,
    selectedIdx: selectedMonthlyIdx,
  });

  svg.setAttribute("viewBox", viewBox);
  svg.innerHTML = markup;
  updateMonthlyHeader(stats);
}

/** Compute and render the monthly completion SVG chart. */
function renderMonthly(tasks, now, routines) {
  lastMonthlyStats = buildMonthlyStats(tasks, now, routines);
  renderMonthlySvg(lastMonthlyStats);
}

/** Recompute and render both Daily and Monthly completion graphs. */
function renderAll(now = new Date()) {
  const tasks = getTasks();
  const routines = getRoutines();
  renderDaily(tasks, now, routines);
  renderMonthly(tasks, now, routines);
}

/** Toggle day-bar selection on tap/Enter/Space and optionally restore keyboard focus. */
function toggleMonthlyBar(idx, { restoreFocus = false } = {}) {
  if (!Number.isInteger(idx) || idx < 0) return;
  selectedMonthlyIdx = selectedMonthlyIdx === idx ? null : idx;
  if (lastMonthlyStats) {
    renderMonthlySvg(lastMonthlyStats);
  } else {
    renderAll(new Date());
  }
  if (restoreFocus) {
    const svg = $("statsMonthlySvg");
    const target = svg?.querySelector(`[data-m-idx="${idx}"]`);
    target?.focus();
  }
}

/** Initialize interactive listeners and responsive resize tracking for the stats view once. */
export function initStatsView() {
  if (initialized) return;
  const svg = $("statsMonthlySvg");
  if (!svg) return;

  initialized = true;

  svg.addEventListener("click", (e) => {
    const group = e.target.closest("[data-m-idx]");
    if (!group) return;
    toggleMonthlyBar(Number(group.dataset.mIdx));
  });

  svg.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const group = e.target.closest("[data-m-idx]");
    if (!group) return;
    e.preventDefault();
    toggleMonthlyBar(Number(group.dataset.mIdx), { restoreFocus: true });
  });

  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => {
      if (isActive && lastMonthlyStats) {
        renderMonthlySvg(lastMonthlyStats);
      }
    });
    resizeObserver.observe(svg);
  } else {
    window.addEventListener("resize", () => {
      if (isActive && lastMonthlyStats) {
        renderMonthlySvg(lastMonthlyStats);
      }
    });
  }
}

/** Activate the stats view, resetting any bar selection and rendering fresh task stats. */
export function activateStatsView() {
  isActive = true;
  selectedMonthlyIdx = null;
  renderAll(new Date());
}

/** Deactivate the stats view and clear transient bar selection. */
export function deactivateStatsView() {
  isActive = false;
  selectedMonthlyIdx = null;
}

/** Re-render the stats view if it is currently visible (e.g. after storage sync or backup import). */
export function refreshStatsView() {
  if (!isActive) return;
  renderAll(new Date());
}
