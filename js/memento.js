/**
 * Memento mori timeline view: pure calendar progress calculations,
 * live minute-synced card rendering, life presets (including the omen
 * animation), and top-down auto-saving life parameters tray.
 */

import { MEMENTO_BOUNDS } from "./constants.js";
import { toast } from "./sheets/modalSheets.js";
import { bindTrayClose, closeTray, openTray } from "./sheets/trayManager.js";
import { getMementoConfig, updateMementoConfig } from "./store.js";
import { $, pad2 } from "./utils.js";

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

const DAY_SHORT_LABELS = Object.freeze([
  "MON",
  "TUE",
  "WED",
  "THU",
  "FRI",
  "SAT",
  "SUN",
]);
const DAY_FULL_NAMES = Object.freeze([
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
]);
const MONTH_FULL_NAMES = Object.freeze([
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
]);
const YEAR_BOUNDARY_LABELS = Object.freeze([
  "JAN",
  "APR",
  "JUL",
  "OCT",
  "DEC",
]);
const HOUR_BOUNDARY_LABELS = Object.freeze([
  "00",
  "06",
  "12",
  "18",
  "24",
]);

const LIFE_PRESETS = Object.freeze([
  { id: "10", label: "10%", pct: 10 },
  { id: "25", label: "25%", pct: 25 },
  { id: "now", label: "Now", pct: null },
  { id: "50", label: "50%", pct: 50 },
  { id: "75", label: "75%", pct: 75 },
  { id: "90", label: "90%", pct: 90 },
  {
    id: "death",
    label: "Death at any moment",
    pct: 100,
    wide: true,
    omen: true,
  },
]);

/** Clamp a numeric value into `[min, max]`. */
export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export { pad2 };

/** Select singular or plural form for a count. */
export function pluralize(count, singular, plural = `${singular}s`) {
  return count === 1 ? singular : plural;
}

/** Return a random float uniformly distributed in `[min, max)`. */
function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

/** Join mixed text/numeric metric parts into a single accessible label string. */
function partsToText(parts) {
  return parts.map((part) => (typeof part === "string" ? part : String(part.num))).join("");
}

/** Return the number of calendar days in a given zero-based month. */
export function getDaysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

/**
 * Compute elapsed milliseconds between two local Dates while compensating
 * for Daylight Saving Time transitions so calendar progress stays exact.
 */
export function getDstSafeElapsedMs(start, end) {
  const dstAdjustmentMs =
    (start.getTimezoneOffset() - end.getTimezoneOffset()) * MS_PER_MINUTE;
  return Math.max(0, end.getTime() - start.getTime() + dstAdjustmentMs);
}

/** Compute the elapsed fraction and remaining days in `now`'s local calendar year. */
export function getYearSnapshot(now) {
  const year = now.getFullYear();
  const startOfYear = new Date(year, 0, 1);
  const endOfYear = new Date(year + 1, 0, 1);
  const totalYearMs = getDstSafeElapsedMs(startOfYear, endOfYear);
  const elapsedYearMs = getDstSafeElapsedMs(startOfYear, now);
  const remainingYearMs = getDstSafeElapsedMs(now, endOfYear);

  return {
    fraction: clamp(elapsedYearMs / totalYearMs, 0, 1),
    daysLeft: Math.ceil(remainingYearMs / MS_PER_DAY),
  };
}

/** Compute live percentage of life expectancy elapsed for the given date and config. */
export function getLiveLifePct(now, config, yearSnapshot = getYearSnapshot(now)) {
  const rawYears = now.getFullYear() - config.birthYear;
  const exactLivedYears =
    rawYears < 0
      ? 0
      : clamp(rawYears + yearSnapshot.fraction, 0, config.lifeExpectancy);
  return clamp((exactLivedYears / config.lifeExpectancy) * 100, 0, 100);
}

/** Return the time-of-day label for a 24-hour clock hour. */
export function getDayPeriod(hour) {
  if (hour < 12) return "Morning";
  if (hour < 18) return "Afternoon";
  return "Evening";
}

