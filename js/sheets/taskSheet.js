/**
 * Unified controller for Add/Edit Task & Subtask forms inside `#itemFormSheet`.
 * Tapping Title or Description opens the shared popout editor (`#textPopoutSheet`),
 * and Starts/Ends triggers open the scroll-wheel picker (`#dtSheet`) with
 * parent/subtask schedule validation.
 */

import {
  DESC_MAX,
  NAME_MAX,
  UNCATEGORIZED_ID,
} from "../constants.js";
import {
  canAddToCategory,
  createSubtask,
  createTask,
  getCategoryById,
  getSubtaskById,
  getTaskById,
  isReorderMode,
  resolveCategoryId,
  updateSubtask,
  updateTask,
} from "../store.js";
import {
  $,
  dateLabel,
  normalizeMultiline,
  normalizeSingleLine,
  parseLocalInput,
  syncFieldPreview,
  toLocalInput,
  validateParentAgainstSubtasks,
  validateStartEnd,
  validateSubtaskAgainstParent,
} from "../utils.js";
import { openCategoryManager, renderCategoryChips } from "./categorySheet.js";
import { openTextPopoutSheet, toast } from "./modalSheets.js";
import { openDateTimePicker } from "./pickerSheet.js";
import {
  bindTrayClose,
  closeTray,
  isTrayOpen,
  openTray,
} from "./trayManager.js";

/** Mode-specific UI copy and behavior flags for the shared task/subtask form tray. */
const MODE_CONFIG = {
  "add-task": {
    sheetTitle: "New task",
    saveLabel: "Add",
    nameLabel: "Task name",
    namePlaceholder: "Tap to enter task name…",
    namePopoutPlaceholder: "Task name",
    emptyNameMsg: "Enter a task name",
    descPlaceholder: "Tap to add description…",
    descPopoutPlaceholder: "Optional description…",
    isSub: false,
    successMsg: "Task added",
  },
  "add-sub": {
    sheetTitle: "New subtask",
    saveLabel: "Add",
    nameLabel: "Subtask name",
    namePlaceholder: "Tap to enter subtask name…",
    namePopoutPlaceholder: "Subtask name",
    emptyNameMsg: "Enter a subtask name",
    descPlaceholder: "Tap to add description…",
    descPopoutPlaceholder: "Optional description…",
    isSub: true,
    successMsg: "Subtask added",
  },
  "edit-task": {
    sheetTitle: "Edit task",
    saveLabel: "Save",
    nameLabel: "Task name",
    namePlaceholder: "Tap to enter task name…",
    namePopoutPlaceholder: "Task name",
    emptyNameMsg: "Enter a task name",
    descPlaceholder: "Tap to add description…",
    descPopoutPlaceholder: "Add description…",
    isSub: false,
    successMsg: "Task updated",
  },
  "edit-sub": {
    sheetTitle: "Edit subtask",
    saveLabel: "Save",
    nameLabel: "Subtask name",
    namePlaceholder: "Tap to enter subtask name…",
    namePopoutPlaceholder: "Subtask name",
    emptyNameMsg: "Enter a subtask name",
    descPlaceholder: "Tap to add description…",
    descPopoutPlaceholder: "Add description…",
    isSub: true,
    successMsg: "Subtask updated",
  },
};

/** Active draft backing `#itemFormSheet`. */
let formState = {
  mode: "add-task",
  taskId: "",
  subId: "",
  title: "",
  description: "",
  startDue: "",
  endDue: "",
  categoryId: UNCATEGORIZED_ID,
};

let onDataChangedCallback = null;
let submitLocked = false;

/** Update a schedule trigger button's display label and muted empty styling. */
function setPickerText(textId, valueStr) {
  const textEl = $(textId);
  const btn = textEl?.closest(".picker-trigger");
  if (!valueStr) {
    textEl.textContent = "Not set";
    btn?.classList.add("empty-val");
  } else {
    textEl.textContent = dateLabel(valueStr);
    btn?.classList.remove("empty-val");
  }
}

