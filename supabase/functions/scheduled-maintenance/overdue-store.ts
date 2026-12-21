import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { sendEmail } from '../_shared/email.ts';
import { getAgentContacts } from '../_shared/agent-contact.ts';
import { isMissingColumn } from './digest-store.ts';
import { OVERDUE_NOTIFICATION_TYPE, type OverdueStore } from './overdue.ts';

/** The overdue-lead chaser's reads and writes, over the service-role client. */
export function supabaseOverdueStore(
  supabase: SupabaseClient,
  send: OverdueStore['sendEmail'] = sendEmail
): OverdueStore {
  // Until migration 20261107000433 is applied there is no profiles.timezone:
  // every agent is emailed at once, as before, rather than the task failing.
  let hasTimezone = true;

  async function readTimeZones(userIds: string[]): Promise<Map<string, string | null>> {
    const zones = new Map<string, string | null>();
    if (!hasTimezone || userIds.length === 0) return zones;
    const { data, error } = await supabase.from('profiles').select('id, timezone').in('id', userIds);
    if (error && isMissingColumn(error)) {
      hasTimezone = false;
      return zones;
    }
    if (error) throw new Error(`reading agent time zones: ${error.message}`);
    for (const row of (data ?? []) as { id: string; timezone: string | null }[]) {
      zones.set(row.id, row.timezone ?? null);
    }
    return zones;
  }

  return {
    async listCandidates(from, to, offset, limit) {
      const { data, error } = await supabase
        .from('leads')
        .select('id, user_id, name, created_at, lead_type')
        .eq('status', 'new')
        .is('first_responded_at', null)
        .gte('created_at', from)
        .lt('created_at', to)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(offset, offset + limit - 1);
      if (error) throw new Error(`reading overdue leads: ${error.message}`);
      return data ?? [];
    },
    async listChasedLeadIds(userIds, since) {
      const ids = new Set<string>();
      const pageSize = 1000;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase
          .from('notifications')
          .select('id, data')
          .eq('type', OVERDUE_NOTIFICATION_TYPE)
          .in('user_id', userIds)
          .gte('created_at', since)
          .order('id', { ascending: true })
          .range(offset, offset + pageSize - 1);
        if (error) throw new Error(`reading chased leads: ${error.message}`);
        for (const row of data ?? []) {
          const leadId = (row.data as { lead_id?: unknown } | null)?.lead_id;
          if (typeof leadId === 'string') ids.add(leadId);
        }
        if ((data ?? []).length < pageSize) break;
      }
      return ids;
    },
    async getAgents(userIds) {
      const agents = new Map<
        string,
        { email: string | null; preferences: Record<string, unknown> | null; timeZone: string | null }
      >();
      // A failed zone read fails the chunk: emailing at 3am because the zone
      // could not be read is the thing quiet hours exist to prevent.
      const zones = await readTimeZones(userIds);
      for (const [id, c] of await getAgentContacts(supabase, userIds)) {
        agents.set(id, { email: c.email, preferences: c.notificationPreferences, timeZone: zones.get(id) ?? null });
      }
      return agents;
    },
    async listHeldChases(since) {
      const held: Awaited<ReturnType<OverdueStore['listHeldChases']>> = [];
      const pageSize = 1000;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase
          .from('notifications')
          .select('id, user_id, data')
          .eq('type', OVERDUE_NOTIFICATION_TYPE)
          .eq('data->>email_pending', 'true')
          .gte('created_at', since)
          .order('id', { ascending: true })
          .range(offset, offset + pageSize - 1);
        if (error) throw new Error(`reading held chases: ${error.message}`);
        for (const row of (data ?? []) as { id: string; user_id: string; data: unknown }[]) {
          const payload = row.data as Record<string, unknown> | null;
          if (payload && typeof payload.lead_id === 'string') {
            held.push({ notificationId: row.id, user_id: row.user_id, lead_id: payload.lead_id, data: payload });
          }
        }
        if ((data ?? []).length < pageSize) break;
      }
      return held;
    },
    async listStillWaiting(leadIds) {
      if (leadIds.length === 0) return [];
      const { data, error } = await supabase
        .from('leads')
        .select('id, user_id, name, created_at, lead_type')
        .in('id', leadIds)
        .eq('status', 'new')
        .is('first_responded_at', null);
      if (error) throw new Error(`reading held leads: ${error.message}`);
      return data ?? [];
    },
    async releaseHeld(held) {
      const rest = { ...held.data };
      delete rest.email_pending;
      // Conditional on email_pending still being set: two overlapping runs
      // cannot both own the email.
      const { data, error } = await supabase
        .from('notifications')
        .update({ data: rest })
        .eq('id', held.notificationId)
        .eq('data->>email_pending', 'true')
        .select('id');
      if (error) throw new Error(error.message);
      return (data ?? []).length > 0;
    },
    async claim(notification) {
      const { error } = await supabase.from('notifications').insert(notification);
      if (!error) return 'claimed';
      // idx_notifications_lead_overdue_once: someone already chased this lead.
      if (error.code === '23505') return 'duplicate';
      throw new Error(error.message);
    },
    sendEmail: (email) => send(email),
  };
}
