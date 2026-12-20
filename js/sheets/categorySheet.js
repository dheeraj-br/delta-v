/**
 * Category chips and Category Manager tray (create, pick, color palette,
 * and safe delete moving tasks to "Uncategorized").
 */

import {
  COLOR_PALETTE,
  UNCATEGORIZED_COLOR,
  UNCATEGORIZED_NAME,
} from "../constants.js";
import {
  addCategory,
  deleteCategory,
  getCategories,
  getTasks,
  isReservedCategory,
  resolveCategoryName,
  updateCategoryColor,
} from "../store.js";
import { $, esc } from "../utils.js";
import { askConfirm, toast } from "./modalSheets.js";
import { bindTrayClose, closeTray, isTrayOpen, openTray } from "./trayManager.js";

let catCtx = null;
let catEditingColor = null;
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

/** Build the preset color swatch row + custom native color picker. */
function paletteHTML(currentColor, mode, catName = "") {
  const cur = (currentColor || "").toLowerCase();
  const inPreset = COLOR_PALETTE.some((hex) => hex.toLowerCase() === cur);
  const ownerAttrs =
    mode === "new"
      ? 'data-target="new"'
      : `data-target="edit" data-cat-name="${esc(catName)}"`;

  const swatches = COLOR_PALETTE.map(
    (hex) =>
      `<button class="cat-swatch ${hex.toLowerCase() === cur ? "active" : ""}" type="button" style="background:${hex}" data-swatch="${hex}" ${ownerAttrs} aria-label="Color ${hex}"></button>`,
  ).join("");

  const custom = `<label class="cat-swatch custom ${!inPreset ? "active" : ""}" title="Custom color"><input class="cat-custom-color" type="color" value="${esc(currentColor || UNCATEGORIZED_COLOR)}" ${ownerAttrs} aria-label="Custom color" /></label>`;
  return swatches + custom;
}

const chipHandlers = new WeakMap();

/** Render interactive category selection chips + "＋ Manage" button. */
export function renderCategoryChips(container, selected, onSelect, onManageOpen) {
  if (!container) return;
  const cats = getCategories();
  const validSelected = resolveCategoryName(selected);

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
      .map(
        (c) =>
          `<button class="chip ${c.name === validSelected ? "active" : ""}" type="button" data-cat="${esc(c.name)}" aria-pressed="${c.name === validSelected ? "true" : "false"}"><span class="cat-dot" style="background:${esc(c.color)}"></span>${esc(c.name)}</button>`,
      )
      .join("") +
    '<button class="chip add" type="button" data-cat="__manage">＋ Manage</button>';
}

/** Render the category list and color pickers inside `#catSheet`. */
function renderCatSheet() {
  const newBtn = $("newCatColorBtn");
  newBtn.style.background = newCatColor;
  newBtn.classList.toggle("open", newCatPaletteOpen);
  newBtn.setAttribute("aria-expanded", String(newCatPaletteOpen));
  $("newCatPalette").classList.toggle("hidden", !newCatPaletteOpen);

  if (newCatPaletteOpen) {
    $("newCatPalette").innerHTML = paletteHTML(newCatColor, "new");
  }

  const counts = new Map();
  for (const t of getTasks()) {
    counts.set(t.category, (counts.get(t.category) || 0) + 1);
  }
  const selected = catCtx?.getSelected?.();

  $("catList").innerHTML = getCategories()
    .map((c) => {
      const reserved = isReservedCategory(c.name);
      const count = counts.get(c.name) || 0;
      const isPaletteOpen = !reserved && catEditingColor === c.name;
      const isSelected = selected === c.name;

      return `<div class="cat-row-wrap">
        <div class="field-row cat-item">
          <button
            class="cat-color-btn ${isPaletteOpen ? "open" : ""}"
            type="button"
            style="background:${esc(c.color)}"
            ${reserved ? "disabled" : `data-cat-color="${esc(c.name)}" aria-expanded="${isPaletteOpen ? "true" : "false"}"`}
            aria-label="${reserved ? "Default neutral color" : `Margin color for ${esc(c.name)}`}"
          ></button>
          <button
            class="cat-name-btn ${isSelected ? "active" : ""}"
            type="button"
            data-cat-pick="${esc(c.name)}"
          >
            <span class="cat-name-text">${esc(c.name)}</span>
            ${count ? `<span class="cat-count">${count}</span>` : ""}
          </button>
          <button
            class="btn sm danger"
            type="button"
            ${reserved ? "disabled" : `data-cat-del="${esc(c.name)}"`}
            aria-label="${reserved ? `${esc(c.name)} cannot be deleted` : `Delete ${esc(c.name)}`}"
          >
            Delete
          </button>
        </div>
        ${isPaletteOpen ? `<div class="cat-palette">${paletteHTML(c.color, "edit", c.name)}</div>` : ""}
      </div>`;
    })
    .join("");
}

/** Refresh the Category Manager list if it is currently open (e.g., on cross-tab storage sync). */
export function refreshCategoryManager() {
  if (!isTrayOpen("catSheet")) return;
  if (
    catEditingColor &&
    !getCategories().some((c) => c.name === catEditingColor)
  ) {
    catEditingColor = null;
  }
  renderCatSheet();
}

