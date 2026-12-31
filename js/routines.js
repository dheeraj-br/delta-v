/**
 * Routines Library, Focus Step Runner, Queue Drawer & Per-Routine History views:
 * - Library home showing routine cards with next-step hints and progress bars
 * - Single-step focus runner with segmented progress bar, directional card transitions,
 *   collapsible descriptions, completion screen, and Queue step-jump/reorder tray
 * - Exact midnight rollover and desktop keyboard navigation
 */

import { DRAG_HANDLE_ICON } from "./constants.js";
import {
  initRoutineDragManager,
  initRoutineStepDragManager,
} from "./dragManager.js";
import { renderRoutineHistoryTrackerHTML } from "./habits.js";
import {
  openAddRoutineSheet,
  openAddRoutineStepSheet,
  openEditRoutineStepSheet,
  openRenameRoutineSheet,
} from "./sheets/routineSheet.js";
import { askConfirm, toast } from "./sheets/modalSheets.js";
import {
  bindTrayClose,
  closeTray,
  hasOpenTray,
  isTrayOpen,
  openTray,
} from "./sheets/trayManager.js";
import {
  deleteRoutine,
  getRoutineById,
  getRoutineProgressForDate,
  getRoutines,
  isRoutineStepDoneOnDate,
  resetRoutineTodayProgress,
  setRoutineSessionState,
  toggleRoutineStepDone,
} from "./store.js";
import { $, createAsyncLock, esc, toDayStr } from "./utils.js";

let initialized = false;
let currentMode = null; // null | "overview" | "runner" | "history"
let activeRoutineId = null;
let renderedStepKey = null;
let isDescriptionExpanded = false;
let pendingAnimDir = null; // null | "next" | "prev"
let midnightTimerId = null;
const runRoutineDelete = createAsyncLock();

let callbacks = {
  onNavigate: () => {},
  onRoutinesChanged: () => {},
  registerDragCancel: () => {},
};

/** Build the Routines Library Home cards HTML (`#routinesList`). */
export function buildRoutinesOverviewHTML(routines, todayKey = toDayStr()) {
  if (!Array.isArray(routines) || routines.length === 0) {
    return `<div class="empty">No routines yet. Tap <strong>+</strong> to add your first routine.</div>`;
  }

  return routines
    .map((routine) => {
      const { total, done, currentIndex } = getRoutineProgressForDate(
        routine,
        todayKey,
      );
      const pct = total > 0 ? Math.round((done / total) * 100) : 0;
      const isFinished = total > 0 && done === total;
      const subtitle =
        total === 0
          ? "No steps yet"
          : isFinished
            ? "Ready to run again"
            : `Next: ${routine.steps[currentIndex].title}`;

      return `<article class="routine-home-card" data-routine-id="${esc(routine.id)}">
        <button class="routine-home-open" type="button">
          <h2 class="routine-home-title">${esc(routine.title)}</h2>
          <p class="routine-home-sub">${esc(subtitle)}</p>
          <div class="routine-home-progress">
            <div class="routine-home-track">
              <div class="routine-home-fill${isFinished ? " is-complete" : ""}" style="width: ${pct}%"></div>
            </div>
            <span class="routine-home-count">${done}/${total}</span>
          </div>
        </button>
        <button
          class="drag-handle card-drag-handle routine-drag-handle"
          type="button"
          aria-keyshortcuts="ArrowUp ArrowDown"
          aria-label="${esc(`Reorder ${routine.title}`)}"
        >${DRAG_HANDLE_ICON}</button>
      </article>`;
    })
    .join("");
}

