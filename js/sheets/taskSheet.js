/**
 * Unified controller for Add/Edit Task & Subtask forms inside `#itemFormSheet`.
 * Tapping Title or Description opens the shared popout editor (`#textPopoutSheet`),
 * and Starts/Ends triggers open the scroll-wheel picker (`#dtSheet`) with
 * parent/subtask schedule validation.
 */

import { draftTaskWithGemini, hasGeminiApiKey } from "../ai.js";
import {
  DESC_MAX,
  FLAG_ICON,
  NAME_MAX,
  TASK_PRIORITY_CYCLE,
  TASK_PRIORITY_META,
  UNCATEGORIZED_ID,
} from "../constants.js";
import {
  canAddToCategory,
  createSubtask,
  createTask,
  getActiveWorkspaceId,
  getCategoryById,
  getSubtaskById,
  getTaskById,
  getWorkspaceById,
  isReorderMode,
  resolveCategoryId,
  updateSubtask,
  updateTask,
} from "../store.js";
import {
  $,
  dateLabel,
  esc,
  getTaskPriorityMeta,
  normalizeMultiline,
  normalizeSingleLine,
  normalizeTaskPriority,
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

const SPARKLE_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/></svg>';

/** Mode-specific UI copy and behavior flags for the shared task/subtask form tray. */
const MODE_CONFIG = {
  "add-task": {
    sheetTitle: "New task",
    describeLabel: "Describe task",
    describePopoutTitle: "Describe task",
    describePromptPlaceholder:
      "Describe what you want to do (Gemini will fill Title & Description)…",
    saveLabel: "Add",
    nameLabel: "Task name",
    namePlaceholder: "Tap to enter task name…",
    namePopoutPlaceholder: "Task name",
    emptyNameMsg: "Enter a task name",
    descPlaceholder: "Tap to add description…",
    descPopoutPlaceholder: "Optional description…",
    isSub: false,
    isAdd: true,
    successMsg: "Task added",
  },
  "add-sub": {
    sheetTitle: "New subtask",
    describeLabel: "Describe subtask",
    describePopoutTitle: "Describe subtask",
    describePromptPlaceholder:
      "Describe this subtask (Gemini will fill Title & Description)…",
    saveLabel: "Add",
    nameLabel: "Subtask name",
    namePlaceholder: "Tap to enter subtask name…",
    namePopoutPlaceholder: "Subtask name",
    emptyNameMsg: "Enter a subtask name",
    descPlaceholder: "Tap to add description…",
    descPopoutPlaceholder: "Optional description…",
    isSub: true,
    isAdd: true,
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
    isAdd: false,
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
    isAdd: false,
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
  priority: "none",
  categoryId: UNCATEGORIZED_ID,
  bypassReorderGuard: false,
  onCreated: null,
  onClose: null,
};

let onDataChangedCallback = null;
let onOpenAiSettingsCallback = null;
let submitLocked = false;
let isDrafting = false;
let draftAbortController = null;
let draftRequestSeq = 0;
let createdInActiveSheet = false;
let priorityMenuOpen = false;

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

/** Sync the Priority trigger label, flag icon, and dropdown option menu. */
function renderPriorityField() {
  const meta = getTaskPriorityMeta(formState.priority);
  const flagEl = $("itemFormPriorityFlag");
  const textEl = $("itemFormPriorityText");
  const btnEl = $("itemFormPriorityBtn");
  const menuEl = $("itemFormPriorityMenu");

  if (flagEl) {
    flagEl.innerHTML = `<span class="priority-flag-icon is-${esc(meta.key)}">${FLAG_ICON}</span>`;
  }
  if (textEl) {
    textEl.textContent = meta.label;
  }
  if (btnEl) {
    btnEl.classList.toggle("empty-val", meta.key === "none");
    btnEl.setAttribute("aria-expanded", String(priorityMenuOpen));
  }
  if (menuEl) {
    menuEl.classList.toggle("hidden", !priorityMenuOpen);
    menuEl.innerHTML = TASK_PRIORITY_CYCLE.map((key) => {
      const opt = TASK_PRIORITY_META[key];
      const active = opt.key === meta.key;
      return `<button
        class="priority-option ${active ? "active" : ""}"
        type="button"
        role="option"
        aria-selected="${active ? "true" : "false"}"
        data-priority="${esc(opt.key)}"
      >
        <span class="priority-flag-slot"><span class="priority-flag-icon is-${esc(opt.key)}">${FLAG_ICON}</span></span>
        <span>${esc(opt.label)}</span>
        ${active ? '<span class="priority-option-check" aria-hidden="true">✓</span>' : ""}
      </button>`;
    }).join("");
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
        allowArchive: false,
        allowCreate: true,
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

/** Sync `#itemFormSheet` header (Describe button on add modes vs title on edit) and loading state. */
function syncItemFormHeaderUI() {
  const cfg = MODE_CONFIG[formState.mode];
  const titleEl = $("itemFormSheetTitle");
  const describeBtn = $("itemFormDescribeBtn");
  const saveBtn = $("saveItemFormBtn");

  if (!cfg) return;

  if (titleEl) {
    titleEl.textContent = cfg.sheetTitle;
    titleEl.classList.toggle("hidden", Boolean(cfg.isAdd));
  }

  if (describeBtn) {
    describeBtn.classList.toggle("hidden", !cfg.isAdd);
    if (cfg.isAdd) {
      describeBtn.disabled = isDrafting;
      describeBtn.classList.toggle("is-loading", isDrafting);
      const label = isDrafting ? "Drafting…" : cfg.describeLabel;
      describeBtn.innerHTML = `${SPARKLE_ICON}<span>${label}</span>`;
      describeBtn.setAttribute(
        "aria-label",
        isDrafting ? "Drafting task with Gemini" : cfg.describeLabel,
      );
    }
  }

  if (saveBtn) {
    saveBtn.disabled = isDrafting;
  }
}

/** Cancel any in-flight Gemini task draft and reset loading flags. */
function cancelPendingTaskDraft() {
  draftRequestSeq += 1;
  if (draftAbortController) {
    draftAbortController.abort();
    draftAbortController = null;
  }
  isDrafting = false;
  syncItemFormHeaderUI();
}

/** Open the `#textPopoutSheet` prompt to describe a task or subtask for Gemini. */
function openDescribeTaskPrompt() {
  const cfg = MODE_CONFIG[formState.mode];
  if (!cfg?.isAdd || isDrafting) return;

  openTextPopoutSheet({
    title: cfg.describePopoutTitle,
    label: "Describe what you want to get done",
    value: "",
    placeholder: cfg.describePromptPlaceholder,
    max: DESC_MAX,
    multiline: true,
    required: true,
    emptyMsg: "Describe the task first",
    doneLabel: "Generate",
    onApply: (promptText) => {
      void runTaskDraft(promptText);
    },
  });
}

/** Request a Gemini title + description draft and fill `#itemFormSheet` without touching Category. */
async function runTaskDraft(promptText) {
  const cfg = MODE_CONFIG[formState.mode];
  if (!cfg?.isAdd) return;

  cancelPendingTaskDraft();
  const reqSeq = ++draftRequestSeq;
  const controller = new AbortController();
  draftAbortController = controller;
  isDrafting = true;
  syncItemFormHeaderUI();

  const activeWsId = getActiveWorkspaceId();
  const activeWs = activeWsId ? getWorkspaceById(activeWsId) : null;
  const scopeName = activeWs ? `Workspace: ${activeWs.name}` : "Main list";
  const parentTask = cfg.isSub ? getTaskById(formState.taskId) : null;

  try {
    const draft = await draftTaskWithGemini({
      prompt: promptText,
      isSubtask: cfg.isSub,
      scopeName,
      parentTask,
      signal: controller.signal,
    });
    if (reqSeq !== draftRequestSeq || !isTrayOpen("itemFormSheet")) return;

    formState.title = draft.title;
    formState.description = draft.description;
    setFieldPreview(
      "itemFormTitlePreview",
      "itemFormTitleCount",
      formState.title,
      cfg.namePlaceholder,
      NAME_MAX,
    );
    setFieldPreview(
      "itemFormDescPreview",
      "itemFormDescCount",
      formState.description,
      cfg.descPlaceholder,
      DESC_MAX,
    );
    toast("Title & description filled");
  } catch (err) {
    if (err?.name === "AbortError" || reqSeq !== draftRequestSeq) return;
    toast(err?.message || "Could not draft task");
  } finally {
    if (reqSeq === draftRequestSeq) {
      draftAbortController = null;
      isDrafting = false;
      syncItemFormHeaderUI();
    }
  }
}

/** Populate `#itemFormSheet` headers, fields, and controls from `formState` and open it. */
function openItemForm() {
  const cfg = MODE_CONFIG[formState.mode];
  const sheetDialog = $("itemFormSheet").querySelector(".sheet");

  cancelPendingTaskDraft();
  createdInActiveSheet = false;
  priorityMenuOpen = false;

  sheetDialog.setAttribute("aria-label", cfg.sheetTitle);
  $("saveItemFormBtn").textContent = cfg.saveLabel;
  $("itemFormTitleLabel").textContent = cfg.nameLabel;
  $("itemFormCategoryRow").classList.toggle("hidden", cfg.isSub);
  syncItemFormHeaderUI();

  setFieldPreview(
    "itemFormTitlePreview",
    "itemFormTitleCount",
    formState.title,
    cfg.namePlaceholder,
    NAME_MAX,
  );
  setPickerText("itemFormStartText", formState.startDue);
  setPickerText("itemFormEndText", formState.endDue);
  renderPriorityField();
  setFieldPreview(
    "itemFormDescPreview",
    "itemFormDescCount",
    formState.description,
    cfg.descPlaceholder,
    DESC_MAX,
  );

  openTray("itemFormSheet", {
    onClose: () => {
      cancelPendingTaskDraft();
      priorityMenuOpen = false;
      const closeCb = formState.onClose;
      const didCreate = createdInActiveSheet;
      formState.onCreated = null;
      formState.onClose = null;
      createdInActiveSheet = false;
      closeCb?.({ created: didCreate });
    },
  });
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

/** Initialize and open the form tray to add a new main task (with optional prefill). */
export function openAddTaskSheet(prefill = null) {
  formState = {
    mode: "add-task",
    taskId: "",
    subId: "",
    title: normalizeSingleLine(prefill?.title, NAME_MAX),
    description: normalizeMultiline(prefill?.description, DESC_MAX),
    startDue: "",
    endDue: "",
    priority: normalizeTaskPriority(prefill?.priority),
    categoryId: prefill?.categoryId || UNCATEGORIZED_ID,
    bypassReorderGuard: false,
    onCreated: typeof prefill?.onCreated === "function" ? prefill.onCreated : null,
    onClose: typeof prefill?.onClose === "function" ? prefill.onClose : null,
  };
  openItemForm();
}

/** Initialize and open the form tray to add a subtask under `parentId` (with optional prefill). */
export function openAddSubtaskSheet(parentId, prefill = null) {
  const bypassReorderGuard = Boolean(prefill?.bypassReorderGuard);
  if (!bypassReorderGuard && !isReorderMode()) {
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
    title: normalizeSingleLine(prefill?.title, NAME_MAX),
    description: normalizeMultiline(prefill?.description, DESC_MAX),
    startDue: "",
    endDue: "",
    priority: normalizeTaskPriority(prefill?.priority),
    categoryId: "",
    bypassReorderGuard,
    onCreated: typeof prefill?.onCreated === "function" ? prefill.onCreated : null,
    onClose: typeof prefill?.onClose === "function" ? prefill.onClose : null,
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
      priority: normalizeTaskPriority(sub.priority),
      categoryId: "",
      onCreated: null,
      onClose: null,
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
    priority: normalizeTaskPriority(task.priority),
    categoryId: task.categoryId || resolveCategoryId(task.category),
    onCreated: null,
    onClose: null,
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
        priority: formState.priority,
        description,
      });
    case "add-sub":
      return createSubtask(formState.taskId, {
        title,
        startDue: formState.startDue,
        endDue: formState.endDue,
        priority: formState.priority,
        description,
        bypassReorderGuard: formState.bypassReorderGuard,
      });
    case "edit-task":
      return updateTask(formState.taskId, {
        title,
        categoryId: formState.categoryId,
        startDue: formState.startDue,
        endDue: formState.endDue,
        priority: formState.priority,
        description,
      });
    case "edit-sub":
      return updateSubtask(formState.taskId, formState.subId, {
        title,
        startDue: formState.startDue,
        endDue: formState.endDue,
        priority: formState.priority,
        description,
      });
    default:
      return { ok: false, error: "Unsupported form mode" };
  }
}

/** Verify the target task/subtask and lock state before submitting the form. */
function checkFormPreconditions() {
  if (formState.mode === "add-sub") {
    if (!formState.bypassReorderGuard && !isReorderMode()) {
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

/** Bind events on `#itemFormSheet` (popout triggers, Gemini describe, schedule pickers, close, submit). */
export function initTaskSheets(
  onDataChanged,
  { onOpenAiSettings = null } = {},
) {
  onDataChangedCallback = onDataChanged;
  onOpenAiSettingsCallback = onOpenAiSettings;
  bindTrayClose("itemFormSheet", "closeItemFormSheet");

  $("itemFormDescribeBtn")?.addEventListener("click", () => {
    const cfg = MODE_CONFIG[formState.mode];
    if (!cfg?.isAdd || isDrafting) return;
    if (!hasGeminiApiKey()) {
      toast("Add your Gemini API key first");
      closeTray("itemFormSheet");
      onOpenAiSettingsCallback?.();
      return;
    }
    openDescribeTaskPrompt();
  });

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

  $("itemFormPriorityBtn")?.addEventListener("click", () => {
    priorityMenuOpen = !priorityMenuOpen;
    renderPriorityField();
  });

  $("itemFormPriorityMenu")?.addEventListener("click", (e) => {
    const opt = e.target.closest?.("[data-priority]");
    if (!opt) return;
    formState.priority = normalizeTaskPriority(opt.dataset.priority);
    priorityMenuOpen = false;
    renderPriorityField();
  });

  $("saveItemFormBtn").addEventListener("click", () => {
    if (submitLocked || isDrafting) return;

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

    createdInActiveSheet = true;
    const onCreated = formState.onCreated;
    closeTray("itemFormSheet");
    onCreated?.(res.task || res.sub || null);
    onDataChangedCallback?.();
    toast(cfg.successMsg);
  });
}
