import assert from "node:assert/strict";
import test from "node:test";
import {
  esc,
  formatDurationLabel,
  normalizeMultiline,
  normalizeSingleLine,
  pad2,
  parseLocalInput,
  rangeLabel,
  shiftDay,
  syncFieldPreview,
  toDayStr,
  toLocalInput,
  validateParentAgainstSubtasks,
  validateStartEnd,
  validateSubtaskAgainstParent,
} from "../js/utils.js";

test("esc escapes HTML special characters", () => {
  assert.equal(
    esc(`<script>"a" & 'b'</script>`),
    "&lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;/script&gt;",
  );
  assert.equal(esc(null), "");
});

test("normalizeSingleLine strips line breaks, trims, and clamps length", () => {
  assert.equal(normalizeSingleLine("  Hello\r\nworld  ", 20), "Hello world");
  assert.equal(normalizeSingleLine("abcdef", 4), "abcd");
});

test("normalizeMultiline preserves newlines, trims, and clamps length", () => {
  assert.equal(normalizeMultiline("  line1\nline2  ", 20), "line1\nline2");
  assert.equal(normalizeMultiline("123456", 3), "123");
});

test("parseLocalInput strictly validates YYYY-MM-DDTHH:mm without rollover", () => {
  const ms = parseLocalInput("2026-05-15T14:30");
  assert.equal(typeof ms, "number");
  assert.equal(toLocalInput(ms), "2026-05-15T14:30");

  assert.equal(parseLocalInput(""), null);
  assert.equal(parseLocalInput("2026-05-15"), null);
  assert.equal(parseLocalInput("2026-02-31T10:00"), null);
  assert.equal(parseLocalInput("2026-13-01T10:00"), null);
  assert.equal(parseLocalInput("2026-01-01T24:00"), null);
  assert.equal(parseLocalInput("not-a-date"), null);
});

test("shiftDay shifts local calendar days accurately", () => {
  assert.equal(shiftDay("2026-02-28", 1), "2026-03-01");
  assert.equal(shiftDay("2026-03-01", -1), "2026-02-28");
  assert.equal(toDayStr(parseLocalInput("2026-12-21T02:00")), "2026-12-21");
});

test("formatDurationLabel formats minutes, hours, and days", () => {
  const base = parseLocalInput("2026-05-15T10:00");
  assert.equal(formatDurationLabel(base, base + 60000), "1 min");
  assert.equal(formatDurationLabel(base, base + 45 * 60000), "45 mins");
  assert.equal(formatDurationLabel(base, base + 60 * 60000), "1 hr");
  assert.equal(formatDurationLabel(base, base + 90 * 60000), "1h 30m");
  assert.equal(formatDurationLabel(base, base + 24 * 60 * 60000), "1 day");
  assert.equal(formatDurationLabel(base, base + 26 * 60 * 60000), "1d 2h");
});

test("rangeLabel handles empty and invalid schedule strings gracefully", () => {
  assert.equal(rangeLabel({}), "No planned dates");
  assert.equal(
    rangeLabel({ startDue: "bad", endDue: "2026-02-31T00:00" }),
    "No planned dates",
  );
  const label = rangeLabel({
    startDue: "2026-05-15T10:00",
    endDue: "2026-05-15T12:00",
  });
  assert.ok(!label.includes("Invalid"));
});

test("validateStartEnd requires end >= start when both set", () => {
  assert.equal(validateStartEnd("", "").valid, true);
  assert.equal(
    validateStartEnd("2026-05-15T10:00", "2026-05-15T10:00").valid,
    true,
  );
  assert.equal(
    validateStartEnd("2026-05-15T12:00", "2026-05-15T10:00").valid,
    false,
  );
});

test("validateSubtaskAgainstParent enforces parent bounds", () => {
  const parent = {
    startDue: "2026-05-15T09:00",
    endDue: "2026-05-15T17:00",
  };
  assert.equal(
    validateSubtaskAgainstParent(parent, "2026-05-15T10:00", "2026-05-15T12:00")
      .valid,
    true,
  );
  assert.equal(
    validateSubtaskAgainstParent(parent, "2026-05-15T08:00", "2026-05-15T12:00")
      .valid,
    false,
  );
  assert.equal(
    validateSubtaskAgainstParent(parent, "2026-05-15T10:00", "2026-05-15T18:00")
      .valid,
    false,
  );
});

test("validateParentAgainstSubtasks prevents tightening outside existing subtasks", () => {
  const subs = [
    {
      title: "Draft",
      startDue: "2026-05-15T10:00",
      endDue: "2026-05-15T15:00",
    },
  ];
  assert.equal(
    validateParentAgainstSubtasks("2026-05-15T09:00", "2026-05-15T16:00", subs)
      .valid,
    true,
  );
  const res = validateParentAgainstSubtasks(
    "2026-05-15T11:00",
    "2026-05-15T16:00",
    subs,
  );
  assert.equal(res.valid, false);
  assert.match(res.message, /Draft/);
});

test("pad2 and syncFieldPreview format padded numbers and field previews consistently", () => {
  assert.equal(pad2(0), "00");
  assert.equal(pad2(7), "07");
  assert.equal(pad2(12), "12");

  const makeClassList = () => {
    const set = new Set();
    return {
      add: (...c) => c.forEach((x) => set.add(x)),
      remove: (...c) => c.forEach((x) => set.delete(x)),
      toggle: (c, force) => (force ? set.add(c) : set.delete(c)),
      contains: (c) => set.has(c),
    };
  };
  const previewEl = { textContent: "", classList: makeClassList() };
  const countEl = { textContent: "", classList: makeClassList() };

  syncFieldPreview(previewEl, countEl, "   ", "Placeholder", 10);
  assert.equal(previewEl.textContent, "Placeholder");
  assert.equal(previewEl.classList.contains("empty-val"), true);
  assert.equal(countEl.textContent, "3 / 10");

  syncFieldPreview(previewEl, countEl, "Hello!", "Placeholder", 10);
  assert.equal(previewEl.textContent, "Hello!");
  assert.equal(previewEl.classList.contains("empty-val"), false);
  assert.equal(countEl.textContent, "6 / 10");
  assert.equal(countEl.classList.contains("near"), false);

  syncFieldPreview(previewEl, countEl, "1234567890", "Placeholder", 10);
  assert.equal(countEl.classList.contains("full"), true);
});
