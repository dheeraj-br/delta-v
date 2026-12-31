/**
 * Controllers for Routine add/rename (`#textPopoutSheet`) and Routine Step
 * add/edit/delete forms (`#routineStepFormSheet`).
 */

import { DESC_MAX, NAME_MAX } from "../constants.js";
import {
  addRoutineStep,
  createRoutine,
  deleteRoutineStep,
  getRoutineById,
  getRoutineStepById,
  updateRoutine,
  updateRoutineStep,
} from "../store.js";
import {
  $,
  createAsyncLock,
  normalizeMultiline,
  normalizeSingleLine,
  syncFieldPreview,
} from "../utils.js";
import {
  askConfirm,
  openTextPopoutSheet,
  toast,
} from "./modalSheets.js";
import { bindTrayClose, closeTray, openTray } from "./trayManager.js";

let stepFormState = {
  mode: "add",
  routineId: "",
  stepId: "",
  title: "",
  description: "",
};

let onDataChangedCallback = null;
let submitLocked = false;
const runStepDelete = createAsyncLock();

/** Open the expanded text box directly to create a new routine. */
export function openAddRoutineSheet() {
  openTextPopoutSheet({
    title: "New routine",
    label: "Routine name",
    value: "",
    placeholder: "Routine name",
    max: NAME_MAX,
    multiline: false,
    required: true,
    emptyMsg: "Enter a routine name",
    doneLabel: "Save",
    onApply: (val) => {
      const res = createRoutine({ title: val });
      if (!res.ok) {
        toast(res.error);
        return;
      }
      onDataChangedCallback?.();
      toast("Routine added");
    },
  });
}

/** Open the expanded text box directly to rename an existing routine. */
export function openRenameRoutineSheet(routineId) {
  const routine = getRoutineById(routineId);
  if (!routine) {
    toast("Routine no longer exists");
    onDataChangedCallback?.();
    return false;
  }

  openTextPopoutSheet({
    title: "Rename routine",
    label: "Routine name",
    value: routine.title,
    placeholder: "Routine name",
    max: NAME_MAX,
    multiline: false,
    required: true,
    emptyMsg: "Enter a routine name",
    doneLabel: "Save",
    onApply: (val) => {
      const res = updateRoutine(routineId, { title: val });
      if (!res.ok) {
        toast(res.error);
        onDataChangedCallback?.();
        return;
      }
      onDataChangedCallback?.();
      toast("Routine renamed");
    },
  });
  return true;
}

/** Sync the step form's clickable title and description preview boxes. */
function syncStepPreviews() {
  syncFieldPreview(
    $("routineStepFormTitlePreview"),
    $("routineStepFormTitleCount"),
    stepFormState.title,
    "Tap to enter step title…",
    NAME_MAX,
  );
  syncFieldPreview(
    $("routineStepFormDescPreview"),
    $("routineStepFormDescCount"),
    stepFormState.description,
    "Tap to add description…",
    DESC_MAX,
  );
}

/** Populate `#routineStepFormSheet` headers, delete button visibility, and previews. */
function openStepForm() {
  const isEdit = stepFormState.mode === "edit";
  const sheetDialog = $("routineStepFormSheet")?.querySelector(".sheet");
  const titleText = isEdit ? "Edit step" : "New step";

  $("routineStepFormSheetTitle").textContent = titleText;
  sheetDialog?.setAttribute("aria-label", titleText);
  $("saveRoutineStepFormBtn").textContent = isEdit ? "Save" : "Add";
  $("deleteRoutineStepFormBtn")?.classList.toggle("hidden", !isEdit);
  syncStepPreviews();
  openTray("routineStepFormSheet");
}

/** Open `#routineStepFormSheet` to add a new step to `routineId`. */
export function openAddRoutineStepSheet(routineId) {
  if (!getRoutineById(routineId)) {
    toast("Routine no longer exists");
    onDataChangedCallback?.();
    return false;
  }

  stepFormState = {
    mode: "add",
    routineId,
    stepId: "",
    title: "",
    description: "",
  };
  openStepForm();
  return true;
}

/** Open `#routineStepFormSheet` prefilled to edit an existing step. */
export function openEditRoutineStepSheet(routineId, stepId) {
  const { routine, step } = getRoutineStepById(routineId, stepId);
  if (!routine || !step) {
    toast("Step no longer exists");
    onDataChangedCallback?.();
    return false;
  }

  stepFormState = {
    mode: "edit",
    routineId: routine.id,
    stepId: step.id,
    title: step.title,
    description: step.description || "",
  };
  openStepForm();
  return true;
}

/** Initialize routine & step form listeners and register the data-change callback. */
export function initRoutineSheet(onDataChanged) {
  onDataChangedCallback = onDataChanged;
  bindTrayClose("routineStepFormSheet", "closeRoutineStepFormSheet");

  $("routineStepFormTitleBtn")?.addEventListener("click", () => {
    openTextPopoutSheet({
      title: "Step title",
      label: "Title",
      value: stepFormState.title,
      placeholder: "Step title",
      max: NAME_MAX,
      multiline: false,
      required: true,
      emptyMsg: "Enter a step title",
      onApply: (val) => {
        stepFormState.title = val;
        syncStepPreviews();
      },
    });
  });

  $("routineStepFormDescBtn")?.addEventListener("click", () => {
    openTextPopoutSheet({
      title: "Description",
      label: "Description",
      value: stepFormState.description,
      placeholder:
        stepFormState.mode === "edit"
          ? "Add description…"
          : "Optional description…",
      max: DESC_MAX,
      multiline: true,
      required: false,
      onApply: (val) => {
        stepFormState.description = val;
        syncStepPreviews();
      },
    });
  });

  $("saveRoutineStepFormBtn")?.addEventListener("click", () => {
    if (submitLocked) return;
    submitLocked = true;
    try {
      const cleanTitle = normalizeSingleLine(stepFormState.title, NAME_MAX);
      if (!cleanTitle) {
        toast("Enter a step title");
        $("routineStepFormTitleBtn")?.click();
        return;
      }

      const cleanDesc = normalizeMultiline(stepFormState.description, DESC_MAX);
      const isEdit = stepFormState.mode === "edit";
      const res = isEdit
        ? updateRoutineStep(stepFormState.routineId, stepFormState.stepId, {
            title: cleanTitle,
            description: cleanDesc,
          })
        : addRoutineStep(stepFormState.routineId, {
            title: cleanTitle,
            description: cleanDesc,
          });

      if (!res.ok) {
        toast(res.error);
        closeTray("routineStepFormSheet");
        onDataChangedCallback?.();
        return;
      }

      closeTray("routineStepFormSheet");
      onDataChangedCallback?.();
      toast(isEdit ? "Step updated" : "Step added");
    } finally {
      submitLocked = false;
    }
  });

  $("deleteRoutineStepFormBtn")?.addEventListener("click", async () => {
    if (runStepDelete.isLocked() || stepFormState.mode !== "edit") return;
    const { routineId, stepId } = stepFormState;
    const { step } = getRoutineStepById(routineId, stepId);
    closeTray("routineStepFormSheet");
    if (!step) {
      onDataChangedCallback?.();
      return;
    }

    const res = await runStepDelete(async () => {
      const confirmed = await askConfirm(
        `Delete “${step.title}”?`,
        "Delete step",
      );
      if (!confirmed) return null;
      return deleteRoutineStep(routineId, stepId);
    });
    if (!res) return;

    if (!res.ok) {
      toast(res.error);
      onDataChangedCallback?.();
      return;
    }

    onDataChangedCallback?.();
    toast("Step deleted");
  });
}
