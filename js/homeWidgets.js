/**
 * Home launcher widget renderers, persistent horizontal snap-scroll position
 * memory, live minute/threshold ticks, and compact SVG/chain composition.
 */

import {
  HABIT_DEFAULT_COLOR,
  HOME_WIDGET_SLIDES_STORAGE_KEY,
  TASK_STATUS_META,
} from "./constants.js";
import {
  computeCountdownParts,
  formatCountdownDateTime,
  STATE_META,
} from "./countdowns.js";
import { isoDate, renderWeekGridHTML } from "./habits.js";
import {
  buildMementoArcSVGHTML,
  clamp,
  getYearSnapshot,
  MEMENTO_SCALES,
} from "./memento.js";
import { buildMonthlySvgMarkup, buildMonthlyStats } from "./stats.js";
import {
  getActiveWorkspaces,
  getCountdowns,
  getHabits,
  getMainScope,
  getMementoConfig,
  getRoutineProgressForDate,
  getRoutines,
} from "./store.js";
import { $, esc, normalizeTaskStatus, toDayStr } from "./utils.js";

const STATUS_PILL_ORDER = Object.freeze(["todo", "doing", "done", "wont-do"]);
const HOME_MEMENTO_SCALE_IDS = Object.freeze(["day", "week", "month", "year"]);
const MAX_VISIBLE_DOTS = 7;

let initialized = false;
let homeTickerId = null;
let renderedDayKey = null;
let renderedMinuteKey = null;
let resizeObserver = null;
let lastObservedChartWidth = 0;
let lastObservedChartHeight = 0;
const restoringPagers = new WeakSet();

/* ── Persistent Widget Slide Memory ──────────────────────────────────────── */