/** Build evenly spaced milestone ticks aligned across the full track width. */
export function buildBoundaryMilestones(labels) {
  const count = labels.length;
  return labels.map((label, index) => ({
    label,
    positionPct: count > 1 ? (index / (count - 1)) * 100 : 0,
    align: index === 0 ? "start" : index === count - 1 ? "end" : "center",
  }));
}

/** Build milestone labels centered inside each equal-width slot. */
export function buildSlotCenterMilestones(labels) {
  const count = labels.length;
  return labels.map((label, index) => ({
    label,
    positionPct: ((index + 0.5) / count) * 100,
    align: "center",
  }));
}

/** Strictly parse a non-negative integer input string within `[min, max]`. */
export function parseBoundedIntInput(raw, { min, max }) {
  const trimmed = String(raw ?? "").trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < min || value > max) return null;
  return value;
}

/** Generate the randomized jump sequence used by the "Death at any moment" preset. */
export function generateOmenSequence(startPct) {
  const floorPct = Math.round(startPct);
  const minFuturePct = Math.min(96, floorPct + 3);
  const turnCount = 5 + Math.floor(Math.random() * 3);
  const steps = [];
  let prevPct = floorPct;

  for (let i = 0; i < turnCount; i++) {
    let targetPct;
    const roll = Math.random();

    if (i === turnCount - 1 && Math.random() < 0.6) {
      targetPct = Math.round(randomBetween(93, 100));
    } else if (roll < 0.35) {
      targetPct = Math.round(randomBetween(84, 100));
    } else if (roll < 0.68) {
      targetPct = Math.round(randomBetween(minFuturePct, 84));
    } else {
      targetPct = Math.round(
        randomBetween(floorPct, Math.max(minFuturePct, prevPct - 10)),
      );
    }

    if (Math.abs(targetPct - prevPct) < 8) {
      targetPct =
        prevPct > 72
          ? Math.round(randomBetween(minFuturePct, 64))
          : Math.round(randomBetween(82, 100));
    }

    targetPct = clamp(targetPct, floorPct, 100);
    prevPct = targetPct;

    const isSuddenSnap = Math.random() < 0.48;
    const durationMs = isSuddenSnap
      ? Math.round(randomBetween(220, 380))
      : Math.round(randomBetween(780, 1250));
    const ease = isSuddenSnap
      ? "cubic-bezier(0.12, 0.92, 0.22, 1)"
      : "cubic-bezier(0.42, 0.04, 0.22, 1)";
    const holdMs =
      Math.random() < 0.42
        ? Math.round(randomBetween(380, 720))
        : Math.round(randomBetween(70, 190));

    steps.push({
      pct: targetPct,
      durationMs,
      ease,
      waitMs: durationMs + holdMs,
    });
  }

  steps.push({
    pct: null,
    durationMs: 950,
    ease: "cubic-bezier(0.22, 1, 0.36, 1)",
    waitMs: 950,
    isFinal: true,
  });

  return steps;
}

