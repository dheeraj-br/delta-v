import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildDetailCommentsHTML,
  buildTimeCompareHTML,
  renderDetailNavButtons,
  renderDetailStatus,
  renderDetailTime,
} from "../js/app.js";
import {
  DEFAULT_MENU_ITEM_ORDER,
  UNCATEGORIZED_ID,
} from "../js/constants.js";
import { initHomeTilesDragManager } from "../js/dragManager.js";
import { dateLabel, parseLocalInput } from "../js/utils.js";
import {
  renderArchivedCategoriesList,
  renderArchivedWorkspaceList,
  renderTaskList,
  renderWorkspaceList,
} from "../js/renderer.js";
import {
  initCategoryManager,
  openCategoryManager,
  renderCategoryChips,
} from "../js/sheets/categorySheet.js";
import {
  initModalSheets,
  openTextPopoutSheet,
} from "../js/sheets/modalSheets.js";
import {
  initTaskSheets,
  openAddSubtaskSheet,
  openAddTaskSheet,
} from "../js/sheets/taskSheet.js";
import {
  closeAllTrays,
  closeTray,
  isTrayOpen,
  openTray,
} from "../js/sheets/trayManager.js";
import {
  addCategory,
  addComment,
  createSubtask,
  createTask,
  createWorkspace,
  cycleTaskStatus,
  getMenuOrder,
  getSubtaskById,
  getTaskById,
  loadState,
  setActiveWorkspace,
  setCategoryArchived,
  setReorderMode,
  setSubtaskStatus,
  setTaskStatus,
  setWorkspaceArchived,
} from "../js/store.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readAllCss() {
  return [
    "tokens.css",
    "base.css",
    "shell.css",
    "home.css",
    "lists.css",
    "views.css",
    "sheets.css",
  ]
    .map((file) => fs.readFileSync(path.join(rootDir, "css", file), "utf8"))
    .join("\n");
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

function makeFakeElement(extra = {}) {
  const classes = new Set();
  const attrs = new Map();
  const listeners = new Map();
  return {
    isConnected: true,
    inert: false,
    focused: false,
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
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    removeAttribute: (k) => attrs.delete(k),
    hasAttribute: (k) => attrs.has(k),
    addEventListener: (ev, fn) => listeners.set(ev, fn),
    focus: function () {
      this.focused = true;
      if (globalThis.document) {
        globalThis.document.activeElement = this;
      }
    },
    closest: () => null,
    contains: (node) => node === this,
    querySelector: () => null,
    ...extra,
  };
}

test("index.html puts Add/Reorder/Workspace actions in header, flattens utilities into main menu with icons, and removes workspaceDetailView", () => {
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");

  // Header controls on #listView
  const listViewStart = html.indexOf('id="listView"');
  const listBodyStart = html.indexOf('id="list"', listViewStart);
  const listHeaderHtml = html.slice(listViewStart, listBodyStart);

  for (const id of [
    "listBackBtn",
    "listAddBtn",
    "listArchivedBtn",
    "listReorderBtn",
    "wsRenameBtn",
    "wsArchiveBtn",
    "wsDeleteBtn",
  ]) {
    assert.ok(listHeaderHtml.includes(`id="${id}"`), `Missing #${id} in list header`);
  }
  assert.doesNotMatch(listHeaderHtml, /To-do list/);
  assert.match(listHeaderHtml, /id="listReorderBtn"[\s\S]*?aria-pressed="false"/);
  assert.match(listHeaderHtml, /id="wsArchiveBtn"[\s\S]*?<svg\b[\s\S]*?<\/svg>/);
  assert.ok(
    listHeaderHtml.indexOf('id="listAddBtn"') <
      listHeaderHtml.indexOf('id="listArchivedBtn"'),
    "Expected #listArchivedBtn next to #listAddBtn in list header",
  );

  // Old menu button/sheet, list header title/brand, utilities/add submenu sheets, and intermediate workspace detail view removed
  for (const removedId of [
    "listTitle",
    "listBrand",
    "menuBtn",
    "appMenuSheet",
    "closeAppMenuSheet",
    "appMenuReorderBtn",
    "menuAddBtn",
    "menuReorderBtn",
    "menuUtilitiesBtn",
    "utilitiesMenuSheet",
    "closeUtilitiesMenuSheet",
    "workspacesMenuBtn",
    "workspacesMenuSheet",
    "closeWorkspacesMenuSheet",
    "habitsMenuBtn",
    "habitsMenuSheet",
    "closeHabitsMenuSheet",
    "countdownsMenuBtn",
    "countdownsMenuSheet",
    "closeCountdownsMenuSheet",
    "workspaceDetailView",
    "workspaceOpenBtn",
    "workspaceRenameBtn",
    "workspaceDeleteBtn",
  ]) {
    assert.equal(html.includes(`id="${removedId}"`), false, `Unexpected #${removedId} in index.html`);
  }

  // Workspaces, Habit chains, and Countdowns headers expose direct + add buttons
  // and Workspaces header exposes Archived workspaces button
  for (const [viewId, addBtnId] of [
    ["workspacesView", "workspacesAddBtn"],
    ["habitsView", "habitsAddBtn"],
    ["countdownsView", "countdownsAddBtn"],
  ]) {
    const viewStart = html.indexOf(`id="${viewId}"`);
    const viewEnd = html.indexOf("</section>", viewStart);
    assert.ok(viewStart !== -1 && viewEnd !== -1);
    const viewHtml = html.slice(viewStart, viewEnd);
    assert.match(
      viewHtml,
      new RegExp(`id="${addBtnId}"[\\s\\S]*?<svg\\b[\\s\\S]*?<\\/svg>`),
      `Expected + SVG button #${addBtnId} inside #${viewId}`,
    );
  }
  const wsViewStart = html.indexOf('id="workspacesView"');
  const wsViewEnd = html.indexOf("</section>", wsViewStart);
  const wsViewHtml = html.slice(wsViewStart, wsViewEnd);
  assert.match(
    wsViewHtml,
    /id="workspacesArchivedBtn"[\s\S]*?<svg\b[\s\S]*?<\/svg>/,
  );
  assert.ok(html.includes('id="archivedCategoriesView"'));
  assert.ok(html.includes('id="archivedCategoriesBackBtn"'));
  assert.ok(html.includes('id="archivedCategoriesList"'));
  assert.ok(html.includes('id="archivedWorkspacesView"'));
  assert.ok(html.includes('id="archivedWorkspacesBackBtn"'));
  assert.ok(html.includes('id="archivedWorkspacesList"'));

  // #homeView directly holds all launcher tiles (including To-do list and App data), each with an icon & label
  const homeStart = html.indexOf('id="homeView"');
  const homeEndListStart = html.indexOf('id="listView"');
  assert.ok(homeStart !== -1 && homeEndListStart !== -1 && homeStart < homeEndListStart);

  const homeHtml = html.slice(homeStart, homeEndListStart);
  assert.ok(homeHtml.includes('id="homeBrand"'));
  assert.ok(homeHtml.includes('id="homeAiBtn"'));
  assert.ok(homeHtml.includes('id="homeReorderBtn"'));
  assert.ok(
    homeHtml.indexOf('id="homeAiBtn"') < homeHtml.indexOf('id="homeReorderBtn"'),
    "Expected #homeAiBtn next to #homeReorderBtn in #homeView header",
  );
  assert.ok(homeHtml.includes('id="homeTilesGrid"'));

  const expectedTiles = [
    ["menuTodoBtn", "To-do list"],
    ["menuWorkspacesBtn", "Workspaces"],
    ["menuRoutinesBtn", "Routines"],
    ["menuHabitChainsBtn", "Habit chains"],
    ["menuCountdownsBtn", "Countdowns"],
    ["menuStatsBtn", "Todo list stats"],
    ["menuMementoBtn", "Memento mori"],
    ["menuExportBtn", "Export app data"],
    ["menuImportBtn", "Import backup"],
    ["menuStorageBtn", "App data"],
  ];
  assert.equal(homeHtml.includes('id="menuReviewBtn"'), false);
  assert.equal(homeHtml.includes('data-menu-id="review"'), false);
  assert.equal(homeHtml.includes('id="menuAiKeyBtn"'), false);
  assert.equal(homeHtml.includes('data-menu-id="ai-key"'), false);
  assert.equal(homeHtml.includes('id="menuArchivedCategoriesBtn"'), false);
  assert.equal(homeHtml.includes('data-menu-id="archived-categories"'), false);

  let prevIdx = -1;
  for (const [id, label] of expectedTiles) {
    const idx = homeHtml.indexOf(`id="${id}"`);
    assert.ok(idx !== -1, `Missing #${id} in #homeView`);
    assert.ok(idx > prevIdx, `Expected #${id} after previous home tile`);
    prevIdx = idx;
    assert.match(
      homeHtml,
      new RegExp(
        `id="${id}"[\\s\\S]*?<svg\\b[\\s\\S]*?<\\/svg>[\\s\\S]*?<span class="home-tile-label">${label}<\\/span>`,
      ),
      `Expected icon before label for #${id}`,
    );
  }
});