/** Read persisted `{ widgetId: slideKey }` map from localStorage safely. */
export function loadSavedHomeWidgetSlides() {
  try {
    const raw = localStorage.getItem(HOME_WIDGET_SLIDES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const clean = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof key === "string" && typeof val === "string" && val) {
        clean[key] = val;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

/** Persist the active `slideKey` for `widgetId` in localStorage safely. */
export function saveHomeWidgetSlide(widgetId, slideKey) {
  if (!widgetId || !slideKey) return;
  try {
    const next = loadSavedHomeWidgetSlides();
    if (next[widgetId] === slideKey) return;
    next[widgetId] = slideKey;
    localStorage.setItem(
      HOME_WIDGET_SLIDES_STORAGE_KEY,
      JSON.stringify(next),
    );
  } catch {
    // Ignore storage quota/security errors for transient scroll memory.
  }
}

/* ── Shared Aggregation & Pager Helpers ──────────────────────────────────── */

/**
 * Count tasks + subtasks across `todo`, `doing`, `done`, and `wont-do`,
 * excluding any tasks whose category is in `archivedCategoryIds`.
 */
export function countVisibleScopeStatuses(
  tasks,
  archivedCategoryIds = new Set(),
) {
  const counts = {
    todo: 0,
    doing: 0,
    done: 0,
    "wont-do": 0,
  };
  if (!Array.isArray(tasks)) return counts;

  for (const task of tasks) {
    if (!task || typeof task !== "object") continue;
    const catKey = task.categoryId || task.category;
    if (archivedCategoryIds.has(catKey)) continue;

    const taskStatus = normalizeTaskStatus(task.status, task.done);
    counts[taskStatus] = (counts[taskStatus] || 0) + 1;

    if (Array.isArray(task.subs)) {
      for (const sub of task.subs) {
        if (!sub || typeof sub !== "object") continue;
        const subStatus = normalizeTaskStatus(sub.status, sub.done);
        counts[subStatus] = (counts[subStatus] || 0) + 1;
      }
    }
  }
  return counts;
}

/** Build the 2x2 status count pill grid HTML shared by To-do list & Workspaces widgets. */
export function buildStatusPillsHTML(counts) {
  const pills = STATUS_PILL_ORDER.map((statusKey) => {
    const meta = TASK_STATUS_META[statusKey];
    const count = Number(counts?.[statusKey] || 0);
    return `<span class="home-status-pill is-${esc(statusKey)}">
      <span class="home-status-pill-count">${esc(count.toLocaleString())}</span>
      <span class="home-status-pill-label">${esc(meta.label === "to-do" ? "todo" : meta.label)}</span>
    </span>`;
  }).join("");
  return `<div class="home-status-pills">${pills}</div>`;
}

/** Resolve the dot index (capped at MAX_VISIBLE_DOTS) matching an active slide index. */
function mapSlideToDotIndex(slideIndex, totalSlides) {
  if (totalSlides <= 1) return 0;
  if (totalSlides <= MAX_VISIBLE_DOTS) {
    return clamp(slideIndex, 0, totalSlides - 1);
  }
  return clamp(
    Math.round((slideIndex / (totalSlides - 1)) * (MAX_VISIBLE_DOTS - 1)),
    0,
    MAX_VISIBLE_DOTS - 1,
  );
}

/** Build horizontal snap-scroll pager + bottom dot indicator HTML for `slides`. */
function buildHorizontalPagerHTML(widgetId, slides, emptyMessage) {
  if (!Array.isArray(slides) || slides.length === 0) {
    return `<div class="home-widget-empty">${esc(emptyMessage)}</div>`;
  }

  const hasMany = slides.length > 1;
  const savedKey = loadSavedHomeWidgetSlides()[widgetId] || "";
  const savedIdx = Math.max(
    0,
    slides.findIndex((s) => s.key === savedKey),
  );

  const slidesHTML = slides
    .map(
      (slide) =>
        `<div class="home-widget-slide" data-slide-key="${esc(slide.key)}">${slide.html}</div>`,
    )
    .join("");

  let dotsHTML = "";
  if (hasMany) {
    const dotCount = Math.min(slides.length, MAX_VISIBLE_DOTS);
    const activeDotIdx = mapSlideToDotIndex(savedIdx, slides.length);
    const isDense = dotCount > 5;
    dotsHTML = `<div class="home-widget-dots${isDense ? " is-dense" : ""}" aria-hidden="true">${Array.from(
      { length: dotCount },
      (_, i) =>
        `<span class="home-widget-dot${i === activeDotIdx ? " is-active" : ""}"></span>`,
    ).join("")}</div>`;
  }

  return `<div class="home-widget-pager" data-widget-id="${esc(widgetId)}" data-has-many="${hasMany ? "true" : "false"}">${slidesHTML}</div>${dotsHTML}`;
}

/* ── Widget Markup Builders ──────────────────────────────────────────────── */

/** Build HTML for the To-do list tile status pills (main scope, excluding archived categories). */
export function buildHomeTodoWidgetHTML(mainScope = getMainScope()) {
  const archivedIds = new Set(
    (mainScope?.categories || [])
      .filter((c) => Boolean(c?.archived))
      .map((c) => c.id),
  );
  const counts = countVisibleScopeStatuses(mainScope?.tasks || [], archivedIds);
  return buildStatusPillsHTML(counts);
}

/** Build HTML for the Workspaces vertical-scroll widget (active workspaces only). */
export function buildHomeWorkspacesWidgetHTML(
  workspaces = getActiveWorkspaces(),
) {
  const slides = (workspaces || []).map((ws) => {
    const archivedIds = new Set(
      (ws?.categories || [])
        .filter((c) => Boolean(c?.archived))
        .map((c) => c.id),
    );
    const counts = countVisibleScopeStatuses(ws?.tasks || [], archivedIds);
    return {
      key: ws.id,
      html: `<div class="home-ws-slide">
        <h3 class="home-ws-name" title="${esc(ws.name)}">${esc(ws.name)}</h3>
        ${buildStatusPillsHTML(counts)}
      </div>`,
    };
  });
  return buildHorizontalPagerHTML("workspaces", slides, "No workspaces yet");
}

/** Build HTML for the Habit chains vertical-scroll widget (non-editable weekly chains). */
export function buildHomeHabitsWidgetHTML(
  habits = getHabits(),
  now = new Date(),
) {
  const today = isoDate(now);
  const slides = (habits || []).map((habit) => {
    const color = habit.color || HABIT_DEFAULT_COLOR;
    const weekGridHTML = renderWeekGridHTML(
      habit,
      habit.done || {},
      today,
      now,
      { interactive: false },
    );
    return {
      key: habit.id,
      html: `<div class="home-habit-slide" style="--habit-accent:${esc(color)}">
        <div class="home-habit-head">
          <span class="home-habit-dot" aria-hidden="true"></span>
          <span class="home-habit-name" title="${esc(habit.name)}">${esc(habit.name)}</span>
        </div>
        <div class="home-widget-habit-chain">${weekGridHTML}</div>
      </div>`,
    };
  });
  return buildHorizontalPagerHTML("habits", slides, "No habit chains yet");
}

/** Build HTML for the Routines horizontal-scroll widget (title + thin colored progress bar). */
export function buildHomeRoutinesWidgetHTML(
  routines = getRoutines(),
  todayKey = toDayStr(Date.now()),
) {
  const slides = (routines || []).map((routine) => {
    const { total, done } = getRoutineProgressForDate(routine, todayKey);
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    const isFinished = total > 0 && done === total;

    return {
      key: routine.id,
      html: `<div class="home-routine-slide">
        <div class="home-routine-top">
          <h3 class="home-routine-title" title="${esc(routine.title)}">${esc(routine.title)}</h3>
          <span class="home-routine-count">${done}/${total}</span>
        </div>
        <div class="routine-home-track home-routine-track" aria-hidden="true">
          <div class="routine-home-fill${isFinished ? " is-complete" : ""}" style="width:${pct}%"></div>
        </div>
      </div>`,
    };
  });
  return buildHorizontalPagerHTML("routines", slides, "No routines yet");
}

/** Build HTML for the Countdowns horizontal-scroll widget (title, badge, date/time, full D/H/M/S). */
export function buildHomeCountdownsWidgetHTML(
  countdowns = getCountdowns(),
  nowMs = Date.now(),
) {
  const slides = (countdowns || [])
    .map((cd) => {
      const parts = computeCountdownParts(cd?.targetAt, nowMs);
      if (!parts) return null;
      const dateText = formatCountdownDateTime(cd.targetAt);
      const stateClass = STATE_META[parts.state].className;
      return {
        key: cd.id,
        html: `<div class="home-cd-slide" data-cd-id="${esc(cd.id)}">
          <div class="home-cd-meta-row">
            <span class="countdown-status-pill home-cd-pill ${stateClass}">
              <span class="countdown-live-dot" aria-hidden="true"></span>
              <span class="countdown-status-label">${esc(parts.statusLabel)}</span>
            </span>
            <p class="home-cd-date">${esc(dateText)}</p>
          </div>
          <h3 class="home-cd-title">${esc(cd.title)}</h3>
          <div class="countdown-grid home-cd-grid ${stateClass}">
            <div class="countdown-unit">
              <div class="countdown-unit-val is-days">${esc(parts.daysText)}</div>
              <div class="countdown-unit-label">Days</div>
            </div>
            <div class="countdown-unit">
              <div class="countdown-unit-val is-hours">${esc(parts.hoursText)}</div>
              <div class="countdown-unit-label">Hours</div>
            </div>
            <div class="countdown-unit">
              <div class="countdown-unit-val is-minutes">${esc(parts.minutesText)}</div>
              <div class="countdown-unit-label">Min</div>
            </div>
            <div class="countdown-unit">
              <div class="countdown-unit-val is-seconds">${esc(parts.secondsText)}</div>
              <div class="countdown-unit-label">Sec</div>
            </div>
          </div>
        </div>`,
      };
    })
    .filter(Boolean);

  return buildHorizontalPagerHTML("countdowns", slides, "No countdowns yet");
}

/** Format Memento mori metric parts into safe plain text. */
function formatMetricPartsText(parts) {
  return (parts || [])
    .map((p) => (typeof p === "string" ? p : String(p.num)))
    .join("");
}

/** Build HTML for a single Memento mori scale slide (day, week, month, or year). */
function buildHomeMementoSlideInnerHTML(scale, now, config, yearSnap) {
  // Pass null for lifetimeContext so day/week/month render live calendar counts matching the inner view.
  const state = scale.compute(now, config, yearSnap, null, null);
  const elapsedText = formatMetricPartsText(state.elapsedParts);
  const leftText = formatMetricPartsText(state.leftParts);
  const arcMarkup = buildMementoArcSVGHTML(
    `home-mori-arc-grad-${scale.id}`,
    state.progressPct,
  );

  return `<div class="home-mori-slide" data-memento-scale="${esc(scale.id)}">
    <div class="home-mori-top">
      <span class="home-mori-title">${esc(state.title)}</span>
      <span class="home-mori-period">${esc(state.periodText)}</span>
    </div>
    <div class="home-mori-main">
      <div class="home-mori-arc-stage" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${state.roundedPct}" aria-label="${esc(`${state.title}: ${state.valueText}`)}">
        ${arcMarkup}
        <span class="home-mori-arc-pct" aria-hidden="true">${esc(state.pctText)}</span>
      </div>
      <div class="home-mori-metrics">
        <span class="home-mori-metric is-elapsed">${esc(elapsedText)}</span>
        <span class="home-mori-metric is-left">${esc(leftText)}</span>
      </div>
    </div>
  </div>`;
}

/** Build HTML for the Memento mori horizontal-scroll widget (day, week, month, year only). */
export function buildHomeMementoWidgetHTML(
  now = new Date(),
  config = getMementoConfig(),
) {
  const yearSnap = getYearSnapshot(now);
  const scales = MEMENTO_SCALES.filter((s) =>
    HOME_MEMENTO_SCALE_IDS.includes(s.id),
  );
  const slides = scales.map((scale) => ({
    key: scale.id,
    html: buildHomeMementoSlideInnerHTML(scale, now, config, yearSnap),
  }));
  return buildHorizontalPagerHTML("memento", slides, "");
}

/* ── Scroll Restoration & Live Sync ──────────────────────────────────────── */

/** Measure the horizontal step width of one full slide inside `pager`. */
function getSlideStepWidth(pager) {
  const w = pager?.clientWidth || 0;
  if (w > 0) return w;
  const firstRect = pager?.firstElementChild?.getBoundingClientRect?.();
  return firstRect?.width || 0;
}

/** Sync bottom dot indicator inside `pager`'s parent widget body. */
function syncPagerDots(pager, slideIndex, totalSlides) {
  const body = pager?.parentElement;
  if (!body) return;
  const dots = body.querySelectorAll?.(".home-widget-dot");
  if (!dots || !dots.length) return;
  const activeDotIdx = mapSlideToDotIndex(slideIndex, totalSlides);
  for (let i = 0; i < dots.length; i++) {
    dots[i].classList.toggle("is-active", i === activeDotIdx);
  }
}

/** Restore a single pager's remembered horizontal scroll position and active dot. */
function restorePagerPosition(pager, savedMap) {
  const widgetId = pager?.dataset?.widgetId;
  if (!widgetId) return;
  const slides = [
    ...(pager.querySelectorAll?.(":scope > .home-widget-slide") || []),
  ];
  if (slides.length <= 1) return;

  const savedKey = savedMap[widgetId] || "";
  const idx = Math.max(
    0,
    slides.findIndex((s) => s.dataset?.slideKey === savedKey),
  );

  syncPagerDots(pager, idx, slides.length);
  const stepW = getSlideStepWidth(pager);
  if (stepW <= 0) return;

  const targetLeft = idx * stepW;
  if (Math.abs((pager.scrollLeft || 0) - targetLeft) <= 1) return;
  restoringPagers.add(pager);
  const prevSnap = pager.style?.scrollSnapType ?? "";
  if (pager.style) pager.style.scrollSnapType = "none";
  pager.scrollLeft = targetLeft;

  const release = () => {
    if (pager.style) pager.style.scrollSnapType = prevSnap;
    restoringPagers.delete(pager);
  };
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      const measuredW = getSlideStepWidth(pager);
      if (measuredW > 0) pager.scrollLeft = idx * measuredW;
      requestAnimationFrame(release);
    });
  } else {
    release();
  }
}

