/**
 * Mobile scroll-snap wheel date & time picker tray.
 */

import { $, esc, formatDayShort, getScrollBehavior, pad2, shiftDay, toDayStr } from "../utils.js";
import { bindTrayClose, closeTray, openTray } from "./trayManager.js";

/** Fixed scroll-snap item height in pixels (must match `.wheel-item` in `style.css`). */
const ROW_HEIGHT = 36;

let dtState = {
  days: [],
  todayStr: "",
  cols: {},
  onApply: null,
  openRafId: null,
};

/** Build a 181-day option array centered around `centerDayStr`. */
function buildDaysList(centerDayStr, todayStr) {
  const yesterdayStr = shiftDay(todayStr, -1);
  const tomorrowStr = shiftDay(todayStr, 1);
  const days = [];

  for (let i = -90; i <= 90; i++) {
    const ds = shiftDay(centerDayStr, i);
    let label;
    if (ds === todayStr) label = "Today";
    else if (ds === yesterdayStr) label = "Yesterday";
    else if (ds === tomorrowStr) label = "Tomorrow";
    else {
      const [y, m, d] = ds.split("-").map(Number);
      label = formatDayShort(new Date(y, m - 1, d, 12, 0, 0, 0));
    }
    days.push({ val: ds, label });
  }
  return days;
}

/** Build a single scroll-snap wheel column controller with active-row and keyboard tracking. */
function buildWheelColumn(items, activeIdx, label, cls = "") {
  const col = document.createElement("div");
  col.className = `wheel-col ${cls}`;
  col.setAttribute("role", "listbox");
  col.setAttribute("aria-label", label);
  col.setAttribute("tabindex", "0");
  col.innerHTML = items
    .map(
      (item, idx) =>
        `<div class="wheel-item ${idx === activeIdx ? "active" : ""}" role="option" aria-selected="${idx === activeIdx ? "true" : "false"}" data-idx="${idx}">${esc(item.label)}</div>`,
    )
    .join("");

  let scrollTimer = null;
  let pendingIdx = null;
  const clamp = (idx) => Math.max(0, Math.min(items.length - 1, idx));

  const setActiveVisual = (idx) => {
    const prev = col.querySelector(".wheel-item.active");
    if (prev) {
      prev.classList.remove("active");
      prev.setAttribute("aria-selected", "false");
    }
    const next = col.children[idx];
    if (next) {
      next.classList.add("active");
      next.setAttribute("aria-selected", "true");
    }
  };

  const getIdx = () =>
    pendingIdx != null ? pendingIdx : clamp(Math.round(col.scrollTop / ROW_HEIGHT));

  const setIdx = (idx) => {
    const clamped = clamp(idx);
    pendingIdx = null;
    setActiveVisual(clamped);
    col.scrollTop = clamped * ROW_HEIGHT;
  };

  // Clear pending click target if the user starts manually scrolling the wheel.
  const clearPendingOnUserScroll = () => {
    pendingIdx = null;
  };
  col.addEventListener("pointerdown", clearPendingOnUserScroll, { passive: true });
  col.addEventListener("wheel", clearPendingOnUserScroll, { passive: true });
  col.addEventListener("touchstart", clearPendingOnUserScroll, { passive: true });

  // Debounce active-item highlight until wheel momentum settles.
  col.addEventListener("scroll", () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      const settled = clamp(Math.round(col.scrollTop / ROW_HEIGHT));
      if (pendingIdx != null && settled === pendingIdx) {
        pendingIdx = null;
      }
      setActiveVisual(settled);
    }, 60);
  });

  // Tapping an item smoothly centers it while recording the exact intended index immediately.
  col.addEventListener("click", (e) => {
    const item = e.target.closest(".wheel-item");
    if (!item) return;
    const idx = clamp(Number(item.dataset.idx));
    pendingIdx = idx;
    setActiveVisual(idx);
    col.scrollTo({ top: idx * ROW_HEIGHT, behavior: getScrollBehavior() });
  });

  col.addEventListener("keydown", (e) => {
    const cur = getIdx();
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setIdx(cur - 1);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setIdx(cur + 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      setIdx(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setIdx(items.length - 1);
    }
  });

  return {
    el: col,
    getIdx,
    setIdx,
    clearTimer: () => clearTimeout(scrollTimer),
  };
}

/** Clear any pending debounce timers and scheduled open animation frames. */
function clearWheelTimers() {
  if (dtState.openRafId != null) {
    cancelAnimationFrame(dtState.openRafId);
    dtState.openRafId = null;
  }
  for (const ctrl of Object.values(dtState.cols)) {
    ctrl?.clearTimer?.();
  }
}

/** Rebuild the day column centered around `centerDayStr` when a target date falls outside ±90 days. */
function replaceDayWheel(centerDayStr) {
  const days = buildDaysList(centerDayStr, dtState.todayStr);
  const newIdx = Math.max(0, days.findIndex((x) => x.val === centerDayStr));
  dtState.cols.day?.clearTimer?.();

  const nextDayCol = buildWheelColumn(days, newIdx, "Date", "day-col");
  const prevEl = dtState.cols.day?.el;
  if (prevEl && prevEl.parentNode) {
    prevEl.parentNode.replaceChild(nextDayCol.el, prevEl);
  }
  dtState.days = days;
  dtState.cols.day = nextDayCol;
  nextDayCol.setIdx(newIdx);
}

