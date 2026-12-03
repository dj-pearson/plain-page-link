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

// Fixed vectors, so the suite is deterministic. The random ones are below.
const VECTORS: Array<[string, string, boolean]> = [
  ['32 bytes, base64 (no digits, no + or /)', 'QkFTRWJhc2VCQVNFYmFzZUJBU0ViYXNlQkFTRWJhc2U=', true],
  ['32 bytes, base64url (no - or _)', 'Zm9vQmFyQmF6UXV4WnlnWm9vZ1pvcmtNb3JrQmxvcms', true],
  ['32 bytes, hex', '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08', true],
  [
    '32 bytes, upper-case hex',
    '9F86D081884C7D659A2FEAA0C55AD015A3BF4F1B2B0B822CD15D6C15B0F00A08',
    true,
  ],
  ['24 bytes, base64', 'mZr8K1xQe4Tn0pVbL7wYc2Hd5Js9Fg3A', false],
  ['31 bytes, hex', '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a', false],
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
  ['the placeholder, edited', 'super-secret-jwt-token-with-at-least-32-characters-long1', false],
  ['a repeated period of 10', '0123456789'.repeat(7), false],
  ['a repeated alphabet run', 'abcdefghij'.repeat(6) + 'abcdef', false],
  ['a keyboard walk', 'qwertyuiopasdfghjklzxcvbnm1234567890QWERTYUIOP', false],
  ['a long repetition', 'ab'.repeat(100), false],
  ['empty', '', false],
];

describe('secret strength (US-700)', () => {
  it.each(VECTORS)('%s', (_name, secret, strong) => {
    expect(deno.isStrongSecret(secret)).toBe(strong);
    expect(node.isStrongSecret(secret)).toBe(strong);
    expect(node.estimateSecretBits(secret)).toBe(deno.estimateSecretBits(secret));
  });

  it('accepts every 32-byte random secret in each common encoding', () => {
    for (let i = 0; i < 3000; i++) {
      const bytes = randomBytes(32);
      for (const encoded of [
        bytes.toString('base64'),
        bytes.toString('base64url'),
        bytes.toString('hex'),
      ]) {
        if (!deno.isStrongSecret(encoded))
          throw new Error(`rejected a random secret (${deno.estimateSecretBits(encoded)} bits)`);
      }
    }
  });

  it('a random hex key that happens to contain 123456 or abcdef is not refused, a chosen one still is', () => {
    const tail = 'f3a9c27e18d04b6e9a51c8d2e7b3046f19c8a2d5e07b4c3f6a1d9e82b5c7';
    for (const key of [
      `123456${tail.slice(0, 58)}`,
      `${tail.slice(0, 29)}abcdef${tail.slice(29, 58)}`,
    ]) {
      expect(key).toHaveLength(64);
      for (const impl of [deno, node]) expect(impl.isStrongSecret(key)).toBe(true);
    }
    for (const impl of [deno, node]) {
      expect(impl.isStrongSecret('Password123456-and-some-more-words-to-pad-it-out!!')).toBe(false);
      expect(impl.isStrongSecret('mysecretkey' + tail)).toBe(false);
    }
  });

  it('the two copies are the same code', () => {
    const strip = (s: string) =>
      s
        .replace(/\/\*\*[\s\S]*?\*\//, '')
        .replace(/<string>/g, '')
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
    const weak = 'not-a-real-key-but-long-enough-by-length';
    const w = deno.weakSecretWarning('JWT_SECRET', weak);
    expect(w).toMatch(/^JWT_SECRET is too weak: about \d+ bits, needs 256/);
    expect(w).not.toContain(weak);
    expect(deno.weakSecretWarning('JWT_SECRET', undefined)).toBeNull();
    expect(deno.weakSecretWarning('JWT_SECRET', VECTORS[0][1])).toBeNull();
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
    const strong = run(VECTORS[0][1]);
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
    expect(src).toContain("weakSecretWarning('JWT_SECRET', Deno.env.get('JWT_SECRET'))");
    expect(src.indexOf('await checkSecrets();')).toBeGreaterThan(-1);
    expect(src.indexOf('await checkSecrets();')).toBeLessThan(src.indexOf('serve(handler'));
  });
});
