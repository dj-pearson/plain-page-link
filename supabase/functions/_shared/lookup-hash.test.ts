/**
 * US-711: lookup fingerprints move from v1 (HMAC-SHA256 under
 * PII_ENCRYPTION_KEY) to h2 (HMAC-SHA-384 under the keyring's lookup subkey),
 * and every lookup still finds rows stored in either form.
 */
import { describe, expect, it } from 'vitest';
import { parseKeyring } from './keyring';
import {
  forLeadsAndContacts,
  hasLookupKeys,
  lookupHashCandidates,
  normaliseForLookup,
  postgrestInList,
  v1LookupHash,
  writeLookupHash,
  type LookupKeys,
} from './lookup-hash';
import { emailLookupHash, phoneLookupHash } from './spam-guard';

/** Deterministic, non-uniform 32-byte test keys (never real ones). */
function testKey(seed: number): string {
  return btoa(String.fromCharCode(...Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + seed * 11 + 3) & 0xff)));
}
const SECRET = 'test-legacy-secret-value';
const RING_K1 = parseKeyring(`k1:${testKey(1)}`, 'k1');
const RING_K1_K2 = parseKeyring(`k1:${testKey(1)},k2:${testKey(2)}`, 'k2');

const legacyOnly: LookupKeys = { keyring: null, legacySecret: SECRET };
const transition: LookupKeys = { keyring: RING_K1, legacySecret: SECRET };

describe('writeLookupHash', () => {
  it('writes v1 until PII_KEYRING is set, identical to the US-220 / US-522 hashes', async () => {
    expect(await writeLookupHash(legacyOnly, 'email', ' Dana@Example.com ')).toBe(
      await emailLookupHash('dana@example.com', SECRET)
    );
    expect(await writeLookupHash(legacyOnly, 'phone', '(512) 555-0142')).toBe(
      await phoneLookupHash('512-555-0142', SECRET)
    );
  });

  it('writes h2 under the active kid once the keyring is set', async () => {
    const h = await writeLookupHash(transition, 'email', 'dana@example.com');
    expect(h).toMatch(/^h2:k1:[0-9a-f]{96}$/);
    expect(await writeLookupHash(transition, 'email', '  DANA@example.COM')).toBe(h);
    // The legacy secret plays no part in h2.
    expect(await writeLookupHash({ keyring: RING_K1, legacySecret: null }, 'email', 'dana@example.com')).toBe(h);
  });

  it('keeps an email hash and a phone hash of the same text apart', async () => {
    const email = await writeLookupHash(transition, 'email', '15125550142');
    const phone = await writeLookupHash(transition, 'phone', '15125550142');
    expect(email).not.toBe(phone);
  });

  it('is null when there is no key or nothing to fingerprint', async () => {
    expect(await writeLookupHash({ keyring: null, legacySecret: null }, 'email', 'dana@example.com')).toBeNull();
    expect(await writeLookupHash(transition, 'email', '   ')).toBeNull();
    expect(await writeLookupHash(transition, 'phone', '123')).toBeNull();
    expect(await writeLookupHash(transition, 'email', null)).toBeNull();
    expect(hasLookupKeys({ keyring: null, legacySecret: '' })).toBe(false);
  });
});

describe('lookupHashCandidates', () => {
  it('matches a row stored as v1 and a row stored as h2', async () => {
    const storedV1 = await writeLookupHash(legacyOnly, 'email', 'dana@example.com');
    const storedH2 = await writeLookupHash(transition, 'email', 'dana@example.com');
    const candidates = await lookupHashCandidates(transition, 'email', 'Dana@Example.com');
    expect(candidates).toContain(storedV1);
    expect(candidates).toContain(storedH2);
    expect(candidates[0]).toBe(storedH2);
  });

  it('still matches an h2 row after the active kid changes', async () => {
    const storedUnderK1 = await writeLookupHash({ keyring: RING_K1, legacySecret: null }, 'phone', '512 555 0142');
    const rotated: LookupKeys = { keyring: RING_K1_K2, legacySecret: null };
    const newWrite = await writeLookupHash(rotated, 'phone', '+1 (512) 555-0142');
    expect(newWrite).toMatch(/^h2:k2:/);
    const candidates = await lookupHashCandidates(rotated, 'phone', '(512) 555-0142');
    expect(candidates).toEqual([newWrite, storedUnderK1]);
  });

  it('stops matching v1 once the legacy secret is removed', async () => {
    const storedV1 = await v1LookupHash('email', 'dana@example.com', SECRET);
    const candidates = await lookupHashCandidates({ keyring: RING_K1, legacySecret: null }, 'email', 'dana@example.com');
    expect(candidates).not.toContain(storedV1);
    expect(candidates).toHaveLength(1);
  });

  it('is empty when there is nothing to look up', async () => {
    expect(await lookupHashCandidates(transition, 'phone', '12')).toEqual([]);
    expect(await lookupHashCandidates({ keyring: null, legacySecret: null }, 'email', 'a@b.co')).toEqual([]);
  });
});

describe('helpers', () => {
  it('normalises the way v1 always has', () => {
    expect(normaliseForLookup('email', ' A@B.Co ')).toBe('a@b.co');
    expect(normaliseForLookup('phone', '0044 20 7946 0958')).toBe('442079460958');
    expect(normaliseForLookup('phone', undefined)).toBeNull();
  });

  it('quotes a PostgREST in-list, since h2 values contain colons', () => {
    expect(postgrestInList(['h2:k1:ab', 'cd'])).toBe('("h2:k1:ab","cd")');
    expect(() => postgrestInList(['a"b'])).toThrow();
    expect(() => postgrestInList(['a,b'])).toThrow();
  });
});

describe('leads and contacts on PII_KEYRING alone (US-718)', () => {
  it('drops v1 only when the keyring is set and the owner has confirmed the backfill', async () => {
    const retired = forLeadsAndContacts(transition, true);
    expect(retired).toEqual({ keyring: RING_K1, legacySecret: null });
    const probe = await lookupHashCandidates(retired, 'email', 'dana@example.com');
    expect(probe.length).toBe(1);
    expect(probe.every((h) => h.startsWith('h2:'))).toBe(true);
    expect(probe).not.toContain(await v1LookupHash('email', 'dana@example.com', SECRET));

    expect(forLeadsAndContacts(transition, false)).toBe(transition);
    // Without a keyring there would be nothing left to match: keep v1.
    expect(forLeadsAndContacts(legacyOnly, true)).toBe(legacyOnly);
  });

  it('every leads/contacts lookup path uses leadContactLookupKeysFromEnv; only the opt-out job keeps v1', async () => {
    const { readFileSync } = await import('node:fs');
    const read = (f: string) => readFileSync(`supabase/functions/${f}/index.ts`, 'utf8');
    for (const fn of ['submit-lead', 'pii-crypto']) {
      expect(read(fn), fn).toContain('leadContactLookupKeysFromEnv()');
      expect(read(fn), fn).not.toMatch(/\blookupKeysFromEnv\(\)/);
    }
    const maintenance = read('scheduled-maintenance');
    const task = (name: string) => {
      const start = maintenance.indexOf(`run('${name}'`);
      return maintenance.slice(start, maintenance.indexOf('results.push(', start));
    };
    expect(task('contact_lookup_hashes')).toContain('leadContactLookupKeysFromEnv()');
    // The one remaining full-keys use is email_suppressions (US-717).
    expect([...maintenance.matchAll(/\blookupKeysFromEnv\(\)/g)].length).toBe(1);
    expect(task('suppression_rehash')).toMatch(/\blookupKeysFromEnv\(\)/);
  });
});
