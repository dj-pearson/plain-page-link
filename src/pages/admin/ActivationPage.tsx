/**
 * Where new agents stop between signing up and their first lead (US-701).
 *
 * Counts come from activation_funnel(), which checks the caller is an admin and
 * returns no agent's identity.
 */
import { useQuery } from '@tanstack/react-query';
import { Link, Navigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuthStore } from '@/stores/useAuthStore';
import { buildFunnel, type FunnelRow, type FunnelStep } from '@/lib/activation';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import LoadingSpinner from '@/components/ui/LoadingSpinner';

const WEEKS = 12;

const share = (value: number | null) => (value === null ? '–' : `${value}%`);

/** `2026-12-14` -> `Dec 14, 2026`, read as the date it is, not a local instant. */
const weekLabel = (week: string) =>
  new Date(`${week}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });

function FunnelTable({ title, steps }: { title: string; steps: FunnelStep[] }) {
  return (
    <table className="w-full text-sm">
      <caption className="pb-2 text-left text-base font-semibold text-foreground">{title}</caption>
      <thead>
        <tr className="border-b border-border text-muted-foreground">
          <th scope="col" className="py-2 pr-2 text-left font-medium">
            Step
          </th>
          <th scope="col" className="px-2 py-2 text-right font-medium">
            Agents
          </th>
          <th scope="col" className="px-2 py-2 text-right font-medium">
            Of signups
          </th>
          <th scope="col" className="py-2 pl-2 text-right font-medium">
            From step before
          </th>
        </tr>
      </thead>
      <tbody>
        {steps.map((step) => (
          <tr key={step.id} className="border-b border-border last:border-0">
            <th scope="row" className="py-2 pr-2 text-left font-normal text-foreground">
              {step.label}
            </th>
            <td className="px-2 py-2 text-right font-medium tabular-nums">{step.agents}</td>
            <td className="px-2 py-2 text-right tabular-nums">{share(step.ofSignups)}</td>
            <td className="py-2 pl-2 text-right tabular-nums">{share(step.fromPrevious)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function ActivationPage() {
  const { user, role } = useAuthStore();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['admin-activation-funnel', WEEKS],
    enabled: role === 'admin',
    queryFn: async () => {
      const { data: rows, error } = await supabase.rpc('activation_funnel', { p_weeks: WEEKS });
      if (error) throw error;
      return buildFunnel((rows ?? []) as unknown as FunnelRow[]);
    },
  });

  if (!user || role !== 'admin') {
    return <Navigate to="/" replace />;
  }

  return (
    <div className="min-h-screen bg-background p-4 sm:p-8">
      <div className="mx-auto max-w-5xl space-y-8">
        <header>
          <Link
            to="/admin"
            className="inline-flex min-h-[44px] items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back to Admin
          </Link>
          <h1 className="mt-2 text-2xl font-bold text-foreground sm:text-3xl">Activation</h1>
          <p className="mt-1 max-w-[70ch] text-muted-foreground">
            How far agents get between signing up and their first lead. Last {WEEKS} weeks.
          </p>
        </header>

        {isLoading ? (
          <LoadingSpinner />
        ) : isError || !data ? (
          <SectionLoadError
            message="The activation numbers did not load. If this keeps happening, the database may be missing the activation_events migration."
            onRetry={() => void refetch()}
            retryLabel="Retry loading the activation numbers"
          />
        ) : data.weeks.length === 0 ? (
          <p className="text-foreground">Nobody signed up in the last {WEEKS} weeks.</p>
        ) : (
          <>
            <FunnelTable title={`All ${WEEKS} weeks`} steps={data.all} />

            <section aria-labelledby="how-counted" className="max-w-[70ch] text-sm">
              <h2 id="how-counted" className="text-base font-semibold text-foreground">
                How this is counted
              </h2>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
                <li>
                  An agent belongs to the week they signed up, Monday to Sunday in UTC, and stays
                  there.
                </li>
                <li>
                  Each number is how many of those agents have done the step so far, whenever they
                  did it. Recent weeks will keep rising.
                </li>
                <li>
                  &quot;From step before&quot; is the share of agents who did the step above and
                  also this one.
                </li>
                <li>
                  A new page is public from signup unless the agent switches it off, so that step
                  stays close to 100%.
                </li>
                <li>
                  For agents who joined before this was measured, only steps their saved data proves
                  are counted. Copied links were not recorded then. Sample listings and leads are
                  left out.
                </li>
              </ul>
            </section>

            <section aria-labelledby="by-week">
              <h2 id="by-week" className="mb-4 text-xl font-semibold text-foreground">
                By signup week
              </h2>
              <div className="grid gap-x-12 gap-y-8 lg:grid-cols-2">
                {data.weeks.map(({ week, steps }) => (
                  <FunnelTable key={week} title={`Week of ${weekLabel(week)}`} steps={steps} />
                ))}
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