/** Update a clickable name/description preview box and its live character counter. */
function setFieldPreview(previewId, countId, value, placeholder, max) {
  syncFieldPreview($(previewId), $(countId), value, placeholder, max);
}

/** Refresh dynamic category chips if the task form sheet is currently open. */
export function refreshTaskForm() {
  syncTaskCategoryChips();
}

/** Sync category chips when the shared form tray is open in a main-task mode. */
function syncTaskCategoryChips() {
  const cfg = MODE_CONFIG[formState.mode];
  if (!isTrayOpen("itemFormSheet") || !cfg || cfg.isSub) return;

  formState.categoryId = resolveCategoryId(formState.categoryId);
  if (
    formState.mode === "add-task" &&
    getCategoryById(formState.categoryId)?.archived
  ) {
    formState.categoryId = UNCATEGORIZED_ID;
  }

  renderCategoryChips(
    $("itemFormCategoryChips"),
    formState.categoryId,
    (catId) => {
      formState.categoryId = catId;
    },
    () =>
      openCategoryManager({
        getSelected: () => formState.categoryId,
        onPick: (catId) => {
          formState.categoryId = catId;
        },
        onChanged: () => {
          syncTaskCategoryChips();
          onDataChangedCallback?.();
        },
      }),
  );
}

/** Populate `#itemFormSheet` headers, fields, and controls from `formState` and open it. */
function openItemForm() {
  const cfg = MODE_CONFIG[formState.mode];
  const sheetDialog = $("itemFormSheet").querySelector(".sheet");

  $("itemFormSheetTitle").textContent = cfg.sheetTitle;
  sheetDialog.setAttribute("aria-label", cfg.sheetTitle);
  $("saveItemFormBtn").textContent = cfg.saveLabel;
  $("itemFormTitleLabel").textContent = cfg.nameLabel;
  $("itemFormCategoryRow").classList.toggle("hidden", cfg.isSub);

  setFieldPreview(
    "itemFormTitlePreview",
    "itemFormTitleCount",
    formState.title,
    cfg.namePlaceholder,
    NAME_MAX,
  );
  setPickerText("itemFormStartText", formState.startDue);
  setPickerText("itemFormEndText", formState.endDue);
  setFieldPreview(
    "itemFormDescPreview",
    "itemFormDescCount",
    formState.description,
    cfg.descPlaceholder,
    DESC_MAX,
  );

  openTray("itemFormSheet");
  syncTaskCategoryChips();
}

/** Validate a proposed start/end pair according to the active task or subtask mode. */
function validateFormSchedule(startDue, endDue) {
  const cfg = MODE_CONFIG[formState.mode];
  if (cfg.isSub) {
    const parent = getTaskById(formState.taskId);
    return validateSubtaskAgainstParent(parent, startDue, endDue);
  }
  if (formState.mode === "edit-task") {
    const task = getTaskById(formState.taskId);
    return validateParentAgainstSubtasks(startDue, endDue, task?.subs || []);
  }
  return validateStartEnd(startDue, endDue);
}

/** Compute the initial timestamp shown when opening the Starts or Ends wheel picker. */
function getScheduleInitialMs(field) {
  const cfg = MODE_CONFIG[formState.mode];
  const own = parseLocalInput(formState[field]);
  if (own != null) return own;

  if (field === "endDue") {
    const ownStart = parseLocalInput(formState.startDue);
    if (ownStart != null) return ownStart;
  }

  if (!cfg.isSub) return null;
  const parent = getTaskById(formState.taskId);
  if (field === "endDue") {
    return (
      parseLocalInput(parent?.endDue) ?? parseLocalInput(parent?.startDue)
    );
  }
  return parseLocalInput(parent?.startDue);
}

