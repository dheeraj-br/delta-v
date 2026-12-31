import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MEMENTO_BOUNDS } from "../js/constants.js";
import {
  MEMENTO_SCALES,
  activateMementoView,
  deactivateMementoView,
  generateOmenSequence,
  getDayPeriod,
  getDaysInMonth,
  getLifeSnapshot,
  getLiveLifePct,
  getProgressArcColors,
  getYearSnapshot,
  initMementoView,
  parseBirthDateInput,
  parseBoundedIntInput,
} from "../js/memento.js";
import { loadState } from "../js/store.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

function createFakeDom(ids = []) {
  const byId = new Map();
  const makeNode = (tagName, ns = null) => {
    const attrs = new Map();
    const classes = new Set();
    const styleProps = new Map();
    const listeners = new Map();
    const node = {
      tagName,
      namespaceURI: ns,
      children: [],
      childNodes: [],
      dataset: {},
      value: "",
      attrs,
      styleProps,
      listeners,
      classList: {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        toggle: (name, force) => {
          if (force === undefined) {
            if (classes.has(name)) classes.delete(name);
            else classes.add(name);
          } else if (force) {
            classes.add(name);
          } else {
            classes.delete(name);
          }
        },
        contains: (name) => classes.has(name),
      },
      style: {
        setProperty: (k, v) => styleProps.set(k, String(v)),
        getPropertyValue: (k) => styleProps.get(k) ?? "",
        removeProperty: (k) => styleProps.delete(k),
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === "id") byId.set(String(v), node);
        if (k === "class") {
          classes.clear();
          for (const cls of String(v).split(/\s+/).filter(Boolean)) {
            classes.add(cls);
          }
        }
      },
      getAttribute: (k) => attrs.get(k) ?? null,
      appendChild(child) {
        if (child.tagName === "#fragment") {
          for (const c of child.childNodes) {
            node.children.push(c);
            node.childNodes.push(c);
          }
          return child;
        }
        node.children.push(child);
        node.childNodes.push(child);
        return child;
      },
      append(...nodes) {
        for (const n of nodes) node.appendChild(n);
      },
      replaceChildren(...nodes) {
        node.children = [];
        node.childNodes = [];
        node.append(...nodes);
      },
      addEventListener: (ev, fn) => listeners.set(ev, fn),
      querySelectorAll(selector) {
        const matchCls = selector.startsWith(".") ? selector.slice(1) : null;
        const out = [];
        const walk = (curr) => {
          for (const ch of curr.children) {
            if (matchCls ? ch.classList?.contains(matchCls) : ch.tagName === selector) {
              out.push(ch);
            }
            if (ch.children?.length) walk(ch);
          }
        };
        walk(node);
        return out;
      },
      querySelector(selector) {
        return node.querySelectorAll(selector)[0] ?? null;
      },
    };
    Object.defineProperty(node, "className", {
      get: () => [...classes].join(" "),
      set: (val) => {
        classes.clear();
        for (const cls of String(val).split(/\s+/).filter(Boolean)) {
          classes.add(cls);
        }
      },
    });
    Object.defineProperty(node, "textContent", {
      get: () => node.childNodes.map((c) => c.textContent ?? "").join(""),
      set: (val) => {
        const text = String(val ?? "");
        node.children = [];
        node.childNodes = text
          ? [{ tagName: "#text", textContent: text, children: [] }]
          : [];
      },
    });
    return node;
  };

  for (const id of ids) {
    const el = makeNode("div");
    el.setAttribute("id", id);
    byId.set(id, el);
  }

  return {
    hidden: false,
    byId,
    documentListeners: new Map(),
    getElementById: (id) => byId.get(id) ?? null,
    createElement: (tag) => makeNode(tag),
    createElementNS: (ns, tag) => makeNode(tag, ns),
    createDocumentFragment: () => makeNode("#fragment"),
    createTextNode: (text) => ({ tagName: "#text", textContent: String(text), children: [] }),
    addEventListener(ev, fn) {
      this.documentListeners.set(ev, fn);
    },
  };
}

