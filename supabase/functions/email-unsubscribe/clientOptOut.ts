/**
 * Opting out of one agent's emails (US-703).
 *
 * The link names a send, never a person. The send row holds the agent and the
 * keyed hash of the address, so nothing here reads an address, and the opt-out
 * still matches if the client is deleted and added again. Errors are thrown:
 * the page must not say "unsubscribed" when nothing was stored.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';

export interface SendRow {
  user_id: string;
  email_hash: string;
  agent_email_hash: string;
  contact_id: string | null;
  lead_id: string | null;
}

export interface OptOutStore {
  send(sendId: string): Promise<SendRow | null>;
  agentName(userId: string): Promise<string | null>;
  /** Keeps the first opt-out when there is one. */
  addOptOut(row: SendRow & { method: 'link' | 'one_click' }): Promise<void>;
}

/** Whose emails the link is about, for the page. Null when the agent is gone. */
export async function unsubscribeAgentName(store: OptOutStore, sendId: string): Promise<string | null> {
  const send = await store.send(sendId);
  return send ? await store.agentName(send.user_id) : null;
}

/** A send that no longer exists belonged to a closed account: nobody is left to email. */
export async function optOutOfAgent(
  store: OptOutStore,
  sendId: string,
  method: 'link' | 'one_click'
): Promise<void> {
  const send = await store.send(sendId);
  if (send) await store.addOptOut({ ...send, method });
}

export function supabaseOptOutStore(supabase: SupabaseClient): OptOutStore {
  return {
    async send(sendId) {
      const { data, error } = await supabase
        .from('client_email_sends')
        .select('user_id, email_hash, agent_email_hash, contact_id, lead_id')
        .eq('id', sendId)
        .maybeSingle();
      if (error) throw error;
      return data as SendRow | null;
    },
    async agentName(userId) {
      const { data, error } = await supabase
        .from('profiles')
        .select('full_name, username')
        .eq('id', userId)
        .maybeSingle();
      if (error) throw error;
      return data?.full_name?.trim() || data?.username || null;
    },
    async addOptOut(row) {
      const { error } = await supabase
        .from('client_email_optouts')
        .upsert(row, { onConflict: 'user_id,email_hash', ignoreDuplicates: true });
      if (error) throw error;
    },
  };
}
