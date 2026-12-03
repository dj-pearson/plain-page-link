/**
 * US-692: crypto policy guard.
 *
 * docs/security/CRYPTOGRAPHY.md is the cryptographic bill of materials. This
 * test keeps the code honest against it. It scans the app, Pages Functions,
 * edge functions, scripts, migrations, public JS and root-level config/scripts,
 * and fails on:
 *
 *  - public-key algorithms Shor's algorithm breaks (RSA, ECDSA, ECDH,
 *    Ed25519, X25519, RS/ES/PS/EdDSA JWT algs, JWK kty RSA/EC/OKP). NIST IR
 *    8547 deprecates them in 2030 and disallows them in 2035.
 *  - SHA-1 and MD5,
 *  - AES other than 256-bit authenticated modes,
 *  - PBKDF2 (password stretching has no place deriving data keys from a
 *    random secret; the keyring uses HKDF, see US-693/US-697).
 *
 * A use that has to stay is allowlisted in cryptoPolicy.ts with its exact
 * count and reason. An entry whose count no longer matches fails too, so the
 * list shrinks as the PQC stories land rather than going stale.
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALLOWED, countMatches, findViolations, type Rule } from './cryptoPolicy';

const ROOT = resolve(__dirname, '../..');
const SCAN_DIRS = [
  'src',
  'functions',
  'supabase/functions',
  'supabase/migrations',
  'scripts',
  'public',
];
const CODE = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|sql)$/;

const rel = (p: string) => relative(ROOT, p).split('\\').join('/');

function walk(dir: string, recurse = true): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name.startsWith('.')) return [];
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return recurse && name !== 'archive' ? walk(p) : [];
    if (!CODE.test(name)) return [];
    if (/\.test\.[a-z]+$/.test(name) || /\.d\.[mc]?ts$/.test(name)) return [];
    return [p];
  });
}

const files = [...SCAN_DIRS.flatMap((d) => walk(join(ROOT, d))), ...walk(ROOT, false)]
  .map((p) => ({ path: rel(p), source: readFileSync(p, 'utf8') }))
  // The policy's own rules and fixtures name every banned algorithm.
  .filter(({ path }) => !path.startsWith('src/test/'));

describe('crypto policy (US-692)', () => {
  const found = files.flatMap(({ path, source }) =>
    findViolations(source).map((rule) => ({ file: path, rule, count: countMatches(source, rule) }))
  );
  const entry = (f: { file: string; rule: Rule }) =>
    ALLOWED.find((a) => a.file === f.file && a.rule === f.rule);

  it.each(SCAN_DIRS)('scans %s', (dir) => {
    expect(files.some((f) => f.path.startsWith(`${dir}/`))).toBe(true);
  });

  it('scans the files the allowlist depends on and the root-level scripts', () => {
    const paths = new Set(files.map((f) => f.path));
    for (const p of [
      'supabase/functions/_shared/encryption.ts',
      'generate-supabase-keys.js',
      'vite.config.ts',
    ]) {
      expect(paths.has(p), p).toBe(true);
    }
  });

  it('uses no disallowed primitive outside the allowlist, and no more uses than allowlisted', () => {
    const unexpected = found
      .filter((f) => (entry(f)?.count ?? 0) < f.count)
      .map((f) => `${f.file}: ${f.rule} x${f.count} (allowed ${entry(f)?.count ?? 0})`);
    expect(
      unexpected,
      'Use AES-256-GCM / HKDF / SHA-256+, or record it in docs/security/CRYPTOGRAPHY.md and ALLOWED with a reason'
    ).toEqual([]);
  });

  it('has no stale allowlist entries', () => {
    const stale = ALLOWED.filter(
      (a) => found.find((f) => f.file === a.file && f.rule === a.rule)?.count !== a.count
    ).map((a) => `${a.file}: ${a.rule} (allowlisted x${a.count})`);
    expect(stale).toEqual([]);
  });

  it('every allowlisted file is named in the CBOM', () => {
    const cbom = readFileSync(join(ROOT, 'docs/security/CRYPTOGRAPHY.md'), 'utf8');
    const missing = [...new Set(ALLOWED.map((a) => a.file))].filter((f) => !cbom.includes(f));
    expect(missing).toEqual([]);
  });
});

describe('crypto policy detector', () => {
  it.each([
    [
      `crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])`,
      'shor-vulnerable',
    ],
    [`{ name: 'ecdsa', namedCurve: 'P-256' }`, 'shor-vulnerable'],
    [
      `importKey('pkcs8', der, { name: "RSA-PSS", hash: 'SHA-256' }, false, ['sign'])`,
      'shor-vulnerable',
    ],
    [`{ name: 'rsa-oaep' }`, 'shor-vulnerable'],
    [`{ alg: 'RSA-OAEP-256', enc: 'A256GCM' }`, 'shor-vulnerable'],
    [`{ alg: 'ECDH-ES+A256KW' }`, 'shor-vulnerable'],
    [`const header = { alg: 'ES256', typ: 'JWT' }`, 'shor-vulnerable'],
    [`{ alg: 'ES256K' }`, 'shor-vulnerable'],
    [`const jwk = { kty: 'EC', crv: 'P-256' }`, 'shor-vulnerable'],
    [`createSign('RSA-SHA256')`, 'shor-vulnerable'],
    [`crypto.publicEncrypt(pub, buf)`, 'shor-vulnerable'],
    [`import { ed25519 } from '@noble/curves/ed25519'`, 'shor-vulnerable'],
    [`generateKeyPairSync('ed25519')`, 'shor-vulnerable'],
    [`createECDH('prime256v1')`, 'shor-vulnerable'],
    [`{ name: 'HMAC', hash: 'SHA-1' }`, 'sha1'],
    [`createHash('sha1')`, 'sha1'],
    [`SELECT digest(x, 'sha1')`, 'sha1'],
    [`createHash("md5")`, 'md5'],
    [`SELECT md5(email)`, 'md5'],
    [`{ name: 'AES-CBC', iv }`, 'aes-non-gcm-256'],
    [`{ name: 'AES-GCM', length: 128 }`, 'aes-non-gcm-256'],
    [`{ length : 128, name: 'AES-GCM' }`, 'aes-non-gcm-256'],
    [`createCipheriv('aes-128-gcm', k, iv)`, 'aes-non-gcm-256'],
    [`createDecipheriv('aes128', k, iv)`, 'aes-non-gcm-256'],
    [`{ name: 'PBKDF2', salt, iterations: 1e5, hash: 'SHA-256' }`, 'pbkdf2'],
    [`{ name: 'Pbkdf2' }`, 'pbkdf2'],
  ])('flags %s', (snippet, rule) => {
    expect(findViolations(snippet)).toContain(rule);
  });

  it.each([
    `{ name: 'AES-GCM', length: 256 }`,
    `{ name: 'AES-KW', length: 256 }`,
    `{ name: 'HMAC', hash: 'SHA-384' }`,
    `{ name: 'HKDF', hash: 'SHA-512', salt, info }`,
    `ecdhCurve: 'X25519MLKEM768'`,
    `// we used to derive with PBKDF2 and sign with RSA`,
    `const alg = 'HS256'`,
    `crypto.subtle.digest('SHA-256', data)`,
    `createHash('sha256')`,
  ])('allows %s', (snippet) => {
    expect(findViolations(snippet)).toEqual([]);
  });

  it('counts each use, so a second use in an allowlisted file is caught', () => {
    expect(countMatches(`a('PBKDF2'); b({ name: 'PBKDF2' });`, 'pbkdf2')).toBe(2);
  });
});
