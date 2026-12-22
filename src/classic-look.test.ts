/**
 * An agent who had a page before "Street Sign" (US-161) keeps the page they had.
 *
 * The app's palette, font, corner and shadows changed underneath every page.
 * styles/classic-look.css sets each of them back for an agent on any older
 * theme, or none. These tests hold that file to the values of the day before:
 * Tailwind's own numbers, and the tokens index.css had. A component on an
 * agent's page that starts using a colour family the file does not restore
 * would turn green for people who never asked for it, so that is checked too.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import colors from 'tailwindcss/colors';
import { DEFAULT_THEMES, getCurrentTheme } from '@/lib/themes';
import { STREET_SIGN_THEME_ID, profileLook } from '@/lib/profileLook';

const SRC = join(process.cwd(), 'src');
const css = readFileSync(join(SRC, 'styles', 'classic-look.css'), 'utf8');
const block = css.slice(css.indexOf("[data-look='classic'] {"), css.indexOf('\n}\n'));
const value = (name: string) => new RegExp(`\\n  ${name}: ([^;]+);`).exec(block)?.[1];

const STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
const triplet = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(' ');
const FAMILIES = [
  'gray', 'slate', 'blue', 'indigo', 'sky', 'purple', 'pink',
  'green', 'emerald', 'yellow', 'amber', 'orange', 'red',
] as const; // prettier-ignore

/** Every file an agent's public pages reach, by following imports. */
function publicTree(): string[] {
  const seen = new Set<string>();
  const queue = ['FullProfilePage', 'ListingPage', 'SubmitReview', 'OpenHouseSignIn'].map((p) =>
    join(SRC, 'pages', 'public', `${p}.tsx`)
  );
  const find = (base: string) =>
    [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')].find(
      (f) => /\.tsx?$/.test(f) && existsSync(f)
    );
  while (queue.length) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    for (const [, spec] of source.matchAll(
      /(?:from|import\(|import)\s*['"]((?:@\/|\.)[^'"]+)['"]/g
    )) {
      const target = find(
        spec.startsWith('@/') ? join(SRC, spec.slice(2)) : resolve(dirname(file), spec)
      );
      if (target) queue.push(target);
    }
  }
  return [...seen];
}

describe('who gets which look', () => {
  it.each([
    null, undefined, '', 'default', 'modern', 'something-removed', '{"id":"custom","colors":{}}',
    '{"primary":"#123456"}', '{broken', { id: 'modern' },
    ...DEFAULT_THEMES.map((t) => t.id).filter((id) => id !== STREET_SIGN_THEME_ID),
  ])('theme %j keeps the page it had', (theme) => {
    expect(profileLook(theme)).toBe('classic');
  }); // prettier-ignore

  it('only the street-sign theme, by name or saved with its own colours, is the new look', () => {
    expect(profileLook('street-sign')).toBe('street-sign');
    expect(profileLook('{"id":"street-sign","colors":{"primary":"#000000"}}')).toBe('street-sign');
  });

  it('an unset or unknown theme still resolves to Modern', () => {
    expect(getCurrentTheme().id).toBe('modern');
    expect(getCurrentTheme('default').id).toBe('modern');
    expect(getCurrentTheme('gone').id).toBe('modern');
  });
});

describe('styles/classic-look.css', () => {
  it.each(FAMILIES)('sets %s back to the colours it had', (name) => {
    for (const step of STEPS) {
      expect(value(`--${name}-${step}`), `${name}-${step}`).toBe(triplet(colors[name][step]));
    }
  });

  it('sets the tokens, corner, font and weights back', () => {
    expect({
      background: value('--background'),
      foreground: value('--foreground'),
      primary: value('--primary'),
      muted: value('--muted'),
      mutedForeground: value('--muted-foreground'),
      border: value('--border'),
      input: value('--input'),
      ring: value('--ring'),
      radius: value('--radius'),
      body: value('--font-body'),
      heading: value('--font-heading'),
      semibold: value('--weight-semibold'),
      bold: value('--weight-bold'),
      shadow: value('--shadow'),
    }).toEqual({
      background: '0 0% 100%',
      foreground: '222.2 84% 4.9%',
      primary: '222.2 47.4% 11.2%',
      muted: '210 40% 96.1%',
      mutedForeground: '215.4 16.3% 43%',
      border: '214.3 31.8% 91.4%',
      input: '214.3 20% 56%',
      ring: '222.2 84% 4.9%',
      radius: '0.5rem',
      body: "'Inter', sans-serif",
      heading: "'Inter', sans-serif",
      semibold: '600',
      bold: '700',
      shadow: '0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)',
    });
  });

  it('covers every token :root sets', () => {
    const index = readFileSync(join(SRC, 'index.css'), 'utf8');
    const root = index.slice(index.indexOf('  :root {'), index.indexOf('  .dark {'));
    const tokens = [...root.matchAll(/\n    (--[a-z-]+): /g)].map((m) => m[1]);
    expect(tokens.length).toBeGreaterThan(20);
    expect(tokens.filter((t) => value(t) === undefined)).toEqual([]);
  });

  it("covers every colour family an agent's page uses, and brand-* is not one of them", () => {
    const files = publicTree();
    expect(files.length).toBeGreaterThan(100);
    const used = new Set<string>();
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const [, name] of source.matchAll(
        /\b(?:bg|text|border|ring|from|via|to|fill|stroke|divide|placeholder|outline|decoration|shadow|accent|caret)(?:-[trblxy])?-([a-z]+)-(?:50|[1-9]00|950)\b/g
      )) {
        used.add(name);
      }
    }
    expect([...used].filter((n) => !(FAMILIES as readonly string[]).includes(n))).toEqual([]);
  });
});