/** Restore all scrollable home widgets to their saved slide positions. */
export function restoreHomeWidgetScrollPositions() {
  const homeView = $("homeView");
  if (!homeView) return;
  const savedMap = loadSavedHomeWidgetSlides();
  const pagers = homeView.querySelectorAll?.(".home-widget-pager[data-widget-id]");
  if (!pagers) return;
  for (const pager of pagers) {
    restorePagerPosition(pager, savedMap);
  }
}

/** Bind horizontal scroll & swipe guards onto a newly rendered `.home-widget-pager`. */
function bindPagerEvents(pager) {
  const widgetId = pager?.dataset?.widgetId;
  if (!widgetId) return;

  const commitCurrentSlide = () => {
    if (restoringPagers.has(pager)) return;
    const slides = [
      ...(pager.querySelectorAll?.(":scope > .home-widget-slide") || []),
    ];
    if (!slides.length) return;
    const stepW = getSlideStepWidth(pager);
    if (stepW <= 0) return;
    const idx = clamp(
      Math.round(pager.scrollLeft / stepW),
      0,
      slides.length - 1,
    );
    syncPagerDots(pager, idx, slides.length);
    const key = slides[idx]?.dataset?.slideKey;
    if (key) saveHomeWidgetSlide(widgetId, key);
  };

  pager.addEventListener("scroll", commitCurrentSlide);
  pager.addEventListener("scrollend", commitCurrentSlide);

  // Prevent pointer drag/scroll inside a widget from triggering navigation click on release.
  let startX = 0;
  let startScrollLeft = 0;
  pager.addEventListener("pointerdown", (e) => {
    startX = e.clientX;
    startScrollLeft = pager.scrollLeft;
  });
  pager.addEventListener("pointerup", (e) => {
    if (
      Math.abs(e.clientX - startX) > 8 ||
      Math.abs(pager.scrollLeft - startScrollLeft) > 4
    ) {
      pager.dataset.suppressClick = "true";
      setTimeout(() => {
        delete pager.dataset.suppressClick;
      }, 80);
    }
  });
}

