/**
 * Store barrel module re-exporting all state queries, CRUD mutations,
 * persistence backup helpers, and weekly review snapshot builders.
 */

export {
  getActiveWorkspaceId,
  isReorderMode,
  isReservedCategory,
  loadState,
  setActiveWorkspace,
  setReorderMode,
} from "./store/state.js";

export {
  addCategory,
  canAddToCategory,
  deleteCategory,
  getActiveCategories,
  getArchivedCategories,
  getCategories,
  getCategoryById,
  getCategoryColor,
  getCategoryItemCount,
  isCategoryCollapsed,
  reorderCategories,
  resolveCategoryId,
  setCategoryArchived,
  toggleCategoryCollapsed,
  updateCategory,
  updateCategoryColor,
} from "./store/categories.js";

export {
  addComment,
  convertTaskToSubtask,
  createSubtask,
  createSubtaskInScope,
  createTask,
  createTaskInScope,
  cycleSubtaskStatus,
  cycleTaskStatus,
  deleteItemComment,
  deleteSubtask,
  deleteTask,
  getCategoryDetailNeighbors,
  getSubtaskById,
  getTaskById,
  getTasks,
  moveSubtask,
  moveTask,
  promoteSubtaskToTask,
  reorderSubtasks,
  reorderTasksInCategory,
  setSubtaskStatus,
  setTaskStatus,
  toggleCommentLike,
  toggleSubtaskDone,
  toggleTaskDone,
  updateSubtask,
  updateTask,
} from "./store/tasks.js";

export {
  createWorkspace,
  deleteWorkspace,
  getActiveWorkspaces,
  getArchivedWorkspaces,
  getWorkspaceById,
  getWorkspaces,
  reorderWorkspaces,
  setWorkspaceArchived,
  updateWorkspace,
} from "./store/workspaces.js";

export {
  createCard,
  createCountdown,
  createHabit,
  cycleHabitDayStatus,
  deleteCard,
  deleteCountdown,
  deleteHabit,
  getCardById,
  getCards,
  getCountdownById,
  getCountdowns,
  getHabitById,
  getHabits,
  getMementoConfig,
  getMenuOrder,
  isCardDoneOnDate,
  reorderCountdowns,
  reorderHabits,
  reorderMenuItems,
  toggleCardDone,
  updateCard,
  updateCountdown,
  updateHabit,
  updateMementoConfig,
} from "./store/trackers.js";

export {
  exportState,
  getStorageUsageBytes,
  importState,
} from "./store/backup.js";

export { getWeeklyReviewSnapshot } from "./store/reviewSnapshot.js";
