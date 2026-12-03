/**
 * US-706: the agent's phone as a visitor may see it.
 *
 * profiles.phone is the agent's public business number (decision recorded in
 * docs/security/CRYPTOGRAPHY.md). It was stored encrypted from US-015 until
 * US-706, and the scheduled unseal moves those rows back to plaintext. Until a
 * row has moved, its value is ciphertext, which a page must never show or dial:
 * it is treated as "no number".
 */
export function publicPhone(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (/^enc:v\d+:/.test(trimmed)) return null;
  return trimmed;
}
