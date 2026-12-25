import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  activateCardHistoryView,
  activateCardsFocusView,
  activateCardsOverviewView,
  buildCardsOverviewHTML,
  deactivateCardsView,
  initCardsView,
} from "../js/cards.js";
import { CARDS_STORAGE_KEY } from "../js/constants.js";
import { renderCardHistoryTrackerHTML } from "../js/habits.js";
import { initCardSheet, openEditCardSheet } from "../js/sheets/cardSheet.js";
import { initModalSheets } from "../js/sheets/modalSheets.js";
import { closeAllTrays } from "../js/sheets/trayManager.js";
import {
  createCard,
  deleteCard,
  exportState,
  getCardById,
  getCards,
  importState,
  isCardDoneOnDate,
  loadState,
  setActiveWorkspace,
  toggleCardDone,
  updateCard,
} from "../js/store.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  let failKey = null;
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      if (failKey && key === failKey) throw new Error("quota exceeded");
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    setFailKey(key) {
      failKey = key;
    },
  };
}

function resetStore(initial = {}) {
  const storage = createMemoryStorage(initial);
  globalThis.localStorage = storage;
  setActiveWorkspace(null);
  loadState();
  return storage;
}

test("cards CRUD, habit-style done map, backup compatibility, and write-error rollback", () => {
  let storage = resetStore({
    [CARDS_STORAGE_KEY]: JSON.stringify([
      {
        id: "c1",
        title: "  Read\nbook  ",
        description: "Line 1\nLine 2",
        createdDate: "2026-12-25",
        done: { "2026-12-25": true, "bad-date": true, "2026-12-24": false },
      },
      { id: "c1", title: "Duplicate id card", createdDate: "2026-12-25" },
      { id: "c2", title: "   " },
    ]),
  });

  assert.equal(getCards().length, 2);
  assert.equal(getCards()[0].title, "Read book");
  assert.equal(getCards()[0].description, "Line 1\nLine 2");
  assert.equal(getCards()[0].createdDate, "2026-12-25");
  assert.deepEqual(getCards()[0].done, { "2026-12-25": true });
  assert.equal(isCardDoneOnDate(getCards()[0], "2026-12-25"), true);
  assert.notEqual(getCards()[0].id, getCards()[1].id);

  storage = resetStore();
  assert.equal(createCard({ title: "   " }).ok, false);
  const dec25Ms = new Date(2026, 11, 25, 10, 0, 0, 0).getTime();
  const created = createCard(
    { title: "Deep Work", description: "Focus block" },
    dec25Ms,
  );
  assert.equal(created.ok, true);
  assert.equal(created.card.createdDate, "2026-12-25");
  assert.deepEqual(created.card.done, {});
  assert.equal(isCardDoneOnDate(created.card, "2026-12-25"), false);

  assert.equal(updateCard(created.card.id, { title: "   " }).ok, false);
  assert.equal(
    updateCard(created.card.id, { title: "Deep Focus", description: "90m" }).ok,
    true,
  );
  assert.equal(getCardById(created.card.id).title, "Deep Focus");
  assert.equal(getCardById(created.card.id).description, "90m");

  const toggledOn = toggleCardDone(
    created.card.id,
    undefined,
    new Date(2026, 11, 25, 11, 0, 0, 0).getTime(),
  );
  assert.equal(toggledOn.completed, true);
  assert.deepEqual(getCardById(created.card.id).done, { "2026-12-25": true });

  const backup = exportState();
  assert.equal(backup.cards.length, 1);
  assert.deepEqual(backup.cards[0].done, { "2026-12-25": true });

  // Backup without `cards` clears cards cleanly without crashing.
  const { cards: _omitted, ...legacyBackup } = backup;
  assert.equal(importState(legacyBackup).ok, true);
  assert.equal(getCards().length, 0);

  // Restoring full backup brings back cards + createdDate + done map.
  assert.equal(importState(backup).ok, true);
  assert.equal(getCards().length, 1);
  assert.equal(isCardDoneOnDate(getCards()[0], "2026-12-25"), true);

  // Write failure rolls back in-memory mutations.
  storage.setFailKey(CARDS_STORAGE_KEY);
  assert.equal(createCard({ title: "Rollback" }).ok, false);
  assert.equal(getCards().length, 1);
  assert.equal(updateCard(created.card.id, { title: "Fail" }).ok, false);
  assert.equal(getCardById(created.card.id).title, "Deep Focus");
  assert.equal(deleteCard(created.card.id).ok, false);
  assert.equal(getCards().length, 1);

  storage.setFailKey(null);
  assert.equal(deleteCard(created.card.id).ok, true);
  assert.equal(getCards().length, 0);
});

