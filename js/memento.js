/**
 * Memento mori timeline view: pure calendar progress calculations,
 * live minute-synced radial arc card rendering, life presets (including
 * the omen animation), and top-down auto-saving life parameters tray.
 */

import { MEMENTO_BOUNDS } from "./constants.js";
import { toast } from "./sheets/modalSheets.js";
import { bindTrayClose, closeTray, openTray } from "./sheets/trayManager.js";
import { getMementoConfig, updateMementoConfig } from "./store.js";
import { $, pad2, prefersReducedMotion } from "./utils.js";

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

const SVG_NS = "http://www.w3.org/2000/svg";
const ARC_VIEWBOX = "0 0 120 100";
const ARC_CX = 60;
const ARC_CY = 56;
const ARC_RADIUS = 45;
const ARC_START_DEG = 140;
const ARC_SWEEP_DEG = 260;
const ARC_LENGTH = (ARC_SWEEP_DEG / 360) * 2 * Math.PI * ARC_RADIUS;

const TIME_COLOR_STOPS = Object.freeze([
  Object.freeze({ pct: 0, rgb: [71, 229, 184] }),   // Mint (#47e5b8)
  Object.freeze({ pct: 35, rgb: [94, 211, 148] }),  // Emerald (#5ed394)
  Object.freeze({ pct: 55, rgb: [197, 228, 73] }),  // Chartreuse (#c5e449)
  Object.freeze({ pct: 72, rgb: [234, 179, 72] }),  // Amber (#eab348)
  Object.freeze({ pct: 86, rgb: [244, 124, 85] }),  // Coral (#f47c55)
  Object.freeze({ pct: 95, rgb: [255, 83, 112] }),  // Rose-red (#ff5370)
  Object.freeze({ pct: 100, rgb: [255, 59, 92] }),  // Crimson (#ff3b5c)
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

/** Format a remaining fractional day count as `X days Y hours left` parts. */
function formatDaysHoursLeft(remainingDays) {
  const totalMinutesLeft = Math.max(
    0,
    Math.round(remainingDays * 24 * 60),
  );
  const remDays = Math.floor(totalMinutesLeft / (24 * 60));
  const remHours = Math.floor((totalMinutesLeft % (24 * 60)) / 60);
  return [
    { num: remDays },
    ` ${pluralize(remDays, "day")} `,
    { num: remHours },
    ` ${pluralize(remHours, "hour")} left`,
  ];
}

/** Build the standardized computed state object returned by each timescale definition. */
function buildScaleState({
  title,
  progressPct,
  elapsedParts,
  leftParts,
  periodText,
  isCritical = false,
}) {
  const roundedPct = Math.round(progressPct);
  return {
    title,
    progressPct,
    roundedPct,
    pctText: `${roundedPct}%`,
    elapsedParts,
    leftParts,
    periodText,
    isCritical,
    valueText: `${partsToText(elapsedParts)}, ${roundedPct}% elapsed, ${periodText}, ${partsToText(leftParts)}`,
  };
}

/** Build lifetime-scale metrics for the Day, Week, or Month card during Now or percentage preset simulation. */
function buildLifetimeScaleState({
  title,
  progressPct,
  gone,
  left,
  unitSingular,
  unitPlural = `${unitSingular}s`,
}) {
  return buildScaleState({
    title,
    progressPct: clamp(progressPct, 0, 100),
    elapsedParts: [
      { num: gone.toLocaleString() },
      ` ${pluralize(gone, unitSingular, unitPlural)} gone`,
    ],
    leftParts: [
      { num: left.toLocaleString() },
      ` ${pluralize(left, unitSingular, unitPlural)} left`,
    ],
    periodText: "Lifetime",
  });
}

/** Resolve exact gone/left counts for a lifetime scale unit in Now or preset mode. */
function resolveLifetimeUnitCounts(lifetimeContext, unitKey, totalUnits) {
  if (lifetimeContext.mode === "now") {
    const snap = lifetimeContext.lifeSnapshot;
    const map = {
      day: { gone: snap.daysGone, left: snap.daysLeft, pct: snap.progressPct },
      week: { gone: snap.weeksGone, left: snap.weeksLeft, pct: snap.progressPct },
      month: { gone: snap.monthsGone, left: snap.monthsLeft, pct: snap.progressPct },
    };
    return map[unitKey];
  }
  const pct = clamp(lifetimeContext.pct, 0, 100);
  const gone = Math.round((pct / 100) * totalUnits);
  return { gone, left: Math.max(0, totalUnits - gone), pct };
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

/** Parse a strict `YYYY-MM-DD` calendar date string within `MEMENTO_BOUNDS.birthDate`. */
export function parseBirthDateInput(raw) {
  const trimmed = String(raw ?? "").trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (
    year < MEMENTO_BOUNDS.birthYear.min ||
    year > MEMENTO_BOUNDS.birthYear.max ||
    month < 1 ||
    month > 12
  ) {
    return null;
  }
  const maxDay = getDaysInMonth(year, month - 1);
  if (day < 1 || day > maxDay) return null;
  return {
    dateStr: trimmed,
    year,
    monthIndex: month - 1,
    day,
  };
}

/** Build a local midnight Date for `(year, monthIndex, day)`, clamping Feb 29 on non-leap years. */
function buildCalendarDate(year, monthIndex, day) {
  const clampedDay = Math.min(day, getDaysInMonth(year, monthIndex));
  return new Date(year, monthIndex, clampedDay, 0, 0, 0, 0);
}

/** Resolve `(year, monthIndex, day)` from `config.birthDate` with fallback to `config.birthYear`. */
function resolveBirthParts(config) {
  const parsed = parseBirthDateInput(config?.birthDate);
  if (parsed) return parsed;
  const fallbackYear = clamp(
    Math.round(Number(config?.birthYear) || 1996),
    MEMENTO_BOUNDS.birthYear.min,
    MEMENTO_BOUNDS.birthYear.max,
  );
  return {
    dateStr: `${String(fallbackYear).padStart(4, "0")}-01-01`,
    year: fallbackYear,
    monthIndex: 0,
    day: 1,
  };
}

/**
 * Compute exact chronological age, lifespan totals, and live elapsed/remaining
 * years, months, weeks, and days from `config.birthDate` to `now`.
 */
export function getLifeSnapshot(now, config) {
  const birth = resolveBirthParts(config);
  const expectancy = config.lifeExpectancy;
  const birthStart = buildCalendarDate(birth.year, birth.monthIndex, birth.day);
  const deathEnd = buildCalendarDate(
    birth.year + expectancy,
    birth.monthIndex,
    birth.day,
  );

  const totalLifeMs = getDstSafeElapsedMs(birthStart, deathEnd);
  const totalDays = Math.max(1, Math.round(totalLifeMs / MS_PER_DAY));
  const totalWeeks = Math.round(totalDays / 7);
  const totalMonths = expectancy * 12;

  if (now < birthStart) {
    return {
      totalDays,
      totalWeeks,
      totalMonths,
      livedYears: 0,
      remainingYears: expectancy,
      daysGone: 0,
      daysLeft: totalDays,
      weeksGone: 0,
      weeksLeft: totalWeeks,
      monthsGone: 0,
      monthsLeft: totalMonths,
      progressPct: 0,
    };
  }

  if (now >= deathEnd) {
    return {
      totalDays,
      totalWeeks,
      totalMonths,
      livedYears: expectancy,
      remainingYears: 0,
      daysGone: totalDays,
      daysLeft: 0,
      weeksGone: totalWeeks,
      weeksLeft: 0,
      monthsGone: totalMonths,
      monthsLeft: 0,
      progressPct: 100,
    };
  }

  const elapsedLifeMs = getDstSafeElapsedMs(birthStart, now);
  const progressPct = clamp((elapsedLifeMs / totalLifeMs) * 100, 0, 100);

  let livedYears = now.getFullYear() - birth.year;
  const thisYearBirthday = buildCalendarDate(
    now.getFullYear(),
    birth.monthIndex,
    birth.day,
  );
  if (now < thisYearBirthday) {
    livedYears -= 1;
  }
  livedYears = clamp(livedYears, 0, expectancy);
  const remainingYears = Math.max(0, expectancy - livedYears);

  const daysGone = clamp(Math.floor(elapsedLifeMs / MS_PER_DAY), 0, totalDays);
  const daysLeft = Math.max(0, totalDays - daysGone);

  const weeksGone = clamp(Math.floor(daysGone / 7), 0, totalWeeks);
  const weeksLeft = Math.max(0, totalWeeks - weeksGone);

  let monthsGone =
    (now.getFullYear() - birth.year) * 12 +
    (now.getMonth() - birth.monthIndex);
  const currentMonthAnniversaryDay = Math.min(
    birth.day,
    getDaysInMonth(now.getFullYear(), now.getMonth()),
  );
  if (now.getDate() < currentMonthAnniversaryDay) {
    monthsGone -= 1;
  }
  monthsGone = clamp(monthsGone, 0, totalMonths);
  const monthsLeft = Math.max(0, totalMonths - monthsGone);

  return {
    totalDays,
    totalWeeks,
    totalMonths,
    livedYears,
    remainingYears,
    daysGone,
    daysLeft,
    weeksGone,
    weeksLeft,
    monthsGone,
    monthsLeft,
    progressPct,
  };
}

/** Compute live percentage of life expectancy elapsed for the given date and config. */
export function getLiveLifePct(now, config) {
  return getLifeSnapshot(now, config).progressPct;
}

/** Return the time-of-day label for a 24-hour clock hour. */
export function getDayPeriod(hour) {
  if (hour < 12) return "Morning";
  if (hour < 18) return "Afternoon";
  return "Evening";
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
    compute(now, config, _yearSnapshot, _lifeOverridePct = null, lifetimeContext = null) {
      if (lifetimeContext) {
        const { gone, left, pct } = resolveLifetimeUnitCounts(
          lifetimeContext,
          "day",
          lifetimeContext.lifeSnapshot.totalDays,
        );
        return buildLifetimeScaleState({
          title: "day",
          progressPct: pct,
          gone,
          left,
          unitSingular: "day",
        });
      }

      const hour = now.getHours();
      const minute = now.getMinutes();
      const elapsedHours = hour + minute / 60;
      const progressPct = clamp((elapsedHours / 24) * 100, 0, 100);

      const totalMinutesLeft = Math.max(0, 24 * 60 - (hour * 60 + minute));
      const remHours = Math.floor(totalMinutesLeft / 60);
      const remMinutes = totalMinutesLeft % 60;

      const elapsedParts = [{ num: `${pad2(hour)}:${pad2(minute)}` }, " hours gone"];
      const leftParts =
        remHours === 0
          ? [{ num: remMinutes }, ` ${pluralize(remMinutes, "min")} left`]
          : remMinutes === 0
            ? [{ num: remHours }, ` ${pluralize(remHours, "hour")} left`]
            : [{ num: `${remHours}h ${pad2(remMinutes)}m` }, " left"];

      return buildScaleState({
        title: "day",
        progressPct,
        elapsedParts,
        leftParts,
        periodText: getDayPeriod(hour),
      });
    },
  },
  {
    id: "week",
    compute(now, config, _yearSnapshot, _lifeOverridePct = null, lifetimeContext = null) {
      if (lifetimeContext) {
        const { gone, left, pct } = resolveLifetimeUnitCounts(
          lifetimeContext,
          "week",
          lifetimeContext.lifeSnapshot.totalWeeks,
        );
        return buildLifetimeScaleState({
          title: "week",
          progressPct: pct,
          gone,
          left,
          unitSingular: "week",
        });
      }

      const dayIndex = (now.getDay() + 6) % 7; // Monday = 0 .. Sunday = 6
      const dayFraction = (now.getHours() + now.getMinutes() / 60) / 24;
      const elapsedDays = dayIndex + dayFraction;
      const progressPct = clamp((elapsedDays / 7) * 100, 0, 100);

      return buildScaleState({
        title: "week",
        progressPct,
        elapsedParts: [{ num: dayIndex }, ` ${pluralize(dayIndex, "day")} gone`],
        leftParts: formatDaysHoursLeft(7 - elapsedDays),
        periodText: DAY_FULL_NAMES[dayIndex],
      });
    },
  },
  {
    id: "month",
    compute(now, config, _yearSnapshot, _lifeOverridePct = null, lifetimeContext = null) {
      if (lifetimeContext) {
        const { gone, left, pct } = resolveLifetimeUnitCounts(
          lifetimeContext,
          "month",
          lifetimeContext.lifeSnapshot.totalMonths,
        );
        return buildLifetimeScaleState({
          title: "month",
          progressPct: pct,
          gone,
          left,
          unitSingular: "month",
        });
      }

      const daysInMonth = getDaysInMonth(now.getFullYear(), now.getMonth());
      const date = now.getDate();
      const elapsedDaysCount = date - 1;
      const dayFraction = (now.getHours() + now.getMinutes() / 60) / 24;
      const exactElapsedDays = elapsedDaysCount + dayFraction;
      const progressPct = clamp((exactElapsedDays / daysInMonth) * 100, 0, 100);

      return buildScaleState({
        title: "month",
        progressPct,
        elapsedParts: [
          { num: elapsedDaysCount },
          ` ${pluralize(elapsedDaysCount, "day")} gone`,
        ],
        leftParts: formatDaysHoursLeft(daysInMonth - exactElapsedDays),
        periodText: `Day ${date}`,
      });
    },
  },
  {
    id: "year",
    compute(now) {
      const year = now.getFullYear();
      const monthIndex = now.getMonth();
      const daysInMonth = getDaysInMonth(year, monthIndex);
      const dayProgress =
        now.getDate() - 1 + (now.getHours() + now.getMinutes() / 60) / 24;
      const monthFraction = clamp(dayProgress / daysInMonth, 0, 1);

      const elapsedMonths = monthIndex + monthFraction;
      const progressPct = clamp((elapsedMonths / 12) * 100, 0, 100);

      const remMonths = 11 - monthIndex;
      const remDays = Math.max(0, daysInMonth - now.getDate());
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

      return buildScaleState({
        title: `${year}`,
        progressPct,
        elapsedParts,
        leftParts,
        periodText: MONTH_FULL_NAMES[monthIndex],
      });
    },
  },
  {
    id: "life",
    compute(now, config, _yearSnapshot, lifeOverridePct = null, lifetimeContext = null) {
      const isPreset = lifeOverridePct !== null;
      const lifeSnapshot =
        lifetimeContext?.lifeSnapshot ?? getLifeSnapshot(now, config);

      const livedYears = isPreset
        ? clamp(
            Math.floor((lifeOverridePct / 100) * config.lifeExpectancy),
            0,
            config.lifeExpectancy,
          )
        : lifeSnapshot.livedYears;

      const progressPct = isPreset
        ? clamp(lifeOverridePct, 0, 100)
        : lifeSnapshot.progressPct;

      const totalDecades = Math.ceil(config.lifeExpectancy / 10);
      const decadeNumber = Math.min(
        totalDecades,
        Math.floor(livedYears / 10) + 1,
      );
      const remainingYears = Math.max(0, config.lifeExpectancy - livedYears);

      return buildScaleState({
        title: "life",
        progressPct,
        elapsedParts: [
          { num: livedYears },
          ` ${pluralize(livedYears, "year")} gone`,
        ],
        leftParts: [
          { num: remainingYears },
          ` ${pluralize(remainingYears, "year")} left`,
        ],
        periodText: `Decade ${decadeNumber}`,
        isCritical: progressPct >= 90,
      });
    },
  },
]);

let mountedCards = null;
let lifeCardRefs = null;
let activePresetId = null;
let lifeOverridePct = null;
let deathSequenceTimerId = null;
let tickTimerId = null;
let animFrameOuterId = null;
let animFrameInnerId = null;
let isActive = false;
let initialized = false;
let setActivePresetId = () => {};

/** Convert polar coordinates (angle in degrees, clockwise from +X) to SVG XY coordinates. */
function polarToCartesian(cx, cy, radius, angleDeg) {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(rad),
    y: cy + radius * Math.sin(rad),
  };
}