test("renderTaskList empty prompt instructs tapping + in header", () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  const listEl = {
    innerHTML: "",
    classList: {
      toggle: () => {},
    },
  };
  renderTaskList(listEl);
  assert.match(listEl.innerHTML, /Tap <strong>\+<\/strong>/);
  assert.doesNotMatch(listEl.innerHTML, /Open <strong>⋮<\/strong>/);
});

test("trayManager manages occlusion, inert/aria-hidden, returnFocusEl transitions, and closeAllTrays cleanly", () => {
  const prevDoc = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;

  class FakeHTMLElement {}
  globalThis.HTMLElement = FakeHTMLElement;

  const makeDomEl = (extra = {}) =>
    Object.assign(new FakeHTMLElement(), makeFakeElement(extra));

  const appEl = makeDomEl();
  const menuBtn = makeDomEl();
  const sheetA = makeDomEl();
  const sheetB = makeDomEl();
  const trayA = makeDomEl({
    querySelector: (sel) => (sel === ".sheet" ? sheetA : null),
  });
  const trayB = makeDomEl({
    querySelector: (sel) => (sel === ".sheet" ? sheetB : null),
  });
  trayA.classList.add("hidden");
  trayB.classList.add("hidden");
  sheetA.contains = (node) => node === sheetA;
  sheetB.contains = (node) => node === sheetB;

  const byId = new Map([
    ["detailMenuBtn", menuBtn],
    ["itemFormSheet", trayA],
    ["textPopoutSheet", trayB],
  ]);

  globalThis.document = {
    activeElement: menuBtn,
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => (sel === ".app" ? appEl : null),
    addEventListener: () => {},
  };

  try {
    // 1. Stacked open occludes lower tray and sets inert/aria-hidden on it
    openTray("itemFormSheet");
    assert.equal(isTrayOpen("itemFormSheet"), true);
    assert.equal(trayA.classList.contains("hidden"), false);
    assert.equal(trayA.classList.contains("tray-occluded"), false);
    assert.equal(appEl.inert, true);

    openTray("textPopoutSheet");
    assert.equal(isTrayOpen("textPopoutSheet"), true);
    assert.equal(trayA.classList.contains("tray-occluded"), true);
    assert.equal(trayA.inert, true);
    assert.equal(trayA.getAttribute("aria-hidden"), "true");
    assert.equal(trayB.classList.contains("tray-occluded"), false);

    // 2. Closing upper tray restores lower tray and focuses it when trigger wasn't inside it
    closeTray("textPopoutSheet");
    assert.equal(isTrayOpen("textPopoutSheet"), false);
    assert.equal(trayA.classList.contains("tray-occluded"), false);
    assert.equal(trayA.inert, false);
    assert.equal(trayA.getAttribute("aria-hidden"), null);
    assert.equal(globalThis.document.activeElement, sheetA);

    // 3. Re-stacking and calling closeAllTrays closes everything and restores base trigger focus
    openTray("textPopoutSheet");
    let aClosed = false;
    let bClosed = false;
    closeAllTrays();
    assert.equal(isTrayOpen("itemFormSheet"), false);
    assert.equal(isTrayOpen("textPopoutSheet"), false);
    assert.equal(trayA.classList.contains("hidden"), true);
    assert.equal(trayB.classList.contains("hidden"), true);
    assert.equal(appEl.inert, false);
    assert.equal(appEl.getAttribute("aria-hidden"), null);
    assert.equal(globalThis.document.activeElement, menuBtn);

    // 4. Transitioning from outgoing tray using returnFocusEl restores focus to #detailMenuBtn
    openTray("itemFormSheet", { onClose: () => (aClosed = true) });
    closeTray("itemFormSheet");
    openTray("textPopoutSheet", {
      returnFocusEl: menuBtn,
      onClose: () => (bClosed = true),
    });
    assert.equal(aClosed, true);
    assert.equal(isTrayOpen("itemFormSheet"), false);
    assert.equal(isTrayOpen("textPopoutSheet"), true);

    closeTray("textPopoutSheet");
    assert.equal(bClosed, true);
    assert.equal(appEl.inert, false);
    assert.equal(globalThis.document.activeElement, menuBtn);
  } finally {
    closeAllTrays();
    globalThis.document = prevDoc;
    globalThis.HTMLElement = prevHTMLElement;
  }
});

test("buildDetailCommentsHTML renders top-level comments and replies newest-first across tasks, subtasks, and workspaces", () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  assert.equal(buildDetailCommentsHTML([]), "");

  // Main task & subtask
  const mainTask = createTask({ title: "Main task" }).task;
  setReorderMode(true);
  const mainSub = createSubtask(mainTask.id, { title: "Main sub" }).sub;

  const c1 = addComment({ taskId: mainTask.id, body: "First comment" }).comment;
  const c2 = addComment({ taskId: mainTask.id, body: "Second comment <script>" }).comment;
  const c3 = addComment({ taskId: mainTask.id, body: "Third comment" }).comment;
  const r1 = addComment({ taskId: mainTask.id, parentCommentId: c1.id, body: "First reply" }).comment;
  const r2 = addComment({ taskId: mainTask.id, parentCommentId: c1.id, body: "Second reply" }).comment;

  const taskHtml = buildDetailCommentsHTML(getTaskById(mainTask.id).comments, {
    newCommentId: c3.id,
    likedId: r2.id,
  });

  // Top-level comments appear newest-first: Third -> Second -> First
  const idxC3 = taskHtml.indexOf(`data-comment-id="${c3.id}"`);
  const idxC2 = taskHtml.indexOf(`data-comment-id="${c2.id}"`);
  const idxC1 = taskHtml.indexOf(`data-comment-id="${c1.id}"`);
  assert.ok(idxC3 !== -1 && idxC2 !== -1 && idxC1 !== -1);
  assert.ok(idxC3 < idxC2 && idxC2 < idxC1, "Expected top-level comments newest-first");
  assert.match(taskHtml, /Second comment &lt;script&gt;/);
  assert.match(taskHtml, new RegExp(`comment-animate-in" data-comment-id="${c3.id}"`));

  // Replies under c1 also appear newest-first: Second reply -> First reply
  const idxR2 = taskHtml.indexOf(`data-reply-id="${r2.id}"`);
  const idxR1 = taskHtml.indexOf(`data-reply-id="${r1.id}"`);
  assert.ok(idxR2 !== -1 && idxR1 !== -1);
  assert.ok(idxR2 < idxR1, "Expected replies newest-first");
  assert.match(taskHtml, new RegExp(`just-liked[\\s\\S]*?data-comment-id="${r2.id}"`));

  // Subtask comments
  const sc1 = addComment({ taskId: mainTask.id, subId: mainSub.id, body: "Sub older" }).comment;
  const sc2 = addComment({ taskId: mainTask.id, subId: mainSub.id, body: "Sub newer" }).comment;
  const subHtml = buildDetailCommentsHTML(getSubtaskById(mainTask.id, mainSub.id).sub.comments);
  assert.ok(subHtml.indexOf(`data-comment-id="${sc2.id}"`) < subHtml.indexOf(`data-comment-id="${sc1.id}"`));

  // Workspace task & subtask comments
  const ws = createWorkspace({ name: "WS" }).workspace;
  setActiveWorkspace(ws.id);
  setReorderMode(true);
  const wsTask = createTask({ title: "WS task" }).task;
  const wsSub = createSubtask(wsTask.id, { title: "WS sub" }).sub;
  const wc1 = addComment({ taskId: wsTask.id, body: "WS older" }).comment;
  const wc2 = addComment({ taskId: wsTask.id, body: "WS newer" }).comment;
  const wsHtml = buildDetailCommentsHTML(getTaskById(wsTask.id).comments);
  assert.ok(wsHtml.indexOf(`data-comment-id="${wc2.id}"`) < wsHtml.indexOf(`data-comment-id="${wc1.id}"`));

  const wsc1 = addComment({ taskId: wsTask.id, subId: wsSub.id, body: "WS sub older" }).comment;
  const wsc2 = addComment({ taskId: wsTask.id, subId: wsSub.id, body: "WS sub newer" }).comment;
  const wsSubHtml = buildDetailCommentsHTML(getSubtaskById(wsTask.id, wsSub.id).sub.comments);
  assert.ok(wsSubHtml.indexOf(`data-comment-id="${wsc2.id}"`) < wsSubHtml.indexOf(`data-comment-id="${wsc1.id}"`));

  // Composer remains below the comments list in index.html
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  const listPos = html.indexOf('id="detailCommentsList"');
  const composerPos = html.indexOf('class="comment-composer"');
  assert.ok(listPos !== -1 && composerPos !== -1 && listPos < composerPos);
});

