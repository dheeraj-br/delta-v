/**
 * Category chips and Category Manager tray (create, edit name/border color/limit,
 * pick, color palette, and safe delete moving tasks to "Uncategorized").
 */

import {
  ARCHIVE_ICON,
  CAT_MAX,
  COLOR_PALETTE,
  DELETE_ICON,
  EDIT_ICON,
  UNCATEGORIZED_COLOR,
  UNCATEGORIZED_ID,
  UNCATEGORIZED_NAME,
} from "../constants.js";
import {
  addCategory,
  deleteCategory,
  getActiveCategories,
  getActiveWorkspaceId,
  getCategories,
  getCategoryById,
  getTasks,
  isReservedCategory,
  resolveCategoryId,
  setCategoryArchived,
  updateCategory,
  updateCategoryColor,
} from "../store.js";
import { $, esc } from "../utils.js";
import { askConfirm, toast } from "./modalSheets.js";
import { bindTrayClose, closeTray, isTrayOpen, openTray } from "./trayManager.js";

let catCtx = null;
let catEditingColorId = null;
let catEditingId = null;
let catEditDraft = null;
let newCatPaletteOpen = false;
let newCatColor = COLOR_PALETTE[0];
let busyAction = false;

/** Pick the next unused preset color for the new category swatch. */
function nextAvailableColor() {
  const used = new Set(
    getCategories().map((c) => c.color.toLowerCase()),
  );
  return (
    COLOR_PALETTE.find((hex) => !used.has(hex.toLowerCase())) ||
    COLOR_PALETTE[0]
  );
}

/** Count combined tasks + subtasks per category ID in the active scope. */
function buildCategoryCountMap() {
  const counts = new Map();
  for (const t of getTasks()) {
    const key = t.categoryId || t.category;
    const itemCount = 1 + (Array.isArray(t.subs) ? t.subs.length : 0);
    counts.set(key, (counts.get(key) || 0) + itemCount);
  }
  return counts;
}

/** Build the preset color swatch row + custom native color picker. */
function paletteHTML(currentColor, mode, catId = "") {
  const cur = (currentColor || "").toLowerCase();
  const inPreset = COLOR_PALETTE.some((hex) => hex.toLowerCase() === cur);
  const ownerAttrs =
    mode === "new"
      ? 'data-target="new"'
      : `data-target="${esc(mode)}" data-cat-id="${esc(catId)}"`;

  const swatches = COLOR_PALETTE.map(
    (hex) =>
      `<button class="cat-swatch ${hex.toLowerCase() === cur ? "active" : ""}" type="button" style="background:${hex}" data-swatch="${hex}" ${ownerAttrs} aria-label="Color ${hex}"></button>`,
  ).join("");

  const custom = `<label class="cat-swatch custom ${!inPreset ? "active" : ""}" title="Custom color"><input class="cat-custom-color" type="color" value="${esc(currentColor || UNCATEGORIZED_COLOR)}" ${ownerAttrs} aria-label="Custom color" /></label>`;
  return swatches + custom;
}

/** Sync active swatch indicator rings inside a `.cat-palette` during live custom color drags. */
function syncPaletteActiveState(paletteEl, colorHex) {
  if (!paletteEl) return;
  const normalized = String(colorHex || "").toLowerCase();
  const inPreset = COLOR_PALETTE.some((hex) => hex.toLowerCase() === normalized);
  paletteEl
    .querySelectorAll(".cat-swatch:not(.custom)")
    .forEach((el) => {
      el.classList.toggle(
        "active",
        (el.dataset.swatch || "").toLowerCase() === normalized,
      );
    });
  paletteEl
    .querySelector(".cat-swatch.custom")
    ?.classList.toggle("active", !inPreset);
}

