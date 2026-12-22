/**
 * US-656 (US-644): isServiceRoleRequest gates process-account-deletions,
 * notify-lead and every scheduler. It compared the bearer token to
 * SUPABASE_SERVICE_ROLE_KEY with ===, so an empty variable let
 * `Authorization: Bearer ` through.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isServiceRoleRequest, constantTimeEqual, MIN_SERVICE_KEY_LENGTH } from './service-auth.ts';

const env: Record<string, string> = {};
const KEY = 'eyJhbGciOiJIUzI1NiJ9.' + 'a'.repeat(80) + '.signature-part-xyz';

const req = (authorization?: string) =>
  new Request('https://functions.example/x', {
    method: 'POST',
    headers: authorization === undefined ? {} : { Authorization: authorization },
  });

beforeEach(() => {
  for (const k of Object.keys(env)) delete env[k];
  (globalThis as Record<string, unknown>).Deno = { env: { get: (k: string) => env[k] } };
});

afterEach(() => {
  delete (globalThis as Record<string, unknown>).Deno;
});

describe('isServiceRoleRequest', () => {
  it('accepts the exact key as a bearer token', () => {
    env.SUPABASE_SERVICE_ROLE_KEY = KEY;
    expect(isServiceRoleRequest(req(`Bearer ${KEY}`))).toBe(true);
    expect(isServiceRoleRequest(req(`bearer ${KEY}`))).toBe(true);
  });

  it('refuses everything when the key is unset', () => {
    expect(isServiceRoleRequest(req('Bearer '))).toBe(false);
    expect(isServiceRoleRequest(req('Bearer undefined'))).toBe(false);
    expect(isServiceRoleRequest(req(''))).toBe(false);
  });

  it('refuses an empty bearer when the key is set but empty', () => {
    env.SUPABASE_SERVICE_ROLE_KEY = '';
    expect(isServiceRoleRequest(req('Bearer '))).toBe(false);
    expect(isServiceRoleRequest(req('Bearer'))).toBe(false);
    expect(isServiceRoleRequest(req(''))).toBe(false);
  });

  it('refuses when the key is whitespace or too short to be a key', () => {
    env.SUPABASE_SERVICE_ROLE_KEY = '   ';
    expect(isServiceRoleRequest(req('Bearer    '))).toBe(false);
    const short = 'x'.repeat(MIN_SERVICE_KEY_LENGTH - 1);
    env.SUPABASE_SERVICE_ROLE_KEY = short;
    expect(isServiceRoleRequest(req(`Bearer ${short}`))).toBe(false);
  });

  it('refuses a wrong, truncated or extended token', () => {
    env.SUPABASE_SERVICE_ROLE_KEY = KEY;
    expect(isServiceRoleRequest(req(`Bearer ${KEY.slice(0, -1)}`))).toBe(false);
    expect(isServiceRoleRequest(req(`Bearer ${KEY}x`))).toBe(false);
    expect(isServiceRoleRequest(req(`Bearer ${KEY.slice(0, -1)}Z`))).toBe(false);
  });

  it('requires a Bearer scheme, not a bare key or another scheme', () => {
    env.SUPABASE_SERVICE_ROLE_KEY = KEY;
    expect(isServiceRoleRequest(req(KEY))).toBe(false);
    expect(isServiceRoleRequest(req(`Basic ${KEY}`))).toBe(false);
    expect(isServiceRoleRequest(req(`Bearer ${KEY} extra`))).toBe(false);
    expect(isServiceRoleRequest(req())).toBe(false);
  });
});

describe('constantTimeEqual', () => {
  it('matches equal strings and rejects any difference, including length', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
    expect(constantTimeEqual('', 'a')).toBe(false);
    expect(constantTimeEqual('', '')).toBe(true);
    expect(constantTimeEqual('é', 'e')).toBe(false);
  });

  it('does not short-circuit, and the === comparison is gone (source check)', () => {
    const src = readFileSync(resolve(__dirname, 'service-auth.ts'), 'utf8');
    const fn = src.slice(
      src.indexOf('export function constantTimeEqual'),
      src.indexOf('export function isServiceRoleRequest'),
    );
    expect(fn).not.toMatch(/return false/);
    expect(src).not.toMatch(/token === serviceRoleKey/);
  });
});

/**
 * US-666: the check above only protects a function that uses it. A function
 * that reads the key and compares it to the request itself fails open in the
 * ways US-656 fixed, so no file but service-auth.ts may compare the key.
 */
