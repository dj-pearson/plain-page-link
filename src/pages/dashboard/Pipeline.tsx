/**
 * The agent's open deals by stage (US-704), buyers and sellers apart.
 *
 * One list, laid out two ways: five columns where there is room for five, and
 * otherwise a list grouped by stage. A deal moves through the stage picker on
 * its card, which works the same by touch, mouse and keyboard.
 */
import { lazy, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertCircle, Plus, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { LazyModal } from '@/components/profile/LazyModal';
import { ClosedDeals } from '@/components/deals/ClosedDeals';
import {
  DEALS_LIMIT,
  dealClientName,
  isDealsUnavailable,
  useDeals,
  type Deal,
} from '@/hooks/useDeals';
import {
  DEAL_SIDES,
  DEAL_STAGES,
  dealStageLabel,
  dealTotals,
  describeDaysInStage,
  isDealSide,
  type DealSide,
} from '@/lib/deals';
import { useOpenDealTasks, type DealTask } from '@/hooks/useOpenDealTasks';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { formatDate } from '@/lib/dateFormat';
import { formatPrice } from '@/lib/format';
import { parseCalendarDate, taskDueAt, todayCalendarDate } from '@/lib/localDate';
import { cn } from '@/lib/utils';

// The dialogs hold the form (react-hook-form, zod), so they load when opened.
const loadNewDeal = () => import('@/components/deals/NewDealDialog');
const loadDealDetail = () => import('@/components/deals/DealDetailDialog');
const NewDealDialog = lazy(() => loadNewDeal().then((m) => ({ default: m.NewDealDialog })));
const DealDetailDialog = lazy(() =>
  loadDealDetail().then((m) => ({ default: m.DealDetailDialog }))
);
/** A failed prefetch is retried by the click that needs the chunk. */
const preloadNewDeal = () => void loadNewDeal().catch(() => undefined);
const preloadDealDetail = () => void loadDealDetail().catch(() => undefined);

const pickerId = (dealId: string) => `deal-stage-${dealId}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default function Pipeline() {
  const { deals, isLoading, error, refetch, moveDeal } = useDeals();
  const {
    data: tasks = [],
    isError: tasksFailed,
    refetch: refetchTasks,
  } = useOpenDealTasks(deals.length > 0);
  const [params, setParams] = useSearchParams();
  const [announcement, setAnnouncement] = useState('');
  const refocus = useRef<string | null>(null);

  // What is open lives in the URL, so a lead or a client can link straight to
  // "start a deal with this person" and Back closes a dialog.
  const sideParam = params.get('side');
  const side: DealSide = isDealSide(sideParam) ? sideParam : 'buy';
  const isStarting = params.get('new') !== null;
  const openDeal = deals.find((d) => d.id === params.get('deal'));

  // Soonest due first, so the first one found is the next.
  const nextTasks = new Map<string, DealTask>();
  for (const task of tasks) if (!nextTasks.has(task.deal_id)) nextTasks.set(task.deal_id, task);

  const show = (next: Record<string, string>, replace = false) =>
    setParams({ side, ...next }, { replace });
  const close = () => show({}, true);

  // The card moves to another group, which React draws afresh, so focus has to
  // be carried to the picker in its new place.
  useEffect(() => {
    if (!refocus.current) return;
    // Unless the agent has already gone on to something else.
    if (document.activeElement === document.body) {
      document.getElementById(pickerId(refocus.current))?.focus();
    }
    refocus.current = null;
  }, [deals]);

  // mutateAsync, not mutate's callbacks: those only run for the latest move, so
  // a second move would hide the first one's failure.
  const move = async (deal: Deal, stage: string) => {
    const name = dealClientName(deal);
    refocus.current = deal.id;
    try {
      await moveDeal.mutateAsync({ deal, stage });
      setAnnouncement(`${name} moved to ${dealStageLabel(deal.side, stage)}`);
    } catch {
      refocus.current = deal.id;
      setAnnouncement('');
      toast.error(
        `${name} was not moved and is back in ${dealStageLabel(deal.side, deal.stage)}.`,
        {
          description: 'Check your connection and try again.',
        }
      );
    }
  };

  const startButton = (label: string) => (
    <Button
      onClick={() => show({ new: '1' })}
      onPointerEnter={preloadNewDeal}
      onFocus={preloadNewDeal}
    >
      <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );

  if (error && isDealsUnavailable(error)) {
    return (
      <div className="space-y-6">
        <Heading />
        <p className="max-w-prose text-foreground">
          The pipeline is not available yet. It is on its way, and there is nothing you need to do.
          Your{' '}
          <Link to="/dashboard/leads" className="font-medium text-blue-700 underline">
            leads
          </Link>{' '}
          and{' '}
          <Link to="/dashboard/clients" className="font-medium text-blue-700 underline">
            clients
          </Link>{' '}
          work as usual.
        </p>
      </div>
    );
  }

  const isEmpty = !isLoading && !error && deals.length === 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <Heading />
        {!isEmpty && !error && <div className="shrink-0">{startButton('Start a deal')}</div>}
      </div>

      <p className="sr-only" role="status">
        {announcement}
      </p>

      {isLoading ? (
        <div className="flex justify-center py-16">
          <LoadingSpinner size="lg" />
        </div>
      ) : error ? (
        <div role="alert" className="flex flex-col items-start gap-3">
          <p className="flex items-center gap-2 font-medium text-foreground">
            <AlertCircle className="h-5 w-5 text-red-600" aria-hidden="true" />
            Your deals could not be loaded.
          </p>
          <Button variant="outline" onClick={() => void refetch()}>
            <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />
            Try again
          </Button>
        </div>
      ) : isEmpty ? (
        <div className="max-w-prose">
          <h2 className="text-lg font-semibold text-foreground">Start with one client</h2>
          <p className="mt-2 text-muted-foreground">
            Pick somebody who is buying or selling with you now, and choose the stage they are at.
            You can also open a lead or a client and choose Start a deal there. Move them along as
            things happen, and this page shows where everyone stands.
          </p>
          <div className="mt-5">{startButton('Start your first deal')}</div>
        </div>
      ) : (
        <Tabs value={side} onValueChange={(value) => setParams({ side: value }, { replace: true })}>
          <TabsList className="grid h-auto w-full grid-cols-2 sm:w-80">
            {DEAL_SIDES.map((s) => (
              <TabsTrigger key={s.value} value={s.value} className="min-h-[44px]">
                {s.label} ({deals.filter((d) => d.side === s.value).length})
              </TabsTrigger>
            ))}
          </TabsList>
          {tasksFailed && (
            <SectionLoadError
              message="The next task on each deal did not load."
              onRetry={() => void refetchTasks()}
              retryLabel="Retry loading tasks"
            />
          )}
          {DEAL_SIDES.map((s) => (
            <TabsContent key={s.value} value={s.value} className="mt-5 space-y-6">
              <Board
                side={s.value}
                deals={deals.filter((d) => d.side === s.value)}
                nextTasks={nextTasks}
                isComplete={deals.length < DEALS_LIMIT}
                onMove={(deal, stage) => void move(deal, stage)}
                onOpen={(deal) => show({ deal: deal.id })}
              />
            </TabsContent>
          ))}
        </Tabs>
      )}

      {!isLoading && !error && (
        <ClosedDeals startOpen={params.get('closed') !== null} dealId={params.get('deal')} />
      )}

      {isStarting && (
        <LazyModal onClose={close}>
          <NewDealDialog
            defaultSide={side}
            clientId={params.get('client')}
            leadId={params.get('lead')}
            onClose={close}
            onCreated={(created) => setParams({ side: created }, { replace: true })}
          />
        </LazyModal>
      )}
      {openDeal && (
        <LazyModal onClose={close}>
          <DealDetailDialog key={openDeal.id} deal={openDeal} onClose={close} />
        </LazyModal>
      )}
    </div>
  );
}

function Heading() {
  return (
    <div>
      <h1 className="text-3xl font-bold text-foreground">Pipeline</h1>
      <p className="mt-1 text-muted-foreground">
        Who you are working with, and how close each one is to closing.
      </p>
    </div>
  );
}

interface BoardProps {
  side: DealSide;
  deals: Deal[];
  /** The soonest due unfinished task, by deal. */
  nextTasks: Map<string, DealTask>;
  /** False when there are more deals than were loaded, so nothing can be added up. */
  isComplete: boolean;
  onMove(deal: Deal, stage: string): void;
  onOpen(deal: Deal): void;
}

function Board({ side, deals, nextTasks, isComplete, onMove, onOpen }: BoardProps) {
  if (deals.length === 0) {
    return (
      <p className="py-6 text-muted-foreground">
        No open deals with {side === 'buy' ? 'buyers' : 'sellers'}.
      </p>
    );
  }
  return (
    <>
      {isComplete ? (
        <Totals deals={deals} />
      ) : (
        <p className="text-sm text-muted-foreground">
          Showing your {DEALS_LIMIT} most recently moved deals. Totals are left out because there
          are more.
        </p>
      )}
      <div className="space-y-6 xl:grid xl:grid-cols-5 xl:gap-3 xl:space-y-0">
        {DEAL_STAGES[side].map((stage) => {
          const inStage = deals.filter((d) => d.stage === stage.value);
          const headingId = `stage-${side}-${stage.value}`;
          return (
            <section
              key={stage.value}
              aria-labelledby={headingId}
              // An empty stage is a gap worth seeing in a row of columns, and
              // only something to scroll past in a list.
              className={cn('min-w-0', inStage.length === 0 && 'hidden xl:block')}
            >
              <h2
                id={headingId}
                className="flex items-baseline justify-between gap-2 border-b border-border pb-2 text-sm font-semibold text-foreground"
              >
                {stage.label}
                <span className="font-normal text-muted-foreground">
                  <span className="sr-only">, </span>
                  {inStage.length}
                  <span className="sr-only"> {inStage.length === 1 ? 'deal' : 'deals'}</span>
                </span>
              </h2>
              <ul className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
                {inStage.map((deal) => (
                  <DealCard
                    key={deal.id}
                    deal={deal}
                    nextTask={nextTasks.get(deal.id)}
                    onMove={onMove}
                    onOpen={onOpen}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}

function Totals({ deals }: { deals: Deal[] }) {
  const t = dealTotals(deals);
  const of = (n: number) => (n === t.count ? '' : ` from ${n} of ${plural(t.count, 'deal')}`);
  if (t.priced === 0 && t.withCommission === 0) return null;
  return (
    <dl className="flex flex-col gap-x-10 gap-y-3 sm:flex-row">
      {t.priced > 0 && (
        <div>
          <dt className="text-sm text-muted-foreground">Expected price{of(t.priced)}</dt>
          <dd className="text-xl font-semibold text-foreground">{formatPrice(t.price)}</dd>
        </div>
      )}
      {t.withCommission > 0 && (
        <div>
          <dt className="text-sm text-muted-foreground">
            Estimated commission before splits{of(t.withCommission)}
          </dt>
          <dd className="text-xl font-semibold text-foreground">{formatPrice(t.commission)}</dd>
        </div>
      )}
    </dl>
  );
}

function DealCard({
  deal,
  nextTask,
  onMove,
  onOpen,
}: {
  deal: Deal;
  nextTask: DealTask | undefined;
  onMove(deal: Deal, stage: string): void;
  onOpen(deal: Deal): void;
}) {
  const name = dealClientName(deal);
  const closes = deal.expected_close_date ? parseCalendarDate(deal.expected_close_date) : null;
  const isPast = !!deal.expected_close_date && deal.expected_close_date < todayCalendarDate();
  const stages = DEAL_STAGES[deal.side as DealSide];
  const taskDue = taskDueAt(nextTask?.task_due_date);

  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card p-3">
      <button
        type="button"
        onClick={() => onOpen(deal)}
        onPointerEnter={preloadDealDetail}
        onFocus={preloadDealDetail}
        aria-label={`Open deal with ${name}`}
        className="min-h-[44px] rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="block break-words font-medium text-foreground underline-offset-4 hover:underline">
          {name}
        </span>
        <span className="block break-words text-sm text-muted-foreground">
          {deal.property_address ?? 'No property yet'}
        </span>
      </button>
      {(deal.expected_price !== null || closes) && (
        <p className="flex flex-wrap gap-x-3 text-sm">
          {deal.expected_price !== null && (
            <span className="font-medium text-foreground">{formatPrice(deal.expected_price)}</span>
          )}
          {closes && (
            <span className={isPast ? 'text-amber-800' : 'text-muted-foreground'}>
              {isPast ? 'Was due to close' : 'Closes'} {formatDate(closes, 'MMM d, yyyy')}
            </span>
          )}
        </p>
      )}
      {nextTask && (
        <p className="mb-0 break-words text-sm text-foreground">
          Next: {nextTask.title || 'Follow up'}
          {taskDue && (
            <span className={taskDue < new Date() ? 'text-red-700' : 'text-muted-foreground'}>
              {taskDue < new Date() ? ', was due ' : ', due '}
              {formatDate(taskDue, 'MMM d')}
            </span>
          )}
        </p>
      )}
      <p className="mb-0 text-sm text-muted-foreground">
        {describeDaysInStage(deal.stage_changed_at)}
      </p>
      <Select value={deal.stage} onValueChange={(stage) => onMove(deal, stage)}>
        <SelectTrigger
          id={pickerId(deal.id)}
          aria-label={`Stage for ${name}`}
          className="mt-auto min-h-[44px]"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {stages.map((s) => (
            <SelectItem key={s.value} value={s.value} className="min-h-[44px]">
              {s.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </li>
  );
}
