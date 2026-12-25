/**
 * Category queries, capacity checks, CRUD, collapsing, and archiving.
 */

import {
  CAT_MAX,
  UNCATEGORIZED_COLOR,
  UNCATEGORIZED_ID,
  UNCATEGORIZED_NAME,
} from "../constants.js";
import { normalizeSingleLine } from "../utils.js";
import {
  commitCategoriesMutation,
  commitCategoryAndTaskMutation,
  ensureUniqueId,
  findCategoryInScope,
  getActiveScope,
  getMainScope,
  isReorderMode,
  isReservedCategory,
  normalizeHexColor,
  persistScopeCollapsedCategories,
} from "./state.js";

function parseCategoryLimit(raw) {
  if (raw === null || raw === undefined) return { ok: true, limit: null };
  const str = String(raw).trim();
  if (!str) return { ok: true, limit: null };
  if (!/^\d+$/.test(str)) {
    return { ok: false, error: "Limit must be a whole number of 1 or more" };
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num < 1) {
    return { ok: false, error: "Limit must be 1 or more" };
  }
  return { ok: true, limit: num };
}

/** Resolve a category object in `scope` by ID or name, falling back to "Uncategorized". */
export function resolveCategoryInScope(scope, categoryRef) {
  return (
    findCategoryInScope(scope, categoryRef) ||
    scope.categories.find((c) => c.id === UNCATEGORIZED_ID) ||
    scope.categories[0]
  );
}

/** Count total tasks + subtasks currently stored in `categoryId` within `scope`. */
export function countScopeCategoryItems(scope, categoryId) {
  let total = 0;
  for (const task of scope.tasks) {
    if (task.categoryId !== categoryId) continue;
    total += 1 + (Array.isArray(task.subs) ? task.subs.length : 0);
  }
  return total;
}

/** Validate whether adding `incomingCount` items to `category` stays within its limit. */
export function checkCategoryCapacity(scope, category, incomingCount = 1) {
  if (!category || category.limit == null || incomingCount <= 0) {
    return { ok: true };
  }
  const currentCount = countScopeCategoryItems(scope, category.id);
  if (currentCount + incomingCount > category.limit) {
    const noun = category.limit === 1 ? "item" : "items";
    return {
      ok: false,
      error: `“${category.name}” is limited to ${category.limit} ${noun} (${currentCount}/${category.limit})`,
    };
  }
  return { ok: true };
}

/** Resolve a valid category ID in the active scope, falling back to "Uncategorized". */
export function resolveCategoryId(categoryRef) {
  return resolveCategoryInScope(getActiveScope(), categoryRef).id;
}

/** Return whether a category section is currently collapsed in the active scope. */
export function isCategoryCollapsed(categoryRef) {
  const scope = getActiveScope();
  const cat = findCategoryInScope(scope, categoryRef);
  return cat ? scope.collapsedCategories.has(cat.id) : false;
}

/** Toggle and persist the collapsed state for a category section in the active scope. */
export function toggleCategoryCollapsed(categoryRef) {
  const scope = getActiveScope();
  const cat = findCategoryInScope(scope, categoryRef);
  if (!cat) return { ok: false, error: "Category no longer exists" };
  const prev = new Set(scope.collapsedCategories);
  if (scope.collapsedCategories.has(cat.id)) {
    scope.collapsedCategories.delete(cat.id);
  } else {
    scope.collapsedCategories.add(cat.id);
  }
  const res = persistScopeCollapsedCategories(scope);
  if (!res.ok) scope.collapsedCategories = prev;
  return res;
}

/** Return the in-memory list of all categories in the active scope (including "Uncategorized"). */
export function getCategories() {
  return getActiveScope().categories;
}

/** Return non-archived categories in the active scope. */
export function getActiveCategories() {
  return getActiveScope().categories.filter((c) => !c.archived);
}

/** Return archived custom categories in the main scope (always empty inside workspaces). */
export function getArchivedCategories() {
  if (getActiveScope() !== getMainScope()) return [];
  return getMainScope().categories.filter(
    (c) => Boolean(c.archived) && !isReservedCategory(c),
  );
}

/** Find a category by ID in the active scope, or return null if missing. */
export function getCategoryById(categoryId) {
  return getActiveScope().categories.find((c) => c.id === categoryId) || null;
}

/** Return the combined count of tasks + subtasks in a category in the active scope. */
export function getCategoryItemCount(categoryRef) {
  const scope = getActiveScope();
  const cat = findCategoryInScope(scope, categoryRef);
  if (!cat) return 0;
  return countScopeCategoryItems(scope, cat.id);
}

/** Check whether `incomingCount` more items can be added to a category without exceeding its limit. */
export function canAddToCategory(categoryRef, incomingCount = 1) {
  const scope = getActiveScope();
  const cat = resolveCategoryInScope(scope, categoryRef);
  return checkCategoryCapacity(scope, cat, incomingCount);
}

/** Resolve the accent hex color for a category ID or name in the active scope. */
export function getCategoryColor(categoryRef) {
  const found = findCategoryInScope(getActiveScope(), categoryRef);
  return found ? found.color : UNCATEGORIZED_COLOR;
}

/** Add a new custom category in the active scope (duplicate custom names are allowed). */
export function addCategory(rawName, color, rawLimit = null) {
  const name = normalizeSingleLine(rawName, CAT_MAX);
  if (!name) return { ok: false, error: "Enter a category name" };
  if (isReservedCategory(name)) {
    return { ok: false, error: `"${UNCATEGORIZED_NAME}" is reserved` };
  }
  const limitCheck = parseCategoryLimit(rawLimit);
  if (!limitCheck.ok) return limitCheck;

  return commitCategoriesMutation((scope) => {
    const seenIds = new Set(scope.categories.map((c) => c.id));
    seenIds.add(UNCATEGORIZED_ID);
    const category = {
      id: ensureUniqueId(null, seenIds),
      name,
      color: normalizeHexColor(color),
      limit: limitCheck.limit,
      archived: false,
    };
    scope.categories.push(category);
    return { ok: true, category };
  });
}

