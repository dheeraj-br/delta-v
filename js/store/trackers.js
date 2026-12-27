/**
 * Personal tracking modules persisted in store:
 * Memento mori configuration, Habit Chains, Countdowns, Routine Cards,
 * and Home launcher tile ordering.
 */

import {
  DESC_MAX,
  HABIT_STATUS_CYCLE,
  MEMENTO_BOUNDS,
  NAME_MAX,
} from "../constants.js";
import {
  generateId,
  normalizeHabitStatus,
  normalizeMultiline,
  normalizeSingleLine,
  parseLocalInput,
  toDayStr,
} from "../utils.js";
import {
  commitCardsMutation,
  commitCountdownsMutation,
  commitHabitsMutation,
  commitSnapshotMutation,
  getCardsRef,
  getCountdownsRef,
  getHabitsRef,
  getMementoConfigRef,
  getMenuOrderRef,
  isValidCalendarDayKey,
  normalizeHabitColor,
  persistMementoConfig,
  persistMenuOrder,
  reorderByIds,
  restoreMenuOrderSnapshot,
  setCardsRef,
  setCountdownsRef,
  setHabitsRef,
  setMementoConfigRef,
  setMenuOrderRef,
} from "./state.js";

/* ── Memento Mori Configuration ──────────────────────────────────────────── */

/** Return a copy of the persisted Memento mori life parameters. */
export function getMementoConfig() {
  return { ...getMementoConfigRef() };
}

/** Validate an integer setting against inclusive `[min, max]` bounds. */
function validateBoundedInt(value, { min, max }, label) {
  if (!Number.isInteger(value) || value < min || value > max) {
    return { ok: false, error: `${label} must be between ${min} and ${max}` };
  }
  return { ok: true };
}

