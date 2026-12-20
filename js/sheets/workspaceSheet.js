/**
 * Unified controller for Add/Rename Workspace forms inside `#workspaceFormSheet`.
 * Tapping the workspace name field opens the shared expandable popout editor
 * (`#textPopoutSheet`) with the same 150-character limit as task names.
 */

import { NAME_MAX } from "../constants.js";
import {
  createWorkspace,
  getWorkspaceById,
  updateWorkspace,
} from "../store.js";
import { $, normalizeSingleLine, updateCharCount } from "../utils.js";
import { openTextPopoutSheet, toast } from "./modalSheets.js";
import { bindTrayClose, closeTray, openTray } from "./trayManager.js";

/** Mode-specific copy for the workspace form tray. */
const MODE_CONFIG = {
  add: {
    sheetTitle: "New workspace",
    saveLabel: "Add",
    namePlaceholder: "Tap to enter workspace name…",
    popoutPlaceholder: "Workspace name",
    emptyMsg: "Enter a workspace name",
    successMsg: "Workspace added",
  },
  edit: {
    sheetTitle: "Rename workspace",
    saveLabel: "Save",
    namePlaceholder: "Tap to enter workspace name…",
    popoutPlaceholder: "Workspace name",
    emptyMsg: "Enter a workspace name",
    successMsg: "Workspace renamed",
  },
};

let formState = {
  mode: "add",
  workspaceId: "",
  name: "",
};

let onDataChangedCallback = null;
let submitLocked = false;

/** Update the workspace name preview box and live character counter. */
function setNamePreview(value, placeholder) {
  const previewEl = $("workspaceFormNamePreview");
  const countEl = $("workspaceFormNameCount");
  const text = String(value ?? "");

  if (text.trim()) {
    previewEl.textContent = text;
    previewEl.classList.remove("empty-val");
  } else {
    previewEl.textContent = placeholder;
    previewEl.classList.add("empty-val");
  }
  updateCharCount(countEl, text, NAME_MAX);
}

/** Populate `#workspaceFormSheet` from `formState` and open it. */
function openWorkspaceForm() {
  const cfg = MODE_CONFIG[formState.mode];
  const sheetDialog = $("workspaceFormSheet").querySelector(".sheet");

  $("workspaceFormSheetTitle").textContent = cfg.sheetTitle;
  sheetDialog.setAttribute("aria-label", cfg.sheetTitle);
  $("saveWorkspaceFormBtn").textContent = cfg.saveLabel;
  setNamePreview(formState.name, cfg.namePlaceholder);

  openTray("workspaceFormSheet");
}

/** Open the form tray to create a new workspace. */
export function openAddWorkspaceSheet() {
  formState = {
    mode: "add",
    workspaceId: "",
    name: "",
  };
  openWorkspaceForm();
}

/** Open the form tray to rename an existing workspace. */
export function openRenameWorkspaceSheet(workspaceId) {
  const workspace = getWorkspaceById(workspaceId);
  if (!workspace) {
    toast("Workspace no longer exists");
    onDataChangedCallback?.();
    return false;
  }

  formState = {
    mode: "edit",
    workspaceId,
    name: workspace.name,
  };
  openWorkspaceForm();
  return true;
}

/** Bind static events on `#workspaceFormSheet`. */
export function initWorkspaceSheet(onDataChanged) {
  onDataChangedCallback = onDataChanged;
  bindTrayClose("workspaceFormSheet", "closeWorkspaceFormSheet");

  $("workspaceFormNameBtn").addEventListener("click", () => {
    const cfg = MODE_CONFIG[formState.mode];
    openTextPopoutSheet({
      title: "Workspace name",
      label: "Workspace name",
      value: formState.name,
      placeholder: cfg.popoutPlaceholder,
      max: NAME_MAX,
      multiline: false,
      required: true,
      emptyMsg: cfg.emptyMsg,
      onApply: (val) => {
        formState.name = val;
        setNamePreview(val, cfg.namePlaceholder);
      },
    });
  });

  $("saveWorkspaceFormBtn").addEventListener("click", () => {
    if (submitLocked) return;

    const cfg = MODE_CONFIG[formState.mode];
    if (formState.mode === "edit" && !getWorkspaceById(formState.workspaceId)) {
      closeTray("workspaceFormSheet");
      onDataChangedCallback?.();
      toast("Workspace no longer exists");
      return;
    }

    const name = normalizeSingleLine(formState.name, NAME_MAX);
    if (!name) {
      toast(cfg.emptyMsg);
      $("workspaceFormNameBtn").click();
      return;
    }

    let res;
    submitLocked = true;
    try {
      res =
        formState.mode === "edit"
          ? updateWorkspace(formState.workspaceId, { name })
          : createWorkspace({ name });
    } finally {
      submitLocked = false;
    }

    if (!res.ok) {
      toast(res.error);
      return;
    }

    closeTray("workspaceFormSheet");
    onDataChangedCallback?.();
    toast(cfg.successMsg);
  });
}