/** Read the currently selected epoch milliseconds from the wheel columns. */
function readWheelsMs() {
  const dayStr =
    dtState.days[dtState.cols.day.getIdx()]?.val || toDayStr(Date.now());
  const [y, m, d] = dayStr.split("-").map(Number);
  const h12 = dtState.cols.hour.getIdx() + 1;
  const min = dtState.cols.min.getIdx();
  const isPm = dtState.cols.ampm.getIdx() === 1;
  // Convert 12-hour wheel selection (1..12 + AM/PM) into 24-hour local Date hours.
  const h24 = (h12 % 12) + (isPm ? 12 : 0);
  return new Date(y, m - 1, d, h24, min, 0, 0).getTime();
}

/** Sync all wheel columns to match a given epoch millisecond timestamp. */
function setWheelsFromMs(ms) {
  const dayStr = toDayStr(ms);
  const dayIdx = dtState.days.findIndex((x) => x.val === dayStr);
  if (dayIdx >= 0) {
    dtState.cols.day.setIdx(dayIdx);
  } else {
    replaceDayWheel(dayStr);
  }

  const dObj = new Date(ms);
  const h24 = dObj.getHours();
  dtState.cols.hour.setIdx((h24 % 12 === 0 ? 12 : h24 % 12) - 1);
  dtState.cols.min.setIdx(dObj.getMinutes());
  dtState.cols.ampm.setIdx(h24 >= 12 ? 1 : 0);
}

/** Open the scroll-wheel date & time picker tray. */
export function openDateTimePicker({
  title = "Select time",
  allowClear = true,
  initialMs = null,
  onApply,
}) {
  clearWheelTimers();
  const now = Date.now();
  const baseMs = initialMs ?? now;
  const todayStr = toDayStr(now);
  const initDay = toDayStr(baseMs);
  const days = buildDaysList(initDay, todayStr);

  dtState = { days, todayStr, cols: {}, onApply, openRafId: null };
  $("dtSheetTitle").textContent = title;

  const quick = [
    { label: "Now", act: "now" },
    { label: "+15m", act: "add15" },
    { label: "+30m", act: "add30" },
    { label: "+1h", act: "add60" },
  ];
  if (allowClear) quick.push({ label: "Clear", act: "clear" });

  $("dtQuickPills").innerHTML = quick
    .map((q) => `<button class="chip" type="button" data-q="${q.act}">${q.label}</button>`)
    .join("");

  const dObj = new Date(baseMs);
  const dayIdx = Math.max(
    0,
    days.findIndex((x) => x.val === initDay),
  );
  const h24 = dObj.getHours();
  const hIdx = (h24 % 12 === 0 ? 12 : h24 % 12) - 1;
  const mIdx = dObj.getMinutes();
  const pIdx = h24 >= 12 ? 1 : 0;

  const hours = Array.from({ length: 12 }, (_, i) => ({
    val: i + 1,
    label: String(i + 1),
  }));
  const mins = Array.from({ length: 60 }, (_, i) => ({
    val: i,
    label: pad2(i),
  }));
  const ampm = [
    { val: "AM", label: "AM" },
    { val: "PM", label: "PM" },
  ];

  const wheels = $("dtWheels");
  wheels.innerHTML = "";

  const dayCol = buildWheelColumn(days, dayIdx, "Date", "day-col");
  const hCol = buildWheelColumn(hours, hIdx, "Hour");
  const mCol = buildWheelColumn(mins, mIdx, "Minute");
  const pCol = buildWheelColumn(ampm, pIdx, "AM or PM");

  wheels.append(dayCol.el, hCol.el, mCol.el, pCol.el);
  dtState.cols = { day: dayCol, hour: hCol, min: mCol, ampm: pCol };

  openTray("dtSheet", {
    onClose: () => {
      clearWheelTimers();
      dtState.onApply = null;
    },
  });

  // Defer initial wheel scroll positioning until after the sheet is visible in layout.
  dtState.openRafId = requestAnimationFrame(() => {
    dtState.openRafId = null;
    dayCol.setIdx(dayIdx);
    hCol.setIdx(hIdx);
    mCol.setIdx(mIdx);
    pCol.setIdx(pIdx);
  });
}

/** Bind static controls for the date/time wheel picker tray. */
export function initDateTimePicker() {
  $("dtQuickPills").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-q]");
    if (!btn) return;
    const act = btn.dataset.q;

    if (act === "clear") {
      const cb = dtState.onApply;
      closeTray("dtSheet");
      cb?.(null);
      return;
    }

    if (act === "now") setWheelsFromMs(Date.now());
    else if (act === "add15") setWheelsFromMs(readWheelsMs() + 15 * 60000);
    else if (act === "add30") setWheelsFromMs(readWheelsMs() + 30 * 60000);
    else if (act === "add60") setWheelsFromMs(readWheelsMs() + 60 * 60000);
  });

  bindTrayClose("dtSheet", "dtCancelBtn");

  $("dtSetBtn").addEventListener("click", () => {
    const ms = readWheelsMs();
    const cb = dtState.onApply;
    closeTray("dtSheet");
    cb?.(ms);
  });
}
