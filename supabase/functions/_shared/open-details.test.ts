import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { looksEncrypted, openDetails } from './open-details';

describe('openDetails (US-707)', () => {
  it('opens both fields', async () => {
    expect(await openDetails({ email: 'e', phone: 'p' }, async (v) => `plain-${v}`)).toEqual({
      email: 'plain-e',
      phone: 'plain-p',
    });
  });

  it('returns null and names the field when a value will not open; never the stored ciphertext', async () => {
    const stored = { email: 'enc:v2:k9:AAAA', phone: 'enc:v1:BBBB' };
    const out = await openDetails(stored, async (v, field) => {
      if (field === 'email') throw new Error('unknown kid');
      return v; // a decrypt that hands the ciphertext back
    });
    expect(out).toEqual({ email: null, phone: null, undecryptable: ['email', 'phone'] });
    expect(JSON.stringify(out)).not.toContain('enc:');
  });

  it('leaves empty fields empty without calling decrypt', async () => {
    let calls = 0;
    const out = await openDetails({ email: null, phone: '' }, async () => {
      calls++;
      return 'x';
    });
    expect(out).toEqual({ email: null, phone: null });
    expect(calls).toBe(0);
  });

  it('recognises both envelopes', () => {
    expect(looksEncrypted('enc:v1:abc')).toBe(true);
    expect(looksEncrypted('enc:v2:k1:abc')).toBe(true);
    expect(looksEncrypted('jo@example.com')).toBe(false);
    expect(looksEncrypted(null)).toBe(false);
  });
});

describe('pii-crypto never answers with ciphertext (US-707)', () => {
  const src = readFileSync('supabase/functions/pii-crypto/index.ts', 'utf-8');

  it('opens lead, contact and profile values through openDetails', () => {
    expect(src.match(/openDetails\(/g)?.length).toBeGreaterThanOrEqual(2);
    expect(src).toContain("field: 'profiles.phone'");
  });

  it('has no fallback that returns the stored value when decryption fails', () => {
    expect(src).not.toMatch(/catch\s*\{\s*return value/);
    expect(src).not.toMatch(/comes back untouched/);
  });
});
