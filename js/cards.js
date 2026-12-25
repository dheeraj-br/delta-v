/**
 * Routine Cards & History views: overview checklist, single-card focus mode,
 * daily midnight rollover snapshots, and keyboard navigation.
 */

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
  getCardsHistory,
  rolloverCardsIfNeeded,
  toggleCardDone,
} from "./store.js";
import { $, esc, shiftDay, toDayStr } from "./utils.js";

let initialized = false;
let currentMode = null; // null | "overview" | "focus" | "history"
let focusedCardId = null;
let deletingCard = false;
let midnightTimerId = null;

let callbacks = {
  onNavigate: () => {},
  onCardsChanged: () => {},
};

/** Format a `YYYY-MM-DD` date key into a readable local heading (e.g. `"Thu, Dec 24, 2026"`). */
export function formatHistoryDateLabel(dayStr) {
  if (!dayStr || !/^\d{4}-\d{2}-\d{2}$/.test(dayStr)) return String(dayStr ?? "");
  const [y, m, d] = dayStr.split("-").map(Number);
  const date = new Date(y, m - 1, d, 12, 0, 0, 0);
  return date.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** Build the Overview cards list HTML matching the minimalist OLED card design. */
export function buildCardsOverviewHTML(cards) {
  if (!Array.isArray(cards) || cards.length === 0) {
    return `<div class="cards-empty">
      <p class="cards-empty-title">No cards yet</p>
      <p class="cards-empty-sub">Tap <strong>+</strong> to add your first card.</p>
    </div>`;
  }

  return `<div class="cards-list">${cards
    .map((card) => {
      const done = Boolean(card.completed);
      const desc = card.description
        ? `<p class="cards-item-desc">${esc(card.description)}</p>`
        : "";
      const doneBadge = done
        ? '<span class="cards-item-done-badge">Done</span>'
        : "";
      return `<article
        class="cards-item${done ? " is-completed" : ""}"
        data-card-id="${esc(card.id)}"
        role="button"
        tabindex="0"
        aria-label="${esc(`${card.title}${done ? ", done" : ""}`)}"
      >
        <div class="cards-item-head">
          <span class="cards-item-title">${esc(card.title)}</span>
          ${doneBadge}
        </div>
        ${desc}
      </article>`;
    })
    .join("")}</div>`;
}

/** Build the History view HTML listing archived previous-day card snapshots newest-first. */
export function buildCardsHistoryHTML(history, now = new Date()) {
  if (!Array.isArray(history) || history.length === 0) {
    return `<div class="cards-empty">
      <p class="cards-empty-title">No history yet</p>
      <p class="cards-empty-sub">Cards archive here automatically at midnight.</p>
    </div>`;
  }

  const yesterdayStr = shiftDay(toDayStr(now.getTime()), -1);

  return history
    .map((entry) => {
      const total = Number(entry.totalCount) || entry.cards?.length || 0;
      const done = Number(entry.doneCount) || 0;
      const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
      const dateText = formatHistoryDateLabel(entry.date);
      const yesterdayTag =
        entry.date === yesterdayStr
          ? '<span class="cards-history-badge">Yesterday</span>'
          : "";

      const rowsHtml = (entry.cards || [])
        .map((card) => {
          const isDone = Boolean(card.completed);
          const desc = card.description
            ? `<p class="cards-item-desc">${esc(card.description)}</p>`
            : "";
          const badge = isDone
            ? '<span class="cards-item-done-badge">Done</span>'
            : "";
          return `<div class="cards-history-card${isDone ? " is-completed" : ""}">
            <div class="cards-item-head">
              <span class="cards-item-title">${esc(card.title)}</span>
              ${badge}
            </div>
            ${desc}
          </div>`;
        })
        .join("");

      return `<section class="cards-history-day">
        <div class="cards-history-day-head">
          <div class="cards-history-day-meta">
            <h2 class="cards-history-date">${esc(dateText)}</h2>
            ${yesterdayTag}
          </div>
          <span class="cards-progress-text">${done}/${total}</span>
        </div>
        <div class="cards-progress-track cards-history-track" aria-hidden="true">
          <div class="cards-progress-fill" style="width:${pct}%"></div>
        </div>
        <div class="cards-list cards-history-cards">${rowsHtml}</div>
      </section>`;
    })
    .join("");
}

/** Render the Cards Overview panel (`#cardsOverviewPanel`). */
function renderOverview() {
  const cards = getCards();
  const total = cards.length;
  const done = cards.filter((c) => c.completed).length;
  const pct = total > 0 ? (done / total) * 100 : 0;

  const bar = $("cardsOverviewProgressBar");
  const text = $("cardsOverviewProgressText");
  const container = $("cardsContainer");
  if (bar) bar.style.width = `${pct}%`;
  if (text) text.textContent = `${done}/${total}`;
  if (container) container.innerHTML = buildCardsOverviewHTML(cards);
}

/** Render the Focus Mode panel (`#cardsFocusPanel`) for the currently focused card. */
function renderFocus() {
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
    const completed = Boolean(card.completed);
    doneBtn.textContent = completed ? "Undo" : "Done";
    doneBtn.classList.toggle("is-completed", completed);
  }
}