test("cards reset naturally on new calendar dates and renderCardHistoryTrackerHTML stays read-only & neutral before createdDate", () => {
  resetStore();
  const dec25Ms = new Date(2026, 11, 25, 23, 59, 0, 0).getTime();
  const c1 = createCard({ title: "Hydrate", description: "Water" }, dec25Ms).card;
  toggleCardDone(c1.id, true, dec25Ms);

  assert.equal(isCardDoneOnDate(getCardById(c1.id), "2026-12-25"), true);
  // On Dec 26, no snapshot rollover is needed: Dec 26 starts undone while Dec 25 remains recorded.
  assert.equal(isCardDoneOnDate(getCardById(c1.id), "2026-12-26"), false);

  const html = renderCardHistoryTrackerHTML(
    getCardById(c1.id),
    new Date(2026, 11, 26, 9, 0, 0, 0),
  );
  // Strictly non-editable: no interactive <button> or data-habit-toggle attributes.
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /data-habit-toggle=/);
  assert.match(html, /is-readonly/);

  // Days before createdDate (e.g. Dec 24) stay neutral (`is-precreate`, not missed/active).
  assert.match(html, /2026-12-24: Before creation/);
  assert.match(html, /2026-12-25: Done/);
  assert.match(html, /2026-12-26: Unset/);
  assert.match(html, /2026-12-27: Future date/);

  // Only shows Done pill + streak pill (no skipped / won't do pills).
  assert.match(html, /1 done/);
  assert.match(html, /1 day streak/);
  assert.doesNotMatch(html, /skipped/);
  assert.doesNotMatch(html, /won't do/);
});