/** Timescale card definitions rendered in the Memento mori view. */
export const MEMENTO_SCALES = Object.freeze([
  {
    id: "day",
    getSlots: () => 24,
    majorInterval: 6,
    getMilestones: () => buildBoundaryMilestones(HOUR_BOUNDARY_LABELS),
    compute(now) {
      const hour = now.getHours();
      const minute = now.getMinutes();
      const elapsedHours = hour + minute / 60;
      const progressPct = clamp((elapsedHours / 24) * 100, 0, 100);
      const roundedPct = Math.round(progressPct);

      const totalMinutesLeft = Math.max(0, 24 * 60 - (hour * 60 + minute));
      const remHours = Math.floor(totalMinutesLeft / 60);
      const remMinutes = totalMinutesLeft % 60;

      const timeStr = `${pad2(hour)}:${pad2(minute)}`;
      const elapsedParts = [{ num: timeStr }, " hours gone"];

      const leftParts =
        remHours === 0
          ? [{ num: remMinutes }, ` ${pluralize(remMinutes, "min")} left`]
          : remMinutes === 0
            ? [{ num: remHours }, ` ${pluralize(remHours, "hour")} left`]
            : [{ num: `${remHours}h ${pad2(remMinutes)}m` }, " left"];

      const periodText = getDayPeriod(hour);

      return {
        title: "day",
        progressPct,
        roundedPct,
        pctText: `${roundedPct}%`,
        elapsedParts,
        leftParts,
        periodText,
        valueText: `${partsToText(elapsedParts)}, ${roundedPct}% elapsed, ${periodText}, ${partsToText(leftParts)}`,
      };
    },
  },
  {
    id: "week",
    getSlots: () => 7,
    majorInterval: null,
    getMilestones: () => buildSlotCenterMilestones(DAY_SHORT_LABELS),
    compute(now) {
      const dayIndex = (now.getDay() + 6) % 7; // Monday = 0 .. Sunday = 6
      const dayFraction = (now.getHours() + now.getMinutes() / 60) / 24;
      const elapsedDays = dayIndex + dayFraction;
      const progressPct = clamp((elapsedDays / 7) * 100, 0, 100);
      const roundedPct = Math.round(progressPct);

      const totalMinutesLeft = Math.max(
        0,
        Math.round((7 - elapsedDays) * 24 * 60),
      );
      const remDays = Math.floor(totalMinutesLeft / (24 * 60));
      const remHours = Math.floor((totalMinutesLeft % (24 * 60)) / 60);

      const elapsedParts = [
        { num: dayIndex },
        ` ${pluralize(dayIndex, "day")} gone`,
      ];
      const leftParts = [
        { num: remDays },
        ` ${pluralize(remDays, "day")} `,
        { num: remHours },
        ` ${pluralize(remHours, "hour")} left`,
      ];
      const periodText = DAY_FULL_NAMES[dayIndex];

      return {
        title: "week",
        progressPct,
        roundedPct,
        pctText: `${roundedPct}%`,
        elapsedParts,
        leftParts,
        periodText,
        valueText: `${partsToText(elapsedParts)}, ${roundedPct}% elapsed, ${periodText}, ${partsToText(leftParts)}`,
      };
    },
  },
  {
    id: "month",
    getSlots: (_config, now) =>
      getDaysInMonth(now.getFullYear(), now.getMonth()),
    majorInterval: 7,
    getMilestones(_config, now) {
      const daysInMonth = getDaysInMonth(now.getFullYear(), now.getMonth());
      const labels = [0, 0.25, 0.5, 0.75, 1].map((fraction) =>
        pad2(Math.round(fraction * daysInMonth)),
      );
      return buildBoundaryMilestones(labels);
    },
    compute(now) {
      const year = now.getFullYear();
      const monthIndex = now.getMonth();
      const daysInMonth = getDaysInMonth(year, monthIndex);
      const date = now.getDate();
      const elapsedDaysCount = date - 1;
      const dayFraction = (now.getHours() + now.getMinutes() / 60) / 24;
      const exactElapsedDays = elapsedDaysCount + dayFraction;
      const progressPct = clamp((exactElapsedDays / daysInMonth) * 100, 0, 100);
      const roundedPct = Math.round(progressPct);

      const totalMinutesLeft = Math.max(
        0,
        Math.round((daysInMonth - exactElapsedDays) * 24 * 60),
      );
      const remDays = Math.floor(totalMinutesLeft / (24 * 60));
      const remHours = Math.floor((totalMinutesLeft % (24 * 60)) / 60);

      const elapsedParts = [
        { num: elapsedDaysCount },
        ` ${pluralize(elapsedDaysCount, "day")} gone`,
      ];
      const leftParts = [
        { num: remDays },
        ` ${pluralize(remDays, "day")} `,
        { num: remHours },
        ` ${pluralize(remHours, "hour")} left`,
      ];
      const periodText = `Day ${date}`;

      return {
        title: "month",
        progressPct,
        roundedPct,
        pctText: `${roundedPct}%`,
        elapsedParts,
        leftParts,
        periodText,
        valueText: `${partsToText(elapsedParts)}, ${roundedPct}% elapsed, ${periodText}, ${partsToText(leftParts)}`,
      };
    },
  },
  {
    id: "year",
    getSlots: () => 12,
    majorInterval: null,
    getMilestones: () => buildBoundaryMilestones(YEAR_BOUNDARY_LABELS),
    compute(now, _config, yearSnapshot) {
      const year = now.getFullYear();
      const monthIndex = now.getMonth();
      const daysInMonth = getDaysInMonth(year, monthIndex);
      const dayProgress =
        now.getDate() - 1 + (now.getHours() + now.getMinutes() / 60) / 24;
      const monthFraction = clamp(dayProgress / daysInMonth, 0, 1);

      const elapsedMonths = monthIndex + monthFraction;
      const progressPct = clamp((elapsedMonths / 12) * 100, 0, 100);
      const roundedPct = Math.round(progressPct);

      const remMonths = Math.floor(yearSnapshot.daysLeft / 30);
      const remDays = yearSnapshot.daysLeft % 30;
      const elapsedParts = [
        { num: monthIndex },
        ` ${pluralize(monthIndex, "month")} gone`,
      ];
      const leftParts = [
        { num: remMonths },
        ` ${pluralize(remMonths, "month")} `,
        { num: remDays },
        ` ${pluralize(remDays, "day")} left`,
      ];
      const periodText = MONTH_FULL_NAMES[monthIndex];

      return {
        title: `${year}`,
        progressPct,
        roundedPct,
        pctText: `${roundedPct}%`,
        elapsedParts,
        leftParts,
        periodText,
        valueText: `${partsToText(elapsedParts)}, ${roundedPct}% elapsed, ${periodText}, ${partsToText(leftParts)}`,
      };
    },
  },
  {
    id: "life",
    getSlots: (config) => config.lifeExpectancy,
    majorInterval: 10,
    getMilestones(config) {
      const labels = [0, 0.25, 0.5, 0.75, 1].map((fraction) =>
        pad2(Math.round(fraction * config.lifeExpectancy)),
      );
      return buildBoundaryMilestones(labels);
    },
    compute(now, config, yearSnapshot, lifeOverridePct = null) {
      const isPreset = lifeOverridePct !== null;
      const rawYears = now.getFullYear() - config.birthYear;
      const exactLivedYears = isPreset
        ? clamp(
            (lifeOverridePct / 100) * config.lifeExpectancy,
            0,
            config.lifeExpectancy,
          )
        : rawYears < 0
          ? 0
          : clamp(rawYears + yearSnapshot.fraction, 0, config.lifeExpectancy);

      const livedYears = isPreset
        ? clamp(Math.floor(exactLivedYears), 0, config.lifeExpectancy)
        : clamp(rawYears, 0, config.lifeExpectancy);

      const progressPct = isPreset
        ? clamp(lifeOverridePct, 0, 100)
        : clamp((exactLivedYears / config.lifeExpectancy) * 100, 0, 100);
      const roundedPct = Math.round(progressPct);

      const totalDecades = Math.ceil(config.lifeExpectancy / 10);
      const decadeNumber = Math.min(
        totalDecades,
        Math.floor(livedYears / 10) + 1,
      );
      const remainingYears = Math.max(0, config.lifeExpectancy - livedYears);

      const elapsedParts = [
        { num: livedYears },
        ` ${pluralize(livedYears, "year")} gone`,
      ];
      const leftParts = [
        { num: remainingYears },
        ` ${pluralize(remainingYears, "year")} left`,
      ];
      const periodText = `Decade ${decadeNumber}`;

      return {
        title: "life",
        progressPct,
        roundedPct,
        pctText: `${roundedPct}%`,
        elapsedParts,
        leftParts,
        periodText,
        isCritical: progressPct >= 90,
        valueText: `${partsToText(elapsedParts)}, ${roundedPct}% elapsed, ${periodText}, ${partsToText(leftParts)}`,
      };
    },
  },
]);