/** Validate a `YYYY-MM-DD` calendar date string within `MEMENTO_BOUNDS.birthDate`. */
function validateBirthDate(value) {
  if (typeof value !== "string") {
    return { ok: false, error: "Birthday must be a valid YYYY-MM-DD date" };
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return { ok: false, error: "Birthday must be a valid YYYY-MM-DD date" };
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const yearCheck = validateBoundedInt(year, MEMENTO_BOUNDS.birthYear, "Birth year");
  if (!yearCheck.ok) return yearCheck;
  if (month < 1 || month > 12) {
    return { ok: false, error: "Birthday must be a valid calendar date" };
  }
  const maxDay = new Date(year, month, 0).getDate();
  if (day < 1 || day > maxDay) {
    return { ok: false, error: "Birthday must be a valid calendar date" };
  }
  return { ok: true };
}

/** Validate, update, and persist Memento mori parameters with rollback on failure. */
export function updateMementoConfig(updates = {}) {
  const prev = getMementoConfigRef();
  const next = { ...prev };

  if (updates.birthDate !== undefined) {
    const check = validateBirthDate(updates.birthDate);
    if (!check.ok) return check;
    next.birthDate = updates.birthDate;
    next.birthYear = Number(updates.birthDate.slice(0, 4));
  } else if (updates.birthYear !== undefined) {
    const check = validateBoundedInt(
      updates.birthYear,
      MEMENTO_BOUNDS.birthYear,
      "Birth year",
    );
    if (!check.ok) return check;
    const suffix =
      typeof prev.birthDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(prev.birthDate)
        ? prev.birthDate.slice(4)
        : "-01-01";
    const month = Number(suffix.slice(1, 3));
    const day = Number(suffix.slice(4, 6));
    const maxDay = new Date(updates.birthYear, month, 0).getDate();
    next.birthYear = updates.birthYear;
    next.birthDate = `${String(updates.birthYear).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(Math.min(day, maxDay)).padStart(2, "0")}`;
  }

  if (updates.lifeExpectancy !== undefined) {
    const check = validateBoundedInt(
      updates.lifeExpectancy,
      MEMENTO_BOUNDS.lifeExpectancy,
      "Life expectancy",
    );
    if (!check.ok) return check;
    next.lifeExpectancy = updates.lifeExpectancy;
  }

  setMementoConfigRef(next);
  const res = persistMementoConfig();
  if (!res.ok) {
    setMementoConfigRef(prev);
    return res;
  }
  return { ok: true, config: { ...next } };
}

/* ── Habit Chains CRUD ───────────────────────────────────────────────────── */

/** Return the in-memory list of all habit chains. */
export function getHabits() {
  return getHabitsRef();
}

/** Find a habit chain by ID, or return null if missing. */
export function getHabitById(habitId) {
  return getHabitsRef().find((h) => h.id === habitId) || null;
}

/** Create and persist a new habit chain. */
export function createHabit({ name, color } = {}) {
  const cleanName = normalizeSingleLine(name, NAME_MAX);
  if (!cleanName) return { ok: false, error: "Enter a habit chain name" };
  const habit = {
    id: generateId(),
    name: cleanName,
    color: normalizeHabitColor(color),
    done: {},
  };
  return commitHabitsMutation(() => {
    getHabitsRef().push(habit);
    return { ok: true, habit };
  });
}

/** Rename or recolor and persist an existing habit chain. */
export function updateHabit(habitId, updates = {}) {
  return commitHabitsMutation(() => {
    const habit = getHabitById(habitId);
    if (!habit) return { ok: false, error: "Habit chain no longer exists" };

    if (updates.name !== undefined) {
      const cleanName = normalizeSingleLine(updates.name, NAME_MAX);
      if (!cleanName) return { ok: false, error: "Enter a habit chain name" };
      habit.name = cleanName;
    }
    if (updates.color !== undefined) {
      habit.color = normalizeHabitColor(updates.color);
    }
    return { ok: true, habit };
  });
}

/** Delete and persist a habit chain. */
export function deleteHabit(habitId) {
  return commitHabitsMutation(() => {
    const list = getHabitsRef();
    const prevLen = list.length;
    setHabitsRef(list.filter((h) => h.id !== habitId));
    if (getHabitsRef().length === prevLen) {
      return { ok: false, error: "Habit chain was already deleted" };
    }
    return { ok: true };
  });
}

/** Reorder habit chains and persist the updated sequence. */
export function reorderHabits(orderedHabitIds) {
  return commitHabitsMutation(() => {
    const check = reorderByIds(getHabitsRef(), orderedHabitIds);
    if (!check.ok) return check;
    setHabitsRef(check.reordered);
    return { ok: true };
  });
}

/** Cycle a habit chain's day status (`null -> done -> skipped -> wont -> null`) and persist. */
export function cycleHabitDayStatus(
  habitId,
  dateKey,
  todayKey = toDayStr(Date.now()),
) {
  if (!isValidCalendarDayKey(dateKey)) {
    return { ok: false, error: "Invalid habit date" };
  }
  if (isValidCalendarDayKey(todayKey) && dateKey > todayKey) {
    return { ok: false, error: "Cannot mark future dates" };
  }
  return commitHabitsMutation(() => {
    const habit = getHabitById(habitId);
    if (!habit) return { ok: false, error: "Habit chain no longer exists" };

    const doneMap =
      habit.done && typeof habit.done === "object" ? { ...habit.done } : {};
    const current = normalizeHabitStatus(doneMap[dateKey]);
    const currentIdx = HABIT_STATUS_CYCLE.indexOf(current);
    const next =
      HABIT_STATUS_CYCLE[(currentIdx + 1) % HABIT_STATUS_CYCLE.length];

    if (next) doneMap[dateKey] = next;
    else delete doneMap[dateKey];

    habit.done = doneMap;
    return { ok: true, status: next };
  });
}

/* ── Countdowns CRUD ─────────────────────────────────────────────────────── */

/** Return the in-memory list of all countdown events. */
export function getCountdowns() {
  return getCountdownsRef();
}

/** Find a countdown event by ID, or return null if missing. */
export function getCountdownById(countdownId) {
  return getCountdownsRef().find((c) => c.id === countdownId) || null;
}

/** Create and persist a new countdown event. */
export function createCountdown({ title, targetAt } = {}) {
  const cleanTitle = normalizeSingleLine(title, NAME_MAX);
  if (!cleanTitle) return { ok: false, error: "Enter an event name" };
  if (parseLocalInput(targetAt) == null) {
    return { ok: false, error: "Select an event date and time" };
  }
  const countdown = {
    id: generateId(),
    title: cleanTitle,
    targetAt,
  };
  return commitCountdownsMutation(() => {
    getCountdownsRef().push(countdown);
    return { ok: true, countdown };
  });
}

/** Update and persist an existing countdown event. */
export function updateCountdown(countdownId, updates = {}) {
  return commitCountdownsMutation(() => {
    const countdown = getCountdownById(countdownId);
    if (!countdown) return { ok: false, error: "Countdown no longer exists" };

    if (updates.title !== undefined) {
      const cleanTitle = normalizeSingleLine(updates.title, NAME_MAX);
      if (!cleanTitle) return { ok: false, error: "Enter an event name" };
      countdown.title = cleanTitle;
    }
    if (updates.targetAt !== undefined) {
      if (parseLocalInput(updates.targetAt) == null) {
        return { ok: false, error: "Select an event date and time" };
      }
      countdown.targetAt = updates.targetAt;
    }
    return { ok: true, countdown };
  });
}

/** Delete and persist a countdown event. */
export function deleteCountdown(countdownId) {
  return commitCountdownsMutation(() => {
    const list = getCountdownsRef();
    const prevLen = list.length;
    setCountdownsRef(list.filter((c) => c.id !== countdownId));
    if (getCountdownsRef().length === prevLen) {
      return { ok: false, error: "Countdown was already deleted" };
    }
    return { ok: true };
  });
}

/** Reorder countdown events and persist the updated sequence. */
export function reorderCountdowns(orderedCountdownIds) {
  return commitCountdownsMutation(() => {
    const check = reorderByIds(getCountdownsRef(), orderedCountdownIds);
    if (!check.ok) return check;
    setCountdownsRef(check.reordered);
    return { ok: true };
  });
}

/* ── Routine Cards CRUD ──────────────────────────────────────────────────── */

/** Return true if `card` was marked done on `dateKey` (`YYYY-MM-DD`). */
export function isCardDoneOnDate(card, dateKey = toDayStr(Date.now())) {
  if (!card || !card.done || !isValidCalendarDayKey(dateKey)) return false;
  return card.done[dateKey] === true;
}

/** Return the in-memory list of routine cards. */
export function getCards() {
  return getCardsRef();
}

/** Find a routine card by ID, or return null if missing. */
export function getCardById(cardId) {
  return getCardsRef().find((c) => c.id === cardId) || null;
}

/** Create and persist a new routine card (`createdDate` defaults to today). */
export function createCard(
  { title, description = "", createdDate } = {},
  nowMs = Date.now(),
) {
  const cleanTitle = normalizeSingleLine(title, NAME_MAX);
  if (!cleanTitle) return { ok: false, error: "Enter a card title" };

  const todayKey = isValidCalendarDayKey(createdDate)
    ? createdDate
    : toDayStr(nowMs);
  return commitCardsMutation(() => {
    const card = {
      id: generateId(),
      title: cleanTitle,
      description: normalizeMultiline(description, DESC_MAX),
      createdDate: todayKey,
      done: {},
    };
    getCardsRef().push(card);
    return { ok: true, card };
  });
}

/** Update and persist an existing routine card's title and/or description. */
export function updateCard(cardId, updates = {}) {
  return commitCardsMutation(() => {
    const card = getCardById(cardId);
    if (!card) return { ok: false, error: "Card no longer exists" };

    if (updates.title !== undefined) {
      const cleanTitle = normalizeSingleLine(updates.title, NAME_MAX);
      if (!cleanTitle) return { ok: false, error: "Enter a card title" };
      card.title = cleanTitle;
    }
    if (updates.description !== undefined) {
      card.description = normalizeMultiline(updates.description, DESC_MAX);
    }
    return { ok: true, card };
  });
}

/** Delete and persist a routine card. */
export function deleteCard(cardId) {
  return commitCardsMutation(() => {
    const list = getCardsRef();
    const prevLen = list.length;
    setCardsRef(list.filter((c) => c.id !== cardId));
    if (getCardsRef().length === prevLen) {
      return { ok: false, error: "Card was already deleted" };
    }
    return { ok: true };
  });
}

/** Set or toggle a routine card's completion state for `nowMs`'s calendar day and persist. */
export function toggleCardDone(cardId, completed = undefined, nowMs = Date.now()) {
  const todayKey = toDayStr(nowMs);
  return commitCardsMutation(() => {
    const card = getCardById(cardId);
    if (!card) return { ok: false, error: "Card no longer exists" };

    const doneMap =
      card.done && typeof card.done === "object" ? { ...card.done } : {};
    const wasDone = doneMap[todayKey] === true;
    const nextDone = completed === undefined ? !wasDone : Boolean(completed);
    if (nextDone) {
      doneMap[todayKey] = true;
    } else {
      delete doneMap[todayKey];
    }
    card.done = doneMap;
    return { ok: true, completed: nextDone, dateKey: todayKey, card };
  });
}

/* ── Home Tile Order ─────────────────────────────────────────────────────── */

/** Return the ordered list of tile IDs for `#homeTilesGrid`. */
export function getMenuOrder() {
  return [...getMenuOrderRef()];
}

/** Reorder Home tiles and persist the updated sequence atomically. */
export function reorderMenuItems(orderedIds) {
  return commitSnapshotMutation({
    snapshot: () => JSON.stringify(getMenuOrderRef()),
    restore: restoreMenuOrderSnapshot,
    persist: persistMenuOrder,
    mutate: () => {
      const check = reorderByIds(
        getMenuOrderRef().map((id) => ({ id })),
        orderedIds,
      );
      if (!check.ok) return check;
      setMenuOrderRef(check.reordered.map((item) => item.id));
      return { ok: true };
    },
  });
}
