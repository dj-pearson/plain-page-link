/**
 * AgentBio's own look (US-161), and the theme a NEW agent starts with. Agents
 * who were here before it keep theirs, so nothing may resolve an unset or
 * unknown theme to this one: that is still 'modern' (getCurrentTheme).
 */
export const STREET_SIGN_THEME_ID = 'street-sign';

/** The browser bar on an older page. The Street Sign one is SEO_CONFIG.themeColor. */
export const CLASSIC_THEME_COLOR = '#2563eb';

/** Which of the two looks an agent's page is drawn in. */
export type ProfileLook = 'classic' | 'street-sign';

/**
 * 'street-sign' only for an agent who has that theme, by name or with their own
 * colours on top of it. Everything else, including no theme and one that cannot
 * be read, is 'classic': the page those agents had before US-161
 * (src/styles/classic-look.css).
 */
export function profileLook(theme: unknown): ProfileLook {
  let id: unknown = theme;
  if (typeof theme === 'string' && theme.trim().startsWith('{')) {
    try {
      id = (JSON.parse(theme) as { id?: unknown } | null)?.id;
    } catch {
      return 'classic';
    }
  } else if (theme && typeof theme === 'object') {
    id = (theme as { id?: unknown }).id;
  }
  return id === STREET_SIGN_THEME_ID ? 'street-sign' : 'classic';
}
