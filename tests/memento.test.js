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
  getLiveLifePct,
  getYearSnapshot,
  initMementoView,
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
      textContent: "",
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
    { birthYear: 2050, lifeExpectancy: 80 },
    yearSnapshot,
  );
  assert.equal(futureBirth, 0);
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
  assert.match(
    mementoHtml,
    /<span class="mori-brand-text"\s*>\s*You'll never know when the timer ends\s*<\/span\s*>/,
  );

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
    "moriBirthYearInput",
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

    const dayCard = container.children[0];
    const dayStage = dayCard.querySelector(".mori-arc-stage");
    assert.equal(dayStage.getAttribute("role"), "progressbar");
    assert.ok(dayStage.querySelector(".mori-arc-svg"));
    assert.ok(dayStage.querySelector(".mori-arc-track"));
    assert.equal(
      dayStage.querySelector(".mori-arc-fill")?.getAttribute("stroke"),
      "url(#mori-arc-grad-day)",
    );
    assert.ok(Number(dayStage.styleProps.get("--arc-length")) > 200);

    // Life card has 7 preset buttons and switches to alert gradient at >= 90%
    const lifeCard = container.children[4];
    const lifeStage = lifeCard.querySelector(".mori-arc-stage");
    const lifeFill = lifeCard.querySelector(".mori-arc-fill");
    const presets = lifeCard.querySelectorAll(".mori-preset-btn");
    assert.equal(presets.length, 7);

    const preset90 = presets.find((b) => b.textContent === "90%");
    const presetNow = presets.find((b) => b.textContent === "Now");
    assert.ok(preset90 && presetNow);

    preset90.listeners.get("click")();
    assert.equal(lifeCard.dataset.critical, "true");
    assert.equal(lifeStage.getAttribute("aria-valuenow"), "90");
    assert.equal(lifeFill.getAttribute("stroke"), "url(#mori-arc-grad-life-alert)");
    assert.equal(lifeStage.dataset.empty, "false");

    presetNow.listeners.get("click")();
    assert.equal(lifeCard.dataset.critical, "false");
    assert.equal(lifeFill.getAttribute("stroke"), "url(#mori-arc-grad-life)");

    activateMementoView();
    deactivateMementoView();
  } finally {
    deactivateMementoView();
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.localStorage = prevStorage;
  }
});