test("parseBoundedIntInput accepts strictly valid bounded integers only", () => {
  assert.equal(parseBoundedIntInput("1996", MEMENTO_BOUNDS.birthYear), 1996);
  assert.equal(parseBoundedIntInput(" 2000 ", MEMENTO_BOUNDS.birthYear), 2000);
  assert.equal(parseBoundedIntInput("1900", MEMENTO_BOUNDS.birthYear), 1900);
  assert.equal(parseBoundedIntInput("2100", MEMENTO_BOUNDS.birthYear), 2100);

  assert.equal(parseBoundedIntInput("", MEMENTO_BOUNDS.birthYear), null);
  assert.equal(parseBoundedIntInput("19", MEMENTO_BOUNDS.birthYear), null);
  assert.equal(parseBoundedIntInput("1899", MEMENTO_BOUNDS.birthYear), null);
  assert.equal(parseBoundedIntInput("2101", MEMENTO_BOUNDS.birthYear), null);
  assert.equal(parseBoundedIntInput("1996.5", MEMENTO_BOUNDS.birthYear), null);
  assert.equal(parseBoundedIntInput("1e3", MEMENTO_BOUNDS.birthYear), null);
  assert.equal(parseBoundedIntInput("9", MEMENTO_BOUNDS.lifeExpectancy), null);
  assert.equal(parseBoundedIntInput("10", MEMENTO_BOUNDS.lifeExpectancy), 10);
  assert.equal(parseBoundedIntInput("120", MEMENTO_BOUNDS.lifeExpectancy), 120);
  assert.equal(parseBoundedIntInput("121", MEMENTO_BOUNDS.lifeExpectancy), null);

  assert.deepEqual(parseBirthDateInput("1996-02-29"), {
    dateStr: "1996-02-29",
    year: 1996,
    monthIndex: 1,
    day: 29,
  });
  assert.equal(parseBirthDateInput("1997-02-29"), null);
  assert.equal(parseBirthDateInput("1899-12-31"), null);
  assert.equal(parseBirthDateInput("2101-01-01"), null);
  assert.equal(parseBirthDateInput("1996-13-01"), null);
});

test("calendar helpers handle leap years and day periods accurately", () => {
  assert.equal(getDaysInMonth(2024, 1), 29);
  assert.equal(getDaysInMonth(2026, 1), 28);
  assert.equal(getDayPeriod(0), "Morning");
  assert.equal(getDayPeriod(11), "Morning");
  assert.equal(getDayPeriod(12), "Afternoon");
  assert.equal(getDayPeriod(17), "Afternoon");
  assert.equal(getDayPeriod(18), "Evening");
});