/** Build the inline Edit menu matching the Add menu layout inside `.cat-row-wrap`. */
function editPanelHTML(cat, draft) {
  const limitInputId = `catEditLimitInput-${cat.id}`;
  return `<div class="cat-edit-panel">
    <div class="field-row">
      <button
        class="cat-color-btn ${draft.paletteOpen ? "open" : ""}"
        type="button"
        style="background:${esc(draft.color)}"
        data-edit-color-toggle="true"
        aria-expanded="${draft.paletteOpen ? "true" : "false"}"
        aria-label="Select border color for ${esc(draft.name || cat.name)}"
      ></button>
      <input
        class="title-input cat-edit-name-input"
        maxlength="${CAT_MAX}"
        value="${esc(draft.name)}"
        placeholder="Category name"
        aria-label="Edit category name"
      />
      <button class="btn sm primary" type="button" data-edit-save="true">
        Save
      </button>
      <button class="btn sm ghost" type="button" data-edit-cancel="true">
        Cancel
      </button>
    </div>
    <div class="field-row cat-limit-row">
      <label class="field-label" for="${esc(limitInputId)}">Max tasks &amp; subtasks</label>
      <input
        class="mori-param-input cat-limit-input cat-edit-limit-input"
        id="${esc(limitInputId)}"
        type="number"
        inputmode="numeric"
        min="1"
        step="1"
        value="${esc(draft.limit)}"
        placeholder="No limit"
        aria-label="Max tasks and subtasks for ${esc(cat.name)}"
      />
    </div>
    ${draft.paletteOpen ? `<div class="cat-palette">${paletteHTML(draft.color, "edit-draft", cat.id)}</div>` : ""}
  </div>`;
}

const chipHandlers = new WeakMap();

/** Render interactive category selection chips + "＋ Manage" button. */
export function renderCategoryChips(container, selected, onSelect, onManageOpen) {
  if (!container) return;
  const activeCats = getActiveCategories();
  const validSelectedId = resolveCategoryId(selected);
  const selectedCat = getCategoryById(validSelectedId);
  const cats =
    selectedCat && selectedCat.archived
      ? [...activeCats, selectedCat]
      : activeCats;
  const counts = buildCategoryCountMap();

  chipHandlers.set(container, { onSelect, onManageOpen });
  if (!container.dataset.chipsBound) {
    container.dataset.chipsBound = "true";
    container.addEventListener("click", (e) => {
      const chip = e.target.closest(".chip");
      if (!chip) return;
      const handlers = chipHandlers.get(container);
      if (!handlers) return;
      const val = chip.dataset.cat;
      if (val === "__manage") {
        handlers.onManageOpen?.();
        return;
      }
      handlers.onSelect?.(val);
      renderCategoryChips(container, val, handlers.onSelect, handlers.onManageOpen);
    });
  }

  container.innerHTML =
    cats
      .map((c) => {
        const count = counts.get(c.id) || 0;
        const hasLimit = c.limit != null;
        const atLimit = hasLimit && count >= c.limit;
        const countHTML = hasLimit
          ? `<span class="cat-chip-count${atLimit ? " is-at-limit" : ""}">${count}/${c.limit}</span>`
          : count > 0
            ? `<span class="cat-chip-count">${count}</span>`
            : "";
        const archivedSuffix = c.archived
          ? '<span class="cat-chip-archived">(Archived)</span>'
          : "";
        return `<button class="chip ${c.id === validSelectedId ? "active" : ""}" type="button" data-cat="${esc(c.id)}" aria-pressed="${c.id === validSelectedId ? "true" : "false"}"><span class="cat-dot" style="background:${esc(c.color)}"></span><span>${esc(c.name)}</span>${archivedSuffix}${countHTML}</button>`;
      })
      .join("") +
    '<button class="chip add" type="button" data-cat="__manage">＋ Manage</button>';
}