/** Wire a schedule trigger button (`Starts` or `Ends`) to open the wheel picker and validate. */
function bindScheduleTrigger(btnId, textId, pickerTitle, field) {
  $(btnId).addEventListener("click", () => {
    openDateTimePicker({
      title: pickerTitle,
      initialMs: getScheduleInitialMs(field),
      onApply: (ms) => {
        const val = ms == null ? "" : toLocalInput(ms);
        const nextStart = field === "startDue" ? val : formState.startDue;
        const nextEnd = field === "endDue" ? val : formState.endDue;
        const check = validateFormSchedule(nextStart, nextEnd);
        if (!check.valid) {
          toast(check.message);
          return;
        }
        formState[field] = val;
        setPickerText(textId, val);
      },
    });
  });
}

/** Initialize and open the form tray to add a new main task. */
export function openAddTaskSheet() {
  formState = {
    mode: "add-task",
    taskId: "",
    subId: "",
    title: "",
    description: "",
    startDue: "",
    endDue: "",
    categoryId: UNCATEGORIZED_ID,
  };
  openItemForm();
}

/** Initialize and open the form tray to add a subtask under `parentId`. */
export function openAddSubtaskSheet(parentId) {
  if (!isReorderMode()) {
    toast("Turn on reorder layout to add subtasks");
    return;
  }
  const parent = getTaskById(parentId);
  if (!parent) {
    toast("Parent task no longer exists");
    onDataChangedCallback?.();
    return;
  }
  const cap = canAddToCategory(parent.categoryId || parent.category, 1);
  if (!cap.ok) {
    toast(cap.error);
    return;
  }

  formState = {
    mode: "add-sub",
    taskId: parentId,
    subId: "",
    title: "",
    description: "",
    startDue: "",
    endDue: "",
    categoryId: "",
  };
  openItemForm();
}

/** Close the form tray if it is currently open in Add Subtask mode (e.g., when reorder layout is turned off). */
export function closeSubtaskSheet() {
  if (isTrayOpen("itemFormSheet") && formState.mode === "add-sub") {
    closeTray("itemFormSheet");
  }
}

/** Open the form tray to edit an existing task or subtask. */
export function openEditSheet({ kind, taskId, subId = null }) {
  if (kind === "sub") {
    const { task, sub } = getSubtaskById(taskId, subId);
    if (!task || !sub) {
      toast("Subtask no longer exists");
      onDataChangedCallback?.();
      return false;
    }

    formState = {
      mode: "edit-sub",
      taskId,
      subId,
      title: sub.title,
      description: sub.description || "",
      startDue: sub.startDue || "",
      endDue: sub.endDue || "",
      categoryId: "",
    };
    openItemForm();
    return true;
  }

  const task = getTaskById(taskId);
  if (!task) {
    toast("Task no longer exists");
    onDataChangedCallback?.();
    return false;
  }

  formState = {
    mode: "edit-task",
    taskId,
    subId: "",
    title: task.title,
    description: task.description || "",
    startDue: task.startDue || "",
    endDue: task.endDue || "",
    categoryId: task.categoryId || resolveCategoryId(task.category),
  };
  openItemForm();
  return true;
}

/** Persist the active form draft according to `formState.mode`. */
function commitFormDraft(title, description) {
  switch (formState.mode) {
    case "add-task":
      return createTask({
        title,
        categoryId: formState.categoryId,
        startDue: formState.startDue,
        endDue: formState.endDue,
        description,
      });
    case "add-sub":
      return createSubtask(formState.taskId, {
        title,
        startDue: formState.startDue,
        endDue: formState.endDue,
        description,
      });
    case "edit-task":
      return updateTask(formState.taskId, {
        title,
        categoryId: formState.categoryId,
        startDue: formState.startDue,
        endDue: formState.endDue,
        description,
      });
    case "edit-sub":
      return updateSubtask(formState.taskId, formState.subId, {
        title,
        startDue: formState.startDue,
        endDue: formState.endDue,
        description,
      });
    default:
      return { ok: false, error: "Unsupported form mode" };
  }
}

