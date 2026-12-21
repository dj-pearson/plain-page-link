/**
 * What a caller of scheduled-maintenance asked for (US-698). No Deno globals
 * here, so it runs under vitest.
 */

export interface TaskResult {
  task: string;
  ok: boolean;
  detail: string;
}

/** The cleanup_* SQL functions every run calls. */
export const CLEANUP_FUNCTIONS = [
  'cleanup_rate_limits',
  'cleanup_expired_mfa_codes',
  'cleanup_expired_sso_sessions',
  'cleanup_query_metrics',
  'cleanup_security_tables',
] as const;

export type MaintenanceRequest =
  | { dryRun: boolean; forceDigest: boolean }
  | { error: string; code: string; status: number };

const refuse = (error: string, code = 'REQUEST_VALIDATION_FAILED', status = 400) => ({ error, code, status });

/**
 * POST with an empty body or `{}` is the hourly run. A dry run is
 * `{"dry_run": true}`, or GET ?dry_run=true.
 *
 * A body that is not understood used to count as `{}`. With a dry run on
 * offer that would mean a typo ("dryRun", "true", a missing quote) sends
 * emails and deletes accounts for real, so it is refused instead.
 *
 * GET exists because a functions app from before the dry run answers it with
 * 405. The same request sent there as a POST would have been a real run.
 */
export function parseMaintenanceRequest(method: string, url: URL, bodyText: string): MaintenanceRequest {
  if (method === 'GET') {
    if (url.searchParams.get('dry_run') === 'true') return { dryRun: true, forceDigest: false };
    return refuse('GET is only for ?dry_run=true', 'METHOD_NOT_ALLOWED', 405);
  }
  if (url.searchParams.has('dry_run')) return refuse('Send dry_run in the JSON body of a POST, or use GET');

  let body: unknown = {};
  if (bodyText.trim() !== '') {
    try {
      body = JSON.parse(bodyText);
    } catch {
      return refuse('The body is not valid JSON. Nothing was run.');
    }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse('The body must be a JSON object. Nothing was run.');

  const { dry_run: dryRun = false, force_digest: forceDigest = false, ...rest } = body as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return refuse('Only dry_run and force_digest are understood. Nothing was run.');
  if (typeof dryRun !== 'boolean' || typeof forceDigest !== 'boolean') {
    return refuse('dry_run and force_digest must be true or false, without quotes. Nothing was run.');
  }
  return { dryRun, forceDigest };
}