/** Render the Cards History view (`#cardsHistoryList`). */
function renderHistory(now = new Date()) {
  const container = $("cardsHistoryList");
  if (!container) return;
  container.innerHTML = buildCardsHistoryHTML(getCardsHistory(), now);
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
    syncCardsRollover();
    scheduleMidnightTimer();
  };

  const delayMs = Math.max(1, targetMs - now.getTime());
  midnightTimerId = setTimeout(arm, delayMs);
  midnightTimerId.unref?.();
}

/** Check for midnight rollover now and notify active views when state rolls over. */
export function syncCardsRollover(nowMs = Date.now()) {
  const res = rolloverCardsIfNeeded(nowMs);
  if (res.ok && res.rolledOver) {
    refreshCardsView();
    callbacks.onCardsChanged();
  }
  return res;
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

  $("cardsHistoryBtn")?.addEventListener("click", () => {
    callbacks.onNavigate("#cards-history");
  });

  $("cardsAddBtn")?.addEventListener("click", () => {
    openAddCardSheet();
  });

  $("cardsHistoryBackBtn")?.addEventListener("click", () => {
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

  $("cardActionDeleteBtn")?.addEventListener("click", async () => {
    if (deletingCard || !focusedCardId) return;
    const targetId = focusedCardId;
    const card = getCardById(targetId);
    closeTray("cardActionsSheet");
    if (!card) {
      callbacks.onNavigate("#cards");
      return;
    }

    let confirmed = false;
    deletingCard = true;
    try {
      confirmed = await askConfirm(`Delete “${card.title}”?`, "Delete card");
    } finally {
      deletingCard = false;
    }
    if (!confirmed || currentMode !== "focus" || focusedCardId !== targetId) {
      return;
    }

    const res = deleteCard(targetId);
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
      syncCardsRollover();
      scheduleMidnightTimer();
    });
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    const onWake = () => {
      syncCardsRollover();
      scheduleMidnightTimer();
    };
    window.addEventListener("focus", onWake);
    window.addEventListener("pageshow", onWake);
  }

  scheduleMidnightTimer();
}

/** Activate the Cards Overview view (`#cards`). */
export function activateCardsOverviewView() {
  rolloverCardsIfNeeded();
  currentMode = "overview";
  focusedCardId = null;
  syncCardsSubPanels();
  renderOverview();
  scheduleMidnightTimer();
}

/** Activate Focus Mode for a specific card (`#cards-focus=<cardId>`). */
export function activateCardsFocusView(cardId) {
  rolloverCardsIfNeeded();
  if (!getCardById(cardId)) return false;
  currentMode = "focus";
  focusedCardId = cardId;
  syncCardsSubPanels();
  renderFocus();
  scheduleMidnightTimer();
  return true;
}

/** Activate the Cards History view (`#cards-history`). */
export function activateCardsHistoryView() {
  rolloverCardsIfNeeded();
  currentMode = "history";
  focusedCardId = null;
  renderHistory(new Date());
  scheduleMidnightTimer();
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
    renderHistory(new Date());
  }
}
