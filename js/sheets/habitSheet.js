/**
 * Controller for Add and Rename Habit Chain actions.
 * Delegates to the shared `#textPopoutSheet` single-line entity controller.
 */

import { createHabit, getHabitById, updateHabit } from "../store.js";
import { createNamePopoutController } from "./modalSheets.js";

const habitController = createNamePopoutController({
  entityLabel: "habit chain",
  fieldLabel: "Habit name",
  placeholder: "Habit name",
  emptyMsg: "Enter a habit chain name",
  missingMsg: "Habit chain no longer exists",
  addedMsg: "Habit chain added",
  renamedMsg: "Habit chain renamed",
  getById: getHabitById,
  createItem: createHabit,
  updateItem: updateHabit,
});

/** Open the expanded text box directly to create a new habit chain. */
export const openAddHabitSheet = habitController.openAdd;

/** Open the expanded text box directly to rename an existing habit chain. */
export const openRenameHabitSheet = habitController.openRename;

/** Register the callback invoked after habit chain mutations. */
export const initHabitSheet = habitController.init;
