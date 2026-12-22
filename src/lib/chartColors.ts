/**
 * Lines and bars in charts (US-161). In this order: the first is the number the
 * chart is about. They differ in lightness as well as hue, so they stay apart
 * for someone who does not see red and green, and when printed. Name each one
 * in a legend or a label; colour alone is never the only sign.
 */
export const CHART_COLORS = {
  first: '#0b5a3c',
  second: '#d9a521',
  third: '#83938b',
} as const;
