/**
 * Bidirectional Countdown & Elapsed Timer view: pure countdown math,
 * live second-by-second card updates, and semantic state styling.
 */

import {
  COUNTDOWN_HAPPENING_WINDOW_MS,
  DRAG_HANDLE_ICON,
} from "./constants.js";
import { getCountdowns } from "./store.js";
import { $, esc, pad2, parseLocalInput } from "./utils.js";

export const STATE_META = Object.freeze({
  upcoming: Object.freeze({
    label: "Counting Down To",
    className: "is-upcoming",
  }),
  past: Object.freeze({
    label: "Days since event ended",
    className: "is-past",
  }),
  now: Object.freeze({
    label: "Happening Now",
    className: "is-now",
  }),
});

let boundListEl = null;
let visibilityBound = false;
let isActive = false;
let tickIntervalId = null;
let mountedCards = [];

/** Format a local `YYYY-MM-DDTHH:mm` target timestamp into short date + time text. */
export function formatCountdownDateTime(targetAt) {
  const ms = parseLocalInput(targetAt);
  if (ms == null) return "";
  const dateObj = new Date(ms);
  const dateStr = dateObj.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  const timeStr = dateObj.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  return `${dateStr} · ${timeStr}`;
}

/** Compute directional state (`upcoming` | `past` | `now`) and split D/H/M/S units. */
export function computeCountdownParts(targetAt, nowMs = Date.now()) {
  const targetMs = parseLocalInput(targetAt);
  if (targetMs == null) return null;

  const diffMs = targetMs - nowMs;
  const absMs = Math.abs(diffMs);

  let state = "past";
  if (absMs <= COUNTDOWN_HAPPENING_WINDOW_MS) {
    state = "now";
  } else if (diffMs > 0) {
    state = "upcoming";
  }

  const totalSeconds = Math.floor(absMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return {
    state,
    statusLabel: STATE_META[state].label,
    days,
    hours,
    minutes,
    seconds,
    daysText: days.toLocaleString(),
    hoursText: pad2(hours),
    minutesText: pad2(minutes),
    secondsText: pad2(seconds),
  };
}

/** Build HTML markup for a single countdown or elapsed-time card. */
export function renderCountdownCardHTML(countdown, nowMs = Date.now()) {
  const parts = computeCountdownParts(countdown?.targetAt, nowMs);
  if (!parts) return "";
  const dateText = formatCountdownDateTime(countdown.targetAt);
  const stateClass = STATE_META[parts.state].className;

  return `<article class="countdown-card ${stateClass}" data-countdown-id="${esc(countdown.id)}">
    <div class="countdown-card-inner">
      <div class="countdown-card-top">
        <span class="countdown-status-pill ${stateClass}">
          <span class="countdown-live-dot" aria-hidden="true"></span>
          <span class="countdown-status-label">${esc(parts.statusLabel)}</span>
        </span>
        <div class="countdown-card-actions">
          <button
            class="drag-handle countdown-drag-handle"
            type="button"
            aria-keyshortcuts="ArrowUp ArrowDown"
            aria-label="${esc(`Reorder ${countdown.title}`)}"
          >${DRAG_HANDLE_ICON}</button>
          <button
            class="icon-btn countdown-card-menu-btn"
            type="button"
            aria-label="${esc(`Options for ${countdown.title}`)}"
            aria-haspopup="dialog"
            aria-expanded="false"
          >⋮</button>
        </div>
      </div>
      <div class="countdown-head">
        <h2 class="countdown-title">${esc(countdown.title)}</h2>
        <p class="countdown-date">${esc(dateText)}</p>
      </div>
      <div class="countdown-grid ${stateClass}">
        <div class="countdown-unit">
          <div class="countdown-unit-val is-days">${esc(parts.daysText)}</div>
          <div class="countdown-unit-label">Days</div>
        </div>
        <div class="countdown-unit">
          <div class="countdown-unit-val is-hours">${parts.hoursText}</div>
          <div class="countdown-unit-label">Hours</div>
        </div>
        <div class="countdown-unit">
          <div class="countdown-unit-val is-minutes">${parts.minutesText}</div>
          <div class="countdown-unit-label">Min</div>
        </div>
        <div class="countdown-unit">
          <div class="countdown-unit-val is-seconds">${parts.secondsText}</div>
          <div class="countdown-unit-label">Sec</div>
        </div>
      </div>
    </div>
  </article>`;
}

/** Sync mutually exclusive directional state modifier classes on a countdown element. */
function applyStateClass(el, nextState) {
  if (!el || !el.classList) return;
  for (const stateKey of ["upcoming", "past", "now"]) {
    el.classList.toggle(STATE_META[stateKey].className, stateKey === nextState);
  }
}

/** Update mounted countdown card labels and state pills in place without rebuilding DOM. */
function tickCountdowns(nowMs = Date.now()) {
  for (const ref of mountedCards) {
    const parts = computeCountdownParts(ref.targetAt, nowMs);
    if (!parts) continue;

    applyStateClass(ref.card, parts.state);
    applyStateClass(ref.statusPill, parts.state);
    applyStateClass(ref.grid, parts.state);
    if (ref.statusLabel) ref.statusLabel.textContent = parts.statusLabel;
    if (ref.days) ref.days.textContent = parts.daysText;
    if (ref.hours) ref.hours.textContent = parts.hoursText;
    if (ref.minutes) ref.minutes.textContent = parts.minutesText;
    if (ref.seconds) ref.seconds.textContent = parts.secondsText;
  }
}

/** Render all countdown cards (or the empty prompt) and cache DOM references for live ticks. */
function renderAllCountdowns(nowMs = Date.now()) {
  const listEl = $("countdownsList");
  if (!listEl) return;

  const countdowns = getCountdowns();
  mountedCards = [];

  if (!countdowns.length) {
    listEl.innerHTML =
      '<div class="empty">No countdowns yet. Tap <strong>+</strong> to add your first countdown.</div>';
    return;
  }

  listEl.innerHTML = countdowns
    .map((countdown) => renderCountdownCardHTML(countdown, nowMs))
    .join("");

  if (typeof listEl.querySelectorAll === "function") {
    const cardEls = listEl.querySelectorAll(".countdown-card");
    mountedCards = [...cardEls]
      .map((cardEl) => {
        const id = cardEl.dataset?.countdownId;
        const countdown = countdowns.find((c) => c.id === id);
        if (!countdown) return null;
        return {
          targetAt: countdown.targetAt,
          card: cardEl,
          statusPill: cardEl.querySelector(".countdown-status-pill"),
          statusLabel: cardEl.querySelector(".countdown-status-label"),
          grid: cardEl.querySelector(".countdown-grid"),
          days: cardEl.querySelector(".countdown-unit-val.is-days"),
          hours: cardEl.querySelector(".countdown-unit-val.is-hours"),
          minutes: cardEl.querySelector(".countdown-unit-val.is-minutes"),
          seconds: cardEl.querySelector(".countdown-unit-val.is-seconds"),
        };
      })
      .filter(Boolean);
  }
}

/** Clear the active 1-second countdown interval timer if running. */
function stopTicker() {
  if (tickIntervalId !== null) {
    clearInterval(tickIntervalId);
    tickIntervalId = null;
  }
}

/** Start the 1-second ticker when the countdowns view is active, visible, and populated. */
function startTicker() {
  stopTicker();
  if (!isActive || typeof setInterval !== "function") return;
  if (typeof document !== "undefined" && document.hidden) return;
  if (!mountedCards.length) return;

  tickIntervalId = setInterval(() => {
    if (!isActive) return;
    tickCountdowns(Date.now());
  }, 1000);
  tickIntervalId.unref?.();
}

/** Initialize visibility listeners for the countdowns view once. */
export function initCountdownsView() {
  const listEl = $("countdownsList");
  if (listEl) boundListEl = listEl;

  if (
    !visibilityBound &&
    typeof document !== "undefined" &&
    typeof document.addEventListener === "function"
  ) {
    visibilityBound = true;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        stopTicker();
        return;
      }
      if (isActive) {
        tickCountdowns(Date.now());
        startTicker();
      }
    });
  }
}

/** Activate the countdowns view, render cards, and start the 1-second live ticker. */
export function activateCountdownsView() {
  isActive = true;
  renderAllCountdowns(Date.now());
  startTicker();
}

/** Deactivate the countdowns view and stop the live ticker cleanly. */
export function deactivateCountdownsView() {
  isActive = false;
  stopTicker();
  mountedCards = [];
  if (boundListEl) boundListEl.innerHTML = "";
}

/** Re-render the countdowns view if currently active (e.g. after add/edit/delete/sync). */
export function refreshCountdownsView() {
  if (!isActive) return;
  renderAllCountdowns(Date.now());
  startTicker();
}