/** Render the category list, color pickers, and inline editor inside `#catSheet`. */
function renderCatSheet() {
  const allowCreate = catCtx?.allowCreate !== false;
  $("catCreateCard")?.classList.toggle("hidden", !allowCreate);

  const newBtn = $("newCatColorBtn");
  newBtn.style.background = newCatColor;
  newBtn.classList.toggle("open", newCatPaletteOpen);
  newBtn.setAttribute("aria-expanded", String(newCatPaletteOpen));
  $("newCatPalette").classList.toggle("hidden", !newCatPaletteOpen);

  if (allowCreate && newCatPaletteOpen) {
    $("newCatPalette").innerHTML = paletteHTML(newCatColor, "new");
  }

  const counts = buildCategoryCountMap();
  const selectedId = catCtx?.getSelected ? resolveCategoryId(catCtx.getSelected()) : null;
  const allowCategoryArchive =
    !getActiveWorkspaceId() && catCtx?.allowArchive !== false;

  $("catList").innerHTML = getActiveCategories()
    .map((c) => {
      const reserved = isReservedCategory(c);
      const count = counts.get(c.id) || 0;
      const hasLimit = !reserved && c.limit != null;
      const atLimit = hasLimit && count >= c.limit;
      const countLabel = hasLimit
        ? `${count} / ${c.limit}`
        : count > 0
          ? String(count)
          : "";
      const isEditing = !reserved && catEditingId === c.id && catEditDraft != null;
      const isQuickPaletteOpen = !reserved && !isEditing && catEditingColorId === c.id;
      const isSelected = selectedId === c.id;
      const archiveBtnHTML = allowCategoryArchive
        ? `<button
              class="icon-btn cat-action-btn"
              type="button"
              ${reserved ? "disabled" : `data-cat-archive="${esc(c.id)}"`}
              aria-label="${reserved ? `${esc(c.name)} cannot be archived` : `Archive ${esc(c.name)}`}"
              title="${reserved ? `${esc(c.name)} cannot be archived` : "Archive category"}"
            >${ARCHIVE_ICON}</button>`
        : "";

      return `<div class="cat-row-wrap ${isEditing ? "is-editing" : ""}" data-cat-id="${esc(c.id)}">
        <div class="field-row cat-item">
          <button
            class="cat-color-btn ${isQuickPaletteOpen ? "open" : ""}"
            type="button"
            style="background:${esc(c.color)}"
            ${reserved ? "disabled" : `data-cat-color="${esc(c.id)}" aria-expanded="${isQuickPaletteOpen ? "true" : "false"}"`}
            aria-label="${reserved ? "Default neutral color" : `Border color for ${esc(c.name)}`}"
          ></button>
          <button
            class="cat-name-btn ${isSelected ? "active" : ""}"
            type="button"
            data-cat-pick="${esc(c.id)}"
          >
            <span class="cat-name-text">${esc(c.name)}</span>
            ${countLabel ? `<span class="cat-count${atLimit ? " is-at-limit" : ""}">${esc(countLabel)}</span>` : ""}
          </button>
          <div class="cat-actions">
            ${archiveBtnHTML}
            <button
              class="icon-btn cat-action-btn cat-edit-btn ${isEditing ? "active" : ""}"
              type="button"
              ${reserved ? "disabled" : `data-cat-edit="${esc(c.id)}" aria-expanded="${isEditing ? "true" : "false"}"`}
              aria-label="${reserved ? `${esc(c.name)} cannot be edited` : `Edit ${esc(c.name)}`}"
              title="${reserved ? `${esc(c.name)} cannot be edited` : "Edit category"}"
            >${EDIT_ICON}</button>
            <button
              class="icon-btn icon-btn-danger cat-action-btn"
              type="button"
              ${reserved ? "disabled" : `data-cat-del="${esc(c.id)}"`}
              aria-label="${reserved ? `${esc(c.name)} cannot be deleted` : `Delete ${esc(c.name)}`}"
              title="${reserved ? `${esc(c.name)} cannot be deleted` : "Delete category"}"
            >${DELETE_ICON}</button>
          </div>
        </div>
        ${isQuickPaletteOpen ? `<div class="cat-palette">${paletteHTML(c.color, "quick", c.id)}</div>` : ""}
        ${isEditing ? editPanelHTML(c, catEditDraft) : ""}
      </div>`;
    })
    .join("");
}