/** Build the Queue tray step list HTML for a routine. */
export function buildRoutineQueueHTML(routine, todayKey = toDayStr()) {
  const steps = Array.isArray(routine?.steps) ? routine.steps : [];
  if (steps.length === 0) {
    return '<div class="empty">No steps yet. Tap <strong>+</strong> to add your first step.</div>';
  }

  const { currentIndex, isCompleteView } = getRoutineProgressForDate(
    routine,
    todayKey,
  );

  return steps
    .map((step, idx) => {
      const isDone = isRoutineStepDoneOnDate(step, todayKey);
      const isActive = !isCompleteView && idx === currentIndex;

      let statusBadge =
        '<span class="routine-queue-status is-pending">Up Next</span>';
      let dot = `<span class="routine-queue-dot">${idx + 1}</span>`;
      let rowModifier = "";

      if (isDone) {
        statusBadge =
          '<span class="routine-queue-status is-done">Done</span>';
        dot =
          '<span class="routine-queue-dot is-done" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>';
      } else if (isActive) {
        statusBadge =
          '<span class="routine-queue-status is-active">Active</span>';
        dot = `<span class="routine-queue-dot is-active">${idx + 1}</span>`;
        rowModifier = " is-active";
      }

      return `<div class="routine-queue-item${rowModifier}" data-step-id="${esc(step.id)}">
        <button class="routine-queue-jump" type="button" data-jump-step-id="${esc(step.id)}">
          ${dot}
          <span class="routine-queue-item-title">${esc(step.title)}</span>
          ${statusBadge}
        </button>
        <button
          class="drag-handle card-drag-handle routine-step-drag-handle"
          type="button"
          aria-keyshortcuts="ArrowUp ArrowDown"
          aria-label="${esc(`Reorder ${step.title}`)}"
        >${DRAG_HANDLE_ICON}</button>
      </div>`;
    })
    .join("");
}

/** Sync description clamping & Show more / Show less toggle inside the runner card. */
function syncRoutineDescToggle(stageEl, rawDescription) {
  const descEl = stageEl?.querySelector?.(".routine-step-desc");
  const toggleBtn = stageEl?.querySelector?.(".routine-step-desc-toggle");
  if (!descEl || !toggleBtn) return;

  const text = String(rawDescription ?? "");
  if (!text) {
    toggleBtn.classList.add("hidden");
    return;
  }

  descEl.classList.add("is-collapsed");
  const hasLayoutMeasurement =
    typeof descEl.scrollHeight === "number" &&
    typeof descEl.clientHeight === "number" &&
    descEl.clientHeight > 0;
  const overflows = hasLayoutMeasurement
    ? descEl.scrollHeight > descEl.clientHeight + 1
    : text.length > 220 || text.split("\n").length > 4;

  if (!overflows) {
    toggleBtn.classList.add("hidden");
    toggleBtn.setAttribute("aria-expanded", "false");
    return;
  }

  descEl.classList.toggle("is-collapsed", !isDescriptionExpanded);
  toggleBtn.classList.remove("hidden");
  toggleBtn.setAttribute("aria-expanded", String(isDescriptionExpanded));
  toggleBtn.textContent = isDescriptionExpanded ? "Show less" : "Show more";
}

/** Render the Routines Overview panel (`#routinesOverviewPanel`). */
function renderOverview() {
  const container = $("routinesList");
  if (!container) return;
  container.innerHTML = buildRoutinesOverviewHTML(getRoutines(), toDayStr());
}

/** Render the Queue tray list if open or requested. */
function renderQueueSheet(routine = null) {
  const target = routine || (activeRoutineId ? getRoutineById(activeRoutineId) : null);
  if (!target) return;
  const titleEl = $("routineQueueTitle");
  const listEl = $("routineQueueList");
  if (titleEl) titleEl.textContent = target.title;
  if (listEl) listEl.innerHTML = buildRoutineQueueHTML(target, toDayStr());
}