/** Verify the target task/subtask and lock state before submitting the form. */
function checkFormPreconditions() {
  if (formState.mode === "add-sub") {
    if (!isReorderMode()) {
      return { ok: false, close: true, msg: "Turn on reorder layout to add subtasks" };
    }
    if (!getTaskById(formState.taskId)) {
      return {
        ok: false,
        close: true,
        refresh: true,
        msg: "Parent task no longer exists",
      };
    }
  } else if (formState.mode === "edit-task") {
    if (!getTaskById(formState.taskId)) {
      return {
        ok: false,
        close: true,
        refresh: true,
        msg: "Task no longer exists",
      };
    }
  } else if (formState.mode === "edit-sub") {
    const { task, sub } = getSubtaskById(formState.taskId, formState.subId);
    if (!task || !sub) {
      return {
        ok: false,
        close: true,
        refresh: true,
        msg: "Subtask no longer exists",
      };
    }
  }
  return { ok: true };
}

/** Bind events on `#itemFormSheet` (popout triggers, schedule pickers, close, and submit). */
export function initTaskSheets(onDataChanged) {
  onDataChangedCallback = onDataChanged;
  bindTrayClose("itemFormSheet", "closeItemFormSheet");

  $("itemFormTitleBtn").addEventListener("click", () => {
    const cfg = MODE_CONFIG[formState.mode];
    openTextPopoutSheet({
      title: cfg.nameLabel,
      label: cfg.nameLabel,
      value: formState.title,
      placeholder: cfg.namePopoutPlaceholder,
      max: NAME_MAX,
      multiline: false,
      required: true,
      emptyMsg: cfg.emptyNameMsg,
      onApply: (val) => {
        formState.title = val;
        setFieldPreview(
          "itemFormTitlePreview",
          "itemFormTitleCount",
          val,
          cfg.namePlaceholder,
          NAME_MAX,
        );
      },
    });
  });

  $("itemFormDescBtn").addEventListener("click", () => {
    const cfg = MODE_CONFIG[formState.mode];
    openTextPopoutSheet({
      title: "Description",
      label: "Description",
      value: formState.description,
      placeholder: cfg.descPopoutPlaceholder,
      max: DESC_MAX,
      multiline: true,
      required: false,
      onApply: (val) => {
        formState.description = val;
        setFieldPreview(
          "itemFormDescPreview",
          "itemFormDescCount",
          val,
          cfg.descPlaceholder,
          DESC_MAX,
        );
      },
    });
  });

  bindScheduleTrigger("itemFormStartBtn", "itemFormStartText", "Starts", "startDue");
  bindScheduleTrigger("itemFormEndBtn", "itemFormEndText", "Ends", "endDue");

  $("saveItemFormBtn").addEventListener("click", () => {
    if (submitLocked) return;

    const pre = checkFormPreconditions();
    if (!pre.ok) {
      if (pre.close) closeTray("itemFormSheet");
      if (pre.refresh) onDataChangedCallback?.();
      toast(pre.msg);
      return;
    }

    const cfg = MODE_CONFIG[formState.mode];
    const title = normalizeSingleLine(formState.title, NAME_MAX);
    if (!title) {
      toast(cfg.emptyNameMsg);
      $("itemFormTitleBtn").click();
      return;
    }

    const check = validateFormSchedule(formState.startDue, formState.endDue);
    if (!check.valid) {
      toast(check.message);
      return;
    }

    let res;
    submitLocked = true;
    try {
      res = commitFormDraft(
        title,
        normalizeMultiline(formState.description, DESC_MAX),
      );
    } finally {
      submitLocked = false;
    }

    if (!res.ok) {
      toast(res.error);
      return;
    }

    closeTray("itemFormSheet");
    onDataChangedCallback?.();
    toast(cfg.successMsg);
  });
}
