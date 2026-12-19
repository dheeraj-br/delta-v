/**
 * Mobile scroll-snap wheel date & time picker tray.
 */

import { $, esc, shiftDay, toDayStr } from "../utils.js";
import { bindTrayClose, closeTray, openTray } from "./trayManager.js";

let dtState = {
  days: [],
  cols: {},
  onApply: null,
};

/** Build a single scroll-snap wheel column with active-row tracking. */
function buildWheelColumn(items, activeIdx, cls = "") {
  const col = document.createElement("div");
  col.className = `wheel-col ${cls}`;
  col.innerHTML = items
    .map(
      (item, idx) =>
        `<div class="wheel-item ${idx === activeIdx ? "active" : ""}" data-idx="${idx}">${esc(item.label)}</div>`,
    )
    .join("");

  let scrollTimer = null;
  const setActiveVisual = (idx) => {
    col.querySelector(".wheel-item.active")?.classList.remove("active");
    col.children[idx]?.classList.add("active");
  };

  // Debounce active-item highlight until wheel momentum settles (36px per row).
  col.addEventListener("scroll", () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      const idx = Math.max(
        0,
        Math.min(items.length - 1, Math.round(col.scrollTop / 36)),
      );
      setActiveVisual(idx);
    }, 60);
  });

  // Tapping an item smoothly centers it inside the 72px-padded wheel window.
  col.addEventListener("click", (e) => {
    const item = e.target.closest(".wheel-item");
    if (!item) return;
    const idx = Number(item.dataset.idx);
    setActiveVisual(idx);
    col.scrollTo({ top: idx * 36, behavior: "smooth" });
  });

  col._getIdx = () =>
    Math.max(0, Math.min(items.length - 1, Math.round(col.scrollTop / 36)));

  col._setIdx = (idx) => {
    const clamped = Math.max(0, Math.min(items.length - 1, idx));
    setActiveVisual(clamped);
    col.scrollTop = clamped * 36;
  };

  return col;
}

/** Read the currently selected epoch milliseconds from the wheel columns. */
function readWheelsMs() {
  const dayStr =
    dtState.days[dtState.cols.day._getIdx()]?.val || toDayStr(Date.now());
  const [y, m, d] = dayStr.split("-").map(Number);
  const h12 = dtState.cols.hour._getIdx() + 1;
  const min = dtState.cols.min._getIdx();
  const isPm = dtState.cols.ampm._getIdx() === 1;
  // Convert 12-hour wheel selection (1..12 + AM/PM) into 24-hour local Date hours.
  const h24 = (h12 % 12) + (isPm ? 12 : 0);
  return new Date(y, m - 1, d, h24, min, 0, 0).getTime();
}

/** Sync all wheel columns to match a given epoch millisecond timestamp. */
function setWheelsFromMs(ms) {
  const dayStr = toDayStr(ms);
  const dayIdx = dtState.days.findIndex((x) => x.val === dayStr);
  if (dayIdx >= 0) dtState.cols.day._setIdx(dayIdx);

  const dObj = new Date(ms);
  const h24 = dObj.getHours();
  dtState.cols.hour._setIdx((h24 % 12 === 0 ? 12 : h24 % 12) - 1);
  dtState.cols.min._setIdx(dObj.getMinutes());
  dtState.cols.ampm._setIdx(h24 >= 12 ? 1 : 0);
}

/** Open the scroll-wheel date & time picker tray. */
export function openDateTimePicker({
  title = "Select time",
  allowClear = true,
  initialMs = null,
  onApply,
}) {
  const now = Date.now();
  const baseMs = initialMs ?? now;
  const todayStr = toDayStr(now);
  const initDay = toDayStr(baseMs);

  // Build 181-day wheel centered around the initial date.
  const days = [];
  for (let i = -90; i <= 90; i++) {
    const ds = shiftDay(initDay, i);
    let label;
    if (ds === todayStr) label = "Today";
    else if (ds === shiftDay(todayStr, -1)) label = "Yesterday";
    else if (ds === shiftDay(todayStr, 1)) label = "Tomorrow";
    else {
      const [y, m, d] = ds.split("-").map(Number);
      label = new Date(y, m - 1, d).toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
      });
    }
    days.push({ val: ds, label });
  }

  dtState = { days, cols: {}, onApply };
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
    label: String(i).padStart(2, "0"),
  }));
  const ampm = [
    { val: "AM", label: "AM" },
    { val: "PM", label: "PM" },
  ];

  const wheels = $("dtWheels");
  wheels.innerHTML = "";

  const dayCol = buildWheelColumn(days, dayIdx, "day-col");
  const hCol = buildWheelColumn(hours, hIdx);
  const mCol = buildWheelColumn(mins, mIdx);
  const pCol = buildWheelColumn(ampm, pIdx);

  wheels.append(dayCol, hCol, mCol, pCol);
  dtState.cols = { day: dayCol, hour: hCol, min: mCol, ampm: pCol };

  openTray("dtSheet", {
    onClose: () => {
      dtState.onApply = null;
    },
  });

  // Defer initial wheel scroll positioning until after the sheet is visible in layout.
  requestAnimationFrame(() => {
    dayCol._setIdx(dayIdx);
    hCol._setIdx(hIdx);
    mCol._setIdx(mIdx);
    pCol._setIdx(pIdx);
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
