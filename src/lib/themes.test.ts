import { describe, it, expect, afterEach } from 'vitest';
import {
  applyTheme,
  contrastForegroundHSL,
  darkenForWhiteText,
  DEFAULT_THEMES,
  hexToHSL,
  whiteContrastOnHSL,
} from './themes';

const WHITE = '0 0% 100%';
const INK = '222 47% 11%';

describe('contrastForegroundHSL (US-247)', () => {
  it('puts white on dark primaries and ink on light ones', () => {
    expect(contrastForegroundHSL('#2563eb')).toBe(WHITE);
    expect(contrastForegroundHSL('#000000')).toBe(WHITE);
    expect(contrastForegroundHSL('#1e40af')).toBe(WHITE);
    expect(contrastForegroundHSL('#ffffff')).toBe(INK);
    expect(contrastForegroundHSL('#fbbf24')).toBe(INK);
  });

  it('falls back to white for something that is not a six-digit hex', () => {
    expect(contrastForegroundHSL('rebeccapurple')).toBe(WHITE);
  });
});

describe('darkenForWhiteText (US-750)', () => {
  it.each(DEFAULT_THEMES.map((t) => [t.id, t.colors] as const))(
    'the Email and Text buttons of %s carry white text at 4.5:1',
    (_id, colors) => {
      for (const hex of [colors.secondary, colors.accent]) {
        expect(whiteContrastOnHSL(darkenForWhiteText(hex))).toBeGreaterThanOrEqual(4.5);
      }
    }
  );

  it('keeps the hue, and leaves a dark colour alone', () => {
    expect(darkenForWhiteText('#f59e0b').split(' ')[0]).toBe(hexToHSL('#f59e0b').split(' ')[0]);
    expect(darkenForWhiteText('#36433d')).toBe(hexToHSL('#36433d'));
  });

  it('measures white text as WCAG does, on the colours used before a theme loads', () => {
    expect(whiteContrastOnHSL('0 0% 0%')).toBeCloseTo(21);
    expect(whiteContrastOnHSL('0 0% 100%')).toBeCloseTo(1);
    expect(whiteContrastOnHSL('142 71% 31%')).toBeGreaterThanOrEqual(4.5);
    expect(whiteContrastOnHSL('38 92% 33%')).toBeGreaterThanOrEqual(4.5);
  });

  it('sets nothing for a colour it cannot read', () => {
    expect(darkenForWhiteText('rebeccapurple')).toBe('');
  });
});

describe('applyTheme (US-247)', () => {
  afterEach(() => document.documentElement.removeAttribute('style'));

  it('writes a foreground for the primary, which the public profile maps onto primary-foreground', () => {
    applyTheme({
      ...DEFAULT_THEMES[0],
      colors: { ...DEFAULT_THEMES[0].colors, primary: '#fde68a' },
    });
    const style = document.documentElement.style;
    expect(style.getPropertyValue('--theme-primary')).not.toBe('');
    expect(style.getPropertyValue('--theme-primary-foreground')).toBe(INK);
  });
});