let mountedCards = null;
let lifeCardRefs = null;
let lifeOverridePct = null;
let deathSequenceTimerId = null;
let tickTimerId = null;
let animFrameOuterId = null;
let animFrameInnerId = null;
let isActive = false;
let initialized = false;
let setActivePresetId = () => {};

/** Check whether the user prefers reduced motion via media query. */
function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
  );
}

/** Cancel any queued two-frame entrance animation callbacks. */
function cancelPendingAnimationFrames() {
  if (animFrameOuterId !== null) {
    cancelAnimationFrame(animFrameOuterId);
    animFrameOuterId = null;
  }
  if (animFrameInnerId !== null) {
    cancelAnimationFrame(animFrameInnerId);
    animFrameInnerId = null;
  }
}

/** Remove transient omen glow and needle-easing CSS overrides from the life card. */
function clearOmenVisuals() {
  if (!lifeCardRefs) return;
  delete lifeCardRefs.cardEl.dataset.omen;
  lifeCardRefs.stageEl.style.removeProperty("--slide-duration");
  lifeCardRefs.stageEl.style.removeProperty("--slide-ease");
}

/** Abort any running "Death at any moment" timer sequence. */
function cancelDeathSequence() {
  if (deathSequenceTimerId !== null) {
    clearTimeout(deathSequenceTimerId);
    deathSequenceTimerId = null;
  }
  clearOmenVisuals();
}