/** Build an SVG path `d` string for a clockwise circular arc. */
function buildArcPathD(cx, cy, radius, startDeg, sweepDeg) {
  const start = polarToCartesian(cx, cy, radius, startDeg);
  const end = polarToCartesian(cx, cy, radius, startDeg + sweepDeg);
  const largeArc = sweepDeg > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

const ARC_PATH_D = buildArcPathD(
  ARC_CX,
  ARC_CY,
  ARC_RADIUS,
  ARC_START_DEG,
  ARC_SWEEP_DEG,
);
const ARC_START_PT = polarToCartesian(
  ARC_CX,
  ARC_CY,
  ARC_RADIUS,
  ARC_START_DEG,
);

/** Interpolate an RGB triple along `TIME_COLOR_STOPS` for a completion percentage. */
function sampleProgressRgb(pct) {
  const clamped = clamp(pct, 0, 100);
  for (let i = 1; i < TIME_COLOR_STOPS.length; i++) {
    const prev = TIME_COLOR_STOPS[i - 1];
    const next = TIME_COLOR_STOPS[i];
    if (clamped <= next.pct) {
      const t = (clamped - prev.pct) / (next.pct - prev.pct);
      return [
        Math.round(prev.rgb[0] + (next.rgb[0] - prev.rgb[0]) * t),
        Math.round(prev.rgb[1] + (next.rgb[1] - prev.rgb[1]) * t),
        Math.round(prev.rgb[2] + (next.rgb[2] - prev.rgb[2]) * t),
      ];
    }
  }
  return [...TIME_COLOR_STOPS[TIME_COLOR_STOPS.length - 1].rgb];
}

function rgbToHex([r, g, b]) {
  return `#${pad2(r.toString(16))}${pad2(g.toString(16))}${pad2(b.toString(16))}`;
}

/**
 * Compute start/mid/end hex stops and tip glow color representing how much
 * time has passed (`0%` calm mint/green -> `70%` amber -> `86%` coral -> `95%+` crimson).
 */
export function getProgressArcColors(progressPct) {
  const pct = clamp(progressPct, 0, 100);
  const startRgb = sampleProgressRgb(pct - 16);
  const midRgb = sampleProgressRgb(pct - 8);
  const endRgb = sampleProgressRgb(pct);
  const glowAlpha = pct >= 90 ? 0.5 : pct >= 75 ? 0.34 : 0.22;

  return {
    startColor: rgbToHex(startRgb),
    midColor: rgbToHex(midRgb),
    endColor: rgbToHex(endRgb),
    glowRgba: `rgba(${endRgb[0]}, ${endRgb[1]}, ${endRgb[2]}, ${glowAlpha})`,
  };
}

/** Create an SVG element with an optional attribute map. */
function createSvgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, String(value));
  }
  return el;
}

