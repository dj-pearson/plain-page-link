/**
 * US-700: Supabase tokens stay on HS256 (a MAC, unaffected by Shor), which is
 * only as strong as JWT_SECRET. These hold the 256-bit floor in place in the
 * key generator, the OAuth state secret and the edge-functions boot check, and
 * keep the Node and Deno copies of the estimator in agreement.
 */
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as deno from '../../supabase/functions/_shared/secret-strength';
import * as node from '../../scripts/lib/secret-strength.mjs';

const VECTORS: Array<[string, string, boolean]> = [
  ['32 random bytes, base64', randomBytes(32).toString('base64'), true],
  ['32 random bytes, base64url', randomBytes(32).toString('base64url'), true],
  ['32 random bytes, hex', randomBytes(32).toString('hex'), true],
  ['48 random bytes, base64', randomBytes(48).toString('base64'), true],
  ['24 random bytes, base64', randomBytes(24).toString('base64'), false],
  ['31 random bytes, hex', randomBytes(31).toString('hex'), false],
  [
    '40 mixed-case alphanumerics (Supabase dashboard style)',
    'aB3dE5gH7jK9mN1pQ2rS4tU6vW8xY0zA1bC2dE3f',
    false,
  ],
  [
    'the Supabase docs placeholder',
    'super-secret-jwt-token-with-at-least-32-characters-long',
    false,
  ],
  ['a long repetition', 'ab'.repeat(100), false],
  ['empty', '', false],
];

describe('secret strength (US-700)', () => {
  it.each(VECTORS)('%s', (_name, secret, strong) => {
    expect(deno.isStrongSecret(secret)).toBe(strong);
    expect(node.isStrongSecret(secret)).toBe(strong);
    expect(node.estimateSecretBits(secret)).toBe(deno.estimateSecretBits(secret));
  });

  it('the two copies are the same code', () => {
    const strip = (s: string) =>
      s
        .replace(/\/\*\*[\s\S]*?\*\//, '')
        .replace(
          /:\s*(?:readonly )?string\[\]|: string \| null \| undefined|: string \| null|: number|: boolean|: string(?=[,)])/g,
          ''
        )
        .replace(/\s+/g, ' ')
        .trim();
    const ts = readFileSync(
      join(process.cwd(), 'supabase/functions/_shared/secret-strength.ts'),
      'utf-8'
    );
    const js = readFileSync(join(process.cwd(), 'scripts/lib/secret-strength.mjs'), 'utf-8');
    expect(strip(js)).toBe(strip(ts));
  });

  it('warns by name and estimate, never with the value', () => {
    const weak = 'not-a-real-secret-but-long-enough-by-length';
    const w = deno.weakSecretWarning('JWT_SECRET', weak);
    expect(w).toMatch(/^JWT_SECRET is too weak: about \d+ bits, needs 256/);
    expect(w).not.toContain(weak);
    expect(deno.weakSecretWarning('JWT_SECRET', undefined)).toBeNull();
    expect(deno.weakSecretWarning('JWT_SECRET', randomBytes(32).toString('base64'))).toBeNull();
  });
});

describe('generate-supabase-keys.js (US-700)', () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['generate-supabase-keys.js', ...args], { encoding: 'utf-8' });

  it('refuses a short secret without printing it or any key', () => {
    const r = run('only-thirty-two-characters-long!');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('JWT_SECRET is too weak');
    expect(r.stdout).toBe('');
    expect(r.stderr).not.toContain('only-thirty-two-characters-long!');
  });

  it('refuses the published placeholder', () => {
    expect(run('super-secret-jwt-token-with-at-least-32-characters-long').status).toBe(1);
  });

  it('issues HS256 keys for a 32-byte secret, and generates one when none is given', () => {
    const strong = run(randomBytes(32).toString('base64'));
    expect(strong.status).toBe(0);
    expect(strong.stdout).toMatch(/SUPABASE_ANON_KEY=eyJhbGciOiJIUzI1NiIs/);
    const generated = run();
    expect(generated.status).toBe(0);
    expect(generated.stdout).toContain('Generated a new one');
  });

  it('allows a weak secret only when asked, with a warning', () => {
    const r = run('aB3dE5gH7jK9mN1pQ2rS4tU6vW8xY0zA1bC2dE3f', '--allow-weak-secret');
    expect(r.status).toBe(0);
    expect(r.stderr).toContain('--allow-weak-secret');
    expect(run('x', '--bogus').status).toBe(1);
  });
});

describe('the edge-functions server checks JWT_SECRET at boot (US-700)', () => {
  it('runs the check before serving', () => {
    const src = readFileSync(join(process.cwd(), 'edge-functions-server.ts'), 'utf-8');
    expect(src).toMatch(/for \(const name of \['JWT_SECRET', 'OAUTH_STATE_SECRET'\]\)/);
    expect(src.indexOf('await checkSecrets();')).toBeGreaterThan(-1);
    expect(src.indexOf('await checkSecrets();')).toBeLessThan(src.indexOf('serve(handler'));
  });
});
