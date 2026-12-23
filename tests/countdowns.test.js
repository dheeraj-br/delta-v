import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  activateCountdownsView,
  computeCountdownParts,
  deactivateCountdownsView,
  formatCountdownDateTime,
  initCountdownsView,
  refreshCountdownsView,
  renderCountdownCardHTML,
} from "../js/countdowns.js";
import {
  createCountdown,
  loadState,
  setActiveWorkspace,
} from "../js/store.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

test("computeCountdownParts classifies upcoming, past, and happening-now targets accurately", () => {
  const targetStr = "2027-01-01T00:00";
  const targetMs = new Date(2027, 0, 1, 0, 0, 0, 0).getTime();

  // 8 days, 3 hours, 48 minutes, 5 seconds before target.
  const offsetBeforeMs =
    8 * 86400_000 + 3 * 3600_000 + 48 * 60_000 + 5 * 1000;
  const upcoming = computeCountdownParts(targetStr, targetMs - offsetBeforeMs);
  assert.equal(upcoming.state, "upcoming");
  assert.equal(upcoming.statusLabel, "Counting Down To");
  assert.equal(upcoming.days, 8);
  assert.equal(upcoming.hoursText, "03");
  assert.equal(upcoming.minutesText, "48");
  assert.equal(upcoming.secondsText, "05");

  // Happening now within ±5 seconds.
  assert.equal(computeCountdownParts(targetStr, targetMs).state, "now");
  assert.equal(
    computeCountdownParts(targetStr, targetMs - 5000).statusLabel,
    "Happening Now",
  );
  assert.equal(computeCountdownParts(targetStr, targetMs + 5000).state, "now");

  // 14 days, 3 hours, 20 minutes, 9 seconds after target.
  const offsetAfterMs =
    14 * 86400_000 + 3 * 3600_000 + 20 * 60_000 + 9 * 1000;
  const past = computeCountdownParts(targetStr, targetMs + offsetAfterMs);
  assert.equal(past.state, "past");
  assert.equal(past.statusLabel, "Days since event ended");
  assert.equal(past.days, 14);
  assert.equal(past.hoursText, "03");
  assert.equal(past.minutesText, "20");
  assert.equal(past.secondsText, "09");

  assert.equal(computeCountdownParts("2026-02-31T00:00", targetMs), null);
});

test("formatCountdownDateTime and renderCountdownCardHTML format date+time and escape titles", () => {
  const formatted = formatCountdownDateTime("2027-01-01T14:30");
  assert.ok(formatted.includes("·"), "Formatted string should join date and time with ·");
  assert.match(formatted, /2027/);
  assert.equal(formatCountdownDateTime("bad-date"), "");

  const nowMs = new Date(2026, 11, 23, 20, 0, 0, 0).getTime();
  const html = renderCountdownCardHTML(
    {
      id: "cd-1",
      title: 'Launch <Alpha> & "Beta"',
      targetAt: "2027-01-01T14:30",
    },
    nowMs,
  );
  assert.match(html, /class="countdown-card"/);
  assert.match(html, /data-countdown-id="cd-1"/);
  assert.match(html, /Launch &lt;Alpha&gt; &amp; &quot;Beta&quot;/);
  assert.match(html, /Counting Down To/);
  assert.match(html, /is-upcoming/);
  assert.match(html, /Days[\s\S]*Hours[\s\S]*Min[\s\S]*Sec/);
});

test("index.html places 'Countdowns' under reorder layout and defines countdowns view and trays", () => {
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  const reorderIdx = html.indexOf('id="menuReorderBtn"');
  const countdownsBtnIdx = html.indexOf('id="menuCountdownsBtn"');
  const statsBtnIdx = html.indexOf('id="menuStatsBtn"');

  assert.ok(reorderIdx !== -1 && countdownsBtnIdx !== -1 && statsBtnIdx !== -1);
  assert.ok(reorderIdx < countdownsBtnIdx && countdownsBtnIdx < statsBtnIdx);
  assert.match(
    html,
    /id="menuCountdownsBtn"[\s\S]*?>\s*<span>Countdowns<\/span>\s*<\/button>/,
  );

  for (const id of [
    "countdownsView",
    "countdownsBackBtn",
    "countdownsMenuBtn",
    "countdownsList",
    "countdownsMenuSheet",
    "closeCountdownsMenuSheet",
    "countdownsAddBtn",
    "countdownActionsSheet",
    "closeCountdownActionsSheet",
    "countdownEditBtn",
    "countdownDeleteBtn",
    "countdownFormSheet",
    "closeCountdownFormSheet",
    "countdownFormSheetTitle",
    "saveCountdownFormBtn",
    "countdownFormTitleBtn",
    "countdownFormTitlePreview",
    "countdownFormTitleCount",
    "countdownFormDateInput",
  ]) {
    assert.ok(html.includes(`id="${id}"`), `Missing #${id} in index.html`);
  }
});

test("countdowns view lifecycle renders empty state, upcoming/past bands, and cleans up cleanly", () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  const listEl = {
    innerHTML: "",
    querySelectorAll: () => [],
  };
  const prevDoc = globalThis.document;
  globalThis.document = {
    hidden: false,
    getElementById: (id) => (id === "countdownsList" ? listEl : null),
    addEventListener: () => {},
  };

  try {
    initCountdownsView();
    activateCountdownsView();
    assert.match(listEl.innerHTML, /No countdowns yet/);

    createCountdown({ title: "Future Event", targetAt: "2099-01-01T00:00" });
    createCountdown({ title: "Past Event", targetAt: "2020-01-01T00:00" });
    refreshCountdownsView();

    assert.match(listEl.innerHTML, /Future Event/);
    assert.match(listEl.innerHTML, /Counting Down To/);
    assert.match(listEl.innerHTML, /Past Event/);
    assert.match(listEl.innerHTML, /Days since event ended/);

    deactivateCountdownsView();
    assert.equal(listEl.innerHTML, "");
  } finally {
    globalThis.document = prevDoc;
  }
});
