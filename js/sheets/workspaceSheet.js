/**
 * Controller for Add and Rename Workspace actions.
 * Opens the shared expandable `#textPopoutSheet` directly with a Save button
 * that persists the 150-character workspace name to storage.
 */

import { NAME_MAX } from "../constants.js";
import {
  createWorkspace,
  getWorkspaceById,
  updateWorkspace,
} from "../store.js";
import { openTextPopoutSheet, toast } from "./modalSheets.js";

let onDataChangedCallback = null;

/** Open the expanded text box directly to create a new workspace. */
export function openAddWorkspaceSheet() {
  openTextPopoutSheet({
    title: "New workspace",
    label: "Workspace name",
    value: "",
    placeholder: "Workspace name",
    max: NAME_MAX,
    multiline: false,
    required: true,
    emptyMsg: "Enter a workspace name",
    doneLabel: "Save",
    onApply: (val) => {
      const res = createWorkspace({ name: val });
      if (!res.ok) {
        toast(res.error);
        return;
      }
      onDataChangedCallback?.();
      toast("Workspace added");
    },
  });
}

/** Open the expanded text box directly to rename an existing workspace. */
export function openRenameWorkspaceSheet(workspaceId) {
  const workspace = getWorkspaceById(workspaceId);
  if (!workspace) {
    toast("Workspace no longer exists");
    onDataChangedCallback?.();
    return false;
  }

  openTextPopoutSheet({
    title: "Rename workspace",
    label: "Workspace name",
    value: workspace.name,
    placeholder: "Workspace name",
    max: NAME_MAX,
    multiline: false,
    required: true,
    emptyMsg: "Enter a workspace name",
    doneLabel: "Save",
    onApply: (val) => {
      const res = updateWorkspace(workspaceId, { name: val });
      if (!res.ok) {
        toast(res.error);
        onDataChangedCallback?.();
        return;
      }
      onDataChangedCallback?.();
      toast("Workspace renamed");
    },
  });
  return true;
}

/** Register the callback invoked after workspace mutations. */
export function initWorkspaceSheet(onDataChanged) {
  onDataChangedCallback = onDataChanged;
}
