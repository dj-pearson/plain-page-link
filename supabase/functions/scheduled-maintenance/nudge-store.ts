/**
 * The setup emails' reads and writes (US-702), over the service-role client.
 * Every method throws on error: nudges.ts decides what a failure costs.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { buildNudgeEmail, type NudgeEmailConfig } from '../_shared/activation-email.ts';
import { sendEmail } from '../_shared/email.ts';
import { withoutMissingColumns, type DbError } from '../_shared/lead-storage.ts';
import { isSuppressed, type SuppressionClient } from '../_shared/marketing-unsubscribe.ts';
import { isMissingTable } from './digest-store.ts';
import type { ClaimedNudge, NudgeProfile, NudgeStore, Signup } from './nudges.ts';

const PROFILE_COLUMNS = [
  'id', 'full_name', 'notification_preferences', 'timezone', 'avatar_url', 'bio', 'theme', 'brokerage_logo',
  'service_cities', 'service_zip_codes', 'is_published', 'setup_tips_agreed_at',
];

function fail(what: string, error: { message: string; code?: string | null }): never {
  const hint = isMissingTable(error) ? ' (is a migration missing?)' : '';
  throw new Error(`${what}: ${error.message}${hint}`);
}

export function supabaseNudgeStore(
  supabase: SupabaseClient,
  config: NudgeEmailConfig,
  send: typeof sendEmail = sendEmail
): NudgeStore {
  /** 1 when the agent has any, as many as the checklist asks about. */
  const anyOf = async (table: 'listings' | 'testimonials' | 'links', userId: string) => {
    const { data, error } = await supabase.from(table).select('id').eq('user_id', userId).limit(1);
    if (error) fail(`reading ${table}`, error);
    return (data ?? []).length;
  };

  /**
   * The two steps added in US-723. A table this database does not have yet
   * leaves its step out; any other failure is one.
   */
  const orUnknown = <T>(what: string, error: { message: string; code?: string } | null, value: T): T | null => {
    if (error && isMissingTable(error)) return null;
    if (error) fail(`reading ${what}`, error);
    return value;
  };
  const clientsOf = async (userId: string) => {
    const { data, error } = await supabase
      .from('contacts').select('id').eq('user_id', userId).is('lead_id', null).limit(1);
    return orUnknown('contacts', error, (data ?? []).length);
  };
  const linkCopiedBy = async (userId: string) => {
    const { data, error } = await supabase
      .from('activation_events').select('id').eq('user_id', userId).eq('event', 'first_link_copied').limit(1);
    return orUnknown('activation_events', error, (data ?? []).length > 0);
  };

  return {
    async listSignups(from, to, afterId, limit) {
      let query = supabase
        .from('activation_events')
        .select('id, user_id, occurred_at')
        .eq('event', 'signed_up')
        .gt('occurred_at', from)
        .lte('occurred_at', to)
        .order('id', { ascending: true })
        .limit(limit);
      if (afterId) query = query.gt('id', afterId);
      const { data, error } = await query;
      if (error) fail('reading activation_events', error);
      return (data ?? []) as Signup[];
    },

    async listNudges(userIds) {
      const { data, error } = await supabase
        .from('activation_nudges')
        .select('user_id, nudge, claimed_at')
        .in('user_id', userIds);
      if (error) fail('reading activation_nudges', error);
      return (data ?? []) as ClaimedNudge[];
    },

    async listProfiles(userIds) {
      // profiles.timezone came late (20261107000433); without it, no zone.
      // Without setup_tips_agreed_at (20261224000745) nobody has agreed.
      const { result } = await withoutMissingColumns<{ data: unknown; error: DbError | null }>({
        table: 'profiles',
        columns: PROFILE_COLUMNS,
        optional: ['timezone', 'setup_tips_agreed_at'],
        run: (columns) => supabase.from('profiles').select(columns.join(', ')).in('id', userIds),
      });
      if (result.error) fail('reading profiles', result.error);
      // The checklist asks whether there is a phone or email, not what it is,
      // so the values stay in the database (the dry run promises as much).
      const withContact = new Set<string>();
      for (const column of ['phone', 'email_display']) {
        const { data, error } = await supabase.from('profiles').select('id').in('id', userIds).neq(column, '');
        if (error) fail('reading which profiles have contact details', error);
        for (const row of data ?? []) withContact.add(String(row.id));
      }
      const rows = (result.data ?? []) as Omit<NudgeProfile, 'phone' | 'email_display'>[];
      return rows.map((row) => ({ ...row, phone: withContact.has(row.id) ? 'set' : null, email_display: null }));
    },

    async listPendingDeletions(userIds) {
      const { data, error } = await supabase
        .from('account_deletion_scheduled')
        .select('user_id, cancelled, executed')
        .in('user_id', userIds);
      if (error) fail('reading account_deletion_scheduled', error);
      return new Set((data ?? []).filter((d) => !d.cancelled && !d.executed).map((d) => String(d.user_id)));
    },

    async countContent(userId) {
      const [listings, testimonials, links, clients, linkCopied] = await Promise.all([
        anyOf('listings', userId),
        anyOf('testimonials', userId),
        anyOf('links', userId),
        clientsOf(userId),
        linkCopiedBy(userId),
      ]);
      return { listings, testimonials, links, clients, linkCopied };
    },

    async reachableEmail(userId) {
      const { data, error } = await supabase.auth.admin.getUserById(userId);
      if (error) throw new Error(`reading the account: ${error.message}`);
      const user = data?.user;
      if (!user?.email || !user.email_confirmed_at) return null;
      const suppressed = await isSuppressed(supabase as unknown as SuppressionClient, user.email, config.secret);
      return suppressed ? null : user.email;
    },

    async claim(userId, nudge, step) {
      const { error } = await supabase.from('activation_nudges').insert({ user_id: userId, nudge, step });
      if (!error) return 'claimed';
      if (error.code === '23505') return 'duplicate';
      return fail('claiming the setup email', error);
    },

    send: async (message) => await send(await buildNudgeEmail(message, config)),

    async markSent(userId, nudge) {
      const { error } = await supabase
        .from('activation_nudges')
        .update({ sent_at: new Date().toISOString() })
        .eq('user_id', userId)
        .eq('nudge', nudge);
      if (error) fail('recording the sent setup email', error);
    },
  };
}