test("MEMENTO_SCALES compute day, week, month, year, and life snapshots", () => {
  const byId = Object.fromEntries(MEMENTO_SCALES.map((s) => [s.id, s]));
  const config = { birthYear: 1996, lifeExpectancy: 80 };
  const sample = new Date(2026, 0, 1, 12, 0, 0, 0); // Thursday, Jan 1 2026, 12:00
  const yearSnapshot = getYearSnapshot(sample);

  const day = byId.day.compute(sample, config, yearSnapshot);
  assert.equal(day.title, "day");
  assert.equal(day.roundedPct, 50);
  assert.equal(day.pctText, "50%");
  assert.equal(day.periodText, "Afternoon");
  assert.equal(day.elapsedParts[0].num, "12:00");
  assert.equal(day.leftParts[0].num, 12);

  const week = byId.week.compute(sample, config, yearSnapshot);
  assert.equal(week.title, "week");
  assert.equal(week.periodText, "Thursday");
  assert.equal(week.elapsedParts[0].num, 3);
  assert.equal(week.leftParts[0].num, 3);
  assert.equal(week.leftParts[2].num, 12);

  const month = byId.month.compute(sample, config, yearSnapshot);
  assert.equal(month.title, "month");
  assert.equal(month.periodText, "Day 1");
  assert.equal(month.elapsedParts[0].num, 0);
  assert.equal(month.leftParts[0].num, 30);
  assert.equal(month.leftParts[2].num, 12);

  const year = byId.year.compute(sample, config, yearSnapshot);
  assert.equal(year.title, "2026");
  assert.equal(year.periodText, "January");
  assert.equal(year.elapsedParts[0].num, 0);
  assert.equal(year.leftParts[0].num, 11);
  assert.equal(year.leftParts[2].num, 30);

  const life = byId.life.compute(sample, config, yearSnapshot, null);
  assert.equal(life.title, "life");
  assert.equal(life.elapsedParts[0].num, 30);
  assert.equal(life.leftParts[0].num, 50);
  assert.equal(life.periodText, "Decade 4");
  assert.equal(life.isCritical, false);

  const presetCritical = byId.life.compute(sample, config, yearSnapshot, 90);
  assert.equal(presetCritical.roundedPct, 90);
  assert.equal(presetCritical.pctText, "90%");
  assert.equal(presetCritical.isCritical, true);
  assert.equal(presetCritical.elapsedParts[0].num, 72);
  assert.equal(presetCritical.leftParts[0].num, 8);

  const futureBirth = getLiveLifePct(
    sample,
    { birthDate: "2050-01-01", birthYear: 2050, lifeExpectancy: 80 },
    yearSnapshot,
  );
  assert.equal(futureBirth, 0);
});

test("getLifeSnapshot computes exact age, calendar months, weeks, and days from birthday", () => {
  const dec27 = new Date(2026, 11, 27, 17, 19, 0, 0);

  // Born Dec 30, 1996 -> still 29 on Dec 27, 2026 (3 days before 30th birthday)
  const beforeBirthday = getLifeSnapshot(dec27, {
    birthDate: "1996-12-30",
    birthYear: 1996,
    lifeExpectancy: 80,
  });
  assert.equal(beforeBirthday.livedYears, 29);
  assert.equal(beforeBirthday.remainingYears, 51);
  assert.equal(beforeBirthday.monthsGone, 359);
  assert.equal(beforeBirthday.monthsLeft, 601);
  assert.equal(beforeBirthday.totalDays, 29220);
  assert.equal(beforeBirthday.daysGone, 10954);
  assert.equal(beforeBirthday.daysLeft, 18266);
  assert.equal(beforeBirthday.weeksGone, 1564);
  assert.equal(Math.round(beforeBirthday.progressPct), 37);

  // Born Dec 27, 1996 -> turns 30 today on Dec 27, 2026
  const onBirthday = getLifeSnapshot(dec27, {
    birthDate: "1996-12-27",
    birthYear: 1996,
    lifeExpectancy: 80,
  });
  assert.equal(onBirthday.livedYears, 30);
  assert.equal(onBirthday.remainingYears, 50);
  assert.equal(onBirthday.monthsGone, 360);
  assert.equal(onBirthday.monthsLeft, 600);
  assert.equal(onBirthday.daysGone, 10957);
  assert.equal(onBirthday.daysLeft, 18263);
  assert.equal(onBirthday.weeksGone, 1565);

  // Born Feb 29, 1996 with expectancy 79 -> death target safely clamps to 2075-02-28
  const leapBirth = getLifeSnapshot(new Date(2026, 2, 1, 0, 0, 0, 0), {
    birthDate: "1996-02-29",
    birthYear: 1996,
    lifeExpectancy: 79,
  });
  assert.equal(leapBirth.livedYears, 30);
  assert.equal(leapBirth.monthsGone, 360);
});

test("generateOmenSequence bounds intermediate steps and settles back to live time", () => {
  const steps = generateOmenSequence(37.5);
  assert.ok(steps.length >= 6);
  const last = steps[steps.length - 1];
  assert.equal(last.isFinal, true);
  assert.equal(last.pct, null);

  for (const step of steps.slice(0, -1)) {
    assert.ok(step.pct >= 38 && step.pct <= 100);
    assert.ok(step.durationMs > 0);
    assert.ok(step.waitMs >= step.durationMs);
  }
});