/** Restore the life card back to live "Now" tracking. */
function resetLifePreset() {
  cancelDeathSequence();
  lifeOverridePct = null;
  setActivePresetId("now");
}

/** Render mixed plain-text and emphasized numeric segments inside a metric container. */
function renderMetricParts(container, parts) {
  const fragment = document.createDocumentFragment();
  for (const part of parts) {
    if (typeof part === "string") {
      fragment.appendChild(document.createTextNode(part));
    } else {
      const span = document.createElement("span");
      span.className = "mori-metric-num";
      span.textContent = String(part.num);
      fragment.appendChild(span);
    }
  }
  container.replaceChildren(fragment);
}

/** Populate milestone tick labels below a ribbon track. */
function populateMilestones(container, milestones) {
  const fragment = document.createDocumentFragment();
  for (const item of milestones) {
    const span = document.createElement("span");
    span.className = "mori-ribbon-milestone";
    span.dataset.align = item.align;
    span.style.left = `${item.positionPct}%`;
    span.textContent = item.label;
    fragment.appendChild(span);
  }
  container.replaceChildren(fragment);
}

/** Populate segmented slot dividers inside a ribbon track. */
function populateGrid(container, slotCount, majorInterval) {
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < slotCount; i++) {
    const slot = document.createElement("div");
    const isMajor = majorInterval !== null && i > 0 && i % majorInterval === 0;
    slot.className = isMajor ? "mori-ribbon-slot is-major" : "mori-ribbon-slot";
    fragment.appendChild(slot);
  }
  container.replaceChildren(fragment);
}