/** Open the Category Manager tray. */
export function openCategoryManager(ctx = null) {
  catCtx = ctx;
  catEditingColor = null;
  newCatPaletteOpen = false;
  newCatColor = nextAvailableColor();
  $("catNameInput").value = "";
  renderCatSheet();

  openTray("catSheet", {
    onClose: () => {
      catCtx = null;
      catEditingColor = null;
      newCatPaletteOpen = false;
    },
  });
}

/** Bind static event listeners for the Category Manager tray. */
export function initCategoryManager() {
  bindTrayClose("catSheet", "catCloseBtn");

  $("newCatColorBtn").addEventListener("click", () => {
    newCatPaletteOpen = !newCatPaletteOpen;
    catEditingColor = null;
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
    const inPreset = COLOR_PALETTE.some(
      (hex) => hex.toLowerCase() === newCatColor.toLowerCase(),
    );
    $("newCatPalette")
      .querySelectorAll(".cat-swatch:not(.custom)")
      .forEach((el) => el.classList.remove("active"));
    $("newCatPalette")
      .querySelector(".cat-swatch.custom")
      ?.classList.toggle("active", !inPreset);
  });

  $("newCatPalette").addEventListener("change", (e) => {
    if (!e.target.classList.contains("cat-custom-color")) return;
    renderCatSheet();
  });

  $("catAddBtn").addEventListener("click", () => {
    if (busyAction) return;
    const res = addCategory($("catNameInput").value, newCatColor);

    if (!res.ok) {
      toast(res.error || "Enter a category name");
      if (res.duplicate && catCtx?.onPick) {
        catCtx.onPick(res.duplicate.name);
        catCtx.onChanged?.();
        renderCatSheet();
      } else {
        $("catNameInput").focus();
      }
      return;
    }

    $("catNameInput").value = "";
    newCatPaletteOpen = false;
    newCatColor = nextAvailableColor();
    if (catCtx?.onPick) catCtx.onPick(res.category.name);
    catCtx?.onChanged?.();
    renderCatSheet();
    toast("Category added");
  });

  $("catNameInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      $("catAddBtn").click();
    }
  });

  $("catList").addEventListener("click", async (e) => {
    if (busyAction) return;

    const colorBtn = e.target.closest("[data-cat-color]");
    if (colorBtn) {
      const name = colorBtn.dataset.catColor;
      catEditingColor = catEditingColor === name ? null : name;
      newCatPaletteOpen = false;
      renderCatSheet();
      return;
    }

    const sw = e.target.closest("[data-swatch]");
    if (sw) {
      const res = updateCategoryColor(sw.dataset.catName, sw.dataset.swatch);
      if (!res.ok) {
        toast(res.error || "Could not update category color");
        return;
      }
      catEditingColor = null;
      renderCatSheet();
      catCtx?.onChanged?.();
      return;
    }

    const delBtn = e.target.closest("[data-cat-del]");
    if (delBtn) {
      const name = delBtn.dataset.catDel;
      const usedCount = getTasks().filter((t) => t.category === name).length;
      const msg =
        usedCount > 0
          ? `Delete “${name}”? ${usedCount} ${usedCount === 1 ? "task" : "tasks"} will move to “${UNCATEGORIZED_NAME}”.`
          : `Delete category “${name}”?`;

      let confirmed = false;
      busyAction = true;
      try {
        confirmed = await askConfirm(msg, "Delete");
      } finally {
        busyAction = false;
      }
      if (!confirmed || !isTrayOpen("catSheet")) return;

      const res = deleteCategory(name);
      if (!res.ok) {
        toast(res.error || "Could not delete category");
        return;
      }

      if (catEditingColor === name) catEditingColor = null;
      if (catCtx?.getSelected?.() === name) {
        catCtx.onPick?.(UNCATEGORIZED_NAME);
      }
      renderCatSheet();
      catCtx?.onChanged?.();
      toast("Category deleted");
      return;
    }

    const pickBtn = e.target.closest("[data-cat-pick]");
    if (pickBtn) {
      const name = pickBtn.dataset.catPick;
      if (catCtx?.onPick) {
        catCtx.onPick(name);
        catCtx.onChanged?.();
        closeTray("catSheet");
      } else if (!isReservedCategory(name)) {
        catEditingColor = catEditingColor === name ? null : name;
        newCatPaletteOpen = false;
        renderCatSheet();
      }
    }
  });

  // Preview swatch color live during drag; defer localStorage write & full re-render until change.
  $("catList").addEventListener("input", (e) => {
    if (busyAction || !e.target.classList.contains("cat-custom-color")) return;
    const btn = e.target
      .closest(".cat-row-wrap")
      ?.querySelector(".cat-color-btn");
    if (btn) btn.style.background = e.target.value;
  });

  $("catList").addEventListener("change", (e) => {
    if (busyAction || !e.target.classList.contains("cat-custom-color")) return;
    const catName = e.target.dataset.catName;
    const res = updateCategoryColor(catName, e.target.value);
    if (!res.ok) {
      toast(res.error || "Could not update category color");
      renderCatSheet();
      return;
    }
    renderCatSheet();
    catCtx?.onChanged?.();
  });
}
