import { describe, it, expect } from 'vitest';
import { publicPhone } from './publicPhone';

describe('publicPhone (US-706)', () => {
  it('shows a plaintext number, trimmed', () => {
    expect(publicPhone(' (801) 555-0100 ')).toBe('(801) 555-0100');
  });

  it('never shows ciphertext, of any envelope version', () => {
    expect(publicPhone('enc:v1:eyJjaXBoZXJ0ZXh0IjoiIn0')).toBeNull();
    expect(publicPhone('enc:v2:ka:AAAA')).toBeNull();
    expect(publicPhone(' enc:v3:x')).toBeNull();
  });

  it('treats empty values as no number', () => {
    expect(publicPhone('')).toBeNull();
    expect(publicPhone('   ')).toBeNull();
    expect(publicPhone(null)).toBeNull();
    expect(publicPhone(undefined)).toBeNull();
  });
});