/** Construct DOM nodes and cached element references for a single timescale card. */
function createCardElement(scale, index, config, now) {
  const cardEl = document.createElement("section");
  const titleId = `mori-scale-title-${scale.id}`;
  cardEl.className = "mori-card";
  cardEl.dataset.scale = scale.id;
  cardEl.style.setProperty("--mori-card-index", String(index));
  cardEl.setAttribute("aria-labelledby", titleId);

  const topEl = document.createElement("div");
  topEl.className = "mori-card-top";

  const headingEl = document.createElement("div");
  headingEl.className = "mori-card-heading";

  const titleEl = document.createElement("h2");
  titleEl.className = "mori-card-title";
  titleEl.id = titleId;

  const pctEl = document.createElement("span");
  pctEl.className = "mori-card-pct";
  pctEl.setAttribute("aria-hidden", "true");

  const periodEl = document.createElement("span");
  periodEl.className = "mori-period-label";

  headingEl.append(titleEl, pctEl);
  topEl.append(headingEl, periodEl);

  const ribbonWrapEl = document.createElement("div");
  ribbonWrapEl.className = "mori-ribbon-wrap";

  const stageEl = document.createElement("div");
  stageEl.className = "mori-ribbon-stage";

  const trackEl = document.createElement("div");
  trackEl.className = "mori-ribbon-track";
  trackEl.setAttribute("role", "progressbar");
  trackEl.setAttribute("aria-valuemin", "0");
  trackEl.setAttribute("aria-valuemax", "100");
  trackEl.setAttribute("aria-valuenow", "0");
  trackEl.setAttribute("aria-labelledby", titleId);

  const fillEl = document.createElement("div");
  fillEl.className = "mori-ribbon-fill";
  fillEl.setAttribute("aria-hidden", "true");

  const gridEl = document.createElement("div");
  gridEl.className = "mori-ribbon-grid";
  gridEl.setAttribute("aria-hidden", "true");

  const needleEl = document.createElement("div");
  needleEl.className = "mori-ribbon-needle";
  needleEl.setAttribute("aria-hidden", "true");

  trackEl.append(fillEl, gridEl);
  stageEl.append(trackEl, needleEl);

  const milestonesEl = document.createElement("div");
  milestonesEl.className = "mori-ribbon-milestones";
  milestonesEl.setAttribute("aria-hidden", "true");

  ribbonWrapEl.append(stageEl, milestonesEl);

  const metricsEl = document.createElement("div");
  metricsEl.className = "mori-card-metrics";

  const elapsedItemEl = document.createElement("span");
  elapsedItemEl.className = "mori-metric-item is-elapsed";
  const elapsedCopyEl = document.createElement("span");
  elapsedCopyEl.className = "mori-metric-copy";
  elapsedItemEl.appendChild(elapsedCopyEl);

  const leftItemEl = document.createElement("span");
  leftItemEl.className = "mori-metric-item is-left";
  const leftCopyEl = document.createElement("span");
  leftCopyEl.className = "mori-metric-copy";
  leftItemEl.appendChild(leftCopyEl);

  metricsEl.append(elapsedItemEl, leftItemEl);
  cardEl.append(topEl, ribbonWrapEl, metricsEl);

  const slots = scale.getSlots(config, now);
  gridEl.style.setProperty("--slots", String(slots));
  populateMilestones(milestonesEl, scale.getMilestones(config, now));
  populateGrid(gridEl, slots, scale.majorInterval);

  return {
    scale,
    slots,
    cardEl,
    titleEl,
    periodEl,
    pctEl,
    elapsedCopyEl,
    leftCopyEl,
    milestonesEl,
    gridEl,
    stageEl,
    trackEl,
  };
}

/** Build interactive percentage preset buttons and the randomized omen sequence for the Life card. */
function buildLifePresets(onSelect) {
  const group = document.createElement("div");
  group.className = "mori-life-presets";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Life timeline presets");

  const buttons = LIFE_PRESETS.map((preset) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = preset.wide
      ? "mori-preset-btn is-wide"
      : "mori-preset-btn";
    btn.textContent = preset.label;
    group.appendChild(btn);
    return { btn, preset };
  });

  setActivePresetId = (activeId) => {
    for (const entry of buttons) {
      const active = entry.preset.id === activeId;
      entry.btn.classList.toggle("is-active", active);
      entry.btn.setAttribute("aria-pressed", String(active));
    }
  };

  for (const { btn, preset } of buttons) {
    btn.addEventListener("click", () => {
      cancelDeathSequence();

      if (preset.omen) {
        const now = new Date();
        const config = getMementoConfig();
        const livePct = getLiveLifePct(now, config, getYearSnapshot(now));
        setActivePresetId("death");

        if (lifeCardRefs) {
          lifeCardRefs.cardEl.dataset.omen = "true";
        }

        if (prefersReducedMotion()) {
          lifeOverridePct = Math.round(randomBetween(85, 100));
          onSelect();
          deathSequenceTimerId = window.setTimeout(() => {
            deathSequenceTimerId = null;
            lifeOverridePct = null;
            clearOmenVisuals();
            setActivePresetId("now");
            onSelect();
          }, 1200);
          return;
        }

        const steps = generateOmenSequence(livePct);
        let stepIndex = 0;

        const runStep = () => {
          const step = steps[stepIndex];
          if (lifeCardRefs) {
            lifeCardRefs.stageEl.style.setProperty(
              "--slide-duration",
              `${step.durationMs}ms`,
            );
            lifeCardRefs.stageEl.style.setProperty("--slide-ease", step.ease);
          }

          lifeOverridePct = step.pct;
          onSelect();
          stepIndex += 1;

          if (!step.isFinal && stepIndex < steps.length) {
            deathSequenceTimerId = window.setTimeout(runStep, step.waitMs);
          } else {
            setActivePresetId("now");
            deathSequenceTimerId = window.setTimeout(() => {
              deathSequenceTimerId = null;
              clearOmenVisuals();
            }, step.waitMs);
          }
        };

        runStep();
        return;
      }

      lifeOverridePct = preset.pct;
      setActivePresetId(preset.id);
      onSelect();
    });
  }

  setActivePresetId("now");
  return group;
}