/** Build SVG markup for a Memento mori radial arc gauge. */
export function buildMementoArcSVGHTML(gradId, progressPct) {
  const clamped = clamp(progressPct, 0, 100);
  const offset = ARC_LENGTH * (1 - clamped / 100);
  const { startColor, midColor, endColor, glowRgba } =
    getProgressArcColors(clamped);
  const tipAngle =
    ARC_START_DEG + (Math.max(4, clamped) / 100) * ARC_SWEEP_DEG;
  const tipPt = polarToCartesian(ARC_CX, ARC_CY, ARC_RADIUS, tipAngle);
  const emptyAttr = clamped <= 0 ? 'data-empty="true"' : 'data-empty="false"';
  const strokeDashStyle = `--arc-length:${ARC_LENGTH.toFixed(3)};--arc-offset:${offset.toFixed(3)};--arc-glow:${glowRgba}`;
  const fillOpacity = clamped <= 0 ? ' style="opacity:0"' : "";

  return `<svg class="mori-arc-svg" viewBox="${ARC_VIEWBOX}" aria-hidden="true" focusable="false" style="${strokeDashStyle}" ${emptyAttr}>
    <defs>
      <linearGradient id="${gradId}" gradientUnits="userSpaceOnUse" x1="${ARC_START_PT.x.toFixed(2)}" y1="${ARC_START_PT.y.toFixed(2)}" x2="${tipPt.x.toFixed(2)}" y2="${tipPt.y.toFixed(2)}">
        <stop offset="0%" stop-color="${startColor}" />
        <stop offset="50%" stop-color="${midColor}" />
        <stop offset="100%" stop-color="${endColor}" />
      </linearGradient>
    </defs>
    <path class="mori-arc-track" d="${ARC_PATH_D}" />
    <path class="mori-arc-fill" d="${ARC_PATH_D}" stroke="url(#${gradId})"${fillOpacity} />
  </svg>`;
}

