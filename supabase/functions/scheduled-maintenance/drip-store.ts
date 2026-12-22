/**
 * The free-tool follow-ups' reads and writes (US-126), over the service-role
 * client. Every method throws on error.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { sendEmail } from '../_shared/email.ts';
import { buildDripEmail, DRIPS, type DripConfig } from '../_shared/free-tool-drip.ts';
import { isSuppressed, type SuppressionClient } from '../_shared/marketing-unsubscribe.ts';
import type { DripReads, DripStore } from './drips.ts';

function check(what: string, error: { message: string } | null): void {
  if (error) throw new Error(`${what}: ${error.message}`);
}

/** `addresses: false` is the dry run's: it counts and must not read an address. */
export function supabaseDripReads(db: SupabaseClient, { addresses }: { addresses: boolean }): DripReads {
  return {
    async listCaptures(list, since, afterId, limit) {
      const { captures } = DRIPS[list];
      let query = db
        .from(captures)
        .select(`id, created_at, email_sequence_completed${addresses ? ', email' : ''}`)
        .gt('created_at', since)
        .order('id', { ascending: true })
        .limit(limit);
      if (afterId) query = query.gt('id', afterId);
      const { data, error } = await query;
      check(`reading ${captures}`, error);
      const rows = (data ?? []) as unknown as {
        id: string;
        created_at: string;
        email_sequence_completed: boolean | null;
        email?: string;
      }[];
      return rows.map((r) => ({
        id: r.id,
        created_at: r.created_at,
        completed: r.email_sequence_completed === true,
        email: r.email ?? null,
      }));
    },

    async listSent(list, captureIds) {
      const { sequences } = DRIPS[list];
      const { data, error } = await db
        .from(sequences)
        .select('email_capture_id, sequence_number, sent_at')
        .in('email_capture_id', captureIds)
        .not('sent_at', 'is', null);
      check(`reading ${sequences}`, error);
      return (data ?? []).map((r) => ({
        captureId: String(r.email_capture_id),
        number: Number(r.sequence_number),
        sentAt: String(r.sent_at),
      }));
    },
  };
}

export function supabaseDripStore(
  db: SupabaseClient,
  config: DripConfig,
  send: typeof sendEmail = sendEmail
): DripStore {
  return {
    ...supabaseDripReads(db, { addresses: true }),

    async mayEmail(email) {
      return !(await isSuppressed(db as unknown as SuppressionClient, email, config.secret));
    },

    async prepare(list, number, captureId, email) {
      const columns = list === 'bio' ? 'first_name, market, instagram_bio_analyses(overall_score)' : 'first_name';
      const { data, error } = await db.from(DRIPS[list].captures).select(columns).eq('id', captureId).single();
      check('reading the capture', error);
      const row = data as unknown as {
        first_name: string | null;
        market?: string | null;
        instagram_bio_analyses?: { overall_score: number | null } | null;
      };
      return await buildDripEmail(
        list,
        number,
        {
          captureId,
          email,
          firstName: row.first_name,
          market: row.market,
          score: row.instagram_bio_analyses?.overall_score,
        },
        config
      );
    },

    async claim(list, captureId, number, subject) {
      // A capture can have two rows for one email (the insert trigger's and the
      // bio function's); this takes both.
      const { data, error } = await db
        .from(DRIPS[list].sequences)
        .update({ sent_at: new Date().toISOString(), email_subject: subject })
        .eq('email_capture_id', captureId)
        .eq('sequence_number', number)
        .is('sent_at', null)
        .select('id');
      check('claiming the follow-up', error);
      return (data ?? []).length > 0 ? 'claimed' : 'taken';
    },

    send,

    async finish(list, captureId) {
      const { error } = await db.from(DRIPS[list].captures).update({ email_sequence_completed: true }).eq('id', captureId);
      check('ending the series', error);
    },
  };
}
