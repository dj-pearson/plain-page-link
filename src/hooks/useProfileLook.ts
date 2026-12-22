/**
 * Puts the look of an agent's page on <html> (US-161), as data-look.
 *
 * 'classic' brings back, through styles/classic-look.css, the colours, font and
 * shadows agents' pages had before the Street Sign look. On <html> and not on
 * the page's own wrapper because the lead form and other dialogs are drawn
 * outside it. Before the first paint, so an agent's page never flashes green.
 *
 * Null leaves AgentBio's own look, for a screen that belongs to no agent.
 */
import { useLayoutEffect } from 'react';
import type { ProfileLook } from '@/lib/profileLook';
import '@/styles/classic-look.css';

export function useProfileLook(look: ProfileLook | null): void {
  useLayoutEffect(() => {
    if (!look) return;
    document.documentElement.dataset.look = look;
    return () => {
      delete document.documentElement.dataset.look;
    };
  }, [look]);
}