/** Build the decorative radial arc SVG (track + dynamic completeness gradient) for a card. */
function createRadialArcSvg(scaleId) {
  const svg = createSvgEl("svg", {
    class: "mori-arc-svg",
    viewBox: ARC_VIEWBOX,
    "aria-hidden": "true",
    focusable: "false",
  });

  const defs = createSvgEl("defs");
  const gradId = `mori-arc-grad-${scaleId}`;
  const grad = createSvgEl("linearGradient", {
    id: gradId,
    gradientUnits: "userSpaceOnUse",
    x1: ARC_START_PT.x.toFixed(2),
    y1: ARC_START_PT.y.toFixed(2),
    x2: "60",
    y2: "11",
  });

  const stopEls = ["0%", "50%", "100%"].map((offset) => {
    const stop = createSvgEl("stop", {
      class: "mori-arc-stop",
      offset,
      "stop-color": "#47e5b8",
    });
    grad.appendChild(stop);
    return stop;
  });

  defs.appendChild(grad);

  const trackPath = createSvgEl("path", {
    class: "mori-arc-track",
    d: ARC_PATH_D,
  });
  const fillPath = createSvgEl("path", {
    class: "mori-arc-fill",
    d: ARC_PATH_D,
    stroke: `url(#${gradId})`,
  });

  svg.append(defs, trackPath, fillPath);
  return { svg, grad, stopEls };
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

/** Remove transient omen glow and arc-easing CSS overrides from the life card. */
function clearOmenVisuals() {
  if (!lifeCardRefs) return;
  delete lifeCardRefs.cardEl.dataset.omen;
  lifeCardRefs.stageEl.style.removeProperty("--arc-duration");
  lifeCardRefs.stageEl.style.removeProperty("--arc-ease");
}

/** Abort any running "Death at any moment" timer sequence. */
function cancelDeathSequence() {
  if (deathSequenceTimerId !== null) {
    clearTimeout(deathSequenceTimerId);
    deathSequenceTimerId = null;
  }
  clearOmenVisuals();
}

/** Restore all cards back to live calendar and age tracking with no button highlighted. */
function resetLifePreset() {
  cancelDeathSequence();
  lifeOverridePct = null;
  setActivePresetId(null);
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

/** Construct DOM nodes and cached element references for a single timescale card. */
function createCardElement(scale, index) {
  const cardEl = document.createElement("section");
  const titleId = `mori-scale-title-${scale.id}`;
  cardEl.className = "mori-card";
  cardEl.dataset.scale = scale.id;
  cardEl.style.setProperty("--mori-card-index", String(index));
  cardEl.setAttribute("aria-labelledby", titleId);

  const topEl = document.createElement("div");
  topEl.className = "mori-card-top";

  const titleEl = document.createElement("h2");
  titleEl.className = "mori-card-title";
  titleEl.id = titleId;

  const periodEl = document.createElement("span");
  periodEl.className = "mori-period-label";

  topEl.append(titleEl, periodEl);

  const stageEl = document.createElement("div");
  stageEl.className = "mori-arc-stage";
  stageEl.style.setProperty("--arc-length", ARC_LENGTH.toFixed(3));
  stageEl.style.setProperty("--arc-offset", ARC_LENGTH.toFixed(3));
  stageEl.setAttribute("role", "progressbar");
  stageEl.setAttribute("aria-valuemin", "0");
  stageEl.setAttribute("aria-valuemax", "100");
  stageEl.setAttribute("aria-valuenow", "0");
  stageEl.setAttribute("aria-labelledby", titleId);

  const { svg: arcSvgEl, grad: gradEl, stopEls } = createRadialArcSvg(scale.id);

  const pctEl = document.createElement("span");
  pctEl.className = "mori-arc-pct";
  pctEl.setAttribute("aria-hidden", "true");

  stageEl.append(arcSvgEl, pctEl);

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
  cardEl.append(topEl, stageEl, metricsEl);

  return {
    scale,
    cardEl,
    titleEl,
    periodEl,
    pctEl,
    elapsedCopyEl,
    leftCopyEl,
    stageEl,
    gradEl,
    stopEls,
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

  setActivePresetId = (nextId) => {
    activePresetId = nextId ?? null;
    for (const entry of buttons) {
      const active = entry.preset.id === activePresetId;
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
        lifeOverridePct = null;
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
            setActivePresetId(null);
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
              "--arc-duration",
              `${step.durationMs}ms`,
            );
            lifeCardRefs.stageEl.style.setProperty("--arc-ease", step.ease);
          }

          lifeOverridePct = step.pct;
          onSelect();
          stepIndex += 1;

          if (!step.isFinal && stepIndex < steps.length) {
            deathSequenceTimerId = window.setTimeout(runStep, step.waitMs);
          } else {
            setActivePresetId(null);
            deathSequenceTimerId = window.setTimeout(() => {
              deathSequenceTimerId = null;
              clearOmenVisuals();
            }, step.waitMs);
          }
        };

        runStep();
        return;
      }

      if (activePresetId === preset.id) {
        lifeOverridePct = null;
        setActivePresetId(null);
      } else {
        lifeOverridePct = preset.pct;
        setActivePresetId(preset.id);
      }
      onSelect();
    });
  }

  setActivePresetId(null);
  return group;
}

