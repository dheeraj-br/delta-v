/**
 * Routine Cards & Per-Card History views: overview checklist, single-card focus mode,
 * read-only monthly/weekly history, midnight date refresh, and keyboard navigation.
 */

import { renderCardHistoryTrackerHTML } from "./habits.js";
import { openAddCardSheet, openEditCardSheet } from "./sheets/cardSheet.js";
import { askConfirm, toast } from "./sheets/modalSheets.js";
import {
  bindTrayClose,
  closeTray,
  hasOpenTray,
  openTray,
} from "./sheets/trayManager.js";
import {
  deleteCard,
  getCardById,
  getCards,
  isCardDoneOnDate,
  toggleCardDone,
} from "./store.js";
import { $, createAsyncLock, esc, toDayStr } from "./utils.js";

let initialized = false;
let currentMode = null; // null | "overview" | "focus" | "history"
let focusedCardId = null;
const runCardDelete = createAsyncLock();
let midnightTimerId = null;

let callbacks = {
  onNavigate: () => {},
  onCardsChanged: () => {},
};

/** Render the shared inner title, done badge, and optional description for a card row. */
function renderCardInnerHTML(card, todayKey = toDayStr()) {
  const done = isCardDoneOnDate(card, todayKey);
  const desc = card.description
    ? `<p class="cards-item-desc">${esc(card.description)}</p>`
    : "";
  const doneBadge = done
    ? '<span class="cards-item-done-badge">Done</span>'
    : "";
  return `<div class="cards-item-head">
    <span class="cards-item-title">${esc(card.title)}</span>
    ${doneBadge}
  </div>
  ${desc}`;
}

/** Build the Overview cards list HTML matching the minimalist OLED card design. */
export function buildCardsOverviewHTML(cards, todayKey = toDayStr()) {
  if (!Array.isArray(cards) || cards.length === 0) {
    return `<div class="cards-empty">
      <p class="cards-empty-title">No cards yet</p>
      <p class="cards-empty-sub">Tap <strong>+</strong> to add your first card.</p>
    </div>`;
  }

  return `<div class="cards-list">${cards
    .map((card) => {
      const done = isCardDoneOnDate(card, todayKey);
      return `<article
        class="cards-item${done ? " is-completed" : ""}"
        data-card-id="${esc(card.id)}"
        role="button"
        tabindex="0"
        aria-label="${esc(`${card.title}${done ? ", done" : ""}`)}"
      >
        ${renderCardInnerHTML(card, todayKey)}
      </article>`;
    })
    .join("")}</div>`;
}

/** Render the Cards Overview panel (`#cardsOverviewPanel`). */
function renderOverview() {
  const todayKey = toDayStr();
  const cards = getCards();
  const total = cards.length;
  const done = cards.filter((c) => isCardDoneOnDate(c, todayKey)).length;
  const pct = total > 0 ? (done / total) * 100 : 0;

  const bar = $("cardsOverviewProgressBar");
  const text = $("cardsOverviewProgressText");
  const container = $("cardsContainer");
  if (bar) bar.style.width = `${pct}%`;
  if (text) text.textContent = `${done}/${total}`;
  if (container) container.innerHTML = buildCardsOverviewHTML(cards, todayKey);
}

/** Render the Focus Mode panel (`#cardsFocusPanel`) for the currently focused card. */
function renderFocus() {
  const todayKey = toDayStr();
  const cards = getCards();
  const idx = cards.findIndex((c) => c.id === focusedCardId);
  if (idx === -1) {
    callbacks.onNavigate("#cards");
    return;
  }

  const card = cards[idx];
  const total = cards.length;
  const pct = ((idx + 1) / total) * 100;

  const bar = $("cardsFocusProgressBar");
  const text = $("cardsFocusProgressText");
  const titleEl = $("cardsFocusTitle");
  const descEl = $("cardsFocusDesc");
  const prevBtn = $("cardsPrevBtn");
  const nextBtn = $("cardsNextBtn");
  const doneBtn = $("cardsDoneBtn");

  if (bar) bar.style.width = `${pct}%`;
  if (text) text.textContent = `${idx + 1}/${total}`;
  if (titleEl) titleEl.textContent = card.title;
  if (descEl) {
    descEl.textContent = card.description || "";
    descEl.classList.toggle("hidden", !card.description);
  }

  if (prevBtn) prevBtn.disabled = idx === 0;
  if (nextBtn) nextBtn.textContent = idx === total - 1 ? "Finish" : "Next";

  if (doneBtn) {
    const completed = isCardDoneOnDate(card, todayKey);
    doneBtn.textContent = completed ? "Undo" : "Done";
    doneBtn.classList.toggle("is-completed", completed);
  }
}

