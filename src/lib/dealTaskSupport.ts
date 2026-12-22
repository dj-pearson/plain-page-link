/**
 * Unknown column, unknown relationship: the database does not have tasks on
 * deals yet (20261222000707). The app can go out before its migration.
 */
const NO_DEAL_TASKS_CODES = new Set(['42703', 'PGRST200', 'PGRST204']);

export function hasNoDealTasks(error: { code?: string } | null | undefined): boolean {
  return !!error?.code && NO_DEAL_TASKS_CODES.has(error.code);
}
