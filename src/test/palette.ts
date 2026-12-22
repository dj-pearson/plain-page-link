/** The Street Sign colours as index.css sets them, and WCAG's contrast sum. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(process.cwd(), 'src', 'index.css'), 'utf8');

const SCALE: Record<string, string> = {
  gray: 'neutral',
  slate: 'neutral',
  green: 'brand',
  emerald: 'brand',
  blue: 'brand',
  amber: 'warn',
  yellow: 'warn',
  orange: 'warn',
  red: 'bad',
};

export type Rgb = [number, number, number];

/** What `bg-<name>` is on the app's own pages: look('gray-900'), look('white'). */
export function look(name: string): Rgb {
  if (name === 'white') return [255, 255, 255];
  const [family, step] = name.split('-');
  const found = new RegExp(`--${SCALE[family] ?? family}-${step}: (\\d+) (\\d+) (\\d+);`).exec(css);
  if (!found) throw new Error(`${name} is not a colour in index.css`);
  return [Number(found[1]), Number(found[2]), Number(found[3])];
}

/** A shadcn token, `H S% L%`, from the light or the dark block. */
export function token(theme: ':root' | '.dark', name: string): Rgb {
  const start = css.indexOf(`${theme} {`);
  const block = css.slice(start, css.indexOf('\n  }', start));
  const m = new RegExp(`--${name}:\\s*([\\d.]+)\\s+([\\d.]+)%\\s+([\\d.]+)%;`).exec(block);
  if (!m) throw new Error(`--${name} not found in ${theme}`);
  const [h, s, l] = [Number(m[1]), Number(m[2]) / 100, Number(m[3]) / 100];
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [f(0), f(8), f(4)];
}

const luminance = (rgb: Rgb) => {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