/** Refresh the Category Manager list if it is currently open (e.g., on cross-tab storage sync). */
export function refreshCategoryManager() {
  if (!isTrayOpen("catSheet")) return;
  const activeCat = catEditingColorId ? getCategoryById(catEditingColorId) : null;
  if (!activeCat || activeCat.archived) {
    catEditingColorId = null;
  }
  const editingCat = catEditingId ? getCategoryById(catEditingId) : null;
  if (!editingCat || editingCat.archived) {
    catEditingId = null;
    catEditDraft = null;
  }
  renderCatSheet();
}

/** Open the Category Manager tray. */
export function openCategoryManager(ctx = null) {
  catCtx = ctx;
  catEditingColorId = null;
  catEditingId = null;
  catEditDraft = null;
  newCatPaletteOpen = false;
  newCatColor = nextAvailableColor();
  $("catNameInput").value = "";
  $("catLimitInput").value = "";
  renderCatSheet();

  openTray("catSheet", {
    onClose: () => {
      catCtx = null;
      catEditingColorId = null;
      catEditingId = null;
      catEditDraft = null;
      newCatPaletteOpen = false;
    },
  });
}

/** Commit the active inline category edit draft to the store. */
function saveCategoryEdit() {
  if (!catEditingId || !catEditDraft) return;
  const res = updateCategory(catEditingId, {
    name: catEditDraft.name,
    color: catEditDraft.color,
    limit: catEditDraft.limit,
  });

  if (!res.ok) {
    toast(res.error || "Could not update category");
    const rowWrap = $("catList")?.querySelector(
      `.cat-row-wrap[data-cat-id="${CSS.escape(catEditingId)}"]`,
    );
    const targetInput =
      res.error && res.error.toLowerCase().includes("limit")
        ? rowWrap?.querySelector(".cat-edit-limit-input")
        : rowWrap?.querySelector(".cat-edit-name-input");
    targetInput?.focus();
    return;
  }

  catEditingId = null;
  catEditDraft = null;
  renderCatSheet();
  catCtx?.onChanged?.();
  toast("Category updated");
}

/** Open or close the inline edit menu for `categoryId`. */
function toggleCategoryEdit(categoryId) {
  const cat = getCategoryById(categoryId);
  if (!cat || isReservedCategory(cat)) return;

  if (catEditingId === categoryId) {
    catEditingId = null;
    catEditDraft = null;
    renderCatSheet();
    return;
  }

  catEditingColorId = null;
  newCatPaletteOpen = false;
  catEditingId = cat.id;
  catEditDraft = {
    name: cat.name,
    color: cat.color,
    limit: cat.limit != null ? String(cat.limit) : "",
    paletteOpen: false,
  };
  renderCatSheet();

  const nameInput = $("catList")?.querySelector(
    `.cat-row-wrap[data-cat-id="${CSS.escape(cat.id)}"] .cat-edit-name-input`,
  );
  if (nameInput) {
    nameInput.focus();
    const len = nameInput.value.length;
    nameInput.setSelectionRange(len, len);
  }
}

