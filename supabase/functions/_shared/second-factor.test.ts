/**
 * US-738: functions that hold the service role ask for the second factor before
 * they return or change clients' details.
 *
 * The rule itself runs here. The functions import from esm.sh, which vitest
 * cannot load, so whether each one applies it is read from its source: a new
 * function that checks who is signed in and reaches clients' details has to
 * call requireSecondFactor(req) or be named in EXEMPT with the reason.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isSecondFactorError, requireSecondFactor } from './second-factor';

const answer = (status: number, body: unknown) =>
  vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));
const request = () =>
  new Request('https://functions.example.test/x', { headers: { Authorization: 'Bearer agent' } });
const refusal = () =>
  requireSecondFactor(request()).then(
    () => null,
    (error) => error
  );

describe('requireSecondFactor', () => {
  beforeEach(() => {
    vi.stubGlobal('Deno', {
      env: {
        get: (key: string) =>
          ({ SUPABASE_URL: 'https://api.example.test', SUPABASE_ANON_KEY: 'anon' })[key],
      },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("asks the database's own rule as the caller, not as the service role", async () => {
    const fetchMock = answer(200, true);
    vi.stubGlobal('fetch', fetchMock);
    await expect(requireSecondFactor(request())).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.example.test/rest/v1/rpc/mfa_satisfied');
    expect(init.headers).toMatchObject({ apikey: 'anon', Authorization: 'Bearer agent' });
  });

  it('still asks as the caller when the app has no anon key', async () => {
    vi.stubGlobal('Deno', {
      env: { get: (key: string) => ({ SUPABASE_SERVICE_ROLE_KEY: 'service' })[key] },
    });
    const fetchMock = answer(200, false);
    vi.stubGlobal('fetch', fetchMock);
    expect(await refusal()).toMatchObject({ code: 'AUTH_MFA_REQUIRED' });
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({
      apikey: 'service',
      Authorization: 'Bearer agent',
    });
  });

  it.each(['PGRST202', '42883'])('allows while the migration is not applied (%s)', async (code) => {
    vi.stubGlobal('fetch', answer(404, { code, message: 'Could not find the function' }));
    await expect(requireSecondFactor(request())).resolves.toBeUndefined();
  });

  it('refuses a session that has not entered its code', async () => {
    vi.stubGlobal('fetch', answer(200, false));
    const error = await refusal();
    expect(error).toMatchObject({ status: 403, code: 'AUTH_MFA_REQUIRED' });
    expect(isSecondFactorError(error)).toBe(true);
  });

  it.each([
    ['a refused token', answer(401, { code: 'PGRST301' })],
    ['no permission', answer(403, { code: '42501' })],
    ['a database that is down', answer(503, { code: 'PGRST000' })],
    ['a gateway page', vi.fn().mockResolvedValue(new Response('<html>', { status: 404 }))],
    ['another 404', answer(404, { message: 'no route' })],
    ['an answer that is not yes or no', answer(200, null)],
    ['no answer', vi.fn().mockRejectedValue(new TypeError('network'))],
  ])('refuses when it could not check: %s', async (_name, fetchMock) => {
    vi.stubGlobal('fetch', fetchMock);
    expect(await refusal()).toMatchObject({ status: 503, code: 'AUTH_CHECK_UNAVAILABLE' });
  });
});

const FUNCTIONS = join(__dirname, '..');
const PENDING = join(FUNCTIONS, '../migrations/pending/20260901000002_require_aal2_for_mfa_users.sql');
const APPLIED = join(FUNCTIONS, '../migrations/20260901000002_require_aal2_for_mfa_users.sql');

const strip = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

/** A function's own files and everything they import from this repository. */
function sourceOf(name: string): string {
  const seen = new Map<string, string>();
  const visit = (file: string) => {
    if (seen.has(file) || !existsSync(file)) return;
    const code = strip(readFileSync(file, 'utf8'));
    seen.set(file, code);
    for (const [, path] of code.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
      visit(resolve(dirname(file), path));
    }
  };
  visit(join(FUNCTIONS, name, 'index.ts'));
  return [...seen.values()].join('\n');
}

