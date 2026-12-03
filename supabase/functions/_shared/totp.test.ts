/**
 * US-702: the shared TOTP module, against the RFC 6238 Appendix B (SHA-1) and
 * RFC 4226 Appendix D vectors, and pinned to the behaviour of the four copies
 * it replaced (6 digits, 30 s, ±1 step).
 */
import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  hotp,
  totpAt,
  totpUri,
  verifyTotp,
} from './totp';

const RFC_SECRET = new TextEncoder().encode('12345678901234567890');

describe('base32 (RFC 4648)', () => {
  it.each([
    ['', ''],
    ['f', 'MY'],
    ['fo', 'MZXQ'],
    ['foo', 'MZXW6'],
    ['foob', 'MZXW6YQ'],
    ['fooba', 'MZXW6YTB'],
    ['foobar', 'MZXW6YTBOI'],
  ])('encodes %j as %s and back', (plain, encoded) => {
    expect(base32Encode(new TextEncoder().encode(plain))).toBe(encoded);
    expect(new TextDecoder().decode(base32Decode(encoded))).toBe(plain);
  });

  it('decodes lower case, spaces and padding, and refuses other characters', () => {
    expect(new TextDecoder().decode(base32Decode('mzxw 6ytb oi======'))).toBe('foobar');
    expect(() => base32Decode('MZXW1')).toThrow();
  });

  it('round-trips a generated 160-bit secret', () => {
    const s = generateTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(s)).toHaveLength(20);
    expect(base32Encode(base32Decode(s))).toBe(s);
  });
});

describe('hotp (RFC 4226 Appendix D)', () => {
  it('matches the published values', async () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    for (const [i, code] of expected.entries()) expect(await hotp(RFC_SECRET, BigInt(i))).toBe(code);
  });
});

describe('totpAt (RFC 6238 Appendix B, SHA-1)', () => {
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ])('at %i is %s', async (t, code) => {
    expect(await totpAt(RFC_SECRET, t, 8)).toBe(code);
    expect(await totpAt(RFC_SECRET, t)).toBe(code.slice(-6));
  });
});

describe('verifyTotp', () => {
  const secret = base32Encode(RFC_SECRET);
  const now = 1234567890;

  it('accepts the current step and one either side, and nothing further', async () => {
    for (const offset of [-30, 0, 30]) expect(await verifyTotp(secret, await totpAt(RFC_SECRET, now + offset), now)).toBe(true);
    for (const offset of [-60, 60]) expect(await verifyTotp(secret, await totpAt(RFC_SECRET, now + offset), now)).toBe(false);
  });

  it('is false for a malformed code', async () => {
    const code = await totpAt(RFC_SECRET, now);
    expect(await verifyTotp(secret, `${code}0`, now)).toBe(false);
    expect(await verifyTotp(secret, '12a456', now)).toBe(false);
  });

  it('throws for a corrupt stored secret, so it is not counted as the user\'s failed attempt', async () => {
    const code = await totpAt(RFC_SECRET, now);
    await expect(verifyTotp('not base32!', code, now)).rejects.toThrow();
    await expect(verifyTotp('', code, now)).rejects.toThrow();
  });

  it('also reads a lower-case secret (stored secrets are upper case)', async () => {
    expect(await verifyTotp(secret.toLowerCase(), await totpAt(RFC_SECRET, now), now)).toBe(true);
  });
});

describe('totpUri', () => {
  it('describes SHA1, 6 digits, 30 seconds and escapes the account', () => {
    expect(totpUri('JBSWY3DPEHPK3PXP', 'dana+mfa@example.com')).toBe(
      'otpauth://totp/AgentBio:dana%2Bmfa%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=AgentBio&algorithm=SHA1&digits=6&period=30'
    );
  });
});