/** Render the dedicated per-card read-only Monthly & Weekly history view. */
function renderCardHistory(anchor = new Date()) {
  const card = focusedCardId ? getCardById(focusedCardId) : null;
  if (!card) {
    callbacks.onNavigate("#cards");
    return;
  }
  const heading = $("cardHistoryHeading");
  const container = $("cardHistoryContainer");
  if (heading) heading.textContent = card.title;
  if (container) container.innerHTML = renderCardHistoryTrackerHTML(card, anchor);
}

/** Toggle visibility between Overview and Focus panels inside `#cardsView`. */
function syncCardsSubPanels() {
  $("cardsOverviewPanel")?.classList.toggle("hidden", currentMode !== "overview");
  $("cardsFocusPanel")?.classList.toggle("hidden", currentMode !== "focus");
}

/** Navigate to previous or next card in Focus Mode, or back to Overview when finishing. */
function stepFocus(delta) {
  const cards = getCards();
  const idx = cards.findIndex((c) => c.id === focusedCardId);
  if (idx === -1) {
    callbacks.onNavigate("#cards");
    return;
  }

  const nextIdx = idx + delta;
  if (nextIdx < 0) return;
  if (nextIdx >= cards.length) {
    callbacks.onNavigate("#cards");
    return;
  }
  callbacks.onNavigate(`#cards-focus=${encodeURIComponent(cards[nextIdx].id)}`);
}

/** Toggle completion of the currently focused card and sync UI + stats. */
function toggleFocusedCardDone() {
  if (!focusedCardId) return;
  const res = toggleCardDone(focusedCardId);
  if (!res.ok) {
    toast(res.error);
    callbacks.onNavigate("#cards");
    return;
  }
  renderFocus();
  callbacks.onCardsChanged();
}

/** Cancel any pending midnight rollover timeout. */
function clearMidnightTimer() {
  if (midnightTimerId !== null) {
    clearTimeout(midnightTimerId);
    midnightTimerId = null;
  }
}

/**
 * Schedule an exact-midnight timer for the next local `00:00:00.000`.
 * Guards against early timer wakeups so rollover never triggers before midnight.
 */
function scheduleMidnightTimer() {
  clearMidnightTimer();
  if (typeof setTimeout !== "function") return;
  if (typeof document !== "undefined" && document.hidden) return;

  const now = new Date();
  const nextMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    0,
    0,
  );
  const targetMs = nextMidnight.getTime();

  const arm = () => {
    const remainingMs = targetMs - Date.now();
    if (remainingMs > 0) {
      midnightTimerId = setTimeout(arm, remainingMs);
      midnightTimerId.unref?.();
      return;
    }
    midnightTimerId = null;
    handleDayBoundaryRefresh();
    scheduleMidnightTimer();
  };

  const delayMs = Math.max(1, targetMs - now.getTime());
  midnightTimerId = setTimeout(arm, delayMs);
  midnightTimerId.unref?.();
}

/** Refresh active cards and stats views when the calendar day advances or app resumes. */
function handleDayBoundaryRefresh() {
  refreshCardsView();
  callbacks.onCardsChanged();
}

