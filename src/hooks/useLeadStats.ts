import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuthStore } from '@/stores/useAuthStore';

/**
 * Lead totals from the database (US-225).
 *
 * The Leads cards and the Analytics funnel used to count whatever pages of the
 * paged lead list happened to be loaded — 50 rows, filtered by the status in
 * the URL — so the numbers changed with scrolling and filtering. lead_stats()
 * counts every lead the agent owns, optionally since a date.
 *
 * US-534: with `assignee` set ('unassigned' or a user id) it counts the leads
 * the Leads list shows under that filter instead — the caller's own leads and
 * the ones assigned to them, held by that person — so the status chips and the
 * Needs-attention badge stop describing leads the list is not showing.
 *
 * US-557: `leadType` and `search` narrow the counts the same way the list's
 * type filter and name search do. Blank or 'all' means no filter.
 *
 * US-546: `includeAssigned` also counts the leads another agent assigned to the
 * caller, as the unfiltered Leads list shows them. Analytics leaves it off: its
 * totals are the caller's own leads.
 */
export interface LeadStats {
  total: number;
  byStatus: Record<string, number>;
  bySource: { source: string; leads: number; converted: number }[];
  avgResponseMs: number | null;
  needsAttention: number;
}

interface RawLeadStats {
  total?: number;
  by_status?: Record<string, number>;
  by_source?: { source: string; leads: number; converted: number }[];
  avg_response_ms?: number | null;
  needs_attention?: number;
}

export function parseLeadStats(raw: unknown): LeadStats {
  const r = (raw ?? {}) as RawLeadStats;
  return {
    total: Number(r.total ?? 0),
    byStatus: r.by_status ?? {},
    bySource: Array.isArray(r.by_source) ? r.by_source : [],
    avgResponseMs: r.avg_response_ms == null ? null : Number(r.avg_response_ms),
    needsAttention: Number(r.needs_attention ?? 0),
  };
}

/** The database has no lead_stats() taking p_include_assigned yet. */
const NO_INCLUDE_ASSIGNED_CODES = new Set(['PGRST202', '42883']);

export const useLeadStats = ({
  since,
  slaHours = 24,
  assignee = null,
  leadType = null,
  search = null,
  includeAssigned = false,
}: {
  since?: Date;
  slaHours?: number;
  assignee?: string | null;
  leadType?: string | null;
  search?: string | null;
  includeAssigned?: boolean;
} = {}) => {
  const user = useAuthStore((s) => s.user);
  const sinceIso = since ? since.toISOString().slice(0, 10) : null;
  const type = leadType && leadType !== 'all' ? leadType : null;
  const term = search?.trim() || null;
  // An assignee filter already looks at both the caller's leads and those they hold.
  const withAssigned = includeAssigned && !assignee;

  const { data, isLoading, error } = useQuery({
    queryKey: ['lead-stats', user?.id, sinceIso, slaHours, assignee, type, term, withAssigned],
    enabled: !!user?.id,
    staleTime: 60 * 1000,
    queryFn: async () => {
      const args = {
        p_since: sinceIso ?? undefined,
        p_sla_hours: slaHours,
        p_assignee: assignee ?? undefined,
        p_lead_type: type ?? undefined,
        p_search: term ?? undefined,
      };
      let { data, error } = await supabase.rpc(
        'lead_stats',
        withAssigned ? { ...args, p_include_assigned: true } : args
      );
      // The app can go out before 20261223000546: count the caller's own leads,
      // as the page did until then, rather than nothing.
      if (error && withAssigned && NO_INCLUDE_ASSIGNED_CODES.has(error.code)) {
        ({ data, error } = await supabase.rpc('lead_stats', args));
      }
      if (error) throw error;
      return parseLeadStats(data);
    },
  });

  return { stats: data, isLoading, error };
};