test("mementoView uses 2-column radial arc cards and removes obsolete slider rules", () => {
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  const css = ["tokens.css", "views.css", "sheets.css"]
    .map((f) => fs.readFileSync(path.join(rootDir, "css", f), "utf8"))
    .join("\n");
  const js = fs.readFileSync(path.join(rootDir, "js", "memento.js"), "utf8");

  const mementoStart = html.indexOf('id="mementoView"');
  const mementoEnd = html.indexOf("</section>", mementoStart);
  const mementoHtml = html.slice(mementoStart, mementoEnd);

  assert.ok(mementoHtml.includes('class="mori-skull"'));
  assert.match(mementoHtml, /class="mori-skull"[\s\S]*?width="18"[\s\S]*?height="18"/);
  assert.equal(mementoHtml.includes("mori-hourglass"), false);
  assert.equal(mementoHtml.includes("mori-brand-text"), false);
  assert.equal(mementoHtml.includes("You'll never know when the timer ends"), false);

  const brandBlock = css.match(/\.mori-brand\s*\{[\s\S]*?\}/)?.[0] || "";
  assert.match(brandBlock, /color:\s*var\(--text\)/);
  assert.match(brandBlock, /font-size:\s*clamp\(0\.8125rem,\s*3\.7vw,\s*1rem\)/);
  assert.match(brandBlock, /line-height:\s*1\.15/);
  assert.equal(css.includes(".mori-hourglass"), false);
  const skullBlock = css.match(/\.mori-skull\s*\{[\s\S]*?\}/)?.[0] || "";
  assert.match(skullBlock, /width:\s*18px/);
  assert.match(skullBlock, /height:\s*18px/);

  // 2-column grid layout with full-width Life card and radial arc classes
  const timelinesBlock = css.match(/\.mori-timelines\s*\{[\s\S]*?\}/)?.[0] || "";
  assert.match(timelinesBlock, /display:\s*grid/);
  assert.match(timelinesBlock, /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /\.mori-card\[data-scale="life"\]\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/);
  for (const cls of [
    ".mori-arc-stage",
    ".mori-arc-svg",
    ".mori-arc-track",
    ".mori-arc-fill",
    ".mori-arc-pct",
  ]) {
    assert.ok(css.includes(cls), `Expected ${cls} in CSS`);
  }

  // No obsolete slider/ribbon styles or tokens remain
  assert.equal(css.includes("mori-ribbon-"), false);
  assert.equal(js.includes("mori-ribbon-"), false);
  assert.equal(css.includes("--z-needle"), false);
});

test("getProgressArcColors maps completion percentage from mint/green through amber to crimson red", () => {
  const early = getProgressArcColors(10);
  const mid = getProgressArcColors(72);
  const late = getProgressArcColors(86);
  const critical = getProgressArcColors(96);

  // Early (10%): dominant green/mint channel
  assert.equal(early.endColor, "#4ee0ae");
  // Mid (72%): amber gold (high red & green, low blue)
  assert.equal(mid.endColor, "#eab348");
  // Late (86%): coral orange
  assert.equal(late.endColor, "#f47c55");
  // Critical (96%): rose-crimson red with stronger glow alpha
  assert.ok(critical.endColor.startsWith("#ff"));
  assert.ok(critical.glowRgba.endsWith("0.5)"));
  assert.ok(early.glowRgba.endsWith("0.22)"));
});