test("all top-level view sections start hidden and .app avoids redundant bottom padding", () => {
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  const css = readAllCss();

  for (const viewId of [
    "homeView",
    "listView",
    "detailView",
    "archivedCategoriesView",
    "workspacesView",
    "archivedWorkspacesView",
    "habitsView",
    "habitsHistoryView",
    "habitDetailView",
    "countdownsView",
    "mementoView",
    "statsView",
    "reviewView",
    "aiKeyView",
    "routinesView",
    "routineHistoryView",
  ]) {
    assert.match(
      html,
      new RegExp(`<section[^>]*id="${viewId}"[^>]*class="[^"]*\\bhidden\\b`),
      `Expected #${viewId} to start hidden in index.html`,
    );
  }

  const appBlock = css.match(/\.app\s*\{[\s\S]*?\}/)?.[0] || "";
  assert.match(appBlock, /display:\s*flex/);
  assert.match(appBlock, /flex-direction:\s*column/);
  assert.match(appBlock, /padding-bottom:\s*env\(safe-area-inset-bottom\)/);
  assert.doesNotMatch(appBlock, /32px \+ env\(safe-area-inset-bottom\)/);

  const moriBlock = css.match(/\.mori-view\s*\{[\s\S]*?\}/)?.[0] || "";
  assert.match(moriBlock, /flex:\s*1/);
  assert.doesNotMatch(moriBlock, /100dvh/);

  const moriTimelinesBlock =
    css.match(/\.mori-timelines\s*\{[\s\S]*?\}/)?.[0] || "";
  assert.doesNotMatch(moriTimelinesBlock, /justify-content:\s*center/);

  const sheetBlock = css.match(/\.sheet\s*\{[\s\S]*?\}/)?.[0] || "";
  assert.doesNotMatch(sheetBlock, /max-width:\s*430px/);
  // Narrow mobile-phone frame is enforced on desktop/tablet viewports for both .app and .sheet
  assert.match(
    css,
    /@media\s*\(min-width:\s*520px\)\s*\{[\s\S]*?\.app\s*\{[^}]*max-width:\s*430px/,
  );
  assert.match(
    css,
    /@media\s*\(min-width:\s*520px\)\s*\{[\s\S]*?\.sheet\s*\{[^}]*max-width:\s*430px/,
  );
  assert.match(css, /@media\s*\(hover:\s*hover\)/);
  assert.match(css, /\.sheet-menu-item:focus-visible\s*\{[^}]*outline-offset:\s*-2px/);

  // Unified OLED pure black + ambient glow + self-hosted Inter font + consolidated reduced-motion rules.
  const manifest = JSON.parse(
    fs.readFileSync(path.join(rootDir, "manifest.webmanifest"), "utf8"),
  );
  assert.equal(manifest.background_color, "#000000");
  assert.equal(manifest.theme_color, "#000000");
  assert.match(html, /meta\s+name="theme-color"\s+content="#000000"/i);
  assert.equal(html.includes("fonts.googleapis.com"), false);
  assert.match(html, /href="\.\/fonts\/inter-latin-wght-normal\.woff2"/);
  assert.match(css, /@font-face\s*\{[\s\S]*?url\("\.\.\/fonts\/inter-latin-wght-normal\.woff2"\)/);

  const rootBlock = css.match(/:root\s*\{[\s\S]*?\}/)?.[0] || "";
  assert.match(rootBlock, /--bg:\s*#000000/);
  assert.match(rootBlock, /--ambient-glow:\s*radial-gradient/);
  assert.match(rootBlock, /--font-sans:\s*[\s\S]*?"Inter"/);
  assert.match(appBlock, /background-color:\s*var\(--bg\)/);
  assert.match(appBlock, /background-image:\s*var\(--ambient-glow\)/);

  const reducedMotionBlocks = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) || [];
  assert.equal(reducedMotionBlocks.length, 1);
});

test("detailView places status badge button next to detailMenuBtn and CSS defines exact status colors and empty pill", () => {
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  const css = readAllCss();

  const detailStart = html.indexOf('id="detailView"');
  const detailBodyStart = html.indexOf('id="detailBody"', detailStart);
  const detailHeaderHtml = html.slice(detailStart, detailBodyStart);

  const statusIdx = detailHeaderHtml.indexOf('id="detailStatusBtn"');
  const menuIdx = detailHeaderHtml.indexOf('id="detailMenuBtn"');
  assert.ok(statusIdx !== -1 && menuIdx !== -1 && statusIdx < menuIdx);
  assert.match(detailHeaderHtml, /class="detail-status-dot"/);
  assert.match(detailHeaderHtml, /id="detailStatusLabel"/);

  for (const hex of ["#2563EB", "#FACC15", "#16A34A", "#9CA3AF"]) {
    assert.ok(css.toUpperCase().includes(hex), `Expected ${hex} in css modules`);
  }
  assert.match(
    css,
    /\.detail-status-btn\.is-todo,\s*\.task-status-dot\.is-todo\s*\{\s*--status-color:\s*var\(--status-todo\);/i,
  );
  assert.match(
    css,
    /\.detail-status-btn\.is-doing,\s*\.task-status-dot\.is-doing\s*\{\s*--status-color:\s*var\(--status-doing\);/i,
  );
  assert.match(css, /\.due\.is-doing\s*\{\s*color:\s*var\(--status-doing\);/i);
  assert.match(
    css,
    /\.task-status-dot\s*\{[\s\S]*?align-self:\s*center[\s\S]*?width:\s*8px[\s\S]*?height:\s*8px[\s\S]*?border-radius:\s*50%[\s\S]*?background:\s*transparent[\s\S]*?border:\s*1\.5px solid var\(--status-color\)/,
  );
  assert.match(
    css,
    /\.item-note-dot\s*\{[\s\S]*?background:\s*transparent[\s\S]*?border:\s*1\.5px solid var\(--muted\)/,
  );
  assert.match(css, /\.item-note-dot\.has-note\s*\{[\s\S]*?border-color:\s*var\(--text\)/);
  assert.match(css, /\.item-note-dot\.no-note\s*\{[\s\S]*?border-color:\s*var\(--muted\)/);
  assert.equal(css.includes(".desc-dot"), false);
  assert.equal(css.includes(".item-note-icon"), false);
  assert.equal(css.includes(".task-status-pill"), false);
});

test("renderTaskList renders status dot then note dot (white vs muted gray) then time", () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  const futureTask = createTask({
    title: "Future task",
    startDue: "2026-12-27T15:47",
    endDue: "",
    description: "Task details",
  }).task;
  const lateTask = createTask({
    title: "Past unstarted",
    startDue: "2026-12-22T08:47",
    endDue: "",
  }).task;
  setReorderMode(true);
  const doingSub = createSubtask(futureTask.id, {
    title: "Active sub",
    startDue: "2026-12-23T11:47",
    endDue: "2026-12-25T11:47",
  }).sub;
  addComment({ taskId: futureTask.id, subId: doingSub.id, body: "Sub comment" });
  const wontSub = createSubtask(futureTask.id, {
    title: "Dropped sub",
    startDue: "2026-12-22T08:47",
    endDue: "",
  }).sub;
  const doneSub = createSubtask(futureTask.id, {
    title: "Done sub",
    startDue: "",
    endDue: "",
    status: "done",
  }).sub;
  setSubtaskStatus(futureTask.id, doingSub.id, "doing");
  setSubtaskStatus(futureTask.id, wontSub.id, "wont-do");
  setTaskStatus(lateTask.id, "todo");
  setReorderMode(false);

  const listEl = {
    innerHTML: "",
    classList: { toggle: () => {} },
  };
  const nowMs = new Date(2026, 11, 24, 11, 47, 0, 0).getTime();
  renderTaskList(listEl, nowMs);

  assert.match(listEl.innerHTML, /3 days and 4 hours left/);
  assert.match(listEl.innerHTML, /2 days and 3 hours late/);
  assert.match(listEl.innerHTML, /In progress/);
  assert.ok(listEl.innerHTML.includes(dateLabel("2026-12-22T08:47")));
  assert.match(listEl.innerHTML, /No planned dates/);
  assert.match(listEl.innerHTML, /class="task-status-dot is-todo"/);
  assert.match(listEl.innerHTML, /class="task-status-dot is-doing"/);
  assert.match(listEl.innerHTML, /class="task-status-dot is-done"/);
  assert.match(listEl.innerHTML, /class="task-status-dot is-wont-do"/);
  assert.doesNotMatch(listEl.innerHTML, /Dec 27/);

  // Footer element order: [status dot] [note dot] [time] (no svg icon)
  assert.match(
    listEl.innerHTML,
    /<div class="task-time"><span class="task-status-dot is-todo"[^>]*><\/span><span class="item-note-dot has-note"[^>]*aria-label="Has description"><\/span><span class="due">3 days and 4 hours left<\/span><\/div>/,
  );
  assert.match(
    listEl.innerHTML,
    /<div class="sub-time"><span class="task-status-dot is-doing"[^>]*><\/span><span class="item-note-dot has-note"[^>]*aria-label="Has comments"><\/span><span class="due is-doing">In progress<\/span><\/div>/,
  );
  assert.match(
    listEl.innerHTML,
    /<div class="sub-time"><span class="task-status-dot is-done"[^>]*><\/span><span class="item-note-dot no-note"[^>]*aria-label="No description or comments"><\/span><span class="due is-empty">No planned dates<\/span><\/div>/,
  );
});

test("renderDetailStatus updates detail status badge label, class, and dot color across all statuses", () => {
  const prevDoc = globalThis.document;
  const props = new Map();
  const statusBtn = makeFakeElement({
    dataset: {},
    style: {
      setProperty: (k, v) => props.set(k, v),
    },
  });
  const statusLabel = makeFakeElement({ textContent: "" });
  const byId = new Map([
    ["detailStatusBtn", statusBtn],
    ["detailStatusLabel", statusLabel],
  ]);
  globalThis.document = {
    getElementById: (id) => byId.get(id) || null,
  };

  try {
    for (const [status, expectedLabel, expectedColor] of [
      ["todo", "to-do", "#2563EB"],
      ["doing", "doing", "#FACC15"],
      ["done", "done", "#16A34A"],
      ["wont-do", "wont do", "#9CA3AF"],
    ]) {
      renderDetailStatus({ status, done: status === "done" });
      assert.equal(statusLabel.textContent, expectedLabel);
      assert.equal(props.get("--status-color"), expectedColor);
      assert.equal(statusBtn.classList.contains(`is-${status}`), true);
      assert.equal(statusBtn.dataset.status, status);
    }
  } finally {
    globalThis.document = prevDoc;
  }
});

test("renderDetailTime and renderTaskList reflect auto-added start and end dates on doing/done", () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  const task = createTask({ title: "Track me" }).task;
  const timeEl = makeFakeElement({ innerHTML: "" });
  timeEl.classList.add("hidden");

  // Initially undated: detail time stays hidden.
  renderDetailTime(timeEl, task);
  assert.equal(timeEl.classList.contains("hidden"), true);
  assert.equal(timeEl.innerHTML, "");

  // Press doing -> startDue added and detail time shows FROM.
  const t1Ms = parseLocalInput("2026-12-24T10:15");
  cycleTaskStatus(task.id, t1Ms);
  renderDetailTime(timeEl, getTaskById(task.id));
  assert.equal(timeEl.classList.contains("hidden"), false);
  assert.match(timeEl.innerHTML, /FROM/);
  assert.ok(timeEl.innerHTML.includes(dateLabel("2026-12-24T10:15")));
  assert.doesNotMatch(timeEl.innerHTML, /TO/);

  // Press done -> endDue added and detail time shows FROM, TO, and duration.
  const t2Ms = parseLocalInput("2026-12-24T11:00");
  cycleTaskStatus(task.id, t2Ms);
  renderDetailTime(timeEl, getTaskById(task.id));
  assert.match(timeEl.innerHTML, /FROM/);
  assert.match(timeEl.innerHTML, /TO/);
  assert.ok(timeEl.innerHTML.includes(dateLabel("2026-12-24T10:15")));
  assert.ok(timeEl.innerHTML.includes(dateLabel("2026-12-24T11:00")));
  assert.match(timeEl.innerHTML, /45 mins/);

  const listEl = { innerHTML: "", classList: { toggle: () => {} } };
  renderTaskList(listEl, t2Ms);
  assert.match(listEl.innerHTML, /class="task done"/);
  assert.match(listEl.innerHTML, /class="due is-done"/);

  // Detail status click handler updates both detailStatus and detailTime.
  const detailViewSource = fs.readFileSync(
    path.join(rootDir, "js", "app", "detailView.js"),
    "utf8",
  );
  assert.match(
    detailViewSource,
    /\$\("detailStatusBtn"\)\?\.addEventListener\("click"[\s\S]*?renderDetailStatus\(item\)[\s\S]*?renderDetailTime\(\$\("detailTime"\), item\)/,
  );
});

test("renderTaskList and category chips show total tasks + subtasks, limits, and duplicate-named categories separately", () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  const catA = addCategory("Focus", "#58b9dc", 4).category;
  const catB = addCategory("Focus", "#ff6b78").category;

  // Uncategorized: 1 task + 1 subtask = 2 total (unlimited).
  const uTask = createTask({ title: "Uncat main" }).task;
  setReorderMode(true);
  createSubtask(uTask.id, { title: "Uncat sub" });

  // Focus (catA, limit 4): 2 tasks + 2 subtasks = 4 total -> "4 / 4" and at limit.
  const a1 = createTask({ title: "A1", categoryId: catA.id }).task;
  createSubtask(a1.id, { title: "A1 sub 1" });
  createSubtask(a1.id, { title: "A1 sub 2" });
  createTask({ title: "A2", categoryId: catA.id });

  // Duplicate-named Focus (catB, unlimited): 1 task + 2 subtasks = 3 total -> "3".
  const b1 = createTask({ title: "B1", categoryId: catB.id }).task;
  createSubtask(b1.id, { title: "B1 sub 1" });
  createSubtask(b1.id, { title: "B1 sub 2" });
  setReorderMode(false);

  const listEl = {
    innerHTML: "",
    classList: { toggle: () => {} },
  };
  renderTaskList(listEl);

  assert.match(listEl.innerHTML, /<span class="section-count">2<\/span>/);
  assert.match(
    listEl.innerHTML,
    new RegExp(
      `data-category-id="${catA.id}"[\\s\\S]*?<span class="section-count is-at-limit">4 \\/ 4<\\/span>`,
    ),
  );
  assert.match(
    listEl.innerHTML,
    new RegExp(
      `data-category-id="${catB.id}"[\\s\\S]*?<span class="section-count">3<\\/span>`,
    ),
  );
  assert.ok(listEl.innerHTML.includes(`style="--accent:${catA.color}"`));
  assert.ok(listEl.innerHTML.includes(`style="--accent:${catB.color}"`));

  // Category chips also render combined task + subtask counts and limits.
  const chipContainer = {
    innerHTML: "",
    dataset: {},
    addEventListener: () => {},
  };
  renderCategoryChips(chipContainer, catA.id, () => {}, () => {});
  assert.match(
    chipContainer.innerHTML,
    new RegExp(`data-cat="${UNCATEGORIZED_ID}"[\\s\\S]*?<span class="cat-chip-count">2<\\/span>`),
  );
  assert.match(
    chipContainer.innerHTML,
    new RegExp(`data-cat="${catA.id}"[\\s\\S]*?<span class="cat-chip-count is-at-limit">4\\/4<\\/span>`),
  );
  assert.match(
    chipContainer.innerHTML,
    new RegExp(`data-cat="${catB.id}"[\\s\\S]*?<span class="cat-chip-count">3<\\/span>`),
  );

  // Category manager HTML in index.html includes #catLimitInput in the Add section.
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  assert.ok(html.includes('id="catLimitInput"'));
});

test("Category Manager renders Archive/Edit/Delete icons, disables all for Uncategorized, omits Archive in workspaces, and opens inline edit menu", async () => {
  const prevDoc = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevCSS = globalThis.CSS;

  class FakeHTMLElement {}
  globalThis.HTMLElement = FakeHTMLElement;
  globalThis.CSS = { escape: (s) => String(s) };
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  const customCat = addCategory("Errands", "#5ed394", 5).category;
  const t = createTask({ title: "Milk", categoryId: customCat.id }).task;
  setReorderMode(true);
  createSubtask(t.id, { title: "Oat" });
  setReorderMode(false);

  const makeBox = (extra = {}) => {
    const box = Object.assign(
      new FakeHTMLElement(),
      makeFakeElement({ style: {}, value: "", ...extra }),
    );
    box.listeners = new Map();
    box.addEventListener = (ev, fn) => box.listeners.set(ev, fn);
    return box;
  };

  const catSheet = makeBox({
    querySelector: (sel) => (sel === ".sheet" ? catSheetSheet : null),
  });
  const catSheetSheet = makeBox({ contains: () => true });
  catSheet.classList.add("hidden");

  const confirmSheet = makeBox({
    querySelector: (sel) => (sel === ".sheet" ? confirmSheetSheet : null),
  });
  const confirmSheetSheet = makeBox({ contains: () => true });
  confirmSheet.classList.add("hidden");
  const confirmMsg = makeBox({ textContent: "" });
  const confirmOkBtn = makeBox({ textContent: "Delete" });
  const confirmCancelBtn = makeBox();
  const textPopoutInput = makeBox();
  const textPopoutSheet = makeBox({
    querySelector: () => makeBox({ contains: () => true }),
  });
  textPopoutSheet.classList.add("hidden");
  const textPopoutCancelBtn = makeBox();
  const textPopoutDoneBtn = makeBox();

  const newCatColorBtn = makeBox();
  const newCatPalette = makeBox();
  const catNameInput = makeBox();
  const catLimitInput = makeBox();
  const catAddBtn = makeBox();
  const catCloseBtn = makeBox();
  const catList = makeBox({
    querySelector: () => null,
  });
  const appEl = makeBox();

  const byId = new Map([
    ["catSheet", catSheet],
    ["confirmSheet", confirmSheet],
    ["confirmMsg", confirmMsg],
    ["confirmOkBtn", confirmOkBtn],
    ["confirmCancelBtn", confirmCancelBtn],
    ["textPopoutInput", textPopoutInput],
    ["textPopoutSheet", textPopoutSheet],
    ["textPopoutCancelBtn", textPopoutCancelBtn],
    ["textPopoutDoneBtn", textPopoutDoneBtn],
    ["newCatColorBtn", newCatColorBtn],
    ["newCatPalette", newCatPalette],
    ["catNameInput", catNameInput],
    ["catLimitInput", catLimitInput],
    ["catAddBtn", catAddBtn],
    ["catCloseBtn", catCloseBtn],
    ["catList", catList],
  ]);

  globalThis.document = {
    activeElement: null,
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => (sel === ".app" ? appEl : null),
    addEventListener: () => {},
  };

  try {
    const { initModalSheets } = await import("../js/sheets/modalSheets.js");
    initModalSheets();
    initCategoryManager();
    openCategoryManager();

    // Uncategorized has Archive, Edit, and Delete icons disabled; custom row renders all 3 SVG icons.
    assert.match(
      catList.innerHTML,
      /data-cat-id="uncategorized"[\s\S]*?disabled[\s\S]*?cannot be archived[\s\S]*?<svg\b[\s\S]*?disabled[\s\S]*?cannot be edited[\s\S]*?<svg\b[\s\S]*?disabled[\s\S]*?cannot be deleted[\s\S]*?<svg\b/,
    );
    assert.match(
      catList.innerHTML,
      new RegExp(
        `data-cat-id="${customCat.id}"[\\s\\S]*?<span class="cat-count">2 \\/ 5<\\/span>[\\s\\S]*?data-cat-archive="${customCat.id}"[\\s\\S]*?<svg\\b[\\s\\S]*?data-cat-edit="${customCat.id}"[\\s\\S]*?<svg\\b[\\s\\S]*?data-cat-del="${customCat.id}"[\\s\\S]*?<svg\\b`,
      ),
    );
    assert.doesNotMatch(catList.innerHTML, />\s*Edit\s*</);
    assert.doesNotMatch(catList.innerHTML, />\s*Delete\s*</);
    assert.doesNotMatch(catList.innerHTML, /class="cat-edit-panel"/);

    // Simulate clicking Edit on the custom category to open the inline edit menu.
    const clickHandler = catList.listeners.get("click");
    clickHandler({
      target: {
        closest: (sel) =>
          sel === "[data-cat-edit]" ? { dataset: { catEdit: customCat.id } } : null,
      },
    });

    assert.match(catList.innerHTML, /class="cat-edit-panel"/);
    assert.match(catList.innerHTML, /class="title-input cat-edit-name-input"[^>]*value="Errands"/);
    assert.match(catList.innerHTML, /class="mori-param-input cat-limit-input cat-edit-limit-input"[^>]*value="5"/);
    assert.match(catList.innerHTML, /data-edit-save="true"/);

    // Edit name, custom border color swatch, and limit inside the inline edit menu and save.
    const inputHandler = catList.listeners.get("input");
    const nameTarget = makeBox({ value: "Shopping" });
    nameTarget.classList.add("cat-edit-name-input");
    inputHandler({ target: nameTarget });

    const limitTarget = makeBox({ value: "8" });
    limitTarget.classList.add("cat-edit-limit-input");
    inputHandler({ target: limitTarget });

    clickHandler({
      target: {
        closest: (sel) =>
          sel === "[data-edit-color-toggle]" ? { dataset: {} } : null,
      },
    });
    assert.match(catList.innerHTML, /data-target="edit-draft"/);

    clickHandler({
      target: {
        closest: (sel) =>
          sel === "[data-swatch]"
            ? { dataset: { target: "edit-draft", swatch: "#ff6b78" } }
            : null,
      },
    });

    clickHandler({
      target: {
        closest: (sel) =>
          sel === "[data-edit-save]" ? { dataset: {} } : null,
      },
    });

    assert.doesNotMatch(catList.innerHTML, /class="cat-edit-panel"/);
    assert.match(catList.innerHTML, /Shopping/);
    assert.match(catList.innerHTML, /background:#ff6b78/);
    assert.match(catList.innerHTML, /<span class="cat-count">2 \/ 8<\/span>/);

    // Clicking Archive opens confirmSheet first and archives after confirmation.
    const archivePromise = clickHandler({
      target: {
        closest: (sel) =>
          sel === "[data-cat-archive]"
            ? { dataset: { catArchive: customCat.id } }
            : null,
      },
    });
    assert.equal(isTrayOpen("confirmSheet"), true);
    assert.equal(confirmOkBtn.textContent, "Archive");
    assert.match(confirmMsg.textContent, /Archive “Shopping”\?/);
    confirmOkBtn.listeners.get("click")();
    await archivePromise;
    assert.doesNotMatch(catList.innerHTML, /Shopping/);

    // Inside a workspace, Category Manager shows Edit & Delete icons without Archive.
    closeAllTrays();
    const ws = createWorkspace({ name: "WS" }).workspace;
    setActiveWorkspace(ws.id);
    addCategory("WS Cat", "#58b9dc");
    openCategoryManager();
    assert.doesNotMatch(catList.innerHTML, /data-cat-archive/);
    assert.match(catList.innerHTML, /data-cat-edit=/);
    assert.match(catList.innerHTML, /data-cat-del=/);
  } finally {
    closeAllTrays();
    setActiveWorkspace(null);
    globalThis.document = prevDoc;
    globalThis.HTMLElement = prevHTMLElement;
    globalThis.CSS = prevCSS;
  }
});

test("detailView places prev/next segmented controls in header with finger-friendly touch target and hides group when solo", () => {
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  const css = readAllCss();

  assert.equal(html.includes('id="detailNavOverlay"'), false);

  const detailStart = html.indexOf('id="detailView"');
  const detailBodyStart = html.indexOf('id="detailBody"', detailStart);
  assert.ok(detailStart !== -1 && detailBodyStart !== -1);

  const detailHeaderHtml = html.slice(detailStart, detailBodyStart);
  assert.ok(detailHeaderHtml.includes('id="detailNavGroup"'));
  assert.ok(detailHeaderHtml.includes('id="detailPrevBtn"'));
  assert.ok(detailHeaderHtml.includes('id="detailNextBtn"'));
  assert.match(detailHeaderHtml, /class="detail-nav-group hidden"/);
  assert.match(detailHeaderHtml, /class="detail-nav-btn is-prev"/);
  assert.match(detailHeaderHtml, /class="detail-nav-btn is-next"/);
  assert.ok(
    detailHeaderHtml.indexOf('id="backBtn"') <
      detailHeaderHtml.indexOf('id="detailNavGroup"') &&
      detailHeaderHtml.indexOf('id="detailNavGroup"') <
        detailHeaderHtml.indexOf('id="detailStatusBtn"'),
  );

  assert.equal(css.includes(".detail-nav-overlay"), false);
  assert.match(css, /\.detail-nav-group\s*\{[\s\S]*?height:\s*38px/);
  assert.match(css, /\.detail-nav-btn\s*\{[\s\S]*?width:\s*44px/);
  assert.match(css, /\.detail-nav-btn::after\s*\{[\s\S]*?inset:\s*-6px 0/);

  const prevDoc = globalThis.document;
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  const catA = addCategory("Sprint", "#58b9dc").category;
  const catSolo = addCategory("Solo", "#ff6b78").category;
  const t1 = createTask({ title: "First", categoryId: catA.id }).task;
  setReorderMode(true);
  const s1 = createSubtask(t1.id, { title: "First Sub" }).sub;
  setReorderMode(false);
  const t2 = createTask({ title: "Second", categoryId: catA.id }).task;
  const solo = createTask({ title: "Alone", categoryId: catSolo.id }).task;

  const navGroup = makeFakeElement();
  const prevBtn = makeFakeElement();
  const nextBtn = makeFakeElement();
  const byId = new Map([
    ["detailNavGroup", navGroup],
    ["detailPrevBtn", prevBtn],
    ["detailNextBtn", nextBtn],
  ]);
  globalThis.document = {
    getElementById: (id) => byId.get(id) || null,
  };

  try {
    // Start of category: group visible, Previous disabled, Next points to subtask
    renderDetailNavButtons({ taskId: t1.id, subId: null });
    assert.equal(navGroup.classList.contains("hidden"), false);
    assert.equal(prevBtn.disabled, true);
    assert.equal(nextBtn.disabled, false);
    assert.equal(nextBtn.getAttribute("data-nav-task-id"), t1.id);
    assert.equal(nextBtn.getAttribute("data-nav-sub-id"), s1.id);
    assert.equal(nextBtn.getAttribute("aria-label"), "Next: First Sub");

    // Middle (subtask): Both enabled
    renderDetailNavButtons({ taskId: t1.id, subId: s1.id });
    assert.equal(navGroup.classList.contains("hidden"), false);
    assert.equal(prevBtn.disabled, false);
    assert.equal(nextBtn.disabled, false);
    assert.equal(prevBtn.getAttribute("data-nav-task-id"), t1.id);
    assert.equal(prevBtn.getAttribute("data-nav-sub-id"), null);
    assert.equal(nextBtn.getAttribute("data-nav-task-id"), t2.id);
    assert.equal(nextBtn.getAttribute("data-nav-sub-id"), null);

    // End of category: Next disabled, Previous points to subtask
    renderDetailNavButtons({ taskId: t2.id, subId: null });
    assert.equal(navGroup.classList.contains("hidden"), false);
    assert.equal(prevBtn.disabled, false);
    assert.equal(nextBtn.disabled, true);
    assert.equal(prevBtn.getAttribute("data-nav-task-id"), t1.id);
    assert.equal(prevBtn.getAttribute("data-nav-sub-id"), s1.id);

    // Single-item category: Group hidden and both disabled
    renderDetailNavButtons({ taskId: solo.id, subId: null });
    assert.equal(navGroup.classList.contains("hidden"), true);
    assert.equal(prevBtn.disabled, true);
    assert.equal(nextBtn.disabled, true);

    // Null target (non-detail view): Group hidden and both disabled
    renderDetailNavButtons(null);
    assert.equal(navGroup.classList.contains("hidden"), true);
    assert.equal(prevBtn.disabled, true);
    assert.equal(nextBtn.disabled, true);
  } finally {
    globalThis.document = prevDoc;
  }
});

test("renderWorkspaceList renders direct + prompt when empty and reorderable cards with drag handles", () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  const listEl = { innerHTML: "" };
  renderWorkspaceList(listEl);
  assert.match(listEl.innerHTML, /No workspaces yet\. Tap <strong>\+<\/strong>/);

  createWorkspace({ name: "Alpha <Space>" });
  createWorkspace({ name: "Beta" });
  renderWorkspaceList(listEl);

  assert.match(listEl.innerHTML, /Alpha &lt;Space&gt;/);
  assert.match(listEl.innerHTML, /Beta/);
  assert.match(listEl.innerHTML, /class="workspace-card"/);
  assert.match(listEl.innerHTML, /class="workspace-card-open"/);
  assert.match(
    listEl.innerHTML,
    /class="drag-handle card-drag-handle workspace-drag-handle"/,
  );
  assert.match(listEl.innerHTML, /aria-keyshortcuts="ArrowUp ArrowDown"/);
});

test("archived categories and archived workspaces render separately and hide archived items from active lists", () => {
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  const listEl = { innerHTML: "", classList: { toggle: () => {} } };
  const archivedCatEl = { innerHTML: "" };
  renderArchivedCategoriesList(archivedCatEl);
  assert.match(archivedCatEl.innerHTML, /No archived categories\./);

  const activeCat = addCategory("Active Cat", "#5ed394").category;
  const archivedCat = addCategory("Archived Cat", "#58b9dc", 3).category;
  const emptyArchivedCat = addCategory("Empty Archived", "#ff6b78").category;
  createTask({ title: "Visible task", categoryId: activeCat.id });
  createTask({ title: "Archived task", categoryId: archivedCat.id });

  setCategoryArchived(archivedCat.id, true);
  setCategoryArchived(emptyArchivedCat.id, true);

  // Active task list and chips exclude archived categories (unless archived chip is currently selected).
  renderTaskList(listEl);
  assert.match(listEl.innerHTML, /Visible task/);
  assert.doesNotMatch(listEl.innerHTML, /Archived task/);
  assert.doesNotMatch(listEl.innerHTML, /Archived Cat/);

  const chipContainer = { innerHTML: "", dataset: {}, addEventListener: () => {} };
  renderCategoryChips(chipContainer, activeCat.id, () => {}, () => {});
  assert.doesNotMatch(chipContainer.innerHTML, /Archived Cat/);
  renderCategoryChips(chipContainer, archivedCat.id, () => {}, () => {});
  assert.match(chipContainer.innerHTML, /Archived Cat[\s\S]*?\(Archived\)/);

  // Archived categories view shows both populated and empty archived categories with unarchive & delete controls.
  renderArchivedCategoriesList(archivedCatEl);
  assert.match(archivedCatEl.innerHTML, /Archived Cat/);
  assert.match(archivedCatEl.innerHTML, /Archived task/);
  assert.match(archivedCatEl.innerHTML, /Empty Archived/);
  assert.match(archivedCatEl.innerHTML, /No tasks in this category/);
  assert.match(archivedCatEl.innerHTML, new RegExp(`data-cat-unarchive="${archivedCat.id}"`));
  assert.match(archivedCatEl.innerHTML, new RegExp(`data-cat-del="${archivedCat.id}"`));

  // Workspaces active vs archived rendering.
  const wsActive = createWorkspace({ name: "Active WS" }).workspace;
  const wsArchived = createWorkspace({ name: "Old WS" }).workspace;
  setWorkspaceArchived(wsArchived.id, true);

  const wsListEl = { innerHTML: "" };
  const archivedWsListEl = { innerHTML: "" };
  renderWorkspaceList(wsListEl);
  assert.match(wsListEl.innerHTML, /Active WS/);
  assert.doesNotMatch(wsListEl.innerHTML, /Old WS/);

  renderArchivedWorkspaceList(archivedWsListEl);
  assert.match(archivedWsListEl.innerHTML, /Old WS/);
  assert.doesNotMatch(archivedWsListEl.innerHTML, /Active WS/);
  assert.match(
    archivedWsListEl.innerHTML,
    new RegExp(`data-workspace-unarchive="${wsArchived.id}"`),
  );
  assert.match(
    archivedWsListEl.innerHTML,
    new RegExp(`data-workspace-delete="${wsArchived.id}"`),
  );

  // Empty archived workspaces message when unarchived.
  setWorkspaceArchived(wsArchived.id, false);
  renderArchivedWorkspaceList(archivedWsListEl);
  assert.match(archivedWsListEl.innerHTML, /No archived workspaces\./);
  assert.ok(wsActive.id);

  // #archivedCategoriesView header replaces the title text with a button opening the Category Manager tray.
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  const archivedCatStart = html.indexOf('id="archivedCategoriesView"');
  const archivedCatListStart = html.indexOf('id="archivedCategoriesList"', archivedCatStart);
  const archivedCatHeaderHtml = html.slice(archivedCatStart, archivedCatListStart);
  assert.doesNotMatch(archivedCatHeaderHtml, /Archived categories/i);
  assert.ok(archivedCatHeaderHtml.includes('id="archivedCategoriesManageBtn"'));

  const bindingsSource = fs.readFileSync(
    path.join(rootDir, "js", "app", "bindings.js"),
    "utf8",
  );
  assert.match(
    bindingsSource,
    /\$\("listArchivedBtn"\)\?\.addEventListener\("click"[\s\S]*?navigate\("#archived-categories"\)/,
  );
  assert.match(
    bindingsSource,
    /\$\("archivedCategoriesBackBtn"\)\?\.addEventListener\("click"[\s\S]*?navigate\("#todo"\)/,
  );
  assert.match(
    bindingsSource,
    /\$\("archivedCategoriesManageBtn"\)\?\.addEventListener\("click"[\s\S]*?openCategoryManager\(\{\s*allowCreate:\s*false,\s*allowArchive:\s*true,\s*onChanged:\s*\(\)\s*=>\s*renderApp\(\),?\s*\}\)/,
  );
});

test("home tile launcher provides rearrange toggle and gates 2D tile reordering", () => {
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  const homeStart = html.indexOf('id="homeView"');
  const listStart = html.indexOf('id="listView"');
  const homeHtml = html.slice(homeStart, listStart);

  // Header shows Delta-V text only (no SVG logo emblem) + rearrange toggle button
  const homeHeaderHtml = homeHtml.slice(0, homeHtml.indexOf('id="homeTilesGrid"'));
  assert.ok(homeHeaderHtml.includes('id="homeBrand"'));
  assert.equal(homeHeaderHtml.includes('class="home-brand-icon"'), false);
  assert.match(
    homeHeaderHtml,
    /id="homeReorderBtn"[\s\S]*?aria-pressed="false"[\s\S]*?<svg\b[\s\S]*?<\/svg>/,
  );

  // Every tile lives inside #homeTilesGrid with a hidden .tile-drag-handle;
  // Section widgets span full width; Export/Import/App data sit in a 3-column utility row
  assert.ok(homeHtml.includes('id="homeTilesGrid"'));
  for (const wideId of [
    "todo",
    "workspaces",
    "routines",
    "habits",
    "countdowns",
    "stats",
    "memento",
  ]) {
    assert.match(
      homeHtml,
      new RegExp(`class="home-tile home-tile-wide"\\s+data-menu-id="${wideId}"`),
    );
  }
  assert.match(homeHtml, /class="home-tile home-tile-third"\s+data-menu-id="export"/);
  assert.match(homeHtml, /class="home-tile home-tile-third"\s+data-menu-id="import"/);
  assert.match(homeHtml, /class="home-tile home-tile-third"\s+data-menu-id="storage"/);
  for (const menuId of DEFAULT_MENU_ITEM_ORDER) {
    assert.match(
      homeHtml,
      new RegExp(
        `class="home-tile\\s+home-tile-(?:wide|third)"\\s+data-menu-id="${menuId}"[\\s\\S]*?class="drag-handle card-drag-handle tile-drag-handle hidden"`,
      ),
      `Expected rearrangeable home tile and handle for ${menuId}`,
    );
  }

  // 3-column home grid supports full-width section widgets (1 / -1) and 3-column utility tiles (span 1)
  const css = readAllCss();
  const gridBlock = css.match(/^\.home-tiles-grid\s*\{[\s\S]*?\}/m)?.[0] || "";
  const tileBtnBlock = css.match(/^\.home-tile-btn\s*\{[\s\S]*?\}/m)?.[0] || "";
  const tileBlock = css.match(/^\.home-tile\s*\{[\s\S]*?\}/m)?.[0] || "";
  const wideBlock = css.match(/^\.home-tile-wide\s*\{[\s\S]*?\}/m)?.[0] || "";
  const thirdBlock = css.match(/^\.home-tile-third\s*\{[\s\S]*?\}/m)?.[0] || "";
  assert.match(gridBlock, /grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(tileBtnBlock, /justify-content:\s*center/);
  assert.match(tileBtnBlock, /align-items:\s*center/);
  assert.match(tileBtnBlock, /text-align:\s*center/);
  assert.match(tileBlock, /grid-column:\s*1\s*\/\s*-1/);
  assert.match(tileBlock, /box-shadow:/);
  assert.match(wideBlock, /grid-column:\s*1\s*\/\s*-1/);
  assert.match(thirdBlock, /grid-column:\s*span\s*1/);
  assert.match(css, /:root\s*\{[\s\S]*?--stats-green:\s*var\(--green\)/);

  // initHomeTilesDragManager only reorders when rearrange toggle is on (keyboard + pointer 2D grid)
  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevCSS = globalThis.CSS;
  const prevElement = globalThis.Element;
  const gridListeners = new Map();
  const winListeners = new Map();

  const tiles = DEFAULT_MENU_ITEM_ORDER.map((id) => {
    const handleClasses = new Set(["drag-handle", "card-drag-handle", "tile-drag-handle"]);
    const tileClasses = new Set(["home-tile"]);
    let tileEl;
    const handleEl = {
      focused: false,
      classList: {
        contains: (name) => handleClasses.has(name),
      },
      closest: (sel) => {
        if (sel === ".tile-drag-handle" || sel === ".drag-handle") return handleEl;
        if (sel === ".home-tile") return tileEl;
        return null;
      },
      focus: () => {
        handleEl.focused = true;
      },
    };
    tileEl = {
      dataset: { menuId: id },
      style: {},
      classList: {
        add: (name) => tileClasses.add(name),
        remove: (name) => tileClasses.delete(name),
        contains: (name) => tileClasses.has(name),
      },
      closest: (sel) => (sel === ".home-tile" ? tileEl : null),
      getBoundingClientRect: () => {
        const curIdx = tiles.indexOf(tileEl);
        const col = curIdx % 2;
        const row = Math.floor(curIdx / 2);
        return {
          left: col * 180 + 12,
          right: col * 180 + 178,
          top: row * 120 + 60,
          bottom: row * 120 + 170,
          width: 166,
          height: 110,
        };
      },
      handleEl,
    };
    return tileEl;
  });

  const gridClasses = new Set(["home-tiles-grid"]);
  const homeGridEl = {
    id: "homeTilesGrid",
    classList: {
      add: (n) => gridClasses.add(n),
      remove: (n) => gridClasses.delete(n),
    },
    addEventListener: (ev, fn) => gridListeners.set(ev, fn),
    querySelectorAll: (sel) =>
      sel === ":scope > .home-tile" ? tiles : [],
    querySelector: (sel) => {
      const match = sel.match(/data-menu-id="([^"]+)"/);
      if (!match) return null;
      return tiles.find((t) => t.dataset.menuId === match[1])?.handleEl || null;
    },
  };

  class FakeElement {}
  Object.setPrototypeOf(tiles[0].handleEl, FakeElement.prototype);
  for (const t of tiles) {
    Object.setPrototypeOf(t, FakeElement.prototype);
    Object.setPrototypeOf(t.handleEl, FakeElement.prototype);
  }

  globalThis.Element = FakeElement;
  globalThis.CSS = { escape: (s) => s };
  globalThis.window = {
    scrollY: 0,
    innerHeight: 900,
    addEventListener: (ev, fn) => winListeners.set(ev, fn),
    removeEventListener: (ev) => winListeners.delete(ev),
  };
  globalThis.document = {
    createElement: () => ({
      className: "",
      style: {},
      setAttribute: () => {},
      classList: { add: () => {}, remove: () => {} },
    }),
    body: {
      appendChild: () => {},
      classList: { add: () => {}, remove: () => {} },
    },
  };

  try {
    let canRearrange = false;
    let renderCount = 0;
    const dragManager = initHomeTilesDragManager(
      homeGridEl,
      () => {
        renderCount += 1;
        const order = getMenuOrder();
        tiles.sort(
          (a, b) => order.indexOf(a.dataset.menuId) - order.indexOf(b.dataset.menuId),
        );
      },
      () => canRearrange,
    );

    // Rearrange off -> keyboard reorder is ignored
    dragManager.handleKeyboardReorder(tiles[0].handleEl, 1);
    assert.deepEqual(getMenuOrder(), [...DEFAULT_MENU_ITEM_ORDER]);
    assert.equal(renderCount, 0);

    // Rearrange on -> keyboard reorder swaps first tile right and persists
    canRearrange = true;
    const firstTile = tiles[0];
    dragManager.handleKeyboardReorder(firstTile.handleEl, 1);
    const updatedOrder = getMenuOrder();
    assert.equal(updatedOrder[0], DEFAULT_MENU_ITEM_ORDER[1]);
    assert.equal(updatedOrder[1], DEFAULT_MENU_ITEM_ORDER[0]);
    assert.equal(renderCount, 1);
    assert.equal(firstTile.handleEl.focused, true);

    // Pointer 2D drag on second row right-column tile moves it into row 0 left slot
    const pointerDown = gridListeners.get("pointerdown");
    const draggedTile = tiles[3]; // index 3 -> move to index 0
    pointerDown({
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      target: draggedTile,
      clientX: 250,
      clientY: 220,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
    winListeners.get("pointermove")?.({
      pointerId: 1,
      clientX: 30, // left half of column 0
      clientY: 80, // row 0
      preventDefault: () => {},
    });
    winListeners.get("pointerup")?.({ pointerId: 1 });
    assert.equal(getMenuOrder()[0], draggedTile.dataset.menuId);

    // 2D keyboard navigation: ArrowUp / ArrowDown swap across adjacent grid rows
    const beforeUp = getMenuOrder();
    const row1Tile = tiles.find((t) => t.dataset.menuId === beforeUp[2]);
    const row0TileId = beforeUp[0];
    dragManager.handleKeyboardReorder(row1Tile.handleEl, "ArrowUp");
    const afterUp = getMenuOrder();
    assert.equal(afterUp[0], beforeUp[2]);
    assert.equal(afterUp[2], row0TileId);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.CSS = prevCSS;
    globalThis.Element = prevElement;
  }
});

test("buildTimeCompareHTML, centered #timeCompareSheet, priority styling, category sheet modes, and comment Suggest menu work as specified", async () => {
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  const css = readAllCss();

  // 1. Centered Planned vs Actual modal markup & CSS + buildTimeCompareHTML behavior
  assert.ok(html.includes('id="timeCompareSheet"'));
  assert.match(html, /class="sheet-backdrop is-centered hidden" id="timeCompareSheet"/);
  assert.match(css, /\.sheet-backdrop\.is-centered\s*\{[\s\S]*?align-items:\s*center/);
  assert.match(css, /\.sheet\.is-centered\s*\{[\s\S]*?border-radius:\s*20px/);

  globalThis.localStorage = createMemoryStorage();
  setActiveWorkspace(null);
  loadState();

  const tStart = parseLocalInput("2026-12-24T10:15");
  const tEnd = parseLocalInput("2026-12-24T11:00");

  // Undated task cycled through doing -> done shows "not planned" for Planned and recorded times for Actual.
  const undated = createTask({ title: "Undated compare" }).task;
  cycleTaskStatus(undated.id, tStart);
  cycleTaskStatus(undated.id, tEnd);
  const undatedCompare = buildTimeCompareHTML(getTaskById(undated.id));
  assert.equal((undatedCompare.match(/not planned/g) || []).length, 2);
  assert.ok(undatedCompare.includes(dateLabel("2026-12-24T10:15")));
  assert.ok(undatedCompare.includes(dateLabel("2026-12-24T11:00")));
  assert.match(undatedCompare, /45 mins/);

  // Explicitly planned task shows both Planned and Actual timestamps separately.
  const planned = createTask({
    title: "Planned compare",
    startDue: "2026-12-24T09:00",
    endDue: "2026-12-24T10:00",
  }).task;
  setTaskStatus(planned.id, "doing", tStart);
  const plannedCompare = buildTimeCompareHTML(getTaskById(planned.id));
  assert.ok(plannedCompare.includes(dateLabel("2026-12-24T09:00")));
  assert.ok(plannedCompare.includes(dateLabel("2026-12-24T10:00")));
  assert.ok(plannedCompare.includes(dateLabel("2026-12-24T10:15")));
  assert.match(plannedCompare, /Not recorded/);
  assert.match(plannedCompare, /1 hr/);

  // 2. Priority dropdown in #itemFormSheet & red/yellow name styling in renderer & CSS
  assert.ok(html.includes('id="itemFormPriorityBtn"'));
  assert.ok(html.includes('id="itemFormPriorityMenu"'));
  assert.match(css, /\.task\[data-priority="high"\][\s\S]*?color:\s*var\(--red\)/);
  assert.match(css, /\.task\[data-priority="medium"\][\s\S]*?color:\s*var\(--status-doing\)/);

  const highTask = createTask({ title: "High Prio", priority: "high" }).task;
  setReorderMode(true);
  createSubtask(highTask.id, { title: "Med Sub", priority: "medium" });
  setReorderMode(false);
  const listEl = { innerHTML: "", classList: { toggle: () => {} } };
  renderTaskList(listEl);
  assert.match(listEl.innerHTML, /data-priority="high"/);
  assert.match(listEl.innerHTML, /data-priority="medium"/);

  // 3. Category Manager modes (create-only without archive vs archive-mode without create) + Suggest dropdown in #textPopoutSheet
  const prevDoc = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  class FakeHTMLElement {}
  globalThis.HTMLElement = FakeHTMLElement;

  const makeBox = (extra = {}) => {
    const box = Object.assign(
      new FakeHTMLElement(),
      makeFakeElement({
        style: {},
        value: "",
        textContent: "",
        innerHTML: "",
        disabled: false,
        rows: 4,
        maxLength: 1000,
        dataset: {},
        setSelectionRange: () => {},
        ...extra,
      }),
    );
    box.listeners = new Map();
    box.addEventListener = (ev, fn) => box.listeners.set(ev, fn);
    box.click = () => box.listeners.get("click")?.({ target: box, stopPropagation: () => {} });
    return box;
  };

  const appEl = makeBox();
  const catCreateCard = makeBox();
  const catSheet = makeBox({ querySelector: () => makeBox({ contains: () => true }) });
  catSheet.classList.add("hidden");
  const itemFormSheet = makeBox({ querySelector: () => makeBox({ contains: () => true }) });
  itemFormSheet.classList.add("hidden");
  const textPopoutSheet = makeBox({ querySelector: () => makeBox({ contains: () => true }) });
  textPopoutSheet.classList.add("hidden");
  const confirmSheet = makeBox({ querySelector: () => makeBox({ contains: () => true }) });
  confirmSheet.classList.add("hidden");

  const priorityBtn = makeBox();
  const priorityMenu = makeBox();
  const priorityFlag = makeBox();
  const priorityText = makeBox();
  const suggestWrap = makeBox();
  suggestWrap.classList.add("hidden");
  const suggestBtn = makeBox();
  const suggestMenu = makeBox();
  suggestMenu.classList.add("hidden");
  const popoutInput = makeBox();
  const popoutCount = makeBox();

  const byId = new Map([
    ["catSheet", catSheet],
    ["catCreateCard", catCreateCard],
    ["catCloseBtn", makeBox()],
    ["newCatColorBtn", makeBox()],
    ["newCatPalette", makeBox()],
    ["catNameInput", makeBox()],
    ["catLimitInput", makeBox()],
    ["catAddBtn", makeBox()],
    ["catList", makeBox({ querySelector: () => null })],
    ["itemFormSheet", itemFormSheet],
    ["closeItemFormSheet", makeBox()],
    ["itemFormSheetTitle", makeBox()],
    ["itemFormDescribeBtn", makeBox()],
    ["saveItemFormBtn", makeBox()],
    ["itemFormTitleLabel", makeBox()],
    ["itemFormTitleBtn", makeBox()],
    ["itemFormTitlePreview", makeBox()],
    ["itemFormTitleCount", makeBox()],
    ["itemFormStartBtn", makeBox()],
    ["itemFormStartText", makeBox()],
    ["itemFormEndBtn", makeBox()],
    ["itemFormEndText", makeBox()],
    ["itemFormPriorityBtn", priorityBtn],
    ["itemFormPriorityFlag", priorityFlag],
    ["itemFormPriorityText", priorityText],
    ["itemFormPriorityMenu", priorityMenu],
    ["itemFormCategoryRow", makeBox()],
    ["itemFormCategoryChips", makeBox({ dataset: {} })],
    ["itemFormDescBtn", makeBox()],
    ["itemFormDescPreview", makeBox()],
    ["itemFormDescCount", makeBox()],
    ["textPopoutSheet", textPopoutSheet],
    ["textPopoutCancelBtn", makeBox()],
    ["textPopoutDoneBtn", makeBox()],
    ["textPopoutTitle", makeBox()],
    ["textPopoutLabel", makeBox()],
    ["textPopoutInput", popoutInput],
    ["textPopoutCount", popoutCount],
    ["textPopoutSuggestWrap", suggestWrap],
    ["textPopoutSuggestBtn", suggestBtn],
    ["textPopoutSuggestMenu", suggestMenu],
    ["confirmSheet", confirmSheet],
    ["confirmOkBtn", makeBox()],
    ["confirmCancelBtn", makeBox()],
    ["confirmMsg", makeBox()],
  ]);

  globalThis.document = {
    activeElement: null,
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => (sel === ".app" ? appEl : null),
    addEventListener: () => {},
  };

  try {
    addCategory("Focus", "#58b9dc");
    initModalSheets();
    initCategoryManager();
    initTaskSheets(() => {});

    // Category manager from task form hides archive buttons while keeping create card visible
    openCategoryManager({ allowArchive: false, allowCreate: true });
    assert.equal(catCreateCard.classList.contains("hidden"), false);
    assert.doesNotMatch(byId.get("catList").innerHTML, /data-cat-archive/);
    closeAllTrays();

    // Category manager from archived view hides create card while keeping archive, edit, delete
    openCategoryManager({ allowArchive: true, allowCreate: false });
    assert.equal(catCreateCard.classList.contains("hidden"), true);
    assert.match(byId.get("catList").innerHTML, /data-cat-archive=/);
    assert.match(byId.get("catList").innerHTML, /data-cat-edit=/);
    assert.match(byId.get("catList").innerHTML, /data-cat-del=/);
    closeAllTrays();

    // Task sheet Priority dropdown displays 3 options with flag icons and saves chosen priority
    openAddTaskSheet();
    assert.equal(priorityText.textContent, "None");
    assert.match(priorityMenu.innerHTML, /High priority/);
    assert.match(priorityMenu.innerHTML, /Medium priority/);
    assert.match(priorityMenu.innerHTML, /None/);
    priorityBtn.click();
    assert.equal(priorityMenu.classList.contains("hidden"), false);
    priorityMenu.listeners.get("click")({
      target: { closest: () => ({ dataset: { priority: "high" } }) },
    });
    assert.equal(priorityText.textContent, "High priority");
    assert.equal(priorityMenu.classList.contains("hidden"), true);

    // Subtask sheet also supports priority selection and persists via Save
    setReorderMode(true);
    closeAllTrays();
    openAddSubtaskSheet(highTask.id);
    assert.equal(priorityText.textContent, "None");
    priorityBtn.click();
    priorityMenu.listeners.get("click")({
      target: { closest: () => ({ dataset: { priority: "medium" } }) },
    });
    assert.equal(priorityText.textContent, "Medium priority");
    byId.get("itemFormTitleBtn").click();
    popoutInput.value = "Created Priority Sub";
    byId.get("textPopoutDoneBtn").click();
    byId.get("saveItemFormBtn").click();
    const createdSub = getTaskById(highTask.id).subs.find(
      (s) => s.title === "Created Priority Sub",
    );
    assert.equal(createdSub?.priority, "medium");
    setReorderMode(false);
    closeAllTrays();

    // Comment Suggest button: disabled for todo/doing, enabled with status-specific options for wont-do & done, edits input without auto-posting
    let appliedValue = null;
    openTextPopoutSheet({
      title: "Comment",
      suggestions: { enabled: false, items: [] },
      onApply: (v) => {
        appliedValue = v;
      },
    });
    assert.equal(suggestWrap.classList.contains("hidden"), false);
    assert.equal(suggestBtn.disabled, true);
    closeAllTrays();

    openTextPopoutSheet({
      title: "Comment",
      suggestions: { enabled: true, items: ["not needed", "failed"] },
      onApply: (v) => {
        appliedValue = v;
      },
    });
    assert.equal(suggestBtn.disabled, false);
    suggestBtn.click();
    assert.equal(suggestMenu.classList.contains("hidden"), false);
    assert.match(suggestMenu.innerHTML, /not needed/);
    assert.match(suggestMenu.innerHTML, /failed/);
    suggestMenu.listeners.get("click")({
      target: { closest: () => ({ dataset: { suggestValue: "not needed" } }) },
    });
    assert.equal(popoutInput.value, "not needed");
    assert.equal(appliedValue, null);
    assert.equal(suggestMenu.classList.contains("hidden"), true);
    closeAllTrays();

    // Non-comment popouts hide Suggest completely
    openTextPopoutSheet({ title: "Task name", onApply: () => {} });
    assert.equal(suggestWrap.classList.contains("hidden"), true);
  } finally {
    closeAllTrays();
    globalThis.document = prevDoc;
    globalThis.HTMLElement = prevHTMLElement;
  }
});
