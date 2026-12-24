/**
 * Controller for Add and Rename Workspace actions.
 * Delegates to the shared `#textPopoutSheet` single-line entity controller.
 */

import {
  createWorkspace,
  getWorkspaceById,
  updateWorkspace,
} from "../store.js";
import { createNamePopoutController } from "./modalSheets.js";

const workspaceController = createNamePopoutController({
  entityLabel: "workspace",
  fieldLabel: "Workspace name",
  placeholder: "Workspace name",
  emptyMsg: "Enter a workspace name",
  missingMsg: "Workspace no longer exists",
  addedMsg: "Workspace added",
  renamedMsg: "Workspace renamed",
  getById: getWorkspaceById,
  createItem: createWorkspace,
  updateItem: updateWorkspace,
});

/** Open the expanded text box directly to create a new workspace. */
export const openAddWorkspaceSheet = workspaceController.openAdd;

/** Open the expanded text box directly to rename an existing workspace. */
export const openRenameWorkspaceSheet = workspaceController.openRename;

/** Register the callback invoked after workspace mutations. */
export const initWorkspaceSheet = workspaceController.init;