describe('no edge function compares the service-role key itself (US-666)', () => {
  const FUNCTIONS = resolve(__dirname, '..');

  /** Lines that compare the key, or a variable holding it, with something. */
  function keyComparisons(source: string): string[] {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
    const names = new Set<string>();
    for (const m of code.matchAll(/\b(?:const|let|var)\s+(\w+)[^=;\n]*=\s*([^;\n]*)/g)) {
      // The key itself, not something made from it (a client, a header, a flag).
      if (/^\(*\s*(?:Deno\.env\.get|\w*[eE]nv\w*)\(\s*['"]SUPABASE_SERVICE_ROLE_KEY['"]/.test(m[2])) names.add(m[1]);
    }
    const key = [
      `\\bDeno\\.env\\.get\\(\\s*['"]SUPABASE_SERVICE_ROLE_KEY['"]\\s*\\)!?`,
      ...[...names].map((n) => `\\b${n}\\b!?`),
    ].join('|');
    // Asking whether the key is set is not comparing it with a request.
    const notEmptyCheck = `(?!=)(?!\\s*(?:undefined|null|''|""))`;
    const patterns = [
      new RegExp(`(?:${key})\\s*\\)*\\s*[!=]==?${notEmptyCheck}`),
      new RegExp(`[!=]==?\\s*\\(*\\s*(?:\`Bearer \\$\\{\\s*)?(?:${key})`),
      new RegExp(`(?:includes|startsWith|endsWith|indexOf|\\w*[eE]qual\\w*)\\([^)\\n]*(?:${key})`),
    ];
    return code.split('\n').filter((line) => patterns.some((p) => p.test(line)));
  }

  it.each([
    ["const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');\nif (token === serviceRoleKey) {}"],
    ["const k = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';\nif (k !== token) {}"],
    ["if (token == Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')) {}"],
    ["const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;\nif (authHeader.includes(serviceKey)) {}"],
    ["const k = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');\nif (auth === `Bearer ${k}`) {}"],
    ["const k = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');\nif (constantTimeEqual(token, k)) {}"],
  ])('recognises a comparison: %s', (source) => {
    expect(keyComparisons(source)).toHaveLength(1);
  });

  it.each([
    ["const k = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');\nif (!k || k === '') throw 1;\ncreateClient(url, k);"],
    ["// token === Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')\nfetch(u, { headers: { Authorization: `Bearer ${k}` } });"],
    ["const supabase = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);\nif (x === supabase) {}"],
  ])('leaves other uses alone: %s', (source) => {
    expect(keyComparisons(source)).toEqual([]);
  });

  it('only _shared/service-auth.ts does', () => {
    const files = (readdirSync(FUNCTIONS, { recursive: true }) as string[])
      .map((f) => f.replace(/\\/g, '/'))
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    expect(files.length).toBeGreaterThan(100);

    const offenders = [
      ...files.map((f) => [f, resolve(FUNCTIONS, f)]),
      ['edge-functions-server.ts', resolve(FUNCTIONS, '../../edge-functions-server.ts')],
    ].flatMap(([name, path]) => keyComparisons(readFileSync(path, 'utf8')).map((line) => `${name}: ${line.trim()}`));

    // service-auth.ts must be seen, or the scan is not looking at anything.
    expect(offenders.filter((o) => o.startsWith('_shared/service-auth.ts'))).toHaveLength(1);
    expect(offenders.filter((o) => !o.startsWith('_shared/service-auth.ts'))).toEqual([]);
  });
});
