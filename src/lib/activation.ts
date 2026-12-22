/**
 * Activation steps (US-701): the one step only the browser sees, and the shape
 * of the admin funnel. The other steps are recorded by database triggers
 * (supabase/migrations/20261222000701_activation_events.sql).
 */
import { supabase } from '@/integrations/supabase/client';
import { logger } from '@/lib/logger';

/** Fired on `window` once the first copy is saved, for a checklist on screen (US-723). */
export const LINK_COPIED_EVENT = 'agentbio:link-copied';

let recorded: Promise<void> | null = null;

/**
 * The agent copied the link to their page, or sent it from the share sheet.
 * Only the first one counts, and the database keeps it that way; this just
 * avoids asking again in the same visit. Never throws and is not awaited:
 * measuring must not get in the way of copying.
 */
export function recordFirstLinkCopied(): void {
  recorded ??= (async () => {
    try {
      const { error } = await supabase.rpc('record_first_link_copied');
      if (error) throw new Error(error.message);
      window.dispatchEvent(new Event(LINK_COPIED_EVENT));
    } catch (error) {
      recorded = null;
      logger.debug('The first copied link was not recorded', { error: String(error) });
    }
  })();
}

export const ACTIVATION_STEPS = [
  { id: 'signed_up', label: 'Signed up' },
  { id: 'onboarding_completed', label: 'Finished setup' },
  { id: 'profile_published', label: 'Page public' },
  { id: 'first_listing', label: 'Added a listing' },
  { id: 'first_link_copied', label: 'Copied or shared their link' },
  { id: 'first_lead', label: 'Got a lead' },
] as const;

/** A row of the activation_funnel() function. */
export interface FunnelRow {
  signup_week: string;
  step: string;
  agents: number;
  also_did_previous: number;
}

export interface FunnelStep {
  id: string;
  label: string;
  agents: number;
  /** Share of everyone who signed up; null when nobody did. */
  ofSignups: number | null;
  /** Of the agents who did the step before, the share who also did this one. */
  fromPrevious: number | null;
}

export interface FunnelCohort {
  /** Monday, `YYYY-MM-DD` (UTC). */
  week: string;
  steps: FunnelStep[];
}

const percent = (part: number, whole: number) =>
  whole > 0 ? Math.round((part / whole) * 100) : null;

function stepsOf(rows: FunnelRow[]): FunnelStep[] {
  const total = (id: string, key: 'agents' | 'also_did_previous') =>
    rows.filter((r) => r.step === id).reduce((sum, r) => sum + Number(r[key]), 0);
  const signups = total('signed_up', 'agents');
  return ACTIVATION_STEPS.map(({ id, label }, i) => ({
    id,
    label,
    agents: total(id, 'agents'),
    ofSignups: percent(total(id, 'agents'), signups),
    fromPrevious:
      i === 0
        ? null
        : percent(total(id, 'also_did_previous'), total(ACTIVATION_STEPS[i - 1].id, 'agents')),
  }));
}

/** All the weeks together, and each week, newest first. */
export function buildFunnel(rows: FunnelRow[]): { all: FunnelStep[]; weeks: FunnelCohort[] } {
  const weeks = [...new Set(rows.map((r) => r.signup_week))].sort().reverse();
  return {
    all: stepsOf(rows),
    weeks: weeks.map((week) => ({
      week,
      steps: stepsOf(rows.filter((r) => r.signup_week === week)),
    })),
  };
}
