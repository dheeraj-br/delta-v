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
  commitCountdownsMutation,
  commitHabitsMutation,
  commitRoutinesMutation,
  commitSnapshotMutation,
  getCountdownsRef,
  getHabitsRef,
  getMementoConfigRef,
  getMenuOrderRef,
  getRoutinesRef,
  isValidCalendarDayKey,
  normalizeHabitColor,
  persistMementoConfig,
  persistMenuOrder,
  reorderByIds,
  restoreMenuOrderSnapshot,
  setCountdownsRef,
  setHabitsRef,
  setMementoConfigRef,
  setMenuOrderRef,
  setRoutinesRef,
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

/* ── Routines CRUD ───────────────────────────────────────────────────────── */

/** Return true if `step` was marked done on `dateKey` (`YYYY-MM-DD`). */
export function isRoutineStepDoneOnDate(step, dateKey = toDayStr(Date.now())) {
  if (!step || !step.done || !isValidCalendarDayKey(dateKey)) return false;
  return step.done[dateKey] === true;
}

/** Resolve daily progress, active step index, and completion state for `routine` on `dateKey`. */
export function getRoutineProgressForDate(
  routine,
  dateKey = toDayStr(Date.now()),
) {
  const steps = Array.isArray(routine?.steps) ? routine.steps : [];
  const total = steps.length;
  if (total === 0) {
    return {
      total: 0,
      done: 0,
      currentIndex: 0,
      currentStep: null,
      isCompleteView: false,
    };
  }

  let done = 0;
  for (const step of steps) {
    if (isRoutineStepDoneOnDate(step, dateKey)) done += 1;
  }

  const sameSessionDay = routine?.sessionDate === dateKey;
  let currentIndex = 0;
  if (sameSessionDay && routine?.activeStepId) {
    const idx = steps.findIndex((s) => s.id === routine.activeStepId);
    if (idx !== -1) currentIndex = idx;
  }

  const isCompleteView = sameSessionDay && Boolean(routine?.isCompleteView);
  return {
    total,
    done,
    currentIndex,
    currentStep: steps[currentIndex] || null,
    isCompleteView,
  };
}

/** Return the in-memory list of routines. */
export function getRoutines() {
  return getRoutinesRef();
}

/** Find a routine by ID, or return null if missing. */
export function getRoutineById(routineId) {
  return getRoutinesRef().find((r) => r.id === routineId) || null;
}

/** Find a step inside a routine by IDs, returning `{ routine, step }` or nulls. */
export function getRoutineStepById(routineId, stepId) {
  const routine = getRoutineById(routineId);
  if (!routine) return { routine: null, step: null };
  const step = (routine.steps || []).find((s) => s.id === stepId) || null;
  return { routine, step };
}

/** Create and persist a new routine (`createdDate` defaults to today). */
export function createRoutine(
  { title, createdDate } = {},
  nowMs = Date.now(),
) {
  const cleanTitle = normalizeSingleLine(title, NAME_MAX);
  if (!cleanTitle) return { ok: false, error: "Enter a routine name" };

  const todayKey = isValidCalendarDayKey(createdDate)
    ? createdDate
    : toDayStr(nowMs);
  return commitRoutinesMutation(() => {
    const routine = {
      id: generateId(),
      title: cleanTitle,
      createdDate: todayKey,
      steps: [],
      sessionDate: todayKey,
      activeStepId: null,
      isCompleteView: false,
    };
    getRoutinesRef().push(routine);
    return { ok: true, routine };
  });
}

/** Rename and persist an existing routine. */
export function updateRoutine(routineId, updates = {}) {
  return commitRoutinesMutation(() => {
    const routine = getRoutineById(routineId);
    if (!routine) return { ok: false, error: "Routine no longer exists" };

    if (updates.title !== undefined) {
      const cleanTitle = normalizeSingleLine(updates.title, NAME_MAX);
      if (!cleanTitle) return { ok: false, error: "Enter a routine name" };
      routine.title = cleanTitle;
    }
    return { ok: true, routine };
  });
}

/** Delete and persist a routine. */
export function deleteRoutine(routineId) {
  return commitRoutinesMutation(() => {
    const list = getRoutinesRef();
    const prevLen = list.length;
    setRoutinesRef(list.filter((r) => r.id !== routineId));
    if (getRoutinesRef().length === prevLen) {
      return { ok: false, error: "Routine was already deleted" };
    }
    return { ok: true };
  });
}

/** Reorder routines and persist the updated sequence. */
export function reorderRoutines(orderedRoutineIds) {
  return commitRoutinesMutation(() => {
    const check = reorderByIds(getRoutinesRef(), orderedRoutineIds);
    if (!check.ok) return check;
    setRoutinesRef(check.reordered);
    return { ok: true };
  });
}

/** Add a new step to `routineId`, activate it in today's session, and persist. */
export function addRoutineStep(
  routineId,
  { title, description = "", createdDate } = {},
  nowMs = Date.now(),
) {
  const cleanTitle = normalizeSingleLine(title, NAME_MAX);
  if (!cleanTitle) return { ok: false, error: "Enter a step title" };

  const todayKey = toDayStr(nowMs);
  const stepCreated = isValidCalendarDayKey(createdDate)
    ? createdDate
    : todayKey;

  return commitRoutinesMutation(() => {
    const routine = getRoutineById(routineId);
    if (!routine) return { ok: false, error: "Routine no longer exists" };

    const step = {
      id: generateId(),
      title: cleanTitle,
      description: normalizeMultiline(description, DESC_MAX),
      createdDate: stepCreated,
      done: {},
    };
    routine.steps.push(step);
    routine.sessionDate = todayKey;
    routine.activeStepId = step.id;
    routine.isCompleteView = false;
    return { ok: true, routine, step };
  });
}

