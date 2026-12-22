/**
 * Start a deal, from a client or from a lead (US-704).
 *
 * A deal belongs to a client. Starting one from a lead therefore links or
 * creates the client first, through the same code as "Add to clients"
 * (useLeadClient), and does not guess: if the person may already be a client
 * the agent says which, and if that could not be checked nothing is created.
 * The lead's own status is left alone. "Converted" is the agent's to say, and
 * it counts as a win in their numbers; a deal being started is not one.
 */
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { useAuthStore } from '@/stores/useAuthStore';
import { contactName, useContacts } from '@/hooks/useContacts';
import { useDeals, type Deal, type NewDealInput } from '@/hooks/useDeals';
import { MATCHED_ON_LABEL, matchName, useLeadClient } from '@/hooks/useLeadClient';
import { fetchOwnLead } from '@/hooks/useLeads';
import { usePlanUsage } from '@/hooks/usePlanUsage';
import { criteriaFromLead } from '@/lib/buyerCriteria';
import { dealStageLabel, sideForLead, type DealSide } from '@/lib/deals';
import { findContactsMatchingLead, type ContactMatchForLead } from '@/lib/pii';
import { UPGRADE_PATH } from '@/lib/planLimits';
import { toastSaveError } from '@/lib/planLimitToast';
import type { Lead } from '@/types/lead';
import { ClientPicker } from './ClientPicker';
import { DealForm, blankValues, toDealInput, type DealFormValues } from './DealForm';

const NEW_CLIENT = 'new';
const linkClass = 'font-medium text-blue-700 underline';

interface NewDealDialogProps {
  defaultSide: DealSide;
  clientId?: string | null;
  leadId?: string | null;
  onClose(): void;
  onCreated(side: DealSide): void;
}

export function NewDealDialog(props: NewDealDialogProps) {
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader className="text-left">
          <DialogTitle>Start a deal</DialogTitle>
          <DialogDescription>
            Only the client is needed to begin. Fill in the rest as you learn it.
          </DialogDescription>
        </DialogHeader>
        {props.leadId ? <FromLead {...props} leadId={props.leadId} /> : <FromClient {...props} />}
      </DialogContent>
    </Dialog>
  );
}

/** Says when this client already has an open deal on this side. */
function ExistingDeal({ contactId, side }: { contactId: string; side: DealSide }) {
  const { deals } = useDeals();
  const deal: Deal | undefined = deals.find((d) => d.contact_id === contactId && d.side === side);
  if (!deal) return null;
  return (
    <p className="text-sm text-foreground">
      They already have an open {side === 'buy' ? 'buying' : 'selling'} deal
      {deal.property_address && ` for ${deal.property_address}`} (
      {dealStageLabel(deal.side, deal.stage)}).{' '}
      <Link to={`/dashboard/pipeline?side=${side}&deal=${deal.id}`} className={linkClass}>
        Open it
      </Link>{' '}
      or carry on to start another.
    </p>
  );
}

function useStartDeal({ onClose, onCreated }: NewDealDialogProps) {
  const { createDeal } = useDeals();
  const { planName } = usePlanUsage();
  return async (
    values: DealFormValues,
    leadId: string | null,
    clientFor: () => Promise<string>
  ) => {
    let contactId: string;
    try {
      contactId = await clientFor();
    } catch (error) {
      // The plan's client limit answers for itself here.
      toastSaveError(error, 'Could not save the client. Please try again.', planName);
      return;
    }
    const input: NewDealInput = {
      ...toDealInput(values),
      side: values.side,
      stage: values.stage,
      contact_id: contactId,
      lead_id: leadId,
    };
    try {
      await createDeal.mutateAsync(input);
    } catch {
      toast.error('Could not start the deal. Please try again.');
      return;
    }
    toast.success('Deal started');
    onClose();
    onCreated(values.side);
  };
}

function FromClient(props: NewDealDialogProps) {
  const { contacts, isLoading } = useContacts();
  const start = useStartDeal(props);
  // The side follows what the client is down as, so wait to know it.
  if (props.clientId && isLoading) return <Loading label="Loading client" />;
  const client = contacts.find((c) => c.id === props.clientId);
  const side: DealSide =
    client?.relationship === 'active_seller'
      ? 'sell'
      : client?.relationship === 'active_buyer'
        ? 'buy'
        : props.defaultSide;

  return (
    <DealForm
      defaults={blankValues(side, client?.id)}
      isEditing={false}
      renderClient={(field) => (
        <>
          <ClientPicker value={field.value} onChange={field.onChange} error={field.error} />
          {field.value && <ExistingDeal contactId={field.value} side={field.side} />}
        </>
      )}
      onSubmit={(v) => start(v, null, async () => v.client)}
      onCancel={props.onClose}
    />
  );
}