/** Recompute and apply live timeline metrics across all mounted cards. */
function renderAll(now, { animate = false } = {}) {
  if (!mountedCards) return;
  const config = getMementoConfig();
  const yearSnapshot = getYearSnapshot(now);
  const pendingProgress = [];

  for (const card of mountedCards) {
    const slots = card.scale.getSlots(config, now);
    if (slots !== card.slots) {
      card.slots = slots;
      card.gridEl.style.setProperty("--slots", String(slots));
      populateMilestones(
        card.milestonesEl,
        card.scale.getMilestones(config, now),
      );
      populateGrid(card.gridEl, slots, card.scale.majorInterval);
    }

    const state = card.scale.compute(now, config, yearSnapshot, lifeOverridePct);

    card.titleEl.textContent = state.title;
    card.periodEl.textContent = state.periodText;
    card.pctEl.textContent = state.pctText;
    card.cardEl.dataset.critical = state.isCritical ? "true" : "false";

    renderMetricParts(card.elapsedCopyEl, state.elapsedParts);
    renderMetricParts(card.leftCopyEl, state.leftParts);

    card.trackEl.setAttribute("aria-valuenow", String(state.roundedPct));
    card.trackEl.setAttribute("aria-valuetext", state.valueText);

    if (animate) {
      pendingProgress.push({
        stageEl: card.stageEl,
        pct: state.progressPct,
      });
    } else {
      card.stageEl.style.setProperty("--progress", `${state.progressPct}%`);
    }
  }

  if (pendingProgress.length > 0) {
    cancelPendingAnimationFrames();
    animFrameOuterId = requestAnimationFrame(() => {
      animFrameOuterId = null;
      animFrameInnerId = requestAnimationFrame(() => {
        animFrameInnerId = null;
        for (const entry of pendingProgress) {
          entry.stageEl.style.setProperty("--progress", `${entry.pct}%`);
        }
      });
    });
  }
}

/** Schedule the next live update just after the top of the upcoming minute. */
function scheduleNextMinuteTick() {
  clearTimeout(tickTimerId);
  tickTimerId = null;
  if (!isActive || document.hidden) return;

  const now = new Date();
  const msUntilNextMinute =
    (60 - now.getSeconds()) * 1000 - now.getMilliseconds() + 25;

  tickTimerId = window.setTimeout(() => {
    tickTimerId = null;
    if (!isActive || document.hidden) return;
    renderAll(new Date());
    scheduleNextMinuteTick();
  }, msUntilNextMinute);
}

/** Populate life parameter inputs in `#mementoMenuSheet` from the persisted config. */
function syncSettingsInputs() {
  const birthYearInput = $("moriBirthYearInput");
  const expectancyInput = $("moriExpectancyInput");
  const config = getMementoConfig();
  if (birthYearInput) birthYearInput.value = String(config.birthYear);
  if (expectancyInput) expectancyInput.value = String(config.lifeExpectancy);
}