/** Update an existing step's title and/or description and persist. */
export function updateRoutineStep(routineId, stepId, updates = {}) {
  return commitRoutinesMutation(() => {
    const { routine, step } = getRoutineStepById(routineId, stepId);
    if (!routine || !step) {
      return { ok: false, error: "Step no longer exists" };
    }

    if (updates.title !== undefined) {
      const cleanTitle = normalizeSingleLine(updates.title, NAME_MAX);
      if (!cleanTitle) return { ok: false, error: "Enter a step title" };
      step.title = cleanTitle;
    }
    if (updates.description !== undefined) {
      step.description = normalizeMultiline(updates.description, DESC_MAX);
    }
    return { ok: true, routine, step };
  });
}

/** Delete a step from a routine, adjusting today's active step safely, and persist. */
export function deleteRoutineStep(routineId, stepId, nowMs = Date.now()) {
  const todayKey = toDayStr(nowMs);
  return commitRoutinesMutation(() => {
    const routine = getRoutineById(routineId);
    if (!routine) return { ok: false, error: "Routine no longer exists" };

    const idx = routine.steps.findIndex((s) => s.id === stepId);
    if (idx === -1) return { ok: false, error: "Step was already deleted" };

    routine.steps.splice(idx, 1);

    if (routine.steps.length === 0) {
      routine.sessionDate = todayKey;
      routine.activeStepId = null;
      routine.isCompleteView = false;
    } else if (routine.sessionDate !== todayKey) {
      routine.sessionDate = todayKey;
      routine.activeStepId = routine.steps[0].id;
      routine.isCompleteView = false;
    } else if (routine.activeStepId === stepId) {
      const nextStep = routine.steps[Math.min(idx, routine.steps.length - 1)];
      routine.activeStepId = nextStep.id;
      routine.isCompleteView = false;
    }

    return { ok: true, routine };
  });
}

/** Reorder steps inside a routine and persist. */
export function reorderRoutineSteps(routineId, orderedStepIds) {
  return commitRoutinesMutation(() => {
    const routine = getRoutineById(routineId);
    if (!routine) return { ok: false, error: "Routine no longer exists" };

    const check = reorderByIds(routine.steps, orderedStepIds);
    if (!check.ok) return check;
    routine.steps = check.reordered;
    return { ok: true, routine };
  });
}

/** Set or toggle a routine step's completion state for `nowMs`'s calendar day and persist. */
export function toggleRoutineStepDone(
  routineId,
  stepId,
  completed = undefined,
  nowMs = Date.now(),
) {
  const todayKey = toDayStr(nowMs);
  return commitRoutinesMutation(() => {
    const { routine, step } = getRoutineStepById(routineId, stepId);
    if (!routine || !step) {
      return { ok: false, error: "Step no longer exists" };
    }

    const doneMap =
      step.done && typeof step.done === "object" ? { ...step.done } : {};
    const wasDone = doneMap[todayKey] === true;
    const nextDone = completed === undefined ? !wasDone : Boolean(completed);
    if (nextDone) {
      doneMap[todayKey] = true;
    } else {
      delete doneMap[todayKey];
    }
    step.done = doneMap;
    return { ok: true, completed: nextDone, dateKey: todayKey, routine, step };
  });
}

/** Update and persist the current runner position / completion view for today. */
export function setRoutineSessionState(
  routineId,
  { activeStepId, isCompleteView } = {},
  nowMs = Date.now(),
) {
  const todayKey = toDayStr(nowMs);
  return commitRoutinesMutation(() => {
    const routine = getRoutineById(routineId);
    if (!routine) return { ok: false, error: "Routine no longer exists" };

    routine.sessionDate = todayKey;
    if (routine.steps.length === 0) {
      routine.activeStepId = null;
      routine.isCompleteView = false;
      return { ok: true, routine };
    }

    if (activeStepId !== undefined) {
      const valid = routine.steps.some((s) => s.id === activeStepId);
      routine.activeStepId = valid ? activeStepId : routine.steps[0].id;
    } else if (
      !routine.activeStepId ||
      !routine.steps.some((s) => s.id === routine.activeStepId)
    ) {
      routine.activeStepId = routine.steps[0].id;
    }

    if (isCompleteView !== undefined) {
      routine.isCompleteView = Boolean(isCompleteView);
    }

    return { ok: true, routine };
  });
}

/** Clear today's done marks across all steps of `routineId` and reset runner to Step 1. */
export function resetRoutineTodayProgress(routineId, nowMs = Date.now()) {
  const todayKey = toDayStr(nowMs);
  return commitRoutinesMutation(() => {
    const routine = getRoutineById(routineId);
    if (!routine) return { ok: false, error: "Routine no longer exists" };

    for (const step of routine.steps) {
      if (step.done && typeof step.done === "object") {
        delete step.done[todayKey];
      }
    }
    routine.sessionDate = todayKey;
    routine.activeStepId = routine.steps[0]?.id || null;
    routine.isCompleteView = false;
    return { ok: true, routine };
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