/** Render the monthly stats SVG into `#homeStatsSvg` and sync header averages. */
export function renderHomeStatsChart(now = new Date()) {
  const svg = $("homeStatsSvg");
  const monthTag = $("homeStatsMonthTag");
  const doneLegend = $("homeStatsDoneLegend");
  const planLegend = $("homeStatsPlanLegend");
  if (monthTag) {
    monthTag.textContent = now.toLocaleDateString(undefined, { month: "short" });
  }

  const mainScope = getMainScope();
  const stats = buildMonthlyStats(mainScope.tasks || [], now, getRoutines());
  if (doneLegend) doneLegend.textContent = `done ${stats.avgDone.toFixed(1)}`;
  if (planLegend) planLegend.textContent = `plan ${stats.avgPlanned.toFixed(1)}`;
  if (!svg) return;

  const rect = svg.getBoundingClientRect?.();
  const width = rect && rect.width > 40 ? rect.width : 380;
  const height = rect && rect.height > 40 ? rect.height : 156;

  const { viewBox, markup } = buildMonthlySvgMarkup(stats, {
    width,
    height,
    compact: true,
  });
  svg.setAttribute("viewBox", viewBox);
  svg.innerHTML = markup;
}

/** Render all Home widget bodies cleanly and restore saved horizontal scroll positions. */
export function renderHomeWidgets(now = new Date()) {
  const nowMs = now.getTime();
  const todayKey = toDayStr(nowMs);
  renderedDayKey = todayKey;
  renderedMinuteKey = `${todayKey}:${now.getHours()}:${now.getMinutes()}`;

  const todoEl = $("homeTodoWidget");
  if (todoEl) todoEl.innerHTML = buildHomeTodoWidgetHTML(getMainScope());

  const wsEl = $("homeWorkspacesWidget");
  if (wsEl) wsEl.innerHTML = buildHomeWorkspacesWidgetHTML(getActiveWorkspaces());

  const habitsEl = $("homeHabitsWidget");
  if (habitsEl) habitsEl.innerHTML = buildHomeHabitsWidgetHTML(getHabits(), now);

  const routinesEl = $("homeRoutinesWidget");
  if (routinesEl) {
    routinesEl.innerHTML = buildHomeRoutinesWidgetHTML(getRoutines(), todayKey);
  }

  renderHomeStatsChart(now);

  const countdownsEl = $("homeCountdownsWidget");
  if (countdownsEl) {
    countdownsEl.innerHTML = buildHomeCountdownsWidgetHTML(
      getCountdowns(),
      nowMs,
    );
  }

  const mementoEl = $("homeMementoWidget");
  if (mementoEl) {
    mementoEl.innerHTML = buildHomeMementoWidgetHTML(now, getMementoConfig());
  }

  const homeView = $("homeView");
  if (homeView) {
    const pagers = homeView.querySelectorAll?.(".home-widget-pager[data-widget-id]");
    if (pagers) {
      const savedMap = loadSavedHomeWidgetSlides();
      for (const pager of pagers) {
        bindPagerEvents(pager);
        restorePagerPosition(pager, savedMap);
      }
    }
  }
}

