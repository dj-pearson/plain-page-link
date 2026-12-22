/**
 * The Street Sign palette reads at WCAG AA, in light and in dark (US-161).
 * Measured from index.css, so an edited value is checked and not trusted.
 */
import { describe, expect, it } from 'vitest';
import { contrast, look, token } from '@/test/palette';

const TEXT = 4.5;
const EDGE = 3;

describe.each([':root', '.dark'] as const)('%s', (theme) => {
  it.each([
    ['foreground', 'background'],
    ['card-foreground', 'card'],
    ['popover-foreground', 'popover'],
    ['primary-foreground', 'primary'],
    ['secondary-foreground', 'secondary'],
    ['accent-foreground', 'accent'],
    ['destructive-foreground', 'destructive'],
    ['muted-foreground', 'background'],
    ['muted-foreground', 'card'],
    ['muted-foreground', 'muted'],
    ['muted-foreground', 'secondary'],
    ['primary', 'background'],
    ['primary', 'card'],
    ['primary', 'muted'],
    ['destructive', 'card'],
  ])('%s is readable on %s', (fg, bg) => {
    expect(contrast(token(theme, fg), token(theme, bg))).toBeGreaterThanOrEqual(TEXT);
  });

  it.each(['background', 'card', 'muted'])('a field edge and the focus ring show on %s', (bg) => {
    expect(contrast(token(theme, 'input'), token(theme, bg))).toBeGreaterThanOrEqual(EDGE);
    expect(contrast(token(theme, 'ring'), token(theme, bg))).toBeGreaterThanOrEqual(EDGE);
  });
});

describe('the scales, as the class names use them', () => {
  it.each([
    ['gray-500', 'white'], ['gray-500', 'gray-50'], ['gray-600', 'gray-100'], ['gray-700', 'gray-200'],
    ['brand-600', 'white'], ['brand-600', 'gray-50'], ['brand-600', 'brand-50'], ['brand-600', 'brand-100'],
    ['brand-700', 'brand-100'], ['white', 'brand-500'], ['white', 'brand-600'], ['brand-100', 'brand-600'],
    ['amber-600', 'white'], ['amber-600', 'amber-50'], ['amber-700', 'amber-100'], ['amber-900', 'amber-200'],
    ['white', 'amber-600'], ['red-600', 'white'], ['red-600', 'red-50'], ['red-700', 'red-100'],
    ['white', 'red-500'], ['white', 'red-600'],
    ['gray-300', 'gray-900'], ['gray-400', 'gray-900'], ['brand-300', 'brand-950'], ['amber-200', 'amber-950'], ['red-300', 'red-950'],
  ])('%s is readable on %s', (fg, bg) => {
    expect(contrast(look(fg), look(bg))).toBeGreaterThanOrEqual(TEXT);
  }); // prettier-ignore
});