/** The tables the database's rule covers, so a table added there counts here. */
const TABLES = [
  ...readFileSync(existsSync(PENDING) ? PENDING : APPLIED, 'utf8')
    .split('ARRAY[')[1]
    .split(']')[0]
    .matchAll(/'([a-z_]+)'/g),
]
  .map(([, table]) => table)
  .filter((table) => !['subscriptions', 'user_subscriptions'].includes(table))
  .concat('mortgage_calculations', 'audit_logs', 'notifications');

const REACHES_CLIENTS = new RegExp(
  [
    `from\\(\\s*['"](${TABLES.join('|')})['"]`,
    // A table named in a variable, and SQL functions about people or the account.
    `['"](leads|contacts|deals)['"]`,
    `rpc\\(\\s*['"][a-z_]*(lead|contact|client|deal|buyer|gdpr|account_deletion)[a-z_]*['"]`,
    'decryptSecret\\(',
  ].join('|')
);
const CHECKS_A_CALLER = /\b(requireAuth|requireAdmin\w*|getAuthenticatedUser)\(\s*req|auth\.getUser\(/;

/** Reaches such a table, and does not hand a signed-in agent their clients. */
const EXEMPT: Record<string, string> = {
  'backfill-lead-pii': 'admins only, and answers with counts',
  // These four decrypt the agent's own older authenticator secret, which is how
  // they complete the second step.
  'setup-mfa': "the agent's own second factor",
  'verify-mfa': "the agent's own second factor",
  'disable-mfa': "the agent's own second factor",
  'regenerate-backup-codes': "the agent's own second factor",
};

const all = readdirSync(FUNCTIONS).filter((name) => existsSync(join(FUNCTIONS, name, 'index.ts')));
const own = (name: string) => strip(readFileSync(join(FUNCTIONS, name, 'index.ts'), 'utf8'));
const affected = all.filter(
  (name) => CHECKS_A_CALLER.test(own(name)) && REACHES_CLIENTS.test(sourceOf(name))
);

describe("functions that return or change clients' details", () => {
  it('finds the ones there are, so the check below is not empty', () => {
    expect(affected).toEqual(
      expect.arrayContaining([
        'audit-log',
        'client-consent',
        'gdpr-deletion',
        'gdpr-export',
        'import-contacts',
        'pii-crypto',
        'send-listing',
      ])
    );
  });

  it('every one asks for the second factor, or is exempt with a reason', () => {
    const missing = affected.filter(
      (name) => !EXEMPT[name] && !/await requireSecondFactor\(req\)/.test(own(name))
    );
    expect(missing).toEqual([]);
    expect(Object.keys(EXEMPT).filter((name) => !affected.includes(name))).toEqual([]);
  });

  it.each(['send-listing', 'client-consent', 'import-contacts', 'gdpr-export'])(
    '%s asks before anything else happens',
    (name) => {
      expect(own(name)).toMatch(
        /const user = await requireAuth\(req, supabase\);\s*await requireSecondFactor\(req\);/
      );
    }
  );

  it('pii-crypto asks for every operation but the two about the agent', () => {
    const code = own('pii-crypto');
    expect(code).toMatch(/new Set<Op>\(\['encrypt', 'decrypt_profile'\]\)/);
    const gate = code.indexOf('if (!OWN_DETAILS_OPS.has(op)) await requireSecondFactor(req);');
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(code.search(/\.from\(/));
  });

  it('deleting the account asks; reading its status and cancelling do not', () => {
    const code = own('gdpr-deletion');
    const gate = code.indexOf('await requireSecondFactor(req);');
    expect(code.slice(code.indexOf("case 'request'"), gate)).not.toMatch(/rpc\(/);
    expect(gate).toBeLessThan(code.indexOf("rpc('request_account_deletion'"));
    expect(code.match(/requireSecondFactor\(req\)/g)).toHaveLength(1);
  });

  it('reading the activity log asks; writing to it, which sign-in does, does not', () => {
    const code = own('audit-log');
    expect(code.indexOf('requireSecondFactor(req)')).toBeGreaterThan(
      code.indexOf("req.method === 'GET'")
    );
  });

  it.each(['gdpr-export', 'gdpr-deletion', 'audit-log'])(
    '%s passes the refusal on instead of answering 500',
    (name) => {
      expect(own(name)).toMatch(
        /catch \(error\) \{\s*if \(isSecondFactorError\(error\)\) return handleUnexpectedError\(error, req\);/
      );
    }
  );
});
