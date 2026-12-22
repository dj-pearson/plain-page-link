/**
 * US-161: scripts/check-look.mjs, run in CI as `npm run check:look`. These hold
 * the check itself to what docs/design/STREET_SIGN.md says it catches.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- a plain Node script, without types
import { checkLook, isOldHue, lookFindings, withoutFunction } from '../scripts/check-look.mjs';

type Finding = { line: number; rule: string };
const rules = (source: string, where = 'app') =>
  (lookFindings(source, where) as Finding[]).map((f) => f.rule);

describe('check:look', () => {
  it('passes on the code as it is', () => {
    expect((checkLook() as { problems: string[] }).problems).toEqual([]);
  });

  it.each([
    ['family', '<div className="p-4 hover:bg-blue-600">'],
    ['family', '<div className="border-l-purple-300">'],
    ['gradient', '<div className="bg-gradient-to-r from-brand-600 to-brand-700">'],
    ['clip', '<h1 className="bg-clip-text text-transparent">'],
    ['side-bar', '<div className="border-l-4 border-primary">'],
    ['side-bar', '<div style="border-left: 4px solid #0b5a3c">'],
    ['gradient', "background: 'linear-gradient(135deg, red, green)'"],
    ['hex', "color: '#7c3aed'"],
    ['font', "fontFamily: 'Inter'"],
  ])('finds %s in %s', (rule, source) => {
    expect(rules(source)).toEqual([rule]);
  });

  it.each([
    'bg-brand-600 text-white',
    'border-l border-gray-200',
    'absolute inset-0 bg-gradient-to-t from-black/60 via-black/10 to-transparent',
    '// it was bg-blue-600 once',
    "color: '#0b5a3c'",
    "color: '#495850'",
  ])('leaves %s alone', (source) => {
    expect(rules(source)).toEqual([]);
  });

  it('turns the class rule round on an agent page, where blue is still blue', () => {
    expect(rules('bg-blue-600', 'agent')).toEqual([]);
    expect(rules('bg-brand-600', 'agent')).toEqual(['brand']);
  });

  it('reads emails, but not the reply that goes out in the agent’s name', () => {
    expect(rules('style="color:#1d4ed8"', 'static')).toEqual(['hex']);
    const source =
      "export function a() {\n  '#1d4ed8';\n}\nexport function b() {\n  '#7c3aed';\n}\n";
    const found = lookFindings(withoutFunction(source, 'a'), 'static') as Finding[];
    expect(found.map((f) => f.line)).toEqual([5]);
  });

  it('knows blue, purple and pink from green, amber, red and grey', () => {
    for (const hex of ['2563eb', '8b5cf6', 'ec4899', '06b6d4']) expect(isOldHue(hex)).toBe(true);
    for (const hex of ['0b5a3c', 'd9a521', 'ae2323', '141e19', '6b7280', 'ffffff'])
      expect(isOldHue(hex)).toBe(false);
  });
});