test("buildCardsOverviewHTML renders date-scoped done states, escaped titles/descriptions, and empty state", () => {
  assert.match(buildCardsOverviewHTML([], "2026-12-25"), /No cards yet/);
  const overviewHtml = buildCardsOverviewHTML(
    [
      {
        id: "1",
        title: "Alpha <1>",
        description: "Desc & more",
        createdDate: "2026-12-25",
        done: { "2026-12-25": true },
      },
      {
        id: "2",
        title: "Beta",
        description: "",
        createdDate: "2026-12-25",
        done: {},
      },
    ],
    "2026-12-25",
  );
  assert.match(overviewHtml, /Alpha &lt;1&gt;/);
  assert.match(overviewHtml, /Desc &amp; more/);
  assert.match(overviewHtml, /cards-item is-completed/);
  assert.match(overviewHtml, /cards-item-done-badge">Done</);

  const nextDayHtml = buildCardsOverviewHTML(
    [
      {
        id: "1",
        title: "Alpha",
        description: "",
        createdDate: "2026-12-25",
        done: { "2026-12-25": true },
      },
    ],
    "2026-12-26",
  );
  assert.doesNotMatch(nextDayHtml, /cards-item is-completed/);
  assert.doesNotMatch(nextDayHtml, /cards-item-done-badge">Done</);
});

test("index.html wires Cards menu option, overview/focus/card-history sections, and focus actions menu", () => {
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  for (const id of [
    "menuCardsBtn",
    "cardsView",
    "cardsOverviewPanel",
    "cardsBackBtn",
    "cardsAddBtn",
    "cardsOverviewProgressBar",
    "cardsOverviewProgressText",
    "cardsContainer",
    "cardsFocusPanel",
    "cardsFocusBackBtn",
    "cardsFocusMenuBtn",
    "cardsFocusProgressBar",
    "cardsFocusProgressText",
    "cardsFocusTitle",
    "cardsFocusDesc",
    "cardsPrevBtn",
    "cardsNextBtn",
    "cardsDoneBtn",
    "cardHistoryView",
    "cardHistoryBackBtn",
    "cardHistoryHeading",
    "cardHistoryContainer",
    "cardActionsSheet",
    "cardActionEditBtn",
    "cardActionHistoryBtn",
    "cardActionDeleteBtn",
    "cardFormSheet",
    "cardFormTitleBtn",
    "cardFormDescBtn",
    "saveCardFormBtn",
  ]) {
    assert.ok(html.includes(`id="${id}"`), `Missing #${id} in index.html`);
  }

  // Overview History page and header button were replaced by per-card History menu item.
  assert.equal(html.includes('id="cardsHistoryBtn"'), false);
  assert.equal(html.includes('id="cardsHistoryView"'), false);

  // History appears directly below Edit card (above Delete card) in #cardActionsSheet.
  const actionsSheet = html.slice(
    html.indexOf('id="cardActionsSheet"'),
    html.indexOf("<!-- Add / Edit Routine Card Tray"),
  );
  const editIdx = actionsSheet.indexOf('id="cardActionEditBtn"');
  const historyIdx = actionsSheet.indexOf('id="cardActionHistoryBtn"');
  const deleteIdx = actionsSheet.indexOf('id="cardActionDeleteBtn"');
  assert.ok(editIdx > 0 && editIdx < historyIdx && historyIdx < deleteIdx);
  assert.match(actionsSheet, /id="cardActionHistoryBtn"[\s\S]*?>\s*<span>History<\/span>/);

  // Overview cards start from the top (left-aligned) while Focus Mode centers text vertically & horizontally.
  const css = fs
    .readdirSync(path.join(rootDir, "css"))
    .filter((f) => f.endsWith(".css"))
    .map((f) => fs.readFileSync(path.join(rootDir, "css", f), "utf8"))
    .join("\n");
  const stageBlock = css.match(/\.cards-stage\s*\{[\s\S]*?\}/)?.[0] || "";
  const focusStageBlock = css.match(/\.cards-stage\.is-focus\s*\{[\s\S]*?\}/)?.[0] || "";
  const focusCenterBlock = css.match(/\.cards-focus-center\s*\{[\s\S]*?\}/)?.[0] || "";
  const focusTitleBlock = css.match(/\.cards-focus-title\s*\{[\s\S]*?\}/)?.[0] || "";
  const focusDescBlock = css.match(/\.cards-focus-desc\s*\{[\s\S]*?\}/)?.[0] || "";
  assert.match(stageBlock, /justify-content:\s*flex-start/);
  assert.match(stageBlock, /align-items:\s*stretch/);
  assert.match(stageBlock, /text-align:\s*left/);
  assert.match(focusStageBlock, /justify-content:\s*center/);
  assert.match(focusStageBlock, /align-items:\s*center/);
  assert.match(focusCenterBlock, /text-align:\s*center/);
  assert.match(focusTitleBlock, /text-align:\s*center/);
  assert.match(focusDescBlock, /text-align:\s*center/);

  // Card titles & colors align with main todo page list (.task-title / --text / --text-done)
  const cardTitleBlock = css.match(/^\.cards-item-title\s*\{[\s\S]*?\}/m)?.[0] || "";
  assert.match(css, /--text-2xl:\s*1\.25rem;/);
  assert.match(cardTitleBlock, /font-size:\s*var\(--text-2xl\)/);
  assert.match(cardTitleBlock, /color:\s*var\(--text\)/);
  assert.match(css, /\.habit-chain-node\.is-readonly/);
  assert.doesNotMatch(css, /#e4e4e7/);
});

test("cardsView lifecycle handles overview progress, focus mode navigation/toggles, history, and card edit sheet", async () => {
  const storage = resetStore();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHTMLElement = globalThis.HTMLElement;
  globalThis.HTMLElement = class {};

  const makeEl = () => {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    return {
      textContent: "",
      innerHTML: "",
      disabled: false,
      style: {},
      classList: {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        toggle: (n, force) => {
          if (force === undefined) {
            if (classes.has(n)) classes.delete(n);
            else classes.add(n);
          } else if (force) classes.add(n);
          else classes.delete(n);
        },
        contains: (n) => classes.has(n),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      removeAttribute: (k) => attrs.delete(k),
      hasAttribute: (k) => attrs.has(k),
      closest: () => null,
      focus: () => {},
      addEventListener: (ev, fn) => listeners.set(ev, fn),
      dispatch: (ev, payload) => listeners.get(ev)?.(payload),
      querySelector: () => makeEl(),
    };
  };

  const docListeners = new Map();
  const elements = new Map([
    ["cardsOverviewPanel", makeEl()],
    ["cardsFocusPanel", makeEl()],
    ["cardsBackBtn", makeEl()],
    ["cardsAddBtn", makeEl()],
    ["cardsOverviewProgressBar", makeEl()],
    ["cardsOverviewProgressText", makeEl()],
    ["cardsContainer", makeEl()],
    ["cardsFocusBackBtn", makeEl()],
    ["cardsFocusMenuBtn", makeEl()],
    ["cardsFocusProgressBar", makeEl()],
    ["cardsFocusProgressText", makeEl()],
    ["cardsFocusTitle", makeEl()],
    ["cardsFocusDesc", makeEl()],
    ["cardsPrevBtn", makeEl()],
    ["cardsNextBtn", makeEl()],
    ["cardsDoneBtn", makeEl()],
    ["cardHistoryBackBtn", makeEl()],
    ["cardHistoryHeading", makeEl()],
    ["cardHistoryContainer", makeEl()],
    ["cardActionsSheet", makeEl()],
    ["closeCardActionsSheet", makeEl()],
    ["cardActionEditBtn", makeEl()],
    ["cardActionHistoryBtn", makeEl()],
    ["cardActionDeleteBtn", makeEl()],
    ["cardFormSheet", makeEl()],
    ["closeCardFormSheet", makeEl()],
    ["cardFormSheetTitle", makeEl()],
    ["saveCardFormBtn", makeEl()],
    ["cardFormTitleBtn", makeEl()],
    ["cardFormTitlePreview", makeEl()],
    ["cardFormTitleCount", makeEl()],
    ["cardFormDescBtn", makeEl()],
    ["cardFormDescPreview", makeEl()],
    ["cardFormDescCount", makeEl()],
    ["confirmSheet", makeEl()],
    ["confirmOkBtn", makeEl()],
    ["confirmCancelBtn", makeEl()],
    ["confirmMsg", makeEl()],
    ["textPopoutSheet", makeEl()],
    ["textPopoutCancelBtn", makeEl()],
    ["textPopoutDoneBtn", makeEl()],
    ["textPopoutInput", makeEl()],
    ["toast", makeEl()],
  ]);
  elements.get("cardActionsSheet").classList.add("hidden");
  elements.get("cardFormSheet").classList.add("hidden");
  elements.get("confirmSheet").classList.add("hidden");
  elements.get("textPopoutSheet").classList.add("hidden");

  globalThis.document = {
    hidden: false,
    activeElement: null,
    getElementById: (id) => elements.get(id) || null,
    querySelector: () => null,
    addEventListener: (ev, fn) => docListeners.set(ev, fn),
  };
  globalThis.window = {
    addEventListener: () => {},
  };

  const navigated = [];
  let changedCalls = 0;

  try {
    const todayMs = Date.now();
    const c1 = createCard({ title: "Card One", description: "First desc" }, todayMs).card;
    const c2 = createCard({ title: "Card Two", description: "" }, todayMs).card;

    initModalSheets();
    initCardSheet(() => {
      changedCalls += 1;
    });
    initCardsView({
      onNavigate: (hash) => navigated.push(hash),
      onCardsChanged: () => {
        changedCalls += 1;
      },
    });

    activateCardsOverviewView();
    assert.equal(elements.get("cardsOverviewPanel").classList.contains("hidden"), false);
    assert.equal(elements.get("cardsFocusPanel").classList.contains("hidden"), true);
    assert.equal(elements.get("cardsOverviewProgressText").textContent, "0/2");
    assert.equal(elements.get("cardsOverviewProgressBar").style.width, "0%");

    // Clicking first card navigates to Focus Mode.
    assert.equal(activateCardsFocusView(c1.id), true);
    assert.equal(elements.get("cardsOverviewPanel").classList.contains("hidden"), true);
    assert.equal(elements.get("cardsFocusPanel").classList.contains("hidden"), false);
    assert.equal(elements.get("cardsFocusProgressText").textContent, "1/2");
    assert.equal(elements.get("cardsFocusProgressBar").style.width, "50%");
    assert.equal(elements.get("cardsFocusTitle").textContent, "Card One");
    assert.equal(elements.get("cardsFocusDesc").textContent, "First desc");
    assert.equal(elements.get("cardsFocusDesc").classList.contains("hidden"), false);
    assert.equal(elements.get("cardsPrevBtn").disabled, true);
    assert.equal(elements.get("cardsNextBtn").textContent, "Next");
    assert.equal(elements.get("cardsDoneBtn").textContent, "Done");

    // Toggling Done marks card done for today and updates button + stats callback.
    elements.get("cardsDoneBtn").dispatch("click");
    assert.equal(Object.keys(getCardById(c1.id).done).length, 1);
    assert.equal(isCardDoneOnDate(getCardById(c1.id)), true);
    assert.equal(elements.get("cardsDoneBtn").textContent, "Undo");
    assert.equal(elements.get("cardsDoneBtn").classList.contains("is-completed"), true);
    assert.ok(changedCalls >= 1);

    // Card History preserves static "History" heading without displaying the card's title.
    elements.get("cardActionHistoryBtn").dispatch("click");
    assert.equal(navigated.at(-1), `#card-history=${c1.id}`);
    assert.equal(activateCardHistoryView(c1.id), true);
    assert.notEqual(elements.get("cardHistoryHeading").textContent, "Card One");
    assert.doesNotMatch(elements.get("cardHistoryContainer").innerHTML, /Card One/);
    assert.match(elements.get("cardHistoryContainer").innerHTML, /1 done/);
    assert.doesNotMatch(elements.get("cardHistoryContainer").innerHTML, /<button\b/i);
    elements.get("cardHistoryBackBtn").dispatch("click");
    assert.equal(navigated.at(-1), `#cards-focus=${c1.id}`);
    assert.equal(activateCardsFocusView(c1.id), true);

    // Next navigates to Card Two (last card -> Finish, empty desc hidden).
    elements.get("cardsNextBtn").dispatch("click");
    assert.equal(navigated.at(-1), `#cards-focus=${c2.id}`);
    assert.equal(activateCardsFocusView(c2.id), true);
    assert.equal(elements.get("cardsFocusProgressText").textContent, "2/2");
    assert.equal(elements.get("cardsFocusProgressBar").style.width, "100%");
    assert.equal(elements.get("cardsFocusDesc").classList.contains("hidden"), true);
    assert.equal(elements.get("cardsPrevBtn").disabled, false);
    assert.equal(elements.get("cardsNextBtn").textContent, "Finish");

    // Finish on last card navigates back to overview.
    elements.get("cardsNextBtn").dispatch("click");
    assert.equal(navigated.at(-1), "#cards");

    // Overview now reflects 1/2 completed.
    activateCardsOverviewView();
    assert.equal(elements.get("cardsOverviewProgressText").textContent, "1/2");
    assert.equal(elements.get("cardsOverviewProgressBar").style.width, "50%");

    // Edit card sheet prefills existing title & description and saves updates.
    assert.equal(openEditCardSheet(c1.id), true);
    assert.equal(elements.get("cardFormSheet").classList.contains("hidden"), false);
    assert.equal(elements.get("cardFormSheetTitle").textContent, "Edit card");
    assert.equal(elements.get("cardFormTitlePreview").textContent, "Card One");
    assert.equal(elements.get("cardFormDescPreview").textContent, "First desc");
    elements.get("saveCardFormBtn").dispatch("click");
    assert.equal(elements.get("cardFormSheet").classList.contains("hidden"), true);

    // Delete card via #cardActionDeleteBtn + #confirmOkBtn works end-to-end.
    assert.equal(activateCardsFocusView(c1.id), true);
    elements.get("cardsFocusMenuBtn").dispatch("click");
    assert.equal(elements.get("cardActionsSheet").classList.contains("hidden"), false);
    elements.get("cardActionDeleteBtn").dispatch("click");
    assert.equal(elements.get("cardActionsSheet").classList.contains("hidden"), true);
    assert.equal(elements.get("confirmSheet").classList.contains("hidden"), false);
    elements.get("confirmOkBtn").dispatch("click");
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(getCardById(c1.id), null);
    assert.equal(getCards().length, 1);
    assert.equal(elements.get("toast").textContent, "Card deleted");
    assert.equal(navigated.at(-1), "#cards");

    deactivateCardsView();
    assert.ok(storage.getItem(CARDS_STORAGE_KEY));
  } finally {
    closeAllTrays();
    deactivateCardsView();
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.HTMLElement = prevHTMLElement;
  }
});
