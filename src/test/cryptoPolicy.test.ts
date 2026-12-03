/**
 * US-692: crypto policy guard.
 *
 * docs/security/CRYPTOGRAPHY.md is the cryptographic bill of materials. This
 * test keeps the code honest against it. It scans app, Pages Functions, edge
 * functions and scripts for algorithm names used as string literals (the form
 * WebCrypto, node:crypto and JOSE headers take). It fails on:
 *
 *  - public-key algorithms Shor's algorithm breaks (RSA, ECDSA, ECDH,
 *    Ed25519, X25519, RS/ES/PS/EdDSA JWT algs). NIST IR 8547 deprecates them
 *    in 2030 and disallows them in 2035.
 *  - SHA-1 and MD5,
 *  - AES in modes or sizes other than 256-bit GCM,
 *  - PBKDF2 (password stretching has no place deriving data keys from a
 *    random secret; the keyring uses HKDF, see US-693/US-697).
 *
 * A use that has to stay is allowlisted below with the reason. An allowlist
 * entry that no longer matches anything also fails, so the list shrinks as
 * the PQC stories land rather than going stale.
 *
 * Matching quoted literals, not bare words, keeps comments and prose that
 * *talk about* PBKDF2 or RSA out of it.
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const SCAN_DIRS = ['src', 'functions', 'supabase/functions', 'scripts'];
const SCAN_FILES = [
  'edge-functions-server.ts',
  'edge-functions-serve-shim.ts',
  'generate-supabase-keys.js',
];

export type Rule = 'shor-vulnerable' | 'sha1' | 'md5' | 'aes-non-gcm-256' | 'pbkdf2';

const Q = `['"\`]`;
export const RULES: Record<Rule, RegExp> = {
  'shor-vulnerable': new RegExp(
    [
      `${Q}(?:RSASSA-PKCS1-v1_5|RSA-PSS|RSA-OAEP|ECDSA|ECDH|Ed25519|Ed448|X25519|X448)${Q}`,
      `${Q}(?:RS|ES|PS)(?:256|384|512)${Q}`,
      `${Q}EdDSA${Q}`,
      // node:crypto key generation / ECDH
      `generateKeyPair(?:Sync)?\\(\\s*${Q}(?:rsa|rsa-pss|ec|ed25519|ed448|x25519|x448|dsa|dh)${Q}`,
      `createECDH\\(`,
      `createDiffieHellman\\(`,
    ].join('|')
  ),
  sha1: new RegExp(`${Q}SHA-?1${Q}|algorithm=SHA1\\b|createH(?:ash|mac)\\(\\s*${Q}sha1${Q}`, 'i'),
  md5: new RegExp(`${Q}md5${Q}|createH(?:ash|mac)\\(\\s*${Q}md5${Q}`, 'i'),
  'aes-non-gcm-256': new RegExp(
    [
      `${Q}AES-(?:CBC|CTR|KW)${Q}`,
      `${Q}AES-GCM${Q}\\s*,\\s*length:\\s*(?:128|192)\\b`,
      `createCipheriv\\(\\s*${Q}aes-(?:128|192)`,
      `createCipheriv\\(\\s*${Q}aes-256-(?:cbc|ctr|ecb|cfb|ofb)`,
    ].join('|'),
    'i'
  ),
  pbkdf2: new RegExp(`${Q}PBKDF2${Q}|\\bpbkdf2(?:Sync)?\\(`),
};

interface Allowed {
  file: string;
  rule: Rule;
  reason: string;
}

/**
 * Every entry is mirrored in docs/security/CRYPTOGRAPHY.md. Remove an entry in
 * the same change that removes the use; the stale-entry check enforces it.
 */
