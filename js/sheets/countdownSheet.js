/**
 * Controller for Add and Edit Countdown actions inside `#countdownFormSheet`.
 * Tapping Event name opens the shared popout editor (`#textPopoutSheet`),
 * and Event date & time uses a native dark-mode `datetime-local` input so any
 * past or future date and time can be chosen directly.
 */

import { NAME_MAX } from "../constants.js";
import {
  createCountdown,
  getCountdownById,
  updateCountdown,
} from "../store.js";
import {
  $,
  normalizeSingleLine,
  parseLocalInput,
  syncFieldPreview,
  toLocalInput,
} from "../utils.js";
import { openTextPopoutSheet, toast } from "./modalSheets.js";
import { bindTrayClose, closeTray, openTray } from "./trayManager.js";

let formState = {
  mode: "add",
  countdownId: "",
  title: "",
  targetAt: "",
};

let onDataChangedCallback = null;
let submitLocked = false;

/** Strip optional `:ss[.sss]` seconds from `datetime-local` values to match `YYYY-MM-DDTHH:mm`. */
function normalizeDateTimeValue(raw) {
  const val = String(raw ?? "").trim();
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(
    val,
  );
  return match ? match[1] : val;
}

/** Update the clickable Event name preview and live character count. */
function syncTitlePreview(title) {
  syncFieldPreview(
    $("countdownFormTitlePreview"),
    $("countdownFormTitleCount"),
    title,
    "Tap to enter event name…",
    NAME_MAX,
  );
}

/** Populate `#countdownFormSheet` headers, fields, and date input from `formState` and open it. */
function openCountdownForm() {
  const isEdit = formState.mode === "edit";
  const sheetDialog = $("countdownFormSheet").querySelector(".sheet");
  const titleText = isEdit ? "Edit countdown" : "New countdown";

  $("countdownFormSheetTitle").textContent = titleText;
  sheetDialog.setAttribute("aria-label", titleText);
  $("saveCountdownFormBtn").textContent = isEdit ? "Save" : "Add";
  syncTitlePreview(formState.title);

  const dateInput = $("countdownFormDateInput");
  if (dateInput) {
    dateInput.value = formState.targetAt;
  }

  openTray("countdownFormSheet");
}

/** Open `#countdownFormSheet` to add a new countdown event. */
export function openAddCountdownSheet() {
  formState = {
    mode: "add",
    countdownId: "",
    title: "",
    targetAt: toLocalInput(Date.now()),
  };
  openCountdownForm();
}

/** Open `#countdownFormSheet` prefilled to edit an existing countdown event. */
export function openEditCountdownSheet(countdownId) {
  const countdown = getCountdownById(countdownId);
  if (!countdown) {
    toast("Countdown no longer exists");
    onDataChangedCallback?.();
    return false;
  }

  formState = {
    mode: "edit",
    countdownId: countdown.id,
    title: countdown.title,
    targetAt: countdown.targetAt,
  };
  openCountdownForm();
  return true;
}

/** Initialize `#countdownFormSheet` listeners and register the data-change callback. */
export function initCountdownSheet(onDataChanged) {
  onDataChangedCallback = onDataChanged;
  bindTrayClose("countdownFormSheet", "closeCountdownFormSheet");

  $("countdownFormTitleBtn").addEventListener("click", () => {
    openTextPopoutSheet({
      title: "Event name",
      label: "Event name",
      value: formState.title,
      placeholder: "Event name",
      max: NAME_MAX,
      multiline: false,
      required: true,
      emptyMsg: "Enter an event name",
      onApply: (val) => {
        formState.title = val;
        syncTitlePreview(val);
      },
    });
  });

  $("saveCountdownFormBtn").addEventListener("click", () => {
    if (submitLocked) return;
    submitLocked = true;
    try {
      const cleanTitle = normalizeSingleLine(formState.title, NAME_MAX);
      if (!cleanTitle) {
        toast("Enter an event name");
        $("countdownFormTitleBtn")?.click();
        return;
      }

      const targetAt = normalizeDateTimeValue(
        $("countdownFormDateInput")?.value || "",
      );
      if (parseLocalInput(targetAt) == null) {
        toast("Select an event date and time");
        $("countdownFormDateInput")?.focus();
        return;
      }

      const isEdit = formState.mode === "edit";
      const res = isEdit
        ? updateCountdown(formState.countdownId, {
            title: cleanTitle,
            targetAt,
          })
        : createCountdown({ title: cleanTitle, targetAt });

      if (!res.ok) {
        toast(res.error);
        if (isEdit && !getCountdownById(formState.countdownId)) {
          closeTray("countdownFormSheet");
          onDataChangedCallback?.();
        }
        return;
      }

      closeTray("countdownFormSheet");
      onDataChangedCallback?.();
      toast(isEdit ? "Countdown updated" : "Countdown added");
    } finally {
      submitLocked = false;
    }
  });
}