/** Wire `#mementoMenuSheet` parameter auto-save (ignoring partial mid-typing values) and back link. */
function bindSettingsMenu({ onBackHome }) {
  const menuBtn = $("mementoMenuBtn");
  const birthYearInput = $("moriBirthYearInput");
  const expectancyInput = $("moriExpectancyInput");
  const backHomeBtn = $("moriBackHomeBtn");
  if (!menuBtn || !birthYearInput || !expectancyInput || !backHomeBtn) return;

  const applyInputs = () => {
    const current = getMementoConfig();
    const updates = {};

    const parsedBirth = parseBoundedIntInput(
      birthYearInput.value,
      MEMENTO_BOUNDS.birthYear,
    );
    if (parsedBirth !== null && parsedBirth !== current.birthYear) {
      updates.birthYear = parsedBirth;
    }

    const parsedExpectancy = parseBoundedIntInput(
      expectancyInput.value,
      MEMENTO_BOUNDS.lifeExpectancy,
    );
    if (
      parsedExpectancy !== null &&
      parsedExpectancy !== current.lifeExpectancy
    ) {
      updates.lifeExpectancy = parsedExpectancy;
    }

    if (Object.keys(updates).length === 0) return;

    const res = updateMementoConfig(updates);
    if (!res.ok) {
      toast(res.error);
      return;
    }
    renderAll(new Date());
  };

  menuBtn.addEventListener("click", () => {
    syncSettingsInputs();
    menuBtn.setAttribute("aria-expanded", "true");
    openTray("mementoMenuSheet", {
      onClose: () => {
        menuBtn.setAttribute("aria-expanded", "false");
        syncSettingsInputs();
      },
    });
  });

  bindTrayClose("mementoMenuSheet", "closeMementoMenuSheet");
  birthYearInput.addEventListener("input", applyInputs);
  expectancyInput.addEventListener("input", applyInputs);

  backHomeBtn.addEventListener("click", () => {
    closeTray("mementoMenuSheet");
    onBackHome?.();
  });

  syncSettingsInputs();
}

/** Initialize the Memento mori cards, settings tray, and visibility sync once. */
export function initMementoView({ onBackHome } = {}) {
  if (initialized) return;
  const container = $("moriTimelines");
  if (!container) return;

  initialized = true;
  const now = new Date();
  const config = getMementoConfig();
  const fragment = document.createDocumentFragment();
  mountedCards = [];

  MEMENTO_SCALES.forEach((scale, index) => {
    const refs = createCardElement(scale, index, config, now);
    if (scale.id === "life") {
      lifeCardRefs = refs;
      refs.cardEl.appendChild(buildLifePresets(() => renderAll(new Date())));
    }
    mountedCards.push(refs);
    fragment.appendChild(refs.cardEl);
  });

  container.replaceChildren(fragment);
  bindSettingsMenu({ onBackHome });
  renderAll(now);

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (deathSequenceTimerId !== null) {
        resetLifePreset();
      }
      clearTimeout(tickTimerId);
      tickTimerId = null;
      return;
    }
    if (isActive) {
      renderAll(new Date());
      scheduleNextMinuteTick();
    }
  });
}

/** Activate the Memento mori view, animating bars in and starting the minute clock. */
export function activateMementoView() {
  isActive = true;
  if (!mountedCards) return;

  cancelPendingAnimationFrames();
  syncSettingsInputs();
  const now = new Date();
  if (prefersReducedMotion()) {
    renderAll(now, { animate: false });
  } else {
    for (const card of mountedCards) {
      card.stageEl.style.setProperty("--progress", "0%");
    }
    renderAll(now, { animate: true });
  }
  scheduleNextMinuteTick();
}

/** Pause the live clock and reset any active life preset animation on route exit. */
export function deactivateMementoView() {
  isActive = false;
  cancelPendingAnimationFrames();
  clearTimeout(tickTimerId);
  tickTimerId = null;
  if (lifeOverridePct !== null || deathSequenceTimerId !== null) {
    resetLifePreset();
  } else {
    clearOmenVisuals();
  }
}

/** Re-render cards and sync tray inputs after external storage sync or backup import. */
export function refreshMementoView() {
  if (!mountedCards) return;
  syncSettingsInputs();
  if (isActive) {
    renderAll(new Date());
  }
}
