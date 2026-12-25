import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MEMENTO_BOUNDS } from "../js/constants.js";
import {
  MEMENTO_SCALES,
  generateOmenSequence,
  getDayPeriod,
  getDaysInMonth,
  getLiveLifePct,
  getYearSnapshot,
  parseBoundedIntInput,
} from "../js/memento.js";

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
  assert.equal(day.periodText, "Afternoon");
  assert.equal(byId.day.getSlots(config, sample), 24);

  const week = byId.week.compute(sample, config, yearSnapshot);
  assert.equal(week.periodText, "Thursday");
  assert.equal(week.elapsedParts[0].num, 3);
  assert.equal(byId.week.getSlots(config, sample), 7);

  const month = byId.month.compute(sample, config, yearSnapshot);
  assert.equal(month.periodText, "Day 1");
  assert.equal(month.elapsedParts[0].num, 0);
  assert.equal(byId.month.getSlots(config, sample), 31);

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

test("mementoView header uses an explicit-sized skull icon and capitalized white header text", () => {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  const css = ["tokens.css", "views.css"]
    .map((f) => fs.readFileSync(path.join(rootDir, "css", f), "utf8"))
    .join("\n");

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
});
