/**
 * US-684: a coloured pill needs a dark pair.
 *
 * `bg-red-100 text-red-700` with nothing for dark mode is a pale patch on the
 * dark dashboard. This flags any class string on a dashboard page that sets a
 * light tint and its own text colour without a `dark:bg-`. A tint with no text
 * colour of its own (an icon's circle, a loading block) is not a pill. Prefer a
 * shared tone map: LEAD_STATUS_TONE_CLASSES, LEAD_SCORE_TONE_CLASSES.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const PAGES = join(process.cwd(), 'src/pages/dashboard');
const TINT = /(?:^|\s)bg-[a-z]+-100(?=\s|$)/;
const TEXT = /(?:^|\s)text-[a-z]+-[6-9]\d\d(?=\s|$)/;

const lightOnlyPills = (source: string): string[] =>
  [...source.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`/g)]
    .map((m) => m[1] ?? m[2] ?? m[3])
    .filter((s) => TINT.test(s) && TEXT.test(s) && !/(?:^|\s)dark:bg-/.test(s));

describe('coloured pills on dashboard pages', () => {
  it('catches the classes this was written for', () => {
    expect(lightOnlyPills(`className: 'bg-red-100 text-red-700 border-red-200',`)).toHaveLength(1);
    expect(lightOnlyPills(`<Badge className="px-1 bg-blue-100 text-blue-800">`)).toHaveLength(1);
    expect(lightOnlyPills(`'bg-red-100 text-red-800 dark:bg-red-950'`)).toEqual([]);
    expect(lightOnlyPills(`<div className="rounded-full bg-red-100 mb-3">`)).toEqual([]);
  });

  const files = readdirSync(PAGES, { recursive: true, encoding: 'utf8' }).filter(
    (f) => f.endsWith('.tsx') && !f.includes('.test.')
  );
  it.each(files)('%s has a dark pair for each', (file) => {
    expect(lightOnlyPills(readFileSync(join(PAGES, file), 'utf8'))).toEqual([]);
  });
});