/** Render the Active Routine Runner panel (`#routinesRunnerPanel`). */
function renderRunner() {
  const routine = activeRoutineId ? getRoutineById(activeRoutineId) : null;
  if (!routine) {
    callbacks.onNavigate("#routines");
    return;
  }

  const todayKey = toDayStr();
  const { total, done, currentIndex, currentStep, isCompleteView } =
    getRoutineProgressForDate(routine, todayKey);

  const progressLabel = $("routineProgressLabel");
  const doneCounterBtn = $("routineDoneCounterBtn");
  const segmentedBar = $("routineSegmentedBar");
  const stageEl = $("routineRunnerStage");
  const bottomBar = $("routineBottomBar");

  if (progressLabel) {
    progressLabel.textContent =
      total === 0
        ? "0 steps"
        : isCompleteView
          ? "Complete"
          : `Step ${currentIndex + 1} of ${total}`;
  }
  if (doneCounterBtn) {
    doneCounterBtn.textContent = `${done}/${total} Done`;
    doneCounterBtn.disabled = total === 0;
  }

  if (segmentedBar) {
    segmentedBar.classList.toggle("hidden", total === 0);
    segmentedBar.classList.toggle("is-dense", total > 12);
    if (total > 0) {
      segmentedBar.style.gridTemplateColumns = `repeat(${total}, minmax(0, 1fr))`;
      segmentedBar.innerHTML = routine.steps
        .map((step, idx) => {
          const stepDone = isRoutineStepDoneOnDate(step, todayKey);
          const isActive = !isCompleteView && idx === currentIndex;
          const cls = stepDone
            ? "is-done"
            : isActive
              ? "is-active"
              : "is-pending";
          return `<span class="routine-segment ${cls}" aria-hidden="true"></span>`;
        })
        .join("");
    } else {
      segmentedBar.innerHTML = "";
    }
  }

  const animClass =
    pendingAnimDir === "prev"
      ? " is-anim-prev"
      : pendingAnimDir === "next"
        ? " is-anim-next"
        : "";
  pendingAnimDir = null;

  if (total === 0) {
    renderedStepKey = null;
    isDescriptionExpanded = false;
    bottomBar?.classList.add("hidden");
    if (stageEl) {
      stageEl.innerHTML = `<div class="routine-empty-card">
        <p class="routine-empty-title">No steps yet</p>
        <p class="routine-empty-sub">Tap <strong>+</strong> to add your first step to this routine.</p>
        <button class="btn primary routine-empty-btn" type="button" id="routineEmptyAddStepBtn">Add Step</button>
      </div>`;
    }
    if (isTrayOpen("routineQueueSheet")) renderQueueSheet(routine);
    return;
  }

  if (isCompleteView) {
    renderedStepKey = null;
    isDescriptionExpanded = false;
    bottomBar?.classList.add("hidden");
    const stepNoun = total === 1 ? "step" : "steps";
    if (stageEl) {
      stageEl.innerHTML = `<div class="routine-complete-card${animClass}">
        <div class="routine-complete-icon" aria-hidden="true">
          <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="20 6 9 17 4 12" />
          </svg>
        </div>
        <span class="routine-complete-pill">Chain Complete</span>
        <h2 class="routine-complete-title">Session Complete!</h2>
        <p class="routine-complete-sub">You finished all ${total} ${stepNoun} in your routine without losing focus.</p>
        <div class="routine-complete-actions">
          <button class="routine-complete-primary-btn" type="button" data-routine-complete-action="review">Review Steps</button>
          <button class="btn routine-complete-secondary-btn" type="button" data-routine-complete-action="restart">Back to Step 1</button>
        </div>
      </div>`;
    }
    if (isTrayOpen("routineQueueSheet")) renderQueueSheet(routine);
    return;
  }

  bottomBar?.classList.remove("hidden");
  const step = currentStep;
  const nextStepKey = `${routine.id}:${step.id}`;
  if (renderedStepKey !== nextStepKey) {
    renderedStepKey = nextStepKey;
    isDescriptionExpanded = false;
  }
  const isDone = isRoutineStepDoneOnDate(step, todayKey);

  if (stageEl) {
    const doneIndicatorHTML = isDone
      ? `<span class="routine-step-done-indicator">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="20 6 9 17 4 12" />
          </svg>
          Done
        </span>`
      : "";

    const descHTML = step.description
      ? `<div class="routine-step-desc-wrap">
          <p class="routine-step-desc">${esc(step.description)}</p>
          <button class="routine-step-desc-toggle hidden" type="button" aria-expanded="false">Show more</button>
        </div>`
      : "";

    stageEl.innerHTML = `<article class="routine-step-card${animClass}">
      <div class="routine-step-card-head">
        <span class="routine-step-badge">Step ${currentIndex + 1}</span>
        <div class="routine-step-card-meta">
          ${doneIndicatorHTML}
          <button class="routine-step-edit-btn" type="button" data-routine-edit-step="${esc(step.id)}" title="Edit this step">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
              <path d="m15 5 4 4" />
            </svg>
            Edit
          </button>
        </div>
      </div>
      <h2 class="routine-step-title">${esc(step.title)}</h2>
      ${descHTML}
    </article>`;

    syncRoutineDescToggle(stageEl, step.description);
  }

  const prevBtn = $("routinePrevBtn");
  const doneBtn = $("routineDoneBtn");
  const doneLabel = $("routineDoneLabel");
  const nextBtn = $("routineNextBtn");
  const nextLabel = $("routineNextLabel");

  if (prevBtn) prevBtn.disabled = currentIndex === 0;
  if (doneBtn) doneBtn.classList.toggle("is-done", isDone);
  if (doneLabel) doneLabel.textContent = isDone ? "Undo" : "Done";
  if (nextLabel) {
    nextLabel.textContent = currentIndex === total - 1 ? "Finish" : "Next";
  }
  if (nextBtn) {
    nextBtn.setAttribute(
      "aria-label",
      currentIndex === total - 1 ? "Finish routine" : "Next step",
    );
  }

  if (isTrayOpen("routineQueueSheet")) renderQueueSheet(routine);
}