/** Update a custom category's name, border color, and/or item limit in the active scope. */
export function updateCategory(categoryRef, updates = {}) {
  return commitCategoryAndTaskMutation((scope) => {
    const cat = findCategoryInScope(scope, categoryRef);
    if (!cat) return { ok: false, error: "Category no longer exists" };
    if (isReservedCategory(cat)) {
      return { ok: false, error: `"${UNCATEGORIZED_NAME}" cannot be edited` };
    }

    let nextName = cat.name;
    if (updates.name !== undefined) {
      const cleanName = normalizeSingleLine(updates.name, CAT_MAX);
      if (!cleanName) return { ok: false, error: "Enter a category name" };
      if (isReservedCategory(cleanName)) {
        return { ok: false, error: `"${UNCATEGORIZED_NAME}" is reserved` };
      }
      nextName = cleanName;
    }

    let nextLimit = cat.limit;
    if (updates.limit !== undefined) {
      const limitCheck = parseCategoryLimit(updates.limit);
      if (!limitCheck.ok) return limitCheck;
      nextLimit = limitCheck.limit;
    }

    const nextColor =
      updates.color !== undefined
        ? normalizeHexColor(updates.color, cat.color)
        : cat.color;

    const nameChanged = nextName !== cat.name;
    cat.name = nextName;
    cat.color = nextColor;
    cat.limit = nextLimit;

    let tasksTouched = false;
    if (nameChanged) {
      for (const task of scope.tasks) {
        if (task.categoryId === cat.id && task.category !== nextName) {
          task.category = nextName;
          tasksTouched = true;
        }
      }
    }

    return { ok: true, category: cat, tasksTouched };
  });
}

/** Update the color of an existing custom category in the active scope. */
export function updateCategoryColor(categoryRef, color) {
  const cat = findCategoryInScope(getActiveScope(), categoryRef);
  if (isReservedCategory(cat || categoryRef)) {
    return { ok: false, error: `"${UNCATEGORIZED_NAME}" color cannot be changed` };
  }
  return updateCategory(categoryRef, { color });
}

/** Reorder categories in any user-defined order (when reorder layout is on). */
export function reorderCategories(orderedRefs) {
  if (!isReorderMode()) {
    return { ok: false, error: "Turn on reorder layout to rearrange categories" };
  }
  return commitCategoriesMutation((scope) => {
    if (!Array.isArray(orderedRefs) || orderedRefs.length === 0) {
      return { ok: false, error: "Invalid category order" };
    }

    const byId = new Map(scope.categories.map((c) => [c.id, c]));
    const seenIds = new Set();
    const reordered = [];

    for (const ref of orderedRefs) {
      let match = byId.get(ref);
      if (!match) {
        match = scope.categories.find((c) => !seenIds.has(c.id) && c.name === ref);
      }
      if (!match || seenIds.has(match.id)) continue;
      seenIds.add(match.id);
      reordered.push(match);
    }
    for (const cat of scope.categories) {
      if (!seenIds.has(cat.id)) reordered.push(cat);
    }

    scope.categories = reordered;
    return { ok: true };
  });
}

/**
 * Delete a custom category in the active scope and reassign affected tasks to "Uncategorized".
 * Rolls back in-memory state and best-effort reverts storage if persistence fails.
 */
export function deleteCategory(categoryRef) {
  return commitCategoryAndTaskMutation((scope) => {
    const cat = findCategoryInScope(scope, categoryRef);
    if (!cat) {
      if (isReservedCategory(categoryRef)) {
        return { ok: false, error: `"${UNCATEGORIZED_NAME}" cannot be deleted` };
      }
      return { ok: false, error: "Category no longer exists" };
    }
    if (isReservedCategory(cat)) {
      return { ok: false, error: `"${UNCATEGORIZED_NAME}" cannot be deleted` };
    }

    scope.categories = scope.categories.filter((c) => c.id !== cat.id);
    let movedCount = 0;
    for (const t of scope.tasks) {
      if (t.categoryId === cat.id) {
        t.categoryId = UNCATEGORIZED_ID;
        t.category = UNCATEGORIZED_NAME;
        movedCount++;
      }
    }
    const collapsedTouched = scope.collapsedCategories.delete(cat.id);

    return {
      ok: true,
      movedCount,
      tasksTouched: movedCount > 0,
      collapsedTouched,
    };
  });
}

/** Archive or unarchive a custom category on the main todo list (workspaces archive as a whole). */
export function setCategoryArchived(categoryRef, archived) {
  if (getActiveScope() !== getMainScope()) {
    return {
      ok: false,
      error: "Categories can only be archived on the main todo list",
    };
  }
  return commitCategoriesMutation((scope) => {
    const cat = findCategoryInScope(scope, categoryRef);
    if (!cat) {
      if (isReservedCategory(categoryRef)) {
        return { ok: false, error: `"${UNCATEGORIZED_NAME}" cannot be archived` };
      }
      return { ok: false, error: "Category no longer exists" };
    }
    if (isReservedCategory(cat)) {
      return { ok: false, error: `"${UNCATEGORIZED_NAME}" cannot be archived` };
    }
    cat.archived = Boolean(archived);
    return { ok: true, category: cat };
  });
}
