import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseKeyring } from './keyring';
import {
  BACKUP_CODE_CHARSET,
  findBackupCode,
  generateBackupCodes,
  hasLegacyBackupCodes,
  hashBackupCodes,
  isBackupCodeShaped,
  legacyBackupCodeHash,
  normalizeBackupCode,
} from './mfa-backup-codes';

const USER = '5f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b';
const OTHER_USER = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const key = (seed: number) => Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 53 + seed) % 256)).toString('base64');
const ring = parseKeyring(`k1:${key(3)},k2:${key(91)}`, 'k1');
const ringK2 = parseKeyring(`k1:${key(3)},k2:${key(91)}`, 'k2');
const ringWithoutK1 = parseKeyring(`k2:${key(91)}`, 'k2');

describe('MFA backup codes (US-704)', () => {
  it('issues 10 codes of 16 symbols from a 32-symbol set: 80 bits each', () => {
    const codes = generateBackupCodes();
    expect(codes).toHaveLength(10);
    for (const c of codes) {
      expect(c).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      expect(normalizeBackupCode(c)).toHaveLength(16);
    }
    expect(BACKUP_CODE_CHARSET).toHaveLength(32);
    expect(new Set(BACKUP_CODE_CHARSET).size).toBe(32);
    expect(16 * Math.log2(BACKUP_CODE_CHARSET.length)).toBeGreaterThanOrEqual(80);
    expect(256 % BACKUP_CODE_CHARSET.length).toBe(0); // byte % 32 is unbiased
    expect(new Set(codes).size).toBe(10);
  });

  it('uses every random byte (no entropy thrown away)', () => {
    const fixed = generateBackupCodes(1, (b) => b.map((_, i) => i * 8 + 1));
    expect(normalizeBackupCode(fixed[0])).toBe(
      Array.from({ length: 16 }, (_, i) => BACKUP_CODE_CHARSET[(i * 8 + 1) % 32]).join('')
    );
  });

  it('stores a versioned keyed HMAC-SHA-384 that an unsalted SHA-256 does not match', async () => {
    const [code] = generateBackupCodes(1);
    const [stored] = await hashBackupCodes([code], USER, ring);
    expect(stored).toMatch(/^b2\.k1\.[A-Za-z0-9_-]{64}$/); // 48-byte MAC
    const sha = createHash('sha256').update(normalizeBackupCode(code)).digest('base64');
    expect(stored).not.toContain(sha);
    expect(await findBackupCode(code, [sha], USER, ring)).toBe(0); // only because sha IS a legacy entry
    expect(await findBackupCode('AAAA-AAAA-AAAA-AAAA', [stored], USER, ring)).toBe(-1);
  });

  it('verifies a new code, with or without dashes and in any case, for its own user only', async () => {
    const codes = generateBackupCodes(3);
    const stored = await hashBackupCodes(codes, USER, ring);
    expect(await findBackupCode(codes[2], stored, USER, ring)).toBe(2);
    expect(await findBackupCode(normalizeBackupCode(codes[1]).toLowerCase(), stored, USER, ring)).toBe(1);
    expect(await findBackupCode(` ${codes[0]} `, stored, USER, ring)).toBe(0);
    expect(await findBackupCode(codes[2], stored, OTHER_USER, ring)).toBe(-1);
  });

  it('keeps verifying after the active kid changes, and stops once the kid leaves the ring', async () => {
    const [code] = generateBackupCodes(1);
    const stored = await hashBackupCodes([code], USER, ring);
    expect(await findBackupCode(code, stored, USER, ringK2)).toBe(0);
    expect(await findBackupCode(code, stored, USER, ringWithoutK1)).toBe(-1);
    expect(await findBackupCode(code, stored, USER, null)).toBe(-1);
  });

  it('keeps accepting codes issued before US-704 (8 characters, unsalted SHA-256) until regenerated', async () => {
    const old = 'ABCD-EFGH';
    const stored = [await legacyBackupCodeHash('XXXX-YYYY'), createHash('sha256').update('ABCDEFGH').digest('base64')];
    expect(await findBackupCode(old, stored, USER, ring)).toBe(1);
    expect(await findBackupCode('abcdefgh', stored, USER, null)).toBe(1);
    expect(hasLegacyBackupCodes(stored)).toBe(true);
    expect(hasLegacyBackupCodes(await hashBackupCodes(['ABCD-EFGH-JKLM-NPQR'], USER, ring))).toBe(false);
  });

  it('falls back to SHA-256 without a keyring, still with 80-bit codes', async () => {
    const [code] = generateBackupCodes(1);
    const [stored] = await hashBackupCodes([code], USER, null);
    expect(stored).toBe(createHash('sha256').update(normalizeBackupCode(code)).digest('base64'));
    expect(await findBackupCode(code, [stored], USER, null)).toBe(0);
  });

  it('tells a backup code from a TOTP and from garbage', () => {
    expect(isBackupCodeShaped('123456')).toBe(false);
    expect(isBackupCodeShaped('ABCD-EFGH')).toBe(true);
    expect(isBackupCodeShaped('ABCD-EFGH-JKLM-NPQR')).toBe(true);
    expect(isBackupCodeShaped('ABCD-EFGH-JKLM')).toBe(false);
    expect(isBackupCodeShaped('ABCD-EFGH-JKLM-NPQ0')).toBe(false); // 0 is not in the set
  });

  it('ignores malformed and foreign-kid entries without throwing', async () => {
    const [code] = generateBackupCodes(1);
    expect(await findBackupCode(code, ['b2.k1.!!!', 'b2.zz.AAAA', 'b2.', '', null as never], USER, ring)).toBe(-1);
    expect(await findBackupCode(code, null, USER, ring)).toBe(-1);
  });
});

describe('the four legacy MFA functions use the shared module (US-704)', () => {
  it.each(['setup-mfa', 'verify-mfa', 'disable-mfa', 'regenerate-backup-codes'])('%s', (name) => {
    const src = readFileSync(`supabase/functions/${name}/index.ts`, 'utf-8');
    expect(src).toContain("from '../_shared/mfa-backup-codes.ts'");
    expect(src).not.toMatch(/function (generateBackupCodes|hashBackupCodes|verifyBackupCode)\b/);
    expect(src).not.toMatch(/length === 8/);
  });
});
