/**
 * Controllers for Add Task, Add Subtask, and Edit Task/Subtask trays.
 * Clicking any Task/Subtask Name or Description box immediately opens the
 * expanded popout editor tray with live character counts, parent/subtask
 * schedule validation, and double-submit protection.
 */

import {
  DESC_MAX,
  NAME_MAX,
  UNCATEGORIZED_NAME,
} from "../constants.js";
import {
  createSubtask,
  createTask,
  getCategories,
  getSubtaskById,
  getTaskById,
  isLayoutLocked,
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
import { closeTray, isTrayOpen, openTray } from "./trayManager.js";

let taskDraft = {
  title: "",
  description: "",
  category: UNCATEGORIZED_NAME,
  startDue: "",
  endDue: "",
};

let subDraft = {
  parentId: "",
  title: "",
  description: "",
  startDue: "",
  endDue: "",
};

let editDraft = {
  kind: "task",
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

/** Sync category chips in whichever Add/Edit task tray is currently open. */
function syncTaskCategoryChips() {
  const cats = getCategories();

  if (isTrayOpen("taskSheet")) {
    if (!cats.some((c) => c.name === taskDraft.category)) {
      taskDraft.category = cats[0]?.name || UNCATEGORIZED_NAME;
    }
    renderCategoryChips(
      $("newTaskCategoryChips"),
      taskDraft.category,
      (cat) => {
        taskDraft.category = cat;
      },
      () =>
        openCategoryManager({
          getSelected: () => taskDraft.category,
          onPick: (cat) => {
            taskDraft.category = cat;
          },
          onChanged: () => {
            syncTaskCategoryChips();
            onDataChangedCallback?.();
          },
        }),
    );
  }

  if (isTrayOpen("editSheet") && editDraft.kind === "task") {
    if (!cats.some((c) => c.name === editDraft.category)) {
      editDraft.category = cats[0]?.name || UNCATEGORIZED_NAME;
    }
    renderCategoryChips(
      $("editCategoryChips"),
      editDraft.category,
      (cat) => {
        editDraft.category = cat;
      },
      () =>
        openCategoryManager({
          getSelected: () => editDraft.category,
          onPick: (cat) => {
            editDraft.category = cat;
          },
          onChanged: () => {
            syncTaskCategoryChips();
            onDataChangedCallback?.();
          },
        }),
    );
  }
}

/**
 * Bind a trigger box so tapping anywhere on it opens the expanded popout editor
 * immediately and writes the updated value back to the draft & preview.
 */
function bindExpandTrigger({
  btnId,
  previewId,
  countId,
  getValue,
  setValue,
  max,
  multiline,
  title,
  label,
  placeholder,
  previewPlaceholder,
  required,
  emptyMsg,
}) {
  $(btnId).addEventListener("click", () => {
    openTextPopoutSheet({
      title,
      label,
      value: getValue(),
      placeholder,
      max,
      multiline,
      required,
      emptyMsg,
      onApply: (val) => {
        setValue(val);
        setFieldPreview(previewId, countId, val, previewPlaceholder, max);
      },
    });
  });
}

/** Open the Add Task tray with clean empty fields. */
export function openAddTaskSheet() {
  const cats = getCategories();
  const preferred = cats.find((c) => c.name !== UNCATEGORIZED_NAME) || cats[0];
  taskDraft = {
    title: "",
    description: "",
    category: preferred?.name || UNCATEGORIZED_NAME,
    startDue: "",
    endDue: "",
  };

  setFieldPreview(
    "newTaskTitlePreview",
    "newTaskTitleCount",
    "",
    "Tap to enter task name…",
    NAME_MAX,
  );
  setFieldPreview(
    "newTaskDescPreview",
    "newTaskDescCount",
    "",
    "Tap to add description…",
    DESC_MAX,
  );
  setPickerText("newTaskStartText", "");
  setPickerText("newTaskEndText", "");

  openTray("taskSheet");
  syncTaskCategoryChips();
}

/** Open the Add Subtask tray for a given parent task ID. */
export function openAddSubtaskSheet(parentId) {
  if (isLayoutLocked()) {
    toast("Unlock layout to add subtasks");
    return;
  }
  const parent = getTaskById(parentId);
  if (!parent) {
    toast("Parent task no longer exists");
    onDataChangedCallback?.();
    return;
  }

  subDraft = {
    parentId,
    title: "",
    description: "",
    startDue: "",
    endDue: "",
  };

  setFieldPreview(
    "newSubTitlePreview",
    "newSubTitleCount",
    "",
    "Tap to enter subtask name…",
    NAME_MAX,
  );
  setFieldPreview(
    "newSubDescPreview",
    "newSubDescCount",
    "",
    "Tap to add description…",
    DESC_MAX,
  );
  setPickerText("newSubStartText", "");
  setPickerText("newSubEndText", "");

  openTray("subSheet");
}

/** Open the Edit tray for either a main task or a subtask. */
export function openEditSheet({ kind, taskId, subId = null }) {
  const sheetDialog = $("editSheet").querySelector(".sheet");

  if (kind === "sub") {
    const { task, sub } = getSubtaskById(taskId, subId);
    if (!task || !sub) {
      toast("Subtask no longer exists");
      onDataChangedCallback?.();
      return false;
    }

    editDraft = {
      kind: "sub",
      taskId,
      subId,
      title: sub.title,
      description: sub.description || "",
      startDue: sub.startDue || "",
      endDue: sub.endDue || "",
      category: "",
    };

    $("editSheetTitle").textContent = "Edit subtask";
    sheetDialog.setAttribute("aria-label", "Edit subtask");
    $("editTaskCard").classList.add("hidden");
    $("editSubCard").classList.remove("hidden");

    setFieldPreview(
      "editSubTitlePreview",
      "editSubTitleCount",
      editDraft.title,
      "Tap to enter subtask name…",
      NAME_MAX,
    );
    setPickerText("editSubStartText", editDraft.startDue);
    setPickerText("editSubEndText", editDraft.endDue);
    setFieldPreview(
      "editSubDescPreview",
      "editSubDescCount",
      editDraft.description,
      "Tap to add description…",
      DESC_MAX,
    );

    openTray("editSheet");
    return true;
  }

  const task = getTaskById(taskId);
  if (!task) {
    toast("Task no longer exists");
    onDataChangedCallback?.();
    return false;
  }

  editDraft = {
    kind: "task",
    taskId,
    subId: "",
    title: task.title,
    description: task.description || "",
    startDue: task.startDue || "",
    endDue: task.endDue || "",
    category: task.category || UNCATEGORIZED_NAME,
  };

  $("editSheetTitle").textContent = "Edit task";
  sheetDialog.setAttribute("aria-label", "Edit task");
  $("editSubCard").classList.add("hidden");
  $("editTaskCard").classList.remove("hidden");

  setFieldPreview(
    "editTaskTitlePreview",
    "editTitleCount",
    editDraft.title,
    "Tap to enter task name…",
    NAME_MAX,
  );
  setPickerText("editStartText", editDraft.startDue);
  setPickerText("editEndText", editDraft.endDue);
  setFieldPreview(
    "editDescPreview",
    "editDescCount",
    editDraft.description,
    "Tap to add description…",
    DESC_MAX,
  );

  openTray("editSheet");
  syncTaskCategoryChips();
  return true;
}

/** Bind all Add/Edit Task & Subtask tray events and validations. */
export function initTaskSheets(onDataChanged) {
  onDataChangedCallback = onDataChanged;

  // Clicking any name or description box opens expanded mode immediately.
  bindExpandTrigger({
    btnId: "newTaskTitleBtn",
    previewId: "newTaskTitlePreview",
    countId: "newTaskTitleCount",
    getValue: () => taskDraft.title,
    setValue: (v) => {
      taskDraft.title = v;
    },
    max: NAME_MAX,
    multiline: false,
    title: "Task name",
    label: "Task name",
    placeholder: "Task name",
    previewPlaceholder: "Tap to enter task name…",
    required: true,
    emptyMsg: "Enter a task name",
  });
  bindExpandTrigger({
    btnId: "newTaskDescBtn",
    previewId: "newTaskDescPreview",
    countId: "newTaskDescCount",
    getValue: () => taskDraft.description,
    setValue: (v) => {
      taskDraft.description = v;
    },
    max: DESC_MAX,
    multiline: true,
    title: "Description",
    label: "Description",
    placeholder: "Optional description…",
    previewPlaceholder: "Tap to add description…",
    required: false,
  });

  bindExpandTrigger({
    btnId: "newSubTitleBtn",
    previewId: "newSubTitlePreview",
    countId: "newSubTitleCount",
    getValue: () => subDraft.title,
    setValue: (v) => {
      subDraft.title = v;
    },
    max: NAME_MAX,
    multiline: false,
    title: "Subtask name",
    label: "Subtask name",
    placeholder: "Subtask name",
    previewPlaceholder: "Tap to enter subtask name…",
    required: true,
    emptyMsg: "Enter a subtask name",
  });
  bindExpandTrigger({
    btnId: "newSubDescBtn",
    previewId: "newSubDescPreview",
    countId: "newSubDescCount",
    getValue: () => subDraft.description,
    setValue: (v) => {
      subDraft.description = v;
    },
    max: DESC_MAX,
    multiline: true,
    title: "Description",
    label: "Description",
    placeholder: "Optional description…",
    previewPlaceholder: "Tap to add description…",
    required: false,
  });

  bindExpandTrigger({
    btnId: "editTaskTitleBtn",
    previewId: "editTaskTitlePreview",
    countId: "editTitleCount",
    getValue: () => editDraft.title,
    setValue: (v) => {
      editDraft.title = v;
    },
    max: NAME_MAX,
    multiline: false,
    title: "Task name",
    label: "Task name",
    placeholder: "Task name",
    previewPlaceholder: "Tap to enter task name…",
    required: true,
    emptyMsg: "Enter a task name",
  });
  bindExpandTrigger({
    btnId: "editDescBtn",
    previewId: "editDescPreview",
    countId: "editDescCount",
    getValue: () => editDraft.description,
    setValue: (v) => {
      editDraft.description = v;
    },
    max: DESC_MAX,
    multiline: true,
    title: "Description",
    label: "Description",
    placeholder: "Add description…",
    previewPlaceholder: "Tap to add description…",
    required: false,
  });

  bindExpandTrigger({
    btnId: "editSubTitleBtn",
    previewId: "editSubTitlePreview",
    countId: "editSubTitleCount",
    getValue: () => editDraft.title,
    setValue: (v) => {
      editDraft.title = v;
    },
    max: NAME_MAX,
    multiline: false,
    title: "Subtask name",
    label: "Subtask name",
    placeholder: "Subtask name",
    previewPlaceholder: "Tap to enter subtask name…",
    required: true,
    emptyMsg: "Enter a subtask name",
  });
  bindExpandTrigger({
    btnId: "editSubDescBtn",
    previewId: "editSubDescPreview",
    countId: "editSubDescCount",
    getValue: () => editDraft.description,
    setValue: (v) => {
      editDraft.description = v;
    },
    max: DESC_MAX,
    multiline: true,
    title: "Description",
    label: "Description",
    placeholder: "Add description…",
    previewPlaceholder: "Tap to add description…",
    required: false,
  });

  // --- Add Task Tray Handlers ---
  $("closeTaskSheet").addEventListener("click", () => closeTray("taskSheet"));
  $("taskSheet").addEventListener("click", (e) => {
    if (e.target === $("taskSheet")) closeTray("taskSheet");
  });

  $("newTaskStartBtn").addEventListener("click", () => {
    openDateTimePicker({
      title: "Starts",
      initialMs: parseLocalInput(taskDraft.startDue),
      onApply: (ms) => {
        const val = ms == null ? "" : toLocalInput(ms);
        const check = validateStartEnd(val, taskDraft.endDue);
        if (!check.valid) {
          toast(check.message);
          return;
        }
        taskDraft.startDue = val;
        setPickerText("newTaskStartText", val);
      },
    });
  });

  $("newTaskEndBtn").addEventListener("click", () => {
    openDateTimePicker({
      title: "Ends",
      initialMs:
        parseLocalInput(taskDraft.endDue) ??
        parseLocalInput(taskDraft.startDue),
      onApply: (ms) => {
        const val = ms == null ? "" : toLocalInput(ms);
        const check = validateStartEnd(taskDraft.startDue, val);
        if (!check.valid) {
          toast(check.message);
          return;
        }
        taskDraft.endDue = val;
        setPickerText("newTaskEndText", val);
      },
    });
  });

  $("saveTaskSheetBtn").addEventListener("click", () => {
    if (submitLocked) return;
    const title = normalizeSingleLine(taskDraft.title, NAME_MAX);
    if (!title) {
      toast("Enter a task name");
      $("newTaskTitleBtn").click();
      return;
    }

    const check = validateStartEnd(taskDraft.startDue, taskDraft.endDue);
    if (!check.valid) {
      toast(check.message);
      return;
    }

    submitLocked = true;
    const res = createTask({
      title,
      category: taskDraft.category,
      startDue: taskDraft.startDue,
      endDue: taskDraft.endDue,
      description: normalizeMultiline(taskDraft.description, DESC_MAX),
    });
    submitLocked = false;

    if (!res.ok) {
      toast(res.error);
      return;
    }

    closeTray("taskSheet");
    onDataChangedCallback?.();
    toast("Task added");
  });

  // --- Add Subtask Tray Handlers ---
  $("closeSubSheet").addEventListener("click", () => closeTray("subSheet"));
  $("subSheet").addEventListener("click", (e) => {
    if (e.target === $("subSheet")) closeTray("subSheet");
  });

  $("newSubStartBtn").addEventListener("click", () => {
    const parent = getTaskById(subDraft.parentId);
    openDateTimePicker({
      title: "Starts",
      initialMs:
        parseLocalInput(subDraft.startDue) ??
        parseLocalInput(parent?.startDue),
      onApply: (ms) => {
        const val = ms == null ? "" : toLocalInput(ms);
        const check = validateSubtaskAgainstParent(
          parent,
          val,
          subDraft.endDue,
        );
        if (!check.valid) {
          toast(check.message);
          return;
        }
        subDraft.startDue = val;
        setPickerText("newSubStartText", val);
      },
    });
  });

  $("newSubEndBtn").addEventListener("click", () => {
    const parent = getTaskById(subDraft.parentId);
    openDateTimePicker({
      title: "Ends",
      initialMs:
        parseLocalInput(subDraft.endDue) ??
        parseLocalInput(subDraft.startDue) ??
        parseLocalInput(parent?.endDue) ??
        parseLocalInput(parent?.startDue),
      onApply: (ms) => {
        const val = ms == null ? "" : toLocalInput(ms);
        const check = validateSubtaskAgainstParent(
          parent,
          subDraft.startDue,
          val,
        );
        if (!check.valid) {
          toast(check.message);
          return;
        }
        subDraft.endDue = val;
        setPickerText("newSubEndText", val);
      },
    });
  });

  $("saveSubSheetBtn").addEventListener("click", () => {
    if (submitLocked) return;
    if (isLayoutLocked()) {
      closeTray("subSheet");
      toast("Unlock layout to add subtasks");
      return;
    }
    const parent = getTaskById(subDraft.parentId);
    if (!parent) {
      closeTray("subSheet");
      onDataChangedCallback?.();
      toast("Parent task no longer exists");
      return;
    }

    const title = normalizeSingleLine(subDraft.title, NAME_MAX);
    if (!title) {
      toast("Enter a subtask name");
      $("newSubTitleBtn").click();
      return;
    }

    const check = validateSubtaskAgainstParent(
      parent,
      subDraft.startDue,
      subDraft.endDue,
    );
    if (!check.valid) {
      toast(check.message);
      return;
    }

    submitLocked = true;
    const res = createSubtask(subDraft.parentId, {
      title,
      startDue: subDraft.startDue,
      endDue: subDraft.endDue,
      description: normalizeMultiline(subDraft.description, DESC_MAX),
    });
    submitLocked = false;

    if (!res.ok) {
      toast(res.error);
      return;
    }

    closeTray("subSheet");
    onDataChangedCallback?.();
    toast("Subtask added");
  });

  // --- Edit Task / Subtask Tray Handlers ---
  $("closeEditSheet").addEventListener("click", () => closeTray("editSheet"));
  $("editSheet").addEventListener("click", (e) => {
    if (e.target === $("editSheet")) closeTray("editSheet");
  });

  $("editStartBtn").addEventListener("click", () => {
    const task = getTaskById(editDraft.taskId);
    openDateTimePicker({
      title: "Starts",
      initialMs: parseLocalInput(editDraft.startDue),
      onApply: (ms) => {
        const val = ms == null ? "" : toLocalInput(ms);
        const check = validateParentAgainstSubtasks(
          val,
          editDraft.endDue,
          task?.subs || [],
        );
        if (!check.valid) {
          toast(check.message);
          return;
        }
        editDraft.startDue = val;
        setPickerText("editStartText", val);
      },
    });
  });

  $("editEndBtn").addEventListener("click", () => {
    const task = getTaskById(editDraft.taskId);
    openDateTimePicker({
      title: "Ends",
      initialMs:
        parseLocalInput(editDraft.endDue) ??
        parseLocalInput(editDraft.startDue),
      onApply: (ms) => {
        const val = ms == null ? "" : toLocalInput(ms);
        const check = validateParentAgainstSubtasks(
          editDraft.startDue,
          val,
          task?.subs || [],
        );
        if (!check.valid) {
          toast(check.message);
          return;
        }
        editDraft.endDue = val;
        setPickerText("editEndText", val);
      },
    });
  });

  $("editSubStartBtn").addEventListener("click", () => {
    const parent = getTaskById(editDraft.taskId);
    openDateTimePicker({
      title: "Starts",
      initialMs:
        parseLocalInput(editDraft.startDue) ??
        parseLocalInput(parent?.startDue),
      onApply: (ms) => {
        const val = ms == null ? "" : toLocalInput(ms);
        const check = validateSubtaskAgainstParent(
          parent,
          val,
          editDraft.endDue,
        );
        if (!check.valid) {
          toast(check.message);
          return;
        }
        editDraft.startDue = val;
        setPickerText("editSubStartText", val);
      },
    });
  });

  $("editSubEndBtn").addEventListener("click", () => {
    const parent = getTaskById(editDraft.taskId);
    openDateTimePicker({
      title: "Ends",
      initialMs:
        parseLocalInput(editDraft.endDue) ??
        parseLocalInput(editDraft.startDue) ??
        parseLocalInput(parent?.endDue) ??
        parseLocalInput(parent?.startDue),
      onApply: (ms) => {
        const val = ms == null ? "" : toLocalInput(ms);
        const check = validateSubtaskAgainstParent(
          parent,
          editDraft.startDue,
          val,
        );
        if (!check.valid) {
          toast(check.message);
          return;
        }
        editDraft.endDue = val;
        setPickerText("editSubEndText", val);
      },
    });
  });

  $("saveEditSheetBtn").addEventListener("click", () => {
    if (submitLocked) return;

    if (editDraft.kind === "sub") {
      const { task, sub } = getSubtaskById(editDraft.taskId, editDraft.subId);
      if (!task || !sub) {
        closeTray("editSheet");
        onDataChangedCallback?.();
        toast("Subtask no longer exists");
        return;
      }

      const title = normalizeSingleLine(editDraft.title, NAME_MAX);
      if (!title) {
        toast("Enter a subtask name");
        $("editSubTitleBtn").click();
        return;
      }

      const check = validateSubtaskAgainstParent(
        task,
        editDraft.startDue,
        editDraft.endDue,
      );
      if (!check.valid) {
        toast(check.message);
        return;
      }

      submitLocked = true;
      const res = updateSubtask(editDraft.taskId, editDraft.subId, {
        title,
        startDue: editDraft.startDue,
        endDue: editDraft.endDue,
        description: normalizeMultiline(editDraft.description, DESC_MAX),
      });
      submitLocked = false;

      if (!res.ok) {
        toast(res.error);
        return;
      }

      closeTray("editSheet");
      onDataChangedCallback?.();
      toast("Subtask updated");
      return;
    }

    const task = getTaskById(editDraft.taskId);
    if (!task) {
      closeTray("editSheet");
      onDataChangedCallback?.();
      toast("Task no longer exists");
      return;
    }

    const title = normalizeSingleLine(editDraft.title, NAME_MAX);
    if (!title) {
      toast("Enter a task name");
      $("editTaskTitleBtn").click();
      return;
    }

    const check = validateParentAgainstSubtasks(
      editDraft.startDue,
      editDraft.endDue,
      task.subs,
    );
    if (!check.valid) {
      toast(check.message);
      return;
    }

    submitLocked = true;
    const res = updateTask(editDraft.taskId, {
      title,
      category: editDraft.category,
      startDue: editDraft.startDue,
      endDue: editDraft.endDue,
      description: normalizeMultiline(editDraft.description, DESC_MAX),
    });
    submitLocked = false;

    if (!res.ok) {
      toast(res.error);
      return;
    }

    closeTray("editSheet");
    onDataChangedCallback?.();
    toast("Task updated");
  });
}
