/** US-684: the score badge was a pale patch on the dark dashboard. */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import colors from 'tailwindcss/colors';
import { LEAD_SCORE_TONE_CLASSES, LeadScoreBadge } from './LeadScoreBadge';

const hex = (name: string) => {
  const [hue, step] = name.split('-');
  return (colors as unknown as Record<string, Record<string, string>>)[hue][step];
};
const luminance = (value: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(value.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(hex(a)), luminance(hex(b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('LeadScoreBadge', () => {
  it.each(['hot', 'warm', 'cold'] as const)('%s clears WCAG AA in light and dark', (tone) => {
    const find = (re: RegExp) => LEAD_SCORE_TONE_CLASSES[tone].match(re)![1];
    expect(contrast(find(/(?:^|\s)text-(\S+)/), find(/(?:^|\s)bg-(\S+)/))).toBeGreaterThanOrEqual(
      4.5
    );
    expect(contrast(find(/dark:text-(\S+)/), find(/dark:bg-(\S+)/))).toBeGreaterThanOrEqual(4.5);
  });

  it('shows the score at full strength', () => {
    render(<LeadScoreBadge score={{ priority: 'hot', score: 82 }} />);
    expect(screen.getByText('Hot')).toBeInTheDocument();
    // Fading the number took the pair below AA whatever the colours were.
    expect(screen.getByText('82').className).not.toMatch(/opacity/);
  });
});