/** Render the dedicated per-routine read-only Monthly & Weekly history view. */
function renderRoutineHistory(anchor = new Date()) {
  const routine = activeRoutineId ? getRoutineById(activeRoutineId) : null;
  if (!routine) {
    callbacks.onNavigate("#routines");
    return;
  }
  const container = $("routineHistoryContainer");
  if (container) {
    container.innerHTML = renderRoutineHistoryTrackerHTML(routine, anchor);
  }
}

/** Toggle visibility between Overview and Runner panels inside `#routinesView`. */
function syncRoutinesSubPanels() {
  $("routinesOverviewPanel")?.classList.toggle(
    "hidden",
    currentMode !== "overview",
  );
  $("routinesRunnerPanel")?.classList.toggle(
    "hidden",
    currentMode !== "runner",
  );
}

/** Scroll the runner viewport back to top cleanly after changing steps. */
function resetRunnerScroll() {
  const stage = $("routineRunnerStage");
  if (stage) stage.scrollTop = 0;
  if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
    window.scrollTo(0, 0);
  }
}

/** Step backward or forward inside the active routine (without auto-marking done). */
function stepRunner(delta) {
  const routine = activeRoutineId ? getRoutineById(activeRoutineId) : null;
  if (!routine) {
    callbacks.onNavigate("#routines");
    return;
  }
  const steps = routine.steps || [];
  if (steps.length === 0) return;

  const { currentIndex, isCompleteView } = getRoutineProgressForDate(
    routine,
    toDayStr(),
  );
  if (isCompleteView) return;

  const nextIdx = currentIndex + delta;
  if (nextIdx < 0) return;

  isDescriptionExpanded = false;
  pendingAnimDir = delta < 0 ? "prev" : "next";

  if (nextIdx >= steps.length) {
    setRoutineSessionState(routine.id, {
      activeStepId: steps[currentIndex].id,
      isCompleteView: true,
    });
  } else {
    setRoutineSessionState(routine.id, {
      activeStepId: steps[nextIdx].id,
      isCompleteView: false,
    });
  }

  renderRunner();
  resetRunnerScroll();
}

/** Jump directly to a specific step inside the active routine and close Queue if open. */
function jumpToRoutineStep(stepId) {
  const routine = activeRoutineId ? getRoutineById(activeRoutineId) : null;
  if (!routine) return;
  const idx = routine.steps.findIndex((s) => s.id === stepId);
  if (idx === -1) return;

  const { currentIndex } = getRoutineProgressForDate(routine, toDayStr());
  pendingAnimDir = idx >= currentIndex ? "next" : "prev";
  isDescriptionExpanded = false;

  setRoutineSessionState(routine.id, {
    activeStepId: stepId,
    isCompleteView: false,
  });

  closeTray("routineQueueSheet");
  renderRunner();
  resetRunnerScroll();
}

/** Toggle completion of the currently focused step for today and sync UI + stats. */
function toggleCurrentStepDone() {
  const routine = activeRoutineId ? getRoutineById(activeRoutineId) : null;
  if (!routine || routine.steps.length === 0) return;

  const { currentStep, isCompleteView } = getRoutineProgressForDate(
    routine,
    toDayStr(),
  );
  if (isCompleteView || !currentStep) return;

  const res = toggleRoutineStepDone(routine.id, currentStep.id);
  if (!res.ok) {
    toast(res.error);
    return;
  }

  toast(res.completed ? "Marked as done" : "Marked as not done");
  pendingAnimDir = null;
  renderRunner();
  callbacks.onRoutinesChanged();
}

