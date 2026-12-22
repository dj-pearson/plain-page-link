/**
 * Where the agent's deals stand, on the dashboard (US-718): how many are open,
 * what should close this month, what has gone quiet, and the year so far.
 *
 * Renders nothing for an agent with no deals, like the blocks around it. Loaded
 * lazily by Overview, whose first paint has a weight budget.
 */
import { Link } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useDealStanding } from '@/hooks/useDealStanding';
import { formatDate } from '@/lib/dateFormat';
import { dealPath } from '@/lib/dealPath';
import { QUIET_DAYS, type StandingDeal } from '@/lib/dealStanding';
import { dealStageLabel } from '@/lib/deals';
import { formatPrice } from '@/lib/format';
import { parseCalendarDate, todayCalendarDate } from '@/lib/localDate';
import { SectionLoadError } from './SectionLoadError';

const SHOWN = 5;
const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

const clientName = (deal: StandingDeal) =>
  deal.contacts
    ? [deal.contacts.first_name, deal.contacts.last_name].filter(Boolean).join(' ')
    : 'Client removed';

function closingNote(deal: StandingDeal): string {
  const day = formatDate(parseCalendarDate(deal.expected_close_date!)!, 'MMM d');
  return deal.expected_close_date! < todayCalendarDate() ? `Was due ${day}` : day;
}

export function DealsStrip() {
  const { data, isError, refetch } = useDealStanding();
  if (!data && !isError) return null;

  return (
    <Card>
      <CardHeader className="pb-3 sm:pb-4">
        <CardTitle className="text-base sm:text-lg">Your deals</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        {!data ? (
          <SectionLoadError
            message="Your deals did not load."
            onRetry={() => void refetch()}
            retryLabel="Retry loading your deals"
          />
        ) : (
          <>
            <dl className="flex flex-wrap gap-x-10 gap-y-4">
              <Figure label="Open deals" value={data.buyers + data.sellers}>
                <Link className={LINK} to="/dashboard/pipeline?side=buy">
                  {count(data.buyers, 'buyer')}
                </Link>
                <Link className={LINK} to="/dashboard/pipeline?side=sell">
                  {count(data.sellers, 'seller')}
                </Link>
              </Figure>
              <Figure label={`Closed in ${new Date().getFullYear()}`} value={data.closedCount}>
                {data.closedCount > 0 && (
                  <Link className={LINK} to="/dashboard/pipeline?closed=1">
                    {formatPrice(data.closedTotal)} in sales
                  </Link>
                )}
              </Figure>
            </dl>
            {data.hasMore && (
              <p className="text-sm text-muted-foreground">
                You have more deals than can be added up here, so these figures are low.
              </p>
            )}
            <DealList
              title="Expected to close this month"
              deals={data.closing.map((deal) => ({ deal, note: closingNote(deal) }))}
            />
            <DealList
              title={`No movement for ${QUIET_DAYS} days or more`}
              deals={data.quiet.map(({ deal, days }) => ({ deal, note: `${days} days` }))}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}

const LINK =
  'inline-flex min-h-[44px] items-center text-sm text-brand-700 underline underline-offset-4';

function Figure({
  label,
  value,
  children,
}: {
  label: string;
  value: number;
  children: React.ReactNode;
}) {
  return (
    <div>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-2xl font-semibold text-foreground">{value}</dd>
      <dd className="flex gap-4">{children}</dd>
    </div>
  );
}

function DealList({
  title,
  deals,
}: {
  title: string;
  deals: { deal: StandingDeal; note: string }[];
}) {
  if (deals.length === 0) return null;
  return (
    <section>
      <h3 className="text-sm font-semibold text-foreground">
        {title} ({deals.length})
      </h3>
      <ul className="divide-y divide-border">
        {deals.slice(0, SHOWN).map(({ deal, note }) => (
          <li key={deal.id}>
            <Link
              to={dealPath(deal)}
              className="flex min-h-[44px] items-center justify-between gap-3 py-2 text-sm hover:underline"
            >
              <span className="min-w-0 break-words">
                <span className="font-medium text-foreground">{clientName(deal)}</span>{' '}
                <span className="text-muted-foreground">
                  {dealStageLabel(deal.side, deal.stage)}
                </span>
              </span>
              <span className="shrink-0 text-muted-foreground">{note}</span>
            </Link>
          </li>
        ))}
      </ul>
      {deals.length > SHOWN && (
        <Link className={LINK} to="/dashboard/pipeline">
          See the other {deals.length - SHOWN} in your pipeline
        </Link>
      )}
    </section>
  );
}