export const ALLOWED: Allowed[] = [
  {
    file: 'supabase/functions/google-indexing/index.ts',
    rule: 'shor-vulnerable',
    reason:
      'Google service-account OAuth grant requires an RS256-signed JWT; vendor-owned, tracked in the vendor register (US-702).',
  },
  ...(['setup-mfa', 'verify-mfa', 'disable-mfa', 'regenerate-backup-codes'] as const).map(
    (fn): Allowed => ({
      file: `supabase/functions/${fn}/index.ts`,
      rule: 'sha1',
      reason:
        'TOTP HMAC-SHA1 (RFC 6238): authenticator apps expect it; HMAC-SHA1 is not Shor-exposed. Accepted risk, consolidated in US-702.',
    })
  ),
  {
    file: 'supabase/functions/_shared/encryption.ts',
    rule: 'pbkdf2',
    reason:
      'enc:v1 key derivation. Superseded by the HKDF keyring + enc:v2 (US-693/US-694), removed in US-697.',
  },
  {
    file: 'src/lib/encryption.ts',
    rule: 'pbkdf2',
    reason:
      'Browser mirror of enc:v1 kept only for the envelope-compatibility test; no production importer (US-066). Removed in US-697.',
  },
];

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name.startsWith('.')) return [];
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return walk(p);
    if (!/\.(?:ts|tsx|js|mjs|cjs)$/.test(name)) return [];
    if (/\.test\.[a-z]+$/.test(name) || /\.d\.ts$/.test(name)) return [];
    return [p];
  });
}

function sourceFiles(): { path: string; source: string }[] {
  const paths = [
    ...SCAN_DIRS.flatMap((d) => walk(join(ROOT, d))),
    ...SCAN_FILES.map((f) => join(ROOT, f)).filter(existsSync),
  ].filter((p) => !p.includes(`${join('src', 'test')}`));
  return paths.map((p) => ({
    path: relative(ROOT, p).split('\\').join('/'),
    source: readFileSync(p, 'utf8'),
  }));
}

export function findViolations(source: string): Rule[] {
  return (Object.keys(RULES) as Rule[]).filter((rule) => RULES[rule].test(source));
}

describe('crypto policy (US-692)', () => {
  const files = sourceFiles();
  const found = files.flatMap(({ path, source }) =>
    findViolations(source).map((rule) => ({ file: path, rule }))
  );
  const isAllowed = (f: { file: string; rule: Rule }) =>
    ALLOWED.some((a) => a.file === f.file && a.rule === f.rule);

  it('scans a real tree', () => {
    expect(files.length).toBeGreaterThan(500);
  });

  it('uses no disallowed primitive outside the allowlist', () => {
    const unexpected = found.filter((f) => !isAllowed(f)).map((f) => `${f.file}: ${f.rule}`);
    expect(
      unexpected,
      'Add it to docs/security/CRYPTOGRAPHY.md and ALLOWED with a reason, or use AES-256-GCM / HKDF / SHA-256+'
    ).toEqual([]);
  });

  it('has no stale allowlist entries', () => {
    const stale = ALLOWED.filter(
      (a) => !found.some((f) => f.file === a.file && f.rule === a.rule)
    ).map((a) => `${a.file}: ${a.rule}`);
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
    [
      `importKey('pkcs8', der, { name: "RSA-PSS", hash: 'SHA-256' }, false, ['sign'])`,
      'shor-vulnerable',
    ],
    [`const header = { alg: 'ES256', typ: 'JWT' }`, 'shor-vulnerable'],
    [`generateKeyPairSync('ed25519')`, 'shor-vulnerable'],
    [`createECDH('prime256v1')`, 'shor-vulnerable'],
    [`{ name: 'HMAC', hash: 'SHA-1' }`, 'sha1'],
    [`createHash('sha1')`, 'sha1'],
    [`createHash("md5")`, 'md5'],
    [`{ name: 'AES-CBC', iv }`, 'aes-non-gcm-256'],
    [`{ name: 'AES-GCM', length: 128 }`, 'aes-non-gcm-256'],
    [`createCipheriv('aes-128-gcm', k, iv)`, 'aes-non-gcm-256'],
    [`{ name: 'PBKDF2', salt, iterations: 1e5, hash: 'SHA-256' }`, 'pbkdf2'],
  ])('flags %s', (snippet, rule) => {
    expect(findViolations(snippet)).toContain(rule);
  });

  it.each([
    `{ name: 'AES-GCM', length: 256 }`,
    `{ name: 'HMAC', hash: 'SHA-384' }`,
    `{ name: 'HKDF', hash: 'SHA-512', salt, info }`,
    `// we used to derive with PBKDF2 and sign with RSA`,
    `const alg = 'HS256'`,
    `crypto.subtle.digest('SHA-256', data)`,
  ])('allows %s', (snippet) => {
    expect(findViolations(snippet)).toEqual([]);
  });
});