/** Open the Queue drawer for the active routine. */
function openQueueDrawer(triggerEl = null) {
  const routine = activeRoutineId ? getRoutineById(activeRoutineId) : null;
  if (!routine) return;
  renderQueueSheet(routine);
  openTray("routineQueueSheet", {
    ...(triggerEl ? { returnFocusEl: triggerEl } : {}),
  });
}

/** Cancel any pending midnight rollover timeout. */
function clearMidnightTimer() {
  if (midnightTimerId !== null) {
    clearTimeout(midnightTimerId);
    midnightTimerId = null;
  }
}

/** Schedule an exact-midnight timer for the next local `00:00:00.000`. */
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

  midnightTimerId = setTimeout(arm, Math.max(1, targetMs - now.getTime()));
  midnightTimerId.unref?.();
}

/** Refresh active routines and stats views when the calendar day advances or app resumes. */
function handleDayBoundaryRefresh() {
  refreshRoutinesView();
  callbacks.onRoutinesChanged();
}

/** Initialize Routines views, Queue drawer, actions tray, drag-and-drop, and keyboard shortcuts once. */
export function initRoutinesView({
  onNavigate,
  onRoutinesChanged,
  registerDragCancel,
} = {}) {
  callbacks = {
    onNavigate: onNavigate || (() => {}),
    onRoutinesChanged: onRoutinesChanged || (() => {}),
    registerDragCancel: registerDragCancel || (() => {}),
  };
  if (initialized) return;
  initialized = true;

  const routinesListEl = $("routinesList");
  if (routinesListEl) {
    const routineDragManager = initRoutineDragManager(
      routinesListEl,
      renderOverview,
    );
    callbacks.registerDragCancel(routineDragManager.cancelActiveDrag);
    routinesListEl.addEventListener("keydown", (e) => {
      const handle = e.target.closest(".routine-drag-handle");
      if (handle && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        routineDragManager.handleKeyboardReorder(handle, e.key);
      }
    });
    routinesListEl.addEventListener("click", (e) => {
      const openBtn = e.target.closest(".routine-home-open");
      const card = openBtn?.closest(".routine-home-card");
      const routineId = card?.dataset.routineId;
      if (routineId) {
        callbacks.onNavigate(`#routine=${encodeURIComponent(routineId)}`);
      }
    });
  }

  const queueListEl = $("routineQueueList");
  if (queueListEl) {
    const stepDragManager = initRoutineStepDragManager(
      queueListEl,
      () => activeRoutineId,
      () => {
        renderQueueSheet();
        if (currentMode === "runner") renderRunner();
        callbacks.onRoutinesChanged();
      },
    );
    callbacks.registerDragCancel(stepDragManager.cancelActiveDrag);
    queueListEl.addEventListener("keydown", (e) => {
      const handle = e.target.closest(".routine-step-drag-handle");
      if (handle && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        stepDragManager.handleKeyboardReorder(handle, e.key);
      }
    });
    queueListEl.addEventListener("click", (e) => {
      const jumpBtn = e.target.closest("[data-jump-step-id]");
      const stepId = jumpBtn?.dataset.jumpStepId;
      if (stepId) jumpToRoutineStep(stepId);
    });
  }

  $("routinesBackBtn")?.addEventListener("click", () => {
    callbacks.onNavigate("");
  });
  $("routinesAddBtn")?.addEventListener("click", () => {
    openAddRoutineSheet();
  });

  $("routineRunnerBackBtn")?.addEventListener("click", () => {
    callbacks.onNavigate("#routines");
  });
  $("routineQueueBtn")?.addEventListener("click", (e) => {
    openQueueDrawer(e.currentTarget);
  });
  $("routineDoneCounterBtn")?.addEventListener("click", (e) => {
    openQueueDrawer(e.currentTarget);
  });
  $("routineSegmentedBar")?.addEventListener("click", (e) => {
    openQueueDrawer(e.currentTarget);
  });
  $("routineSegmentedBar")?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    openQueueDrawer(e.currentTarget);
  });
  $("routineAddStepBtn")?.addEventListener("click", () => {
    if (activeRoutineId) openAddRoutineStepSheet(activeRoutineId);
  });

  bindTrayClose("routineQueueSheet", "closeRoutineQueueSheet");

  const menuBtn = $("routineMenuBtn");
  menuBtn?.addEventListener("click", () => {
    if (currentMode !== "runner" || !activeRoutineId) return;
    menuBtn.setAttribute("aria-expanded", "true");
    openTray("routineActionsSheet", {
      returnFocusEl: menuBtn,
      onClose: () => menuBtn.setAttribute("aria-expanded", "false"),
    });
  });

  bindTrayClose("routineActionsSheet", "closeRoutineActionsSheet");

  $("routineActionRenameBtn")?.addEventListener("click", () => {
    const targetId = activeRoutineId;
    closeTray("routineActionsSheet");
    if (targetId) openRenameRoutineSheet(targetId);
  });

  $("routineActionResetBtn")?.addEventListener("click", () => {
    const targetId = activeRoutineId;
    closeTray("routineActionsSheet");
    if (!targetId) return;
    const res = resetRoutineTodayProgress(targetId);
    if (!res.ok) {
      toast(res.error);
      return;
    }
    isDescriptionExpanded = false;
    pendingAnimDir = "prev";
    renderRunner();
    callbacks.onRoutinesChanged();
    toast("Today's progress reset");
  });

  $("routineActionHistoryBtn")?.addEventListener("click", () => {
    const targetId = activeRoutineId;
    closeTray("routineActionsSheet");
    if (targetId) {
      callbacks.onNavigate(`#routine-history=${encodeURIComponent(targetId)}`);
    }
  });

  $("routineActionDeleteBtn")?.addEventListener("click", async () => {
    if (runRoutineDelete.isLocked() || !activeRoutineId) return;
    const targetId = activeRoutineId;
    const routine = getRoutineById(targetId);
    closeTray("routineActionsSheet");
    if (!routine) {
      callbacks.onNavigate("#routines");
      return;
    }

    const res = await runRoutineDelete(async () => {
      const confirmed = await askConfirm(
        `Delete “${routine.title}”?`,
        "Delete routine",
      );
      if (!confirmed || currentMode !== "runner" || activeRoutineId !== targetId) {
        return null;
      }
      return deleteRoutine(targetId);
    });
    if (!res) return;

    if (!res.ok) {
      toast(res.error);
      return;
    }
    toast("Routine deleted");
    callbacks.onRoutinesChanged();
    callbacks.onNavigate("#routines");
  });

  $("routineHistoryBackBtn")?.addEventListener("click", () => {
    if (activeRoutineId) {
      callbacks.onNavigate(`#routine=${encodeURIComponent(activeRoutineId)}`);
      return;
    }
    callbacks.onNavigate("#routines");
  });

  $("routineRunnerStage")?.addEventListener("click", (e) => {
    if (e.target.closest("#routineEmptyAddStepBtn")) {
      if (activeRoutineId) openAddRoutineStepSheet(activeRoutineId);
      return;
    }

    const editBtn = e.target.closest("[data-routine-edit-step]");
    if (editBtn) {
      const stepId = editBtn.dataset.routineEditStep;
      if (activeRoutineId && stepId) {
        openEditRoutineStepSheet(activeRoutineId, stepId);
      }
      return;
    }

    if (e.target.closest(".routine-step-desc-toggle")) {
      isDescriptionExpanded = !isDescriptionExpanded;
      const stageEl = $("routineRunnerStage");
      const routine = activeRoutineId ? getRoutineById(activeRoutineId) : null;
      const step = routine
        ? getRoutineProgressForDate(routine, toDayStr()).currentStep
        : null;
      if (stageEl && step) syncRoutineDescToggle(stageEl, step.description);
      return;
    }

    const completeBtn = e.target.closest("[data-routine-complete-action]");
    if (completeBtn) {
      const action = completeBtn.dataset.routineCompleteAction;
      if (action === "review") {
        openQueueDrawer(completeBtn);
      } else if (action === "restart") {
        const routine = activeRoutineId ? getRoutineById(activeRoutineId) : null;
        if (routine && routine.steps.length > 0) {
          isDescriptionExpanded = false;
          pendingAnimDir = "prev";
          setRoutineSessionState(routine.id, {
            activeStepId: routine.steps[0].id,
            isCompleteView: false,
          });
          renderRunner();
          resetRunnerScroll();
        }
      }
    }
  });

  $("routinePrevBtn")?.addEventListener("click", () => stepRunner(-1));
  $("routineNextBtn")?.addEventListener("click", () => stepRunner(1));
  $("routineDoneBtn")?.addEventListener("click", toggleCurrentStepDone);

  if (
    typeof document !== "undefined" &&
    typeof document.addEventListener === "function"
  ) {
    document.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || currentMode !== "runner" || hasOpenTray()) return;
      const routine = activeRoutineId ? getRoutineById(activeRoutineId) : null;
      if (!routine || routine.steps.length === 0) return;

      const { currentIndex, isCompleteView } = getRoutineProgressForDate(
        routine,
        toDayStr(),
      );
      if (isCompleteView) return;

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepRunner(-1);
      } else if (e.key === "ArrowRight") {
        if (currentIndex < routine.steps.length - 1) {
          e.preventDefault();
          stepRunner(1);
        }
      } else if (e.key === "Enter") {
        if (
          e.target?.closest?.(
            "button, [role='button'], a, input, textarea, select",
          )
        ) {
          return;
        }
        e.preventDefault();
        toggleCurrentStepDone();
      } else if (e.key === "Escape") {
        e.preventDefault();
        callbacks.onNavigate("#routines");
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

  if (
    typeof window !== "undefined" &&
    typeof window.addEventListener === "function"
  ) {
    const onWake = () => {
      handleDayBoundaryRefresh();
      scheduleMidnightTimer();
    };
    window.addEventListener("focus", onWake);
    window.addEventListener("pageshow", onWake);
    window.addEventListener("resize", () => {
      if (currentMode !== "runner" || !activeRoutineId) return;
      const routine = getRoutineById(activeRoutineId);
      const stageEl = $("routineRunnerStage");
      if (!routine || !stageEl) return;
      const { currentStep, isCompleteView } = getRoutineProgressForDate(
        routine,
        toDayStr(),
      );
      if (!isCompleteView && currentStep) {
        syncRoutineDescToggle(stageEl, currentStep.description);
      }
    });
  }

  scheduleMidnightTimer();
}

