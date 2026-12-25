/**
 * Segregated workspaces CRUD, archiving, and reordering.
 */

import { NAME_MAX } from "../constants.js";
import { generateId, normalizeSingleLine } from "../utils.js";
import {
  commitWorkspacesMutation,
  createDefaultScope,
  getActiveWorkspaceId,
  getWorkspacesRef,
  reorderByIds,
  setActiveWorkspace,
  setWorkspacesRef,
} from "./state.js";

/** Return the in-memory list of all workspaces. */
export function getWorkspaces() {
  return getWorkspacesRef();
}

/** Return the in-memory list of active (non-archived) workspaces. */
export function getActiveWorkspaces() {
  return getWorkspacesRef().filter((w) => !w.archived);
}

/** Return the in-memory list of archived workspaces. */
export function getArchivedWorkspaces() {
  return getWorkspacesRef().filter((w) => Boolean(w.archived));
}

/** Find a workspace by ID, or return null if missing. */
export function getWorkspaceById(workspaceId) {
  return getWorkspacesRef().find((w) => w.id === workspaceId) || null;
}

/** Create and persist a new workspace with its own empty segregated todo list. */
export function createWorkspace({ name }) {
  const cleanName = normalizeSingleLine(name, NAME_MAX);
  if (!cleanName) return { ok: false, error: "Enter a workspace name" };
  const workspace = {
    id: generateId(),
    name: cleanName,
    archived: false,
    ...createDefaultScope(),
  };
  return commitWorkspacesMutation(() => {
    getWorkspacesRef().push(workspace);
    return { ok: true, workspace };
  });
}

/** Rename and persist an existing workspace. */
export function updateWorkspace(workspaceId, updates) {
  return commitWorkspacesMutation(() => {
    const workspace = getWorkspaceById(workspaceId);
    if (!workspace) return { ok: false, error: "Workspace no longer exists" };

    if (updates.name !== undefined) {
      const cleanName = normalizeSingleLine(updates.name, NAME_MAX);
      if (!cleanName) return { ok: false, error: "Enter a workspace name" };
      workspace.name = cleanName;
    }
    return { ok: true };
  });
}

/** Archive or unarchive an entire workspace and persist. */
export function setWorkspaceArchived(workspaceId, archived) {
  return commitWorkspacesMutation(() => {
    const workspace = getWorkspaceById(workspaceId);
    if (!workspace) return { ok: false, error: "Workspace no longer exists" };
    workspace.archived = Boolean(archived);
    return { ok: true, workspace };
  });
}

/** Delete a workspace and all tasks, subtasks, and categories stored inside it. */
export function deleteWorkspace(workspaceId) {
  const res = commitWorkspacesMutation(() => {
    const list = getWorkspacesRef();
    const prevLen = list.length;
    setWorkspacesRef(list.filter((w) => w.id !== workspaceId));
    if (getWorkspacesRef().length === prevLen) {
      return { ok: false, error: "Workspace was already deleted" };
    }
    return { ok: true };
  });
  if (res.ok && getActiveWorkspaceId() === workspaceId) {
    setActiveWorkspace(null);
  }
  return res;
}

/** Reorder workspaces (either all workspaces or the active/archived partition) and persist. */
export function reorderWorkspaces(orderedWorkspaceIds) {
  return commitWorkspacesMutation(() => {
    const list = getWorkspacesRef();
    if (!Array.isArray(orderedWorkspaceIds) || orderedWorkspaceIds.length === 0) {
      return { ok: false, error: "Invalid item order" };
    }
    if (orderedWorkspaceIds.length === list.length) {
      const check = reorderByIds(list, orderedWorkspaceIds);
      if (!check.ok) return check;
      setWorkspacesRef(check.reordered);
      return { ok: true };
    }

    const first = getWorkspaceById(orderedWorkspaceIds[0]);
    if (!first) return { ok: false, error: "Invalid item order" };

    const targetArchived = Boolean(first.archived);
    const subsetIndices = [];
    const subsetItems = [];
    for (let i = 0; i < list.length; i++) {
      if (Boolean(list[i].archived) === targetArchived) {
        subsetIndices.push(i);
        subsetItems.push(list[i]);
      }
    }

    const check = reorderByIds(subsetItems, orderedWorkspaceIds);
    if (!check.ok) return check;

    for (let i = 0; i < subsetIndices.length; i++) {
      list[subsetIndices[i]] = check.reordered[i];
    }
    return { ok: true };
  });
}
