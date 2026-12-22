/**
 * Merge another client record into the one that is open (US-681).
 *
 * First which record, then what is different about them and what happens. The
 * open record is the one kept; its values win unless the agent says otherwise.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { ClientPicker } from '@/components/deals/ClientPicker';
import {
  contactName,
  relationshipLabel,
  useContact,
  useContacts,
  type Contact,
} from '@/hooks/useContacts';
import {
  mergeChoices,
  mergeErrorMessage,
  useMergeContacts,
  type MergeField,
} from '@/hooks/useMergeContacts';
import { TOUCH_FREQUENCIES } from '@/lib/keyDates';
import { findContactsMatchingDetails } from '@/lib/pii';

interface MergeClientsDialogProps {
  contact: Contact;
  open: boolean;
  onOpenChange(open: boolean): void;
}

const LABELS: Record<MergeField, string> = {
  name: 'Name',
  email: 'Email',
  phone: 'Phone',
  relationship: 'Relationship',
  preferred_contact: 'Prefers',
  address: 'Address',
  occupation: 'Occupation',
  employer: 'Employer',
  referred_by: 'Referred by',
  referred_by_contact_id: 'Client who referred them',
  source: 'Source',
  touch_frequency_days: 'Check in',
};

const PREFERS: Record<string, string> = { call: 'A call', text: 'A text', email: 'An email' };

function shown(field: MergeField, value: string): string {
  if (field === 'relationship') return relationshipLabel(value);
  if (field === 'preferred_contact') return PREFERS[value] ?? value;
  if (field === 'touch_frequency_days') {
    if (value === 'never') return 'Never remind me';
    return TOUCH_FREQUENCIES.find((f) => String(f.value) === value)?.label ?? `Every ${value} days`;
  }
  return value;
}

export function MergeClientsDialog({ contact, open, onOpenChange }: MergeClientsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Merge another record into {contactName(contact)}</DialogTitle>
          <DialogDescription>
            For one person who is in your clients twice. This record is kept, and the other
            one&apos;s history moves into it.
          </DialogDescription>
        </DialogHeader>
        {/* Unmounts when closed, so every open starts from the first step. */}
        <MergeSteps contact={contact} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function MergeSteps({ contact, onClose }: { contact: Contact; onClose(): void }) {
  const [otherId, setOtherId] = useState('');
  const other = useContact(otherId || null);

  if (!otherId) return <ChooseRecord contact={contact} onChoose={setOtherId} onClose={onClose} />;
  if (other.isError) {
    return (
      <SectionLoadError message="That record did not load." onRetry={() => void other.refetch()} />
    );
  }
  if (other.isPending) {
    return (
      <p role="status" className="py-8 text-center text-sm text-muted-foreground">
        Comparing the two records…
      </p>
    );
  }
  if (!other.data) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-foreground">That record no longer exists.</p>
        <Button variant="outline" onClick={() => setOtherId('')}>
          Choose another
        </Button>
      </div>
    );
  }
  return (
    <Compare
      keep={contact}
      remove={other.data}
      onBack={() => setOtherId('')}
      onRetry={() => void other.refetch()}
      onClose={onClose}
    />
  );
}