/** Update live Countdowns & Memento mori slides in place without disturbing scroll position. */
function tickHomeWidgetsInPlace(now = new Date()) {
  const nowMs = now.getTime();
  const todayKey = toDayStr(nowMs);
  if (renderedDayKey && todayKey !== renderedDayKey) {
    renderHomeWidgets(now);
    return;
  }

  const cdContainer = $("homeCountdownsWidget");
  if (cdContainer) {
    const countdowns = getCountdowns();
    const byId = new Map(countdowns.map((c) => [c.id, c]));
    for (const slideEl of cdContainer.querySelectorAll?.(".home-cd-slide[data-cd-id]") || []) {
      const cd = byId.get(slideEl.dataset.cdId);
      if (!cd) continue;
      const parts = computeCountdownParts(cd.targetAt, nowMs);
      if (!parts) continue;
      const stateClass = STATE_META[parts.state].className;

      const pillEl = slideEl.querySelector(".countdown-status-pill");
      const labelEl = slideEl.querySelector(".countdown-status-label");
      const gridEl = slideEl.querySelector(".countdown-grid");
      const daysEl = slideEl.querySelector(".is-days");
      const hoursEl = slideEl.querySelector(".is-hours");
      const minsEl = slideEl.querySelector(".is-minutes");
      const secsEl = slideEl.querySelector(".is-seconds");

      for (const el of [pillEl, gridEl]) {
        if (!el?.classList) continue;
        for (const key of ["upcoming", "past", "now"]) {
          el.classList.toggle(STATE_META[key].className, STATE_META[key].className === stateClass);
        }
      }
      if (labelEl) labelEl.textContent = parts.statusLabel;
      if (daysEl) daysEl.textContent = parts.daysText;
      if (hoursEl) hoursEl.textContent = parts.hoursText;
      if (minsEl) minsEl.textContent = parts.minutesText;
      if (secsEl) secsEl.textContent = parts.secondsText;
    }
  }

  const minuteKey = `${todayKey}:${now.getHours()}:${now.getMinutes()}`;
  const mementoContainer = $("homeMementoWidget");
  if (mementoContainer && minuteKey !== renderedMinuteKey) {
    renderedMinuteKey = minuteKey;
    const config = getMementoConfig();
    const yearSnap = getYearSnapshot(now);
    const scaleMap = new Map(
      MEMENTO_SCALES.filter((s) => HOME_MEMENTO_SCALE_IDS.includes(s.id)).map(
        (s) => [s.id, s],
      ),
    );
    for (const slideWrap of mementoContainer.querySelectorAll?.(".home-widget-slide[data-slide-key]") || []) {
      const scale = scaleMap.get(slideWrap.dataset.slideKey);
      if (!scale) continue;
      slideWrap.innerHTML = buildHomeMementoSlideInnerHTML(
        scale,
        now,
        config,
        yearSnap,
      );
    }
  }
}

