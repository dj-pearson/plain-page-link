/** US-709: opening many values in one request derives each salt's key once. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decryptSecret, encryptSecret, encryptSecretBatch, secretOpener } from './encryption.ts';

beforeEach(() => {
  vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'PII_ENCRYPTION_KEY' ? 'a-key-only-for-this-test' : undefined) } });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('secretOpener', () => {
  it('opens what decryptSecret opens, with one key for clients sealed together', async () => {
    const together = await encryptSecretBatch(['a@example.com', 'b@example.com']);
    const alone = await encryptSecret('c@example.com');
    const derive = vi.spyOn(crypto.subtle, 'deriveKey');
    const open = secretOpener();
    expect(await Promise.all([...together, alone, 'plain', null].map(open))).toEqual([
      'a@example.com',
      'b@example.com',
      'c@example.com',
      'plain',
      null,
    ]);
    expect(derive).toHaveBeenCalledTimes(2);
    expect(await decryptSecret(together[0])).toBe('a@example.com');
  });

  it('still refuses a value that was changed', async () => {
    const [sealed] = await encryptSecretBatch(['a@example.com']);
    const envelope = JSON.parse(atob((sealed as string).slice(7)));
    const bad = 'enc:v1:' + btoa(JSON.stringify({ ...envelope, ciphertext: btoa('x@example.com') }));
    await expect(secretOpener()(bad)).rejects.toThrow();
  });
});