/** Initialize Cards views, actions tray, keyboard shortcuts, and midnight watcher once. */
export function initCardsView({ onNavigate, onCardsChanged } = {}) {
  callbacks = {
    onNavigate: onNavigate || (() => {}),
    onCardsChanged: onCardsChanged || (() => {}),
  };
  if (initialized) return;
  initialized = true;

  $("cardsBackBtn")?.addEventListener("click", () => {
    callbacks.onNavigate("");
  });

  $("cardsAddBtn")?.addEventListener("click", () => {
    openAddCardSheet();
  });

  $("cardHistoryBackBtn")?.addEventListener("click", () => {
    if (focusedCardId) {
      callbacks.onNavigate(`#cards-focus=${encodeURIComponent(focusedCardId)}`);
      return;
    }
    callbacks.onNavigate("#cards");
  });

  $("cardsFocusBackBtn")?.addEventListener("click", () => {
    callbacks.onNavigate("#cards");
  });

  const focusMenuBtn = $("cardsFocusMenuBtn");
  focusMenuBtn?.addEventListener("click", () => {
    if (currentMode !== "focus" || !focusedCardId) return;
    focusMenuBtn.setAttribute("aria-expanded", "true");
    openTray("cardActionsSheet", {
      returnFocusEl: focusMenuBtn,
      onClose: () => focusMenuBtn.setAttribute("aria-expanded", "false"),
    });
  });

  bindTrayClose("cardActionsSheet", "closeCardActionsSheet");

  $("cardActionEditBtn")?.addEventListener("click", () => {
    const targetId = focusedCardId;
    closeTray("cardActionsSheet");
    if (targetId) openEditCardSheet(targetId);
  });

  $("cardActionHistoryBtn")?.addEventListener("click", () => {
    const targetId = focusedCardId;
    closeTray("cardActionsSheet");
    if (targetId) {
      callbacks.onNavigate(`#card-history=${encodeURIComponent(targetId)}`);
    }
  });

  $("cardActionDeleteBtn")?.addEventListener("click", async () => {
    if (deletingCard || !focusedCardId) return;
    const targetId = focusedCardId;
    const card = getCardById(targetId);
    closeTray("cardActionsSheet");
    if (!card) {
      callbacks.onNavigate("#cards");
      return;
    }

    const res = await runCardDelete(async () => {
      const confirmed = await askConfirm(`Delete “${card.title}”?`, "Delete card");
      if (!confirmed || currentMode !== "focus" || focusedCardId !== targetId) {
        return null;
      }
      return deleteCard(targetId);
    });
    if (!res) return;

    if (!res.ok) {
      toast(res.error);
      return;
    }
    toast("Card deleted");
    callbacks.onCardsChanged();
    callbacks.onNavigate("#cards");
  });

  const container = $("cardsContainer");
  container?.addEventListener("click", (e) => {
    const item = e.target.closest(".cards-item[data-card-id]");
    const cardId = item?.dataset.cardId;
    if (cardId) {
      callbacks.onNavigate(`#cards-focus=${encodeURIComponent(cardId)}`);
    }
  });

  container?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const item = e.target.closest(".cards-item[data-card-id]");
    const cardId = item?.dataset.cardId;
    if (!cardId) return;
    e.preventDefault();
    callbacks.onNavigate(`#cards-focus=${encodeURIComponent(cardId)}`);
  });

  $("cardsPrevBtn")?.addEventListener("click", () => stepFocus(-1));
  $("cardsNextBtn")?.addEventListener("click", () => stepFocus(1));
  $("cardsDoneBtn")?.addEventListener("click", toggleFocusedCardDone);

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || currentMode !== "focus" || hasOpenTray()) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepFocus(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        stepFocus(1);
      } else if (e.key === "Enter" || e.key === " ") {
        if (e.target?.closest?.("button, a, input, textarea, select")) return;
        e.preventDefault();
        toggleFocusedCardDone();
      } else if (e.key === "Escape") {
        e.preventDefault();
        callbacks.onNavigate("#cards");
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        clearMidnightTimer();
        return;
      }
      handleDayBoundaryRefresh();
      scheduleMidnightTimer();
    });
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    const onWake = () => {
      handleDayBoundaryRefresh();
      scheduleMidnightTimer();
    };
    window.addEventListener("focus", onWake);
    window.addEventListener("pageshow", onWake);
  }

  scheduleMidnightTimer();
}

/** Activate the Cards Overview view (`#cards`). */
export function activateCardsOverviewView() {
  currentMode = "overview";
  focusedCardId = null;
  syncCardsSubPanels();
  renderOverview();
  scheduleMidnightTimer();
}

/** Activate Focus Mode for a specific card (`#cards-focus=<cardId>`). */
export function activateCardsFocusView(cardId) {
  if (!getCardById(cardId)) return false;
  currentMode = "focus";
  focusedCardId = cardId;
  syncCardsSubPanels();
  renderFocus();
  scheduleMidnightTimer();
  return true;
}

/** Activate the dedicated per-card read-only History view (`#card-history=<cardId>`). */
export function activateCardHistoryView(cardId) {
  if (!getCardById(cardId)) return false;
  currentMode = "history";
  focusedCardId = cardId;
  renderCardHistory(new Date());
  scheduleMidnightTimer();
  return true;
}

/** Clear active Cards route state when leaving Cards views (keeping midnight timer active). */
export function deactivateCardsView() {
  currentMode = null;
  focusedCardId = null;
  $("cardsFocusMenuBtn")?.setAttribute("aria-expanded", "false");
}

/** Re-render whichever Cards view is currently active. */
export function refreshCardsView() {
  if (currentMode === "overview") {
    renderOverview();
  } else if (currentMode === "focus") {
    if (!focusedCardId || !getCardById(focusedCardId)) {
      callbacks.onNavigate("#cards");
      return;
    }
    renderFocus();
  } else if (currentMode === "history") {
    renderCardHistory(new Date());
  }
}
