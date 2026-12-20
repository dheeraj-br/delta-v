/**
 * Shared controller for task, subtask, and workspace forms inside `#itemFormSheet`.
 * Tapping Title or Description opens the shared popout editor (`#textPopoutSheet`),
 * and Starts/Ends triggers open the scroll-wheel picker (`#dtSheet`) with
 * parent/subtask schedule validation.
 */

import {
  DESC_MAX,
  NAME_MAX,
  UNCATEGORIZED_NAME,
} from "../constants.js";
import {
  createSubtask,
  createTask,
  createWorkspace,
  getSubtaskById,
  getTaskById,
  isReorderMode,
  resolveCategoryName,
  updateSubtask,
  updateTask,
} from "../store.js";
import {
  $,
  dateLabel,
  normalizeMultiline,
  normalizeSingleLine,
  parseLocalInput,
  toLocalInput,
  updateCharCount,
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

/** Mode-specific UI copy and behavior flags for the shared form tray. */
const MODE_CONFIG = {
  "add-workspace": {
    sheetTitle: "New workspace",
    saveLabel: "Add",
    nameLabel: "Workspace name",
    namePlaceholder: "Tap to enter workspace name…",
    namePopoutPlaceholder: "Workspace name",
    emptyNameMsg: "Enter a workspace name",
    nameOnly: true,
    successMsg: "Workspace added",
  },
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
  category: UNCATEGORIZED_NAME,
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
  const previewEl = $(previewId);
  const countEl = $(countId);
  const text = String(value ?? "");

  if (text.trim()) {
    previewEl.textContent = text;
    previewEl.classList.remove("empty-val");
  } else {
    previewEl.textContent = placeholder;
    previewEl.classList.add("empty-val");
  }
  updateCharCount(countEl, text, max);
}

/** Sync category chips when the shared form tray is open in a main-task mode. */
function syncTaskCategoryChips() {
  const cfg = MODE_CONFIG[formState.mode];
  if (!isTrayOpen("itemFormSheet") || !cfg || cfg.isSub || cfg.nameOnly) return;

  formState.category = resolveCategoryName(formState.category);

  renderCategoryChips(
    $("itemFormCategoryChips"),
    formState.category,
    (cat) => {
      formState.category = cat;
    },
    () =>
      openCategoryManager({
        getSelected: () => formState.category,
        onPick: (cat) => {
          formState.category = cat;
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
  for (const row of sheetDialog.querySelectorAll("[data-task-field]")) {
    row.classList.toggle("hidden", Boolean(cfg.nameOnly));
  }
  $("itemFormCategoryRow").classList.toggle(
    "hidden",
    Boolean(cfg.isSub || cfg.nameOnly),
  );

  setFieldPreview(
    "itemFormTitlePreview",
    "itemFormTitleCount",
    formState.title,
    cfg.namePlaceholder,
    NAME_MAX,
  );
  if (!cfg.nameOnly) {
    setPickerText("itemFormStartText", formState.startDue);
    setPickerText("itemFormEndText", formState.endDue);
    setFieldPreview(
      "itemFormDescPreview",
      "itemFormDescCount",
      formState.description,
      cfg.descPlaceholder,
      DESC_MAX,
    );
  }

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

/** Use the task name editor and counter for a workspace name. */
export function openAddWorkspaceSheet() {
  formState = { mode: "add-workspace", title: "" };
  openItemForm();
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
    category: UNCATEGORIZED_NAME,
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

  formState = {
    mode: "add-sub",
    taskId: parentId,
    subId: "",
    title: "",
    description: "",
    startDue: "",
    endDue: "",
    category: "",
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
      category: "",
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
    category: task.category || UNCATEGORIZED_NAME,
  };
  openItemForm();
  return true;
}

/** Persist the active form draft according to `formState.mode`. */
function commitFormDraft(title, description) {
  switch (formState.mode) {
    case "add-workspace":
      return createWorkspace(title);
    case "add-task":
      return createTask({
        title,
        category: formState.category,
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
        category: formState.category,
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

    if (!cfg.nameOnly) {
      const check = validateFormSchedule(formState.startDue, formState.endDue);
      if (!check.valid) {
        toast(check.message);
        return;
      }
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
