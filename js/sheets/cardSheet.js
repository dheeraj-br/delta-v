/**
 * Controller for Add and Edit Routine Card forms inside `#cardFormSheet`.
 * Cards contain only a title and an optional description, edited via the shared
 * `#textPopoutSheet` tray.
 */

import { DESC_MAX, NAME_MAX } from "../constants.js";
import { createCard, getCardById, updateCard } from "../store.js";
import {
  $,
  normalizeMultiline,
  normalizeSingleLine,
  syncFieldPreview,
} from "../utils.js";
import { openTextPopoutSheet, toast } from "./modalSheets.js";
import { bindTrayClose, closeTray, openTray } from "./trayManager.js";

let formState = {
  mode: "add",
  cardId: "",
  title: "",
  description: "",
};

let onDataChangedCallback = null;
let submitLocked = false;

/** Sync the card form's clickable title and description preview boxes. */
function syncCardPreviews() {
  syncFieldPreview(
    $("cardFormTitlePreview"),
    $("cardFormTitleCount"),
    formState.title,
    "Tap to enter card title…",
    NAME_MAX,
  );
  syncFieldPreview(
    $("cardFormDescPreview"),
    $("cardFormDescCount"),
    formState.description,
    "Tap to add description…",
    DESC_MAX,
  );
}

/** Populate `#cardFormSheet` headers and previews from `formState` and open it. */
function openCardForm() {
  const isEdit = formState.mode === "edit";
  const sheetDialog = $("cardFormSheet")?.querySelector(".sheet");
  const titleText = isEdit ? "Edit card" : "New card";

  $("cardFormSheetTitle").textContent = titleText;
  sheetDialog?.setAttribute("aria-label", titleText);
  $("saveCardFormBtn").textContent = isEdit ? "Save" : "Add";
  syncCardPreviews();
  openTray("cardFormSheet");
}

/** Open `#cardFormSheet` to add a new routine card. */
export function openAddCardSheet() {
  formState = {
    mode: "add",
    cardId: "",
    title: "",
    description: "",
  };
  openCardForm();
}

/** Open `#cardFormSheet` prefilled to edit an existing routine card. */
export function openEditCardSheet(cardId) {
  const card = getCardById(cardId);
  if (!card) {
    toast("Card no longer exists");
    onDataChangedCallback?.();
    return false;
  }

  formState = {
    mode: "edit",
    cardId: card.id,
    title: card.title,
    description: card.description || "",
  };
  openCardForm();
  return true;
}

/** Initialize `#cardFormSheet` listeners and register the data-change callback. */
export function initCardSheet(onDataChanged) {
  onDataChangedCallback = onDataChanged;
  bindTrayClose("cardFormSheet", "closeCardFormSheet");

  $("cardFormTitleBtn")?.addEventListener("click", () => {
    openTextPopoutSheet({
      title: "Card title",
      label: "Title",
      value: formState.title,
      placeholder: "Card title",
      max: NAME_MAX,
      multiline: false,
      required: true,
      emptyMsg: "Enter a card title",
      onApply: (val) => {
        formState.title = val;
        syncCardPreviews();
      },
    });
  });

  $("cardFormDescBtn")?.addEventListener("click", () => {
    openTextPopoutSheet({
      title: "Description",
      label: "Description",
      value: formState.description,
      placeholder:
        formState.mode === "edit"
          ? "Add description…"
          : "Optional description…",
      max: DESC_MAX,
      multiline: true,
      required: false,
      onApply: (val) => {
        formState.description = val;
        syncCardPreviews();
      },
    });
  });

  $("saveCardFormBtn")?.addEventListener("click", () => {
    if (submitLocked) return;
    submitLocked = true;
    try {
      const cleanTitle = normalizeSingleLine(formState.title, NAME_MAX);
      if (!cleanTitle) {
        toast("Enter a card title");
        $("cardFormTitleBtn")?.click();
        return;
      }

      const cleanDesc = normalizeMultiline(formState.description, DESC_MAX);
      const isEdit = formState.mode === "edit";
      const res = isEdit
        ? updateCard(formState.cardId, {
            title: cleanTitle,
            description: cleanDesc,
          })
        : createCard({ title: cleanTitle, description: cleanDesc });

      if (!res.ok) {
        toast(res.error);
        if (isEdit && !getCardById(formState.cardId)) {
          closeTray("cardFormSheet");
          onDataChangedCallback?.();
        }
        return;
      }

      closeTray("cardFormSheet");
      onDataChangedCallback?.();
      toast(isEdit ? "Card updated" : "Card added");
    } finally {
      submitLocked = false;
    }
  });
}
