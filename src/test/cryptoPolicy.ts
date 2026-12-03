/**
 * US-692: rules and allowlist for the crypto policy guard
 * (cryptoPolicy.test.ts). Kept out of the test file so importing them never
 * registers the test suites twice.
 *
 * The guard matches algorithm names written as string literals, the form
 * WebCrypto, node:crypto, JOSE headers and pgcrypto take. It cannot see a name
 * built at runtime ('SHA-' + n, a value read from env or a row). Code review
 * covers that, and docs/security/CRYPTOGRAPHY.md records the limitation.
 */

export type Rule = 'shor-vulnerable' | 'sha1' | 'md5' | 'aes-non-gcm-256' | 'pbkdf2';

/** Opening quote. Names may carry a JOSE/node suffix before the closing quote. */
const Q = `['"\`]`;
const END = `(?:[-+_:/][\\w+-]*)?${Q}`;

export const RULES: Record<Rule, RegExp> = {
  'shor-vulnerable': new RegExp(
    [
      `${Q}(?:RSASSA-PKCS1-v1_5|RSA-PSS|RSA-OAEP|RSA-SHA\\d+|ECDSA|ECDH|Ed25519|Ed448|X25519|X448|secp256k1|prime256v1)${END}`,
      `${Q}(?:RS|ES|PS)(?:256|384|512)K?${Q}`,
      `${Q}EdDSA${Q}`,
      `\\bkty['"]?\\s*:\\s*${Q}(?:RSA|EC|OKP)${Q}`,
      `generateKeyPair(?:Sync)?\\(\\s*${Q}(?:rsa|rsa-pss|ec|ed25519|ed448|x25519|x448|dsa|dh)${Q}`,
      `\\bcreateECDH\\(`,
      `\\bcreateDiffieHellman(?:Group)?\\(`,
      `\\b(?:publicEncrypt|privateDecrypt|privateEncrypt|publicDecrypt)\\(`,
      `${Q}(?:@noble/curves|@noble/ed25519|@noble/secp256k1|tweetnacl|elliptic|node-rsa|jsrsasign)[^'"\`]*${Q}`,
    ].join('|'),
    'i'
  ),
  sha1: new RegExp(
    [
      `${Q}SHA-?1${Q}`,
      `algorithm=SHA1\\b`,
      `create(?:Hash|Hmac)\\(\\s*${Q}sha1${Q}`,
      `digest\\([^)]*${Q}sha1${Q}`,
    ].join('|'),
    'i'
  ),
  md5: new RegExp(
    [
      `${Q}md5${Q}`,
      `\\bmd5\\(`,
      `create(?:Hash|Hmac)\\(\\s*${Q}md5${Q}`,
      `gen_salt\\(\\s*${Q}md5${Q}`,
    ].join('|'),
    'i'
  ),
  // AES-KW at 256 bits is fine (key wrap is a natural fit for the keyring);
  // CTR and CBC are refused because they carry no authentication.
  'aes-non-gcm-256': new RegExp(
    [
      `${Q}AES-(?:CBC|CTR|ECB)${Q}`,
      `${Q}AES-[A-Z]+${Q}[^}]*\\blength\\s*:\\s*(?:128|192)\\b`,
      `\\blength\\s*:\\s*(?:128|192)\\b[^}]*${Q}AES-[A-Z]+${Q}`,
      `create(?:Cipher|Decipher)iv\\(\\s*${Q}aes-?(?:128|192)`,
      `create(?:Cipher|Decipher)iv\\(\\s*${Q}aes-256-(?:cbc|ctr|ecb|cfb|ofb)`,
      `${Q}aes(?:128|192)${Q}`,
    ].join('|'),
    'i'
  ),
  pbkdf2: new RegExp(`${Q}PBKDF2${Q}|\\bpbkdf2(?:Sync)?\\(`, 'i'),
};

export function findViolations(source: string): Rule[] {
  return (Object.keys(RULES) as Rule[]).filter((rule) => RULES[rule].test(source));
}

/** Number of matches of one rule in a source (per-use, not per-file, allowlisting). */
export function countMatches(source: string, rule: Rule): number {
  const re = new RegExp(RULES[rule].source, `${RULES[rule].flags}g`);
  return source.match(re)?.length ?? 0;
}

export interface Allowed {
  file: string;
  rule: Rule;
  /** Exact number of matches tolerated, so a new use in an allowlisted file still fails. */
  count: number;
  reason: string;
}

/**
 * Every entry is mirrored in docs/security/CRYPTOGRAPHY.md. Remove an entry in
 * the same change that removes the use; the stale-entry check enforces it.
 */
export const ALLOWED: Allowed[] = [
  {
    file: 'scripts/pqc-tls-probe.mjs',
    rule: 'shor-vulnerable',
    count: 1,
    reason:
      'Names the classical X25519 group for the informational comparison handshake of the PQ TLS probe (US-699); establishes no key the app uses.',
  },
  {
    file: 'scripts/pq-tls-probe/tls-hello.mjs',
    rule: 'shor-vulnerable',
    count: 2,
    reason:
      'Names classical groups (X25519 and others) so the vendor key-exchange measurement can report them (US-709); reads handshakes, establishes no key.',
  },
  {
    file: 'supabase/functions/google-indexing/index.ts',
    rule: 'shor-vulnerable',
    count: 3,
    reason:
      'Google service-account OAuth grant requires an RS256-signed JWT; vendor-owned, tracked in the vendor register (US-702).',
  },
  ...(
    [
      ['setup-mfa', 1],
      ['verify-mfa', 1],
      ['disable-mfa', 1],
      ['regenerate-backup-codes', 1],
    ] as const
  ).map(
    ([fn, count]): Allowed => ({
      file: `supabase/functions/${fn}/index.ts`,
      rule: 'sha1',
      count,
      reason:
        'TOTP HMAC-SHA1 (RFC 6238): authenticator apps expect it; HMAC-SHA1 is not Shor-exposed. Accepted risk, consolidated in US-702.',
    })
  ),
  {
    file: 'supabase/functions/_shared/encryption.ts',
    rule: 'pbkdf2',
    count: 2,
    reason:
      'enc:v1 key derivation. Superseded by the HKDF keyring + enc:v2 (US-693/US-694), removed in US-697.',
  },
  {
    file: 'src/lib/encryption.ts',
    rule: 'pbkdf2',
    count: 2,
    reason:
      'Browser mirror of enc:v1 kept only for the envelope-compatibility test; no production importer (US-066). Removed in US-697.',
  },
];