/** Update a card's gradient stops, vector, and glow to reflect its completion percentage. */
function applyStageColors(card, pct) {
  const { startColor, midColor, endColor, glowRgba } =
    getProgressArcColors(pct);
  const tipAngle = ARC_START_DEG + (Math.max(4, pct) / 100) * ARC_SWEEP_DEG;
  const tipPt = polarToCartesian(ARC_CX, ARC_CY, ARC_RADIUS, tipAngle);

  card.gradEl.setAttribute("x2", tipPt.x.toFixed(2));
  card.gradEl.setAttribute("y2", tipPt.y.toFixed(2));
  card.stopEls[0].setAttribute("stop-color", startColor);
  card.stopEls[1].setAttribute("stop-color", midColor);
  card.stopEls[2].setAttribute("stop-color", endColor);
  card.stageEl.style.setProperty("--arc-glow", glowRgba);
}

/** Apply progress value and empty-cap visibility to a radial arc stage. */
function applyStageProgress(stageEl, pct) {
  const clamped = clamp(pct, 0, 100);
  const offset = ARC_LENGTH * (1 - clamped / 100);
  stageEl.dataset.empty = clamped <= 0 ? "true" : "false";
  stageEl.style.setProperty("--arc-offset", offset.toFixed(3));
}

/** Resolve the active lifetime context used for Day/Week/Month simulation, or null for live calendar metrics. */
function getActiveLifetimeContext(lifeSnapshot) {
  if (activePresetId === "now") {
    return { mode: "now", lifeSnapshot };
  }
  if (
    activePresetId !== null &&
    activePresetId !== "death" &&
    lifeOverridePct !== null
  ) {
    return { mode: "preset", pct: lifeOverridePct, lifeSnapshot };
  }
  return null;
}