function ChooseRecord({
  contact,
  onChoose,
  onClose,
}: {
  contact: Contact;
  onChoose(id: string): void;
  onClose(): void;
}) {
  // A shortcut to the likely one. Without it the agent still has the search.
  const { data: likely = [] } = useQuery({
    queryKey: ['contacts', 'like', contact.id],
    queryFn: () =>
      findContactsMatchingDetails({
        email: contact.email,
        phone: contact.phone,
        excludeContactId: contact.id,
      }),
    enabled: !!(contact.email || contact.phone),
    retry: false,
  });

  return (
    <div className="space-y-5">
      {likely.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium text-foreground">Same email or phone number</p>
          <ul className="space-y-2">
            {likely.map((m) => (
              <li key={m.id}>
                <Button
                  variant="outline"
                  className="min-h-[44px] w-full justify-start"
                  onClick={() => onChoose(m.id)}
                >
                  <span className="truncate">{contactName(m)}</span>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <ClientPicker
        value=""
        onChange={onChoose}
        label="Find the other record"
        exclude={contact.id}
      />
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
      </DialogFooter>
    </div>
  );
}

function Compare({
  keep,
  remove,
  onBack,
  onRetry,
  onClose,
}: {
  keep: Contact;
  remove: Contact;
  onBack(): void;
  onRetry(): void;
  onClose(): void;
}) {
  const [take, setTake] = useState<MergeField[]>([]);
  const merge = useMergeContacts();
  const { contacts } = useContacts();
  const describe = (field: MergeField, value: string) => {
    if (field !== 'referred_by_contact_id') return shown(field, value);
    const referrer = contacts.find((c) => c.id === value);
    return referrer ? contactName(referrer) : 'Another of your clients';
  };

  // An address that could not be read cannot be compared, and one of the two
  // would be dropped without the agent having seen it.
  const unread = keep.detailsUnread ?? remove.detailsUnread;
  if (unread) {
    return (
      <div className="space-y-4">
        {unread === 'locked' ? (
          <p className="text-sm text-foreground">
            One of these records came from a lead over your plan&apos;s monthly limit, so its email
            and phone are locked and cannot be compared. Upgrade, or wait for the lead to unlock,
            then merge them.
          </p>
        ) : (
          <SectionLoadError
            message="The email and phone on these records did not load, so they cannot be compared."
            onRetry={onRetry}
          />
        )}
        <Button variant="outline" onClick={onBack}>
          Choose another
        </Button>
      </div>
    );
  }

  const choices = mergeChoices(keep, remove);
  const choose = (field: MergeField, fromRemoved: boolean) =>
    setTake((now) => [...now.filter((f) => f !== field), ...(fromRemoved ? [field] : [])]);

  const handleMerge = async () => {
    try {
      const { opted_out: optedOut } = await merge.mutateAsync({
        keepId: keep.id,
        removeId: remove.id,
        take,
      });
      toast.success(
        `The two records are now one`,
        optedOut
          ? { description: 'They had asked you to stop marketing email, and that still applies.' }
          : undefined
      );
      onClose();
    } catch (error) {
      toast.error(mergeErrorMessage(error));
    }
  };

  return (
    <div className="space-y-5">
      {choices.length > 0 ? (
        <div className="space-y-4">
          <p className="text-sm text-foreground">
            The two records differ here. Choose what to keep.
          </p>
          {choices.map(({ field, kept, removed }) => (
            <fieldset key={field} className="min-w-0">
              <legend className="text-sm font-medium text-foreground">{LABELS[field]}</legend>
              {[
                { value: kept, from: 'this record', fromRemoved: false },
                { value: removed, from: 'the other record', fromRemoved: true },
              ].map((option) => (
                <label key={option.from} className="flex min-h-[44px] items-center gap-3 text-sm">
                  <input
                    type="radio"
                    name={`merge-${field}`}
                    checked={take.includes(field) === option.fromRemoved}
                    onChange={() => choose(field, option.fromRemoved)}
                    className="h-5 w-5 shrink-0 accent-blue-600"
                  />
                  <span className="min-w-0 break-words text-foreground">
                    {describe(field, option.value)}{' '}
                    <span className="text-muted-foreground">({option.from})</span>
                  </span>
                </label>
              ))}
            </fieldset>
          ))}
        </div>
      ) : (
        <p className="text-sm text-foreground">
          Nothing on {contactName(remove)}&apos;s record disagrees with this one.
        </p>
      )}

      <div className="max-w-prose space-y-2 text-sm text-foreground">
        <p>
          Key dates, activity, deals, referrals and email history from the other record move to this
          one. Family, tags, interests and notes from both are kept, and so is any request to stop
          marketing email.
        </p>
        {keep.lead_id && remove.lead_id && keep.lead_id !== remove.lead_id && (
          <p>
            Each record came from its own lead. This client stays linked to the lead on this record;
            the other lead stays in your leads.
          </p>
        )}
        <p className="font-medium">The other record is then deleted. This cannot be undone.</p>
      </div>

      <DialogFooter className="gap-2 sm:gap-0">
        <Button variant="outline" onClick={onBack} disabled={merge.isPending}>
          Back
        </Button>
        <Button
          className="bg-red-600 hover:bg-red-700"
          onClick={() => void handleMerge()}
          disabled={merge.isPending}
        >
          {merge.isPending ? 'Merging…' : 'Merge and delete the other'}
        </Button>
      </DialogFooter>
    </div>
  );
}