/** Activate the Routines Library Overview view (`#routines`). */
export function activateRoutinesOverviewView() {
  currentMode = "overview";
  activeRoutineId = null;
  isDescriptionExpanded = false;
  pendingAnimDir = null;
  syncRoutinesSubPanels();
  renderOverview();
  scheduleMidnightTimer();
}

/** Activate the Active Routine Runner view (`#routine=<routineId>`). */
export function activateRoutineRunnerView(routineId) {
  if (!getRoutineById(routineId)) return false;
  const switchedRoutine = activeRoutineId !== routineId;
  currentMode = "runner";
  activeRoutineId = routineId;
  isDescriptionExpanded = false;
  pendingAnimDir = switchedRoutine ? "next" : null;
  syncRoutinesSubPanels();
  renderRunner();
  resetRunnerScroll();
  scheduleMidnightTimer();
  return true;
}

/** Activate the dedicated per-routine read-only History view (`#routine-history=<routineId>`). */
export function activateRoutineHistoryView(routineId) {
  if (!getRoutineById(routineId)) return false;
  currentMode = "history";
  activeRoutineId = routineId;
  renderRoutineHistory(new Date());
  scheduleMidnightTimer();
  return true;
}

/** Clear active Routines route state when leaving Routines views. */
export function deactivateRoutinesView() {
  currentMode = null;
  activeRoutineId = null;
  renderedStepKey = null;
  isDescriptionExpanded = false;
  pendingAnimDir = null;
  $("routineMenuBtn")?.setAttribute("aria-expanded", "false");
}

/** Re-render whichever Routines view is currently active. */
export function refreshRoutinesView() {
  if (currentMode === "overview") {
    renderOverview();
  } else if (currentMode === "runner") {
    if (!activeRoutineId || !getRoutineById(activeRoutineId)) {
      callbacks.onNavigate("#routines");
      return;
    }
    renderRunner();
  } else if (currentMode === "history") {
    renderRoutineHistory(new Date());
  }
}
