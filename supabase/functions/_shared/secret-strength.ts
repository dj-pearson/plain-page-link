/**
 * US-700: is a symmetric secret strong enough to key HS256 / HMAC-SHA256?
 *
 * Supabase JWTs stay on HS256 (a MAC, untouched by Shor) rather than ES256 /
 * RS256, which a quantum computer breaks. That is only as good as the secret:
 * 256 bits keeps ~128-bit strength against Grover. A secret is a string, so
 * its strength is estimated from what it is made of: length × log2(alphabet),
 * where the alphabet is the character classes present (hex counts as 16).
 * This is an upper bound: it cannot see dictionary words, which is why the
 * placeholders published in Supabase's own docs are refused by name.
 *
 * Mirrored for Node in scripts/lib/secret-strength.mjs (generate-supabase-keys.js);
 * src/test/secretStrength.test.ts holds the two to the same answers.
 * Never logs or returns the secret itself.
 */
export const MIN_SECRET_BITS = 256;

/** Public example values; anyone can sign tokens with them. */
export const KNOWN_PLACEHOLDER_SECRETS: readonly string[] = [
  'super-secret-jwt-token-with-at-least-32-characters-long',
  'your-super-secret-jwt-token-with-at-least-32-characters-long',
  'your-super-secret-and-long-postgres-password',
];

/** Fewer distinct characters than this is a pattern, not randomness. */
const MIN_DISTINCT_CHARS = 10;

export function estimateSecretBits(secret: string | null | undefined): number {
  const s = String(secret ?? '');
  if (s.length === 0) return 0;
  if (KNOWN_PLACEHOLDER_SECRETS.includes(s)) return 0;
  if (new Set(s).size < MIN_DISTINCT_CHARS) return 0;
  let alphabet: number;
  if (/^[0-9a-f]+$/.test(s) || /^[0-9A-F]+$/.test(s)) {
    alphabet = 16;
  } else {
    alphabet = 0;
    if (/[a-z]/.test(s)) alphabet += 26;
    if (/[A-Z]/.test(s)) alphabet += 26;
    if (/[0-9]/.test(s)) alphabet += 10;
    if (/[+/_=-]/.test(s)) alphabet += 4;
    if (/[^a-zA-Z0-9+/_=-]/.test(s)) alphabet += 32;
  }
  // Base64 padding carries no information.
  const informative = s.replace(/=+$/, '').length;
  return Math.floor(informative * Math.log2(alphabet));
}

export function isStrongSecret(secret: string | null | undefined, minBits = MIN_SECRET_BITS): boolean {
  return estimateSecretBits(secret) >= minBits;
}

/**
 * A warning for a configured secret that is too weak, or null when it is
 * strong or unset. Names the variable and the estimate, never the value.
 */
export function weakSecretWarning(name: string, secret: string | null | undefined): string | null {
  if (secret === undefined || secret === null || secret === '') return null;
  const bits = estimateSecretBits(secret);
  if (bits >= MIN_SECRET_BITS) return null;
  return (
    `${name} is too weak: about ${bits} bits, needs ${MIN_SECRET_BITS} (32 random bytes). ` +
    `Generate one with \`openssl rand -base64 32\`. See docs/security/CRYPTOGRAPHY.md.`
  );
}