/* ── Live Foreground Ticker & Lifecycle ──────────────────────────────────── */

function isHomeViewVisible() {
  const homeView = $("homeView");
  return (
    Boolean(homeView && !homeView.classList.contains("hidden")) &&
    (typeof document === "undefined" || !document.hidden)
  );
}

/** Stop the Home widget countdown/minute ticker cleanly. */
export function stopHomeWidgetTick() {
  if (homeTickerId !== null) {
    clearTimeout(homeTickerId);
    homeTickerId = null;
  }
}

/** Schedule the next Home widget live refresh (1s when countdowns are present, else minute-aligned). */
export function scheduleHomeWidgetTick() {
  stopHomeWidgetTick();
  if (typeof setTimeout !== "function" || !isHomeViewVisible()) return;

  const nowMs = Date.now();
  const hasCountdowns = getCountdowns().length > 0;
  const delayMs = hasCountdowns
    ? 1000
    : Math.max(50, 60000 - (nowMs % 60000) + 25);

  homeTickerId = setTimeout(() => {
    homeTickerId = null;
    if (!isHomeViewVisible()) return;
    tickHomeWidgetsInPlace(new Date());
    scheduleHomeWidgetTick();
  }, delayMs);
  homeTickerId.unref?.();
}

/** Initialize Home widget resize/visibility observers once. */
export function initHomeWidgets() {
  if (initialized) return;
  initialized = true;

  const statsSvg = $("homeStatsSvg");
  if (statsSvg && typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver((entries) => {
      if (!isHomeViewVisible()) return;
      const rect = entries?.[0]?.contentRect || statsSvg.getBoundingClientRect?.();
      const width = Math.round(rect?.width || 0);
      const height = Math.round(rect?.height || 0);
      if (width <= 40) return;
      if (width === lastObservedChartWidth && height === lastObservedChartHeight) {
        return;
      }
      lastObservedChartWidth = width;
      lastObservedChartHeight = height;
      renderHomeStatsChart(new Date());
    });
    resizeObserver.observe(statsSvg);
  }
}

/** Sync live Home widgets in place on resume/focus without rebuilding pagers or DOM tiles. */
export function syncHomeWidgetsLive(now = new Date()) {
  const todoEl = $("homeTodoWidget");
  if (!renderedDayKey || !todoEl || !todoEl.firstElementChild) {
    activateHomeWidgets(now);
    return;
  }
  tickHomeWidgetsInPlace(now);
  scheduleHomeWidgetTick();
}

/** Activate Home widgets when `#homeView` is shown: re-sync layout, scroll memory, and live ticker. */
export function activateHomeWidgets(now = new Date()) {
  renderHomeWidgets(now);
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      if (isHomeViewVisible()) {
        restoreHomeWidgetScrollPositions();
      }
    });
  }
  scheduleHomeWidgetTick();
}