/** Recompute and apply timeline metrics across all mounted cards (or a filtered subset of scale IDs). */
function renderAll(now, { animate = false, includeIds = null } = {}) {
  if (!mountedCards) return;
  const config = getMementoConfig();
  const yearSnapshot = getYearSnapshot(now);
  const lifeSnapshot = getLifeSnapshot(now, config);
  const lifetimeContext = getActiveLifetimeContext(lifeSnapshot);
  const lifeComputeContext = lifetimeContext ?? { mode: "live", lifeSnapshot };
  const pendingProgress = [];

  for (const card of mountedCards) {
    if (includeIds && !includeIds.has(card.scale.id)) continue;

    const state = card.scale.compute(
      now,
      config,
      yearSnapshot,
      lifeOverridePct,
      card.scale.id === "life" ? lifeComputeContext : lifetimeContext,
    );

    card.titleEl.textContent = state.title;
    card.periodEl.textContent = state.periodText;
    card.pctEl.textContent = state.pctText;
    card.cardEl.dataset.critical = state.isCritical ? "true" : "false";
    applyStageColors(card, state.progressPct);

    renderMetricParts(card.elapsedCopyEl, state.elapsedParts);
    renderMetricParts(card.leftCopyEl, state.leftParts);

    card.stageEl.setAttribute("aria-valuenow", String(state.roundedPct));
    card.stageEl.setAttribute("aria-valuetext", state.valueText);

    if (animate) {
      pendingProgress.push({
        stageEl: card.stageEl,
        pct: state.progressPct,
      });
    } else {
      applyStageProgress(card.stageEl, state.progressPct);
    }
  }

  if (pendingProgress.length > 0) {
    cancelPendingAnimationFrames();
    animFrameOuterId = requestAnimationFrame(() => {
      animFrameOuterId = null;
      for (const entry of pendingProgress) {
        entry.stageEl.classList.remove("is-resetting");
      }
      animFrameInnerId = requestAnimationFrame(() => {
        animFrameInnerId = null;
        for (const entry of pendingProgress) {
          applyStageProgress(entry.stageEl, entry.pct);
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
  tickTimerId.unref?.();
}

/** Populate life parameter inputs in `#mementoMenuSheet` from the persisted config. */
function syncSettingsInputs() {
  const birthDateInput = $("moriBirthDateInput");
  const expectancyInput = $("moriExpectancyInput");
  const config = getMementoConfig();
  if (birthDateInput) {
    birthDateInput.value = resolveBirthParts(config).dateStr;
  }
  if (expectancyInput) expectancyInput.value = String(config.lifeExpectancy);
}

/** Wire `#mementoMenuSheet` parameter auto-save (ignoring partial mid-typing values) and back link. */
function bindSettingsMenu({ onBackHome }) {
  const menuBtn = $("mementoMenuBtn");
  const birthDateInput = $("moriBirthDateInput");
  const expectancyInput = $("moriExpectancyInput");
  const backHomeBtn = $("moriBackHomeBtn");
  if (!menuBtn || !birthDateInput || !expectancyInput || !backHomeBtn) return;

  const applyInputs = () => {
    const current = getMementoConfig();
    const updates = {};

    const parsedBirth = parseBirthDateInput(birthDateInput.value);
    if (parsedBirth && parsedBirth.dateStr !== current.birthDate) {
      updates.birthDate = parsedBirth.dateStr;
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
  birthDateInput.addEventListener("input", applyInputs);
  birthDateInput.addEventListener("change", applyInputs);
  expectancyInput.addEventListener("input", applyInputs);

  backHomeBtn.addEventListener("click", () => {
    closeTray("mementoMenuSheet");
    onBackHome?.();
  });

  syncSettingsInputs();
}

const PRESET_AFFECTED_SCALES = new Set(["day", "week", "month", "life"]);

/** Initialize the Memento mori cards, settings tray, and visibility sync once. */
export function initMementoView({ onBackHome } = {}) {
  if (initialized) return;
  const container = $("moriTimelines");
  if (!container) return;

  initialized = true;
  const now = new Date();
  const fragment = document.createDocumentFragment();
  mountedCards = [];

  MEMENTO_SCALES.forEach((scale, index) => {
    const refs = createCardElement(scale, index);
    if (scale.id === "life") {
      lifeCardRefs = refs;
      refs.cardEl.appendChild(
        buildLifePresets(() =>
          renderAll(new Date(), { includeIds: PRESET_AFFECTED_SCALES }),
        ),
      );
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

/** Activate the Memento mori view, animating radial arcs in and starting the minute clock. */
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
      card.stageEl.classList.add("is-resetting");
      applyStageProgress(card.stageEl, 0);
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
  if (mountedCards) {
    for (const card of mountedCards) {
      card.stageEl.classList.remove("is-resetting");
    }
  }
  if (
    activePresetId !== null ||
    lifeOverridePct !== null ||
    deathSequenceTimerId !== null
  ) {
    resetLifePreset();
    renderAll(new Date());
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