/** Bind static event listeners for the Category Manager tray. */
export function initCategoryManager() {
  bindTrayClose("catSheet", "catCloseBtn");

  $("newCatColorBtn").addEventListener("click", () => {
    newCatPaletteOpen = !newCatPaletteOpen;
    catEditingColorId = null;
    catEditingId = null;
    catEditDraft = null;
    renderCatSheet();
  });

  $("newCatPalette").addEventListener("click", (e) => {
    const sw = e.target.closest("[data-swatch]");
    if (!sw) return;
    newCatColor = sw.dataset.swatch;
    newCatPaletteOpen = false;
    renderCatSheet();
  });

  $("newCatPalette").addEventListener("input", (e) => {
    if (!e.target.classList.contains("cat-custom-color")) return;
    newCatColor = e.target.value;
    $("newCatColorBtn").style.background = newCatColor;
    syncPaletteActiveState($("newCatPalette"), newCatColor);
  });

  $("newCatPalette").addEventListener("change", (e) => {
    if (!e.target.classList.contains("cat-custom-color")) return;
    renderCatSheet();
  });

  $("catAddBtn").addEventListener("click", () => {
    if (busyAction) return;
    const res = addCategory(
      $("catNameInput").value,
      newCatColor,
      $("catLimitInput").value,
    );

    if (!res.ok) {
      toast(res.error || "Enter a category name");
      const targetInput =
        res.error && res.error.toLowerCase().includes("limit")
          ? $("catLimitInput")
          : $("catNameInput");
      targetInput.focus();
      return;
    }

    $("catNameInput").value = "";
    $("catLimitInput").value = "";
    newCatPaletteOpen = false;
    newCatColor = nextAvailableColor();
    if (catCtx?.onPick) catCtx.onPick(res.category.id);
    catCtx?.onChanged?.();
    renderCatSheet();
    toast("Category added");
  });

  for (const inputId of ["catNameInput", "catLimitInput"]) {
    $(inputId).addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        $("catAddBtn").click();
      }
    });
  }

  $("catList").addEventListener("click", async (e) => {
    if (busyAction) return;

    const editBtn = e.target.closest("[data-cat-edit]");
    if (editBtn) {
      toggleCategoryEdit(editBtn.dataset.catEdit);
      return;
    }

    if (e.target.closest("[data-edit-color-toggle]")) {
      if (!catEditDraft) return;
      catEditDraft.paletteOpen = !catEditDraft.paletteOpen;
      renderCatSheet();
      return;
    }

    if (e.target.closest("[data-edit-save]")) {
      saveCategoryEdit();
      return;
    }

    if (e.target.closest("[data-edit-cancel]")) {
      catEditingId = null;
      catEditDraft = null;
      renderCatSheet();
      return;
    }

    const colorBtn = e.target.closest("[data-cat-color]");
    if (colorBtn) {
      const catId = colorBtn.dataset.catColor;
      catEditingColorId = catEditingColorId === catId ? null : catId;
      catEditingId = null;
      catEditDraft = null;
      newCatPaletteOpen = false;
      renderCatSheet();
      return;
    }

    const sw = e.target.closest("[data-swatch]");
    if (sw) {
      if (sw.dataset.target === "edit-draft") {
        if (!catEditDraft) return;
        catEditDraft.color = sw.dataset.swatch;
        catEditDraft.paletteOpen = false;
        renderCatSheet();
        return;
      }
      const res = updateCategoryColor(sw.dataset.catId, sw.dataset.swatch);
      if (!res.ok) {
        toast(res.error || "Could not update category color");
        return;
      }
      catEditingColorId = null;
      renderCatSheet();
      catCtx?.onChanged?.();
      return;
    }

    const archiveBtn = e.target.closest("[data-cat-archive]");
    if (archiveBtn) {
      const catId = archiveBtn.dataset.catArchive;
      const cat = getCategoryById(catId);
      if (!cat || isReservedCategory(cat) || cat.archived || getActiveWorkspaceId()) {
        return;
      }
      const usedCount = getTasks().filter(
        (t) => (t.categoryId || t.category) === catId,
      ).length;
      const msg =
        usedCount > 0
          ? `Archive “${cat.name}”? Its ${usedCount} ${usedCount === 1 ? "task" : "tasks"} will move to Archived categories.`
          : `Archive category “${cat.name}”?`;

      let confirmed = false;
      busyAction = true;
      try {
        confirmed = await askConfirm(msg, "Archive", { variant: "primary" });
      } finally {
        busyAction = false;
      }
      if (!confirmed || !isTrayOpen("catSheet")) return;

      const res = setCategoryArchived(catId, true);
      if (!res.ok) {
        toast(res.error || "Could not archive category");
        return;
      }

      if (catEditingColorId === catId) catEditingColorId = null;
      if (catEditingId === catId) {
        catEditingId = null;
        catEditDraft = null;
      }
      if (catCtx?.getSelected && resolveCategoryId(catCtx.getSelected()) === catId) {
        catCtx.onPick?.(UNCATEGORIZED_ID);
      }
      renderCatSheet();
      catCtx?.onChanged?.();
      toast("Category archived");
      return;
    }

    const delBtn = e.target.closest("[data-cat-del]");
    if (delBtn) {
      const catId = delBtn.dataset.catDel;
      const cat = getCategoryById(catId);
      if (!cat) return;
      const usedCount = getTasks().filter(
        (t) => (t.categoryId || t.category) === catId,
      ).length;
      const msg =
        usedCount > 0
          ? `Delete “${cat.name}”? ${usedCount} ${usedCount === 1 ? "task" : "tasks"} will move to “${UNCATEGORIZED_NAME}”.`
          : `Delete category “${cat.name}”?`;

      let confirmed = false;
      busyAction = true;
      try {
        confirmed = await askConfirm(msg, "Delete");
      } finally {
        busyAction = false;
      }
      if (!confirmed || !isTrayOpen("catSheet")) return;

      const res = deleteCategory(catId);
      if (!res.ok) {
        toast(res.error || "Could not delete category");
        return;
      }

      if (catEditingColorId === catId) catEditingColorId = null;
      if (catEditingId === catId) {
        catEditingId = null;
        catEditDraft = null;
      }
      if (catCtx?.getSelected && resolveCategoryId(catCtx.getSelected()) === catId) {
        catCtx.onPick?.(UNCATEGORIZED_ID);
      }
      renderCatSheet();
      catCtx?.onChanged?.();
      toast("Category deleted");
      return;
    }

    const pickBtn = e.target.closest("[data-cat-pick]");
    if (pickBtn) {
      const catId = pickBtn.dataset.catPick;
      if (catCtx?.onPick) {
        catCtx.onPick(catId);
        catCtx.onChanged?.();
        closeTray("catSheet");
      } else if (!isReservedCategory(catId)) {
        toggleCategoryEdit(catId);
      }
    }
  });

  $("catList").addEventListener("keydown", (e) => {
    if (busyAction || !catEditingId || !catEditDraft) return;
    if (!e.target.matches(".cat-edit-name-input, .cat-edit-limit-input")) return;
    if (e.key === "Enter") {
      e.preventDefault();
      saveCategoryEdit();
    }
  });

  // Sync draft text/limit inputs and live-preview custom color without dropping input focus.
  $("catList").addEventListener("input", (e) => {
    if (busyAction) return;
    if (e.target.classList.contains("cat-edit-name-input")) {
      if (catEditDraft) catEditDraft.name = e.target.value;
      return;
    }
    if (e.target.classList.contains("cat-edit-limit-input")) {
      if (catEditDraft) catEditDraft.limit = e.target.value;
      return;
    }
    if (!e.target.classList.contains("cat-custom-color")) return;

    if (e.target.dataset.target === "edit-draft") {
      if (!catEditDraft) return;
      catEditDraft.color = e.target.value;
      const editPanel = e.target.closest(".cat-edit-panel");
      const btn = editPanel?.querySelector("[data-edit-color-toggle]");
      if (btn) btn.style.background = catEditDraft.color;
      syncPaletteActiveState(e.target.closest(".cat-palette"), catEditDraft.color);
      return;
    }

    const btn = e.target
      .closest(".cat-row-wrap")
      ?.querySelector(".cat-color-btn");
    if (btn) btn.style.background = e.target.value;
    syncPaletteActiveState(e.target.closest(".cat-palette"), e.target.value);
  });

  $("catList").addEventListener("change", (e) => {
    if (busyAction || !e.target.classList.contains("cat-custom-color")) return;
    if (e.target.dataset.target === "edit-draft") {
      if (catEditDraft) catEditDraft.color = e.target.value;
      renderCatSheet();
      return;
    }
    const catId = e.target.dataset.catId;
    const res = updateCategoryColor(catId, e.target.value);
    if (!res.ok) {
      toast(res.error || "Could not update category color");
      renderCatSheet();
      return;
    }
    renderCatSheet();
    catCtx?.onChanged?.();
  });
}
