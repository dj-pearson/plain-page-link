/**
 * Merging two client records that turn out to be one person (US-681).
 *
 * merge_contacts() does all of it in one database transaction, or none: it
 * moves what points at the removed record, applies the agent's choices, carries
 * an opt-out over, and deletes the duplicate.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useInvalidateSphere, type Contact } from '@/hooks/useContacts';
import { errorHandler } from '@/lib/errorHandler';
import { indexOwnContacts } from '@/lib/pii';

/** What merge_contacts() can take from the record being removed. */
export type MergeField =
  | 'name'
  | 'email'
  | 'phone'
  | 'relationship'
  | 'preferred_contact'
  | 'address'
  | 'occupation'
  | 'employer'
  | 'referred_by'
  | 'referred_by_contact_id'
  | 'source'
  | 'touch_frequency_days';

const text = (value: string | number | null | undefined) => String(value ?? '').trim();

export function addressLine(c: Pick<Contact, 'address' | 'city' | 'state' | 'zip_code'>): string {
  const region = [text(c.state), text(c.zip_code)].filter(Boolean).join(' ');
  return [text(c.address), text(c.city), region].filter(Boolean).join(', ');
}

const valueOf = (c: Contact, field: MergeField): string => {
  if (field === 'name') return [text(c.first_name), text(c.last_name)].filter(Boolean).join(' ');
  if (field === 'address') return addressLine(c);
  if (field === 'touch_frequency_days' && c.touch_never) return 'never';
  return text(c[field]);
};

const comparable = (field: MergeField, value: string): string =>
  field === 'phone' ? value.replace(/\D/g, '') || value : value.toLowerCase();

const FIELDS: MergeField[] = [
  'name',
  'email',
  'phone',
  'relationship',
  'address',
  'preferred_contact',
  'touch_frequency_days',
  'occupation',
  'employer',
  'referred_by',
  'referred_by_contact_id',
  'source',
];

export interface MergeChoice {
  field: MergeField;
  kept: string;
  removed: string;
}

/** The fields where both records say something, and not the same thing. */
export function mergeChoices(keep: Contact, remove: Contact): MergeChoice[] {
  // One of the two having referred the other says nothing once they are one.
  const isSelf = (field: MergeField, value: string) =>
    field === 'referred_by_contact_id' && [keep.id, remove.id].includes(value);
  return FIELDS.map((field) => ({
    field,
    kept: valueOf(keep, field),
    removed: valueOf(remove, field),
  })).filter(
    ({ field, kept, removed }) =>
      kept &&
      removed &&
      !isSelf(field, kept) &&
      !isSelf(field, removed) &&
      comparable(field, kept) !== comparable(field, removed)
  );
}

/** The database words its own refusals (DETAIL merge_*); anything else is ours to word. */
export function mergeErrorMessage(error: unknown): string {
  const e = (error ?? {}) as { code?: unknown; details?: unknown; message?: unknown };
  // The app can go out before its migration.
  if (e.code === 'PGRST202' || e.code === '42883') {
    return 'Merging clients is not available yet. Nothing was changed.';
  }
  if (typeof e.details === 'string' && e.details.startsWith('merge_') && e.message) {
    return String(e.message);
  }
  return 'Could not merge these records. Nothing was changed. Please try again.';
}

const notReady = (error: unknown) =>
  (error as { details?: unknown } | null)?.details === 'merge_not_ready';

export function useMergeContacts() {
  const queryClient = useQueryClient();
  const invalidateSphere = useInvalidateSphere();

  return useMutation({
    mutationFn: async (input: { keepId: string; removeId: string; take: MergeField[] }) => {
      const merge = () =>
        supabase.rpc('merge_contacts', {
          p_keep_id: input.keepId,
          p_remove_id: input.removeId,
          p_take: input.take,
        });
      let { data, error } = await merge();
      if (notReady(error)) {
        // One of the addresses has no fingerprint yet, so opt-outs cannot be
        // compared. Have them made, and ask once more.
        await indexOwnContacts(input.keepId);
        await indexOwnContacts(input.removeId);
        ({ data, error } = await merge());
      }
      if (error) throw error;
      return data as unknown as { opted_out: boolean };
    },
    onSuccess: (_data, { keepId }) => {
      invalidateSphere();
      for (const key of ['contact-interactions', 'client-consent', 'deals']) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      // Its email or phone may have come from the other record.
      void indexOwnContacts(keepId);
    },
    onError: (error) => {
      if (notReady(error)) return;
      errorHandler.captureException(error as Error, {
        action: 'merge_contacts',
        component: 'useMergeContacts',
      });
    },
  });
}
