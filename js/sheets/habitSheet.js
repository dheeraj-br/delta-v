/**
 * Controller for Add and Rename Habit Chain actions.
 * Opens the shared expandable `#textPopoutSheet` directly with a Save button
 * that persists the 150-character habit name to storage.
 */

import { NAME_MAX } from "../constants.js";
import { createHabit, getHabitById, updateHabit } from "../store.js";
import { openTextPopoutSheet, toast } from "./modalSheets.js";

let onDataChangedCallback = null;

/** Open the expanded text box directly to create a new habit chain. */
export function openAddHabitSheet() {
  openTextPopoutSheet({
    title: "New habit chain",
    label: "Habit name",
    value: "",
    placeholder: "Habit name",
    max: NAME_MAX,
    multiline: false,
    required: true,
    emptyMsg: "Enter a habit chain name",
    doneLabel: "Save",
    onApply: (val) => {
      const res = createHabit({ name: val });
      if (!res.ok) {
        toast(res.error);
        return;
      }
      onDataChangedCallback?.();
      toast("Habit chain added");
    },
  });
}

/** Open the expanded text box directly to rename an existing habit chain. */
export function openRenameHabitSheet(habitId) {
  const habit = getHabitById(habitId);
  if (!habit) {
    toast("Habit chain no longer exists");
    onDataChangedCallback?.();
    return false;
  }

  openTextPopoutSheet({
    title: "Rename habit chain",
    label: "Habit name",
    value: habit.name,
    placeholder: "Habit name",
    max: NAME_MAX,
    multiline: false,
    required: true,
    emptyMsg: "Enter a habit chain name",
    doneLabel: "Save",
    onApply: (val) => {
      const res = updateHabit(habitId, { name: val });
      if (!res.ok) {
        toast(res.error);
        onDataChangedCallback?.();
        return;
      }
      onDataChangedCallback?.();
      toast("Habit chain renamed");
    },
  });
  return true;
}

/** Register the callback invoked after habit chain mutations. */
export function initHabitSheet(onDataChanged) {
  onDataChangedCallback = onDataChanged;
}
