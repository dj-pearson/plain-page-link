/**
 * The table is not in this database yet: the app can go out before its
 * migration. PostgREST says PGRST205, Postgres 42P01.
 */
export function isMissingTable(error: { code?: string } | null | undefined): boolean {
  return error?.code === 'PGRST205' || error?.code === '42P01';
}
