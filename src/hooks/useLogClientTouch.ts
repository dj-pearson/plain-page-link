/**
 * Logs that the agent called, texted or emailed a client from their record, and
 * offers to undo it (US-716). The link is never intercepted: this runs beside
 * it, and the browser knows only that the app was opened, not that anyone
 * answered, which is what the undo is for.
 */
import { useCallback } from 'react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import {
  contactName,
  useContactInteractions,
  useInvalidateSphere,
  type Contact,
} from '@/hooks/useContacts';
import { createTapGuard } from '@/lib/tapGuard';

export type TouchKind = 'call' | 'text' | 'email';

const LOGGED: Record<TouchKind, string> = {
  call: 'Call logged',
  text: 'Text logged',
  email: 'Email logged',
};

/** Shared by every link: the button and the number under Details are one tap. */
const taps = createTapGuard();
/** The last contact before each undone touch, by when the touch was. */
const beforeUndone = new Map<string, string | null>();

type TouchedClient = Pick<Contact, 'id' | 'first_name' | 'last_name' | 'last_contacted_at'>;

/**
 * Deleting the touch puts last contact back to the latest one on record. A date
 * that came from elsewhere, such as an import, is in no log, so it is put back
 * here, and only when it is later than what the log gave.
 */
async function restoreLastContact(contactId: string, touchAt: string, before: string | null) {
  beforeUndone.set(touchAt, before);
  let date = before;
  // A touch that was itself undone since is not a contact to go back to.
  while (date && beforeUndone.has(date)) date = beforeUndone.get(date) ?? null;
  if (!date) return;
  const { error } = await supabase
    .from('contacts')
    .update({ last_contacted_at: date })
    .eq('id', contactId)
    .or(`last_contacted_at.is.null,last_contacted_at.lt."${date}"`);
  if (error) throw error;
}

export function useLogClientTouch(client: TouchedClient) {
  const { logInteraction, deleteInteraction } = useContactInteractions(null);
  const invalidate = useInvalidateSphere();
  const { id, last_contacted_at: before } = client;
  const name = contactName(client);
  const { mutateAsync: log } = logInteraction;
  const { mutateAsync: remove } = deleteInteraction;

  return useCallback(
    async (kind: TouchKind) => {
      const key = `${id}:${kind}`;
      if (!taps.claim(key)) return;
      try {
        const touch = await log({ contact_id: id, kind });
        const undo = async () => {
          try {
            await remove(touch.id);
          } catch {
            toast.error('Could not undo. You can delete it under Activity.');
            return;
          }
          taps.release(key);
          try {
            await restoreLastContact(id, touch.occurred_at, before);
            toast.success(`Removed from ${name}'s activity`);
          } catch {
            toast.error('Removed, but their last contact date could not be put back.');
          }
          invalidate();
        };
        toast.success(`${LOGGED[kind]} for ${name}`, {
          duration: 10_000,
          action: { label: 'Undo', onClick: () => void undo() },
        });
      } catch {
        taps.release(key);
        toast.error(`This ${kind} was not logged. You can add it under Activity.`);
      }
    },
    [id, name, before, log, remove, invalidate]
  );
}
