/**
 * The agent's theme on their public pages — the profile and each listing page
 * (US-275) — so moving from one to the other does not change colours.
 *
 * Moved out of FullProfilePage unchanged.
 */
import { useEffect, useState, type CSSProperties } from 'react';
import { applyTheme, clearTheme, getCurrentTheme, type ThemeConfig } from '@/lib/themes';
import { CLASSIC_THEME_COLOR, profileLook } from '@/lib/profileLook';
import { SEO_CONFIG } from '@/config/seo.config';
import { logger } from '@/lib/logger';
import { useProfileLook } from '@/hooks/useProfileLook';

/**
 * Apply `theme` (a JSON string, a preset name, or an object) and return the
 * resolved config, or null until there is one. `isAgentPage` is false once it is
 * known there is no agent here ("page not found" is ours, not theirs).
 */
export function useProfileTheme(theme: unknown, isAgentPage = true): ThemeConfig | null {
  const [activeTheme, setActiveTheme] = useState<ThemeConfig | null>(null);
  useProfileLook(isAgentPage ? profileLook(theme) : null);
  useEffect(() => clearTheme, []);

  useEffect(() => {
    if (!theme) return;
    try {
      if (typeof theme === 'string') {
        // Only parse what looks like JSON (starts with { or [).
        if (theme.trim().startsWith('{') || theme.trim().startsWith('[')) {
          setActiveTheme(JSON.parse(theme) as ThemeConfig);
          applyTheme(theme);
        } else {
          // A preset NAME, which is what the onboarding wizard stores (US-108).
          // getCurrentTheme falls back to 'modern' for an unknown name rather
          // than leaving the page unstyled.
          const preset = getCurrentTheme(theme);
          setActiveTheme(preset);
          applyTheme(JSON.stringify(preset));
        }
      } else {
        setActiveTheme(theme as ThemeConfig);
        applyTheme(JSON.stringify(theme));
      }
    } catch (e) {
      logger.error('Failed to apply profile theme', e as Error);
    }
  }, [theme]);

  return activeTheme;
}

/** The colour of the phone browser's bar on this agent's page. */
export const profileThemeColor = (theme: unknown): string =>
  profileLook(theme) === 'street-sign' ? SEO_CONFIG.themeColor : CLASSIC_THEME_COLOR;

/**
 * The <main> style of a public page. applyTheme writes only --theme-*;
 * Tailwind's bg-primary / text-primary-foreground read --primary, so they are
 * re-pointed here, on the public pages alone, to get the agent's colour rather
 * than the dashboard navy (US-247). Fallback is the 'modern' preset's #2563eb.
 */
export const PROFILE_MAIN_STYLE = {
  backgroundColor: `hsl(var(--theme-background, 217 33% 97%))`,
  color: `hsl(var(--theme-text, 222 47% 11%))`,
  '--primary': 'var(--theme-primary, 221 83% 53%)',
  '--primary-foreground': 'var(--theme-primary-foreground, 0 0% 100%)',
} as CSSProperties;