test("initMementoView renders radial arc SVGs, progressbar attributes, and interactive life presets", () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevStorage = globalThis.localStorage;

  globalThis.localStorage = createMemoryStorage();
  loadState();

  const fakeDoc = createFakeDom([
    "moriTimelines",
    "mementoMenuBtn",
    "mementoMenuSheet",
    "closeMementoMenuSheet",
    "moriBirthDateInput",
    "moriExpectancyInput",
    "moriBackHomeBtn",
  ]);
  globalThis.document = fakeDoc;
  globalThis.window = {
    matchMedia: () => ({ matches: true }),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
  };

  try {
    initMementoView();

    const container = fakeDoc.getElementById("moriTimelines");
    assert.equal(container.children.length, 5);
    assert.deepEqual(
      container.children.map((c) => c.dataset.scale),
      ["day", "week", "month", "year", "life"],
    );

    const [dayCard, weekCard, monthCard, yearCard, lifeCard] = container.children;
    const dayStage = dayCard.querySelector(".mori-arc-stage");
    assert.equal(dayStage.getAttribute("role"), "progressbar");
    assert.ok(dayStage.querySelector(".mori-arc-svg"));
    assert.ok(dayStage.querySelector(".mori-arc-track"));
    assert.equal(
      dayStage.querySelector(".mori-arc-fill")?.getAttribute("stroke"),
      "url(#mori-arc-grad-day)",
    );
    assert.ok(Number(dayStage.styleProps.get("--arc-length")) > 200);

    const getPeriod = (card) => card.querySelector(".mori-period-label")?.textContent;
    const getPct = (card) => card.querySelector(".mori-arc-pct")?.textContent;
    const getElapsedText = (card) => card.querySelector(".is-elapsed")?.textContent;
    const getLeftText = (card) => card.querySelector(".is-left")?.textContent;

    const initialDayPeriod = getPeriod(dayCard);
    const initialWeekPeriod = getPeriod(weekCard);
    const initialMonthPeriod = getPeriod(monthCard);
    const initialYearSnapshot = {
      title: yearCard.querySelector(".mori-card-title")?.textContent,
      period: getPeriod(yearCard),
      pct: getPct(yearCard),
      elapsed: getElapsedText(yearCard),
      left: getLeftText(yearCard),
    };
    const initialLifePct = getPct(lifeCard);

    // 1. All 7 preset buttons start unchecked on initial load
    const lifeStage = lifeCard.querySelector(".mori-arc-stage");
    const lifeStops = lifeCard.querySelectorAll(".mori-arc-stop");
    assert.equal(lifeStops.length, 3);
    const presets = lifeCard.querySelectorAll(".mori-preset-btn");
    assert.equal(presets.length, 7);
    for (const btn of presets) {
      assert.equal(btn.classList.contains("is-active"), false);
      assert.equal(btn.getAttribute("aria-pressed"), "false");
    }
    assert.notEqual(initialDayPeriod, "Lifetime");
    assert.notEqual(initialWeekPeriod, "Lifetime");
    assert.notEqual(initialMonthPeriod, "Lifetime");

    const preset10 = presets.find((b) => b.textContent === "10%");
    const preset90 = presets.find((b) => b.textContent === "90%");
    const presetNow = presets.find((b) => b.textContent === "Now");
    const presetDeath = presets.find((b) => b.textContent === "Death at any moment");
    assert.ok(preset10 && preset90 && presetNow && presetDeath);

    // 2. Pressing Now highlights Now and switches Day/Week/Month to live lifetime metrics; Year stays unchanged
    presetNow.listeners.get("click")();
    assert.equal(presetNow.classList.contains("is-active"), true);
    assert.equal(getPeriod(dayCard), "Lifetime");
    assert.equal(getPeriod(weekCard), "Lifetime");
    assert.equal(getPeriod(monthCard), "Lifetime");
    assert.match(getElapsedText(dayCard), /days? gone/);
    assert.match(getElapsedText(weekCard), /weeks? gone/);
    assert.match(getElapsedText(monthCard), /months? gone/);
    assert.equal(getPct(lifeCard), initialLifePct);
    assert.equal(getPeriod(yearCard), initialYearSnapshot.period);
    assert.equal(getPct(yearCard), initialYearSnapshot.pct);

    // Pressing Now again unhighlights it and reverts Day/Week/Month to current calendar metrics
    presetNow.listeners.get("click")();
    assert.equal(presetNow.classList.contains("is-active"), false);
    assert.equal(getPeriod(dayCard), initialDayPeriod);
    assert.equal(getPeriod(weekCard), initialWeekPeriod);
    assert.equal(getPeriod(monthCard), initialMonthPeriod);

    // 3. Pressing 10% simulates 10% lifetime across Day/Week/Month/Life while Year stays untouched
    preset10.listeners.get("click")();
    assert.equal(preset10.classList.contains("is-active"), true);
    assert.equal(lifeCard.dataset.critical, "false");
    assert.equal(lifeStops[2].getAttribute("stop-color"), getProgressArcColors(10).endColor);
    assert.equal(getPct(dayCard), "10%");
    assert.equal(getPct(weekCard), "10%");
    assert.equal(getPct(monthCard), "10%");
    assert.equal(getPct(lifeCard), "10%");
    assert.equal(getElapsedText(dayCard), `${(2922).toLocaleString()} days gone`);
    assert.equal(getLeftText(dayCard), `${(26298).toLocaleString()} days left`);
    assert.equal(getElapsedText(weekCard), `${(417).toLocaleString()} weeks gone`);
    assert.equal(getLeftText(weekCard), `${(3757).toLocaleString()} weeks left`);
    assert.equal(getElapsedText(monthCard), `${(96).toLocaleString()} months gone`);
    assert.equal(getLeftText(monthCard), `${(864).toLocaleString()} months left`);
    assert.equal(getPeriod(yearCard), initialYearSnapshot.period);
    assert.equal(getElapsedText(yearCard), initialYearSnapshot.elapsed);

    // Pressing 10% again unhighlights it and returns to live current metrics
    preset10.listeners.get("click")();
    assert.equal(preset10.classList.contains("is-active"), false);
    assert.equal(getPeriod(dayCard), initialDayPeriod);
    assert.equal(getPct(lifeCard), initialLifePct);

    // 4. Switching directly to 90% triggers critical state & alert stops
    preset90.listeners.get("click")();
    assert.equal(preset90.classList.contains("is-active"), true);
    assert.equal(lifeCard.dataset.critical, "true");
    assert.equal(lifeStage.getAttribute("aria-valuenow"), "90");
    assert.equal(lifeStops[2].getAttribute("stop-color"), getProgressArcColors(90).endColor);
    assert.equal(lifeStage.dataset.empty, "false");

    // 5. Death at any moment clears lifetime metrics on Day/Week/Month immediately and resets unchecked
    let scheduledDeathReset = null;
    globalThis.window.setTimeout = (fn) => {
      scheduledDeathReset = fn;
      return 1;
    };
    presetDeath.listeners.get("click")();
    assert.equal(presetDeath.classList.contains("is-active"), true);
    assert.equal(getPeriod(dayCard), initialDayPeriod);
    assert.equal(getPeriod(weekCard), initialWeekPeriod);
    assert.equal(getPeriod(monthCard), initialMonthPeriod);
    assert.equal(getPeriod(yearCard), initialYearSnapshot.period);
    assert.ok(typeof scheduledDeathReset === "function");
    scheduledDeathReset();
    for (const btn of presets) {
      assert.equal(btn.classList.contains("is-active"), false);
    }
    assert.equal(getPct(lifeCard), initialLifePct);

    // 6. Changing #moriBirthDateInput persists exact birthday and re-renders Life metrics
    const birthInput = fakeDoc.getElementById("moriBirthDateInput");
    assert.equal(birthInput.value, "1996-01-01");
    birthInput.value = "2006-06-15";
    birthInput.listeners.get("change")();
    assert.equal(getElapsedText(lifeCard), "20 years gone");

    activateMementoView();
    deactivateMementoView();
  } finally {
    deactivateMementoView();
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.localStorage = prevStorage;
  }
});