function FromLead(props: NewDealDialogProps & { leadId: string }) {
  const userId = useAuthStore((s) => s.user?.id);
  const { leadId } = props;
  const lead = useQuery({
    queryKey: ['leads', 'for-deal', leadId],
    queryFn: () => fetchOwnLead(userId!, leadId),
    enabled: !!userId,
    // The answer decides who gets created; never take an old one.
    gcTime: 0,
  });

  if (lead.isPending) return <Loading label="Loading lead" />;
  if (lead.isError) {
    return (
      <SectionLoadError message="This lead did not load." onRetry={() => void lead.refetch()} />
    );
  }
  if (!lead.data) {
    return (
      <p className="text-sm text-foreground">
        This lead is not one of yours to start a deal from. If it was assigned to you, add the
        person to your clients first, then start the deal from there.
      </p>
    );
  }
  return <FromLoadedLead {...props} lead={lead.data} />;
}

function FromLoadedLead(props: NewDealDialogProps & { lead: Lead }) {
  const { lead } = props;
  const { existing, canLinkMore, createFromLead, linkTo } = useLeadClient(lead);
  const { contacts } = useContacts();
  const start = useStartDeal(props);
  const isClient = !!existing.data;

  const matches = useQuery({
    queryKey: ['lead-client-matches', lead.id],
    queryFn: () => findContactsMatchingLead(lead.id),
    enabled: existing.isSuccess && !isClient && !lead.contact_locked,
    gcTime: 0,
    // Not under 'contacts': adding a client mid-form must not swap the question.
    staleTime: Infinity,
  });

  if (existing.isPending) return <Loading label="Checking your clients" />;
  if (existing.isError) {
    return (
      <SectionLoadError
        message="Your clients did not load."
        onRetry={() => void existing.refetch()}
      />
    );
  }
  if (!isClient && lead.contact_locked) {
    return (
      <p className="text-sm text-foreground">
        This lead is past this month&apos;s lead allowance, so their contact details are locked and
        they cannot be made a client yet.{' '}
        <Link to={UPGRADE_PATH} className={linkClass}>
          Upgrade to unlock them
        </Link>
      </p>
    );
  }
  if (!isClient && matches.isPending) return <Loading label="Checking your clients" />;
  if (!isClient && matches.isError) {
    return (
      <SectionLoadError
        message={`We could not check whether ${lead.name} is already one of your clients.`}
        onRetry={() => void matches.refetch()}
      />
    );
  }

  const found: ContactMatchForLead[] = matches.data ?? [];
  const existingContact = contacts.find((c) => c.id === existing.data);

  const clientFor = async (choice: string): Promise<string> => {
    // Asked again now: another tab may have made the client since this opened,
    // or this may be a second try after the client was saved and the deal was not.
    const already = await existing.refetch();
    if (already) return already;
    if (choice === NEW_CLIENT) return createFromLead();
    // Where a client can hold only one lead, one already used stays where it is.
    const isTaken = !canLinkMore && found.some((m) => m.id === choice && m.lead_id);
    return isTaken ? choice : linkTo(choice);
  };

  return (
    <DealForm
      defaults={blankValues(
        sideForLead(lead.lead_type),
        existing.data ?? (found.length === 0 ? NEW_CLIENT : ''),
        sideForLead(lead.lead_type) === 'sell' ? (lead.property_address ?? '') : '',
        criteriaFromLead(lead)
      )}
      isEditing={false}
      renderClient={(field) => (
        <>
          {isClient || found.length === 0 ? (
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">Client</p>
              <p className="break-words text-foreground">
                {existingContact ? contactName(existingContact) : lead.name}
              </p>
              {!isClient && (
                <p className="text-sm text-muted-foreground">
                  Will be added to your clients with the details from this lead.
                </p>
              )}
            </div>
          ) : (
            <fieldset aria-describedby={field.error ? 'deal-match-error' : undefined}>
              <legend className="text-sm font-medium text-foreground">
                Is {lead.name} already one of your clients?
              </legend>
              {found.map((m) => (
                <ChoiceRow
                  key={m.id}
                  checked={field.value === m.id}
                  onChange={() => field.onChange(m.id)}
                >
                  Yes, {matchName(m)}{' '}
                  <span className="text-muted-foreground">({MATCHED_ON_LABEL[m.matched_on]})</span>
                </ChoiceRow>
              ))}
              <ChoiceRow
                checked={field.value === NEW_CLIENT}
                onChange={() => field.onChange(NEW_CLIENT)}
              >
                No, add {lead.name} as a new client
              </ChoiceRow>
              {field.error && (
                <p id="deal-match-error" className="text-sm text-red-600">
                  {field.error}
                </p>
              )}
            </fieldset>
          )}
          <ExistingDeal contactId={field.value} side={field.side} />
        </>
      )}
      onSubmit={(v) => start(v, lead.id, () => clientFor(v.client))}
      onCancel={props.onClose}
    />
  );
}

function ChoiceRow({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange(): void;
  children: React.ReactNode;
}) {
  return (
    <label className="flex min-h-[44px] items-center gap-3 text-sm">
      <input
        type="radio"
        name="deal-match"
        checked={checked}
        onChange={onChange}
        className="h-5 w-5 shrink-0 accent-blue-600"
      />
      <span className="min-w-0 break-words">{children}</span>
    </label>
  );
}

function Loading({ label }: { label: string }) {
  return (
    <div className="flex justify-center py-12" role="status">
      <LoadingSpinner size="lg" />
      <span className="sr-only">{label}</span>
    </div>
  );
}
