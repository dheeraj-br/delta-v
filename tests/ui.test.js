import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { renderTaskList } from "../js/renderer.js";
import {
  closeAllTrays,
  closeTray,
  isTrayOpen,
  openTray,
} from "../js/sheets/trayManager.js";
import { loadState, setActiveWorkspace } from "../js/store.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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

test("index.html puts Add/Reorder/Workspace actions in header, utilities in a separate tray, and removes workspaceDetailView", () => {
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");

  // Header controls on #listView
  const listViewStart = html.indexOf('id="listView"');
  const listBodyStart = html.indexOf('id="list"', listViewStart);
  const listHeaderHtml = html.slice(listViewStart, listBodyStart);

  for (const id of [
    "listBrand",
    "listBackBtn",
    "listAddBtn",
    "listReorderBtn",
    "wsRenameBtn",
    "wsDeleteBtn",
    "menuBtn",
  ]) {
    assert.ok(listHeaderHtml.includes(`id="${id}"`), `Missing #${id} in list header`);
  }
  assert.match(listHeaderHtml, /id="listReorderBtn"[\s\S]*?aria-pressed="false"/);

  // Old menu buttons and intermediate workspace detail view removed
  for (const removedId of [
    "menuAddBtn",
    "menuReorderBtn",
    "workspaceDetailView",
    "workspaceOpenBtn",
    "workspaceRenameBtn",
    "workspaceDeleteBtn",
  ]) {
    assert.equal(html.includes(`id="${removedId}"`), false, `Unexpected #${removedId} in index.html`);
  }

  // #appMenuSheet has Utilities + Export/Import, while #utilitiesMenuSheet holds the 5 utility views
  const appMenuStart = html.indexOf('id="appMenuSheet"');
  const utilitiesMenuStart = html.indexOf('id="utilitiesMenuSheet"');
  const detailMenuStart = html.indexOf('id="detailMenuSheet"');
  assert.ok(appMenuStart !== -1 && utilitiesMenuStart !== -1 && detailMenuStart !== -1);
  assert.ok(appMenuStart < utilitiesMenuStart && utilitiesMenuStart < detailMenuStart);

  const appMenuHtml = html.slice(appMenuStart, utilitiesMenuStart);
  const utilitiesMenuHtml = html.slice(utilitiesMenuStart, detailMenuStart);

  assert.ok(appMenuHtml.includes('id="menuUtilitiesBtn"'));
  assert.ok(appMenuHtml.includes('id="menuExportBtn"'));
  assert.ok(appMenuHtml.includes('id="menuImportBtn"'));
  for (const utilityId of [
    "menuHabitChainsBtn",
    "menuCountdownsBtn",
    "menuStatsBtn",
    "menuWorkspacesBtn",
    "menuMementoBtn",
  ]) {
    assert.equal(appMenuHtml.includes(`id="${utilityId}"`), false, `#${utilityId} should not be in #appMenuSheet`);
    assert.ok(utilitiesMenuHtml.includes(`id="${utilityId}"`), `Missing #${utilityId} in #utilitiesMenuSheet`);
  }
  assert.ok(utilitiesMenuHtml.includes('id="closeUtilitiesMenuSheet"'));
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
    ["menuBtn", menuBtn],
    ["appMenuSheet", trayA],
    ["utilitiesMenuSheet", trayB],
  ]);

  globalThis.document = {
    activeElement: menuBtn,
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => (sel === ".app" ? appEl : null),
    addEventListener: () => {},
  };

  try {
    // 1. Stacked open occludes lower tray and sets inert/aria-hidden on it
    openTray("appMenuSheet");
    assert.equal(isTrayOpen("appMenuSheet"), true);
    assert.equal(trayA.classList.contains("hidden"), false);
    assert.equal(trayA.classList.contains("tray-occluded"), false);
    assert.equal(appEl.inert, true);

    openTray("utilitiesMenuSheet");
    assert.equal(isTrayOpen("utilitiesMenuSheet"), true);
    assert.equal(trayA.classList.contains("tray-occluded"), true);
    assert.equal(trayA.inert, true);
    assert.equal(trayA.getAttribute("aria-hidden"), "true");
    assert.equal(trayB.classList.contains("tray-occluded"), false);

    // 2. Closing upper tray restores lower tray and focuses it when trigger wasn't inside it
    closeTray("utilitiesMenuSheet");
    assert.equal(isTrayOpen("utilitiesMenuSheet"), false);
    assert.equal(trayA.classList.contains("tray-occluded"), false);
    assert.equal(trayA.inert, false);
    assert.equal(trayA.getAttribute("aria-hidden"), null);
    assert.equal(globalThis.document.activeElement, sheetA);

    // 3. Re-stacking and calling closeAllTrays closes everything and restores base trigger focus
    openTray("utilitiesMenuSheet");
    let aClosed = false;
    let bClosed = false;
    closeAllTrays();
    assert.equal(isTrayOpen("appMenuSheet"), false);
    assert.equal(isTrayOpen("utilitiesMenuSheet"), false);
    assert.equal(trayA.classList.contains("hidden"), true);
    assert.equal(trayB.classList.contains("hidden"), true);
    assert.equal(appEl.inert, false);
    assert.equal(appEl.getAttribute("aria-hidden"), null);
    assert.equal(globalThis.document.activeElement, menuBtn);

    // 4. Transitioning from outgoing tray using returnFocusEl restores focus to #menuBtn
    openTray("appMenuSheet", { onClose: () => (aClosed = true) });
    closeTray("appMenuSheet");
    openTray("utilitiesMenuSheet", {
      returnFocusEl: menuBtn,
      onClose: () => (bClosed = true),
    });
    assert.equal(aClosed, true);
    assert.equal(isTrayOpen("appMenuSheet"), false);
    assert.equal(isTrayOpen("utilitiesMenuSheet"), true);

    closeTray("utilitiesMenuSheet");
    assert.equal(bClosed, true);
    assert.equal(appEl.inert, false);
    assert.equal(globalThis.document.activeElement, menuBtn);
  } finally {
    closeAllTrays();
    globalThis.document = prevDoc;
    globalThis.HTMLElement = prevHTMLElement;
  }
});
