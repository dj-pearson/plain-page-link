import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

type Result = { data: unknown; error: unknown };
const { fromMock, calls, results } = vi.hoisted(() => {
  const calls: Array<[string, unknown[]]> = [];
  const results = {} as Record<'before' | 'after' | 'listings' | 'profiles', Result>;
  const fromMock = vi.fn((table: string) => {
    calls.push(['from', [table]]);
    let answer = table === 'analytics_events' ? 'before' : table;
    const builder: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'lte', 'gt', 'in', 'order', 'limit', 'maybeSingle']) {
      builder[method] = (...args: unknown[]) => {
        calls.push([method, args]);
        if (method === 'gt') answer = 'after';
        return builder;
      };
    }
    builder.then = (resolve: (r: Result) => unknown) =>
      Promise.resolve(results[answer as keyof typeof results]).then(resolve);
    return builder;
  });
  return { fromMock, calls, results };
});

vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: fromMock } }));

import { LeadViewedListings, VIEWED_LISTINGS_SHOWN } from './LeadViewedListings';

const setResult = (r: Result) => {
  results.before = r;
};

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const VISITOR = '33333333-3333-4333-8333-333333333333';
const lead = { user_id: 'agent-1', visitor_id: VISITOR, created_at: '2026-11-08T00:00:00Z' };

describe('LeadViewedListings (US-531)', () => {
  beforeEach(() => {
    calls.length = 0;
    fromMock.mockClear();
    setResult({ data: [], error: null });
    results.after = { data: [], error: null };
    results.listings = { data: [], error: null };
    results.profiles = { data: { username: 'jane' }, error: null };
  });

  it("lists the listings this lead's browser opened before getting in touch", async () => {
    setResult({
      data: [
        { target_id: 'l1', target_label: '12 Main St', occurred_at: '2026-11-07T10:00:00Z' },
        { target_id: 'l2', target_label: '40 Oak Ave', occurred_at: '2026-11-06T10:00:00Z' },
        { target_id: 'l1', target_label: '12 Main St', occurred_at: '2026-11-05T10:00:00Z' },
      ],
      error: null,
    });
    render(wrap(<LeadViewedListings lead={lead} />));

    expect(await screen.findByText('Viewed 2 listings before contacting you')).toBeInTheDocument();
    expect(screen.getByText('12 Main St')).toBeInTheDocument();
    expect(screen.getByText('40 Oak Ave')).toBeInTheDocument();

    expect(calls).toContainEqual(['from', ['analytics_events']]);
    expect(calls).toContainEqual(['eq', ['user_id', 'agent-1']]);
    expect(calls).toContainEqual(['eq', ['visitor_id', VISITOR]]);
    expect(calls).toContainEqual(['eq', ['event_type', 'listing_view']]);
    expect(calls).toContainEqual(['lte', ['occurred_at', lead.created_at]]);
  });

  it('names the first few and counts the rest', async () => {
    const total = VIEWED_LISTINGS_SHOWN + 2;
    setResult({
      data: Array.from({ length: total }, (_, i) => ({
        target_id: `l${i}`,
        target_label: `${i + 1} Elm St`,
        occurred_at: `2026-11-0${(i % 7) + 1}T10:00:00Z`,
      })),
      error: null,
    });
    render(wrap(<LeadViewedListings lead={lead} />));
    expect(
      await screen.findByText(`Viewed ${total} listings before contacting you`)
    ).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(VIEWED_LISTINGS_SHOWN);
    expect(screen.getByText('and 2 more')).toBeInTheDocument();
  });

  it('asks nothing and shows nothing for a lead without a visitor id', () => {
    const { container } = render(wrap(<LeadViewedListings lead={{ ...lead, visitor_id: null }} />));
    expect(container).toBeEmptyDOMElement();
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('shows nothing when the read fails', async () => {
    setResult({ data: null, error: { message: 'denied' } });
    const { container } = render(wrap(<LeadViewedListings lead={lead} />));
    await waitFor(() => expect(fromMock).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  // US-542
  it('links each row to its listing, but not one that has been removed', async () => {
    setResult({
      data: [
        { target_id: 'l1', target_label: '12 Main St', occurred_at: '2026-11-07T10:00:00Z' },
        { target_id: 'l2', target_label: '40 Oak Ave', occurred_at: '2026-11-06T10:00:00Z' },
      ],
      error: null,
    });
    results.listings = { data: [{ id: 'l1' }], error: null };
    render(wrap(<LeadViewedListings lead={lead} />));

    const link = await screen.findByRole('link', { name: /12 Main St/ });
    expect(link).toHaveAttribute('href', `${window.location.origin}/jane/listing/l1`);
    expect(screen.getByText('40 Oak Ave').closest('a')).toBeNull();
    expect(calls).toContainEqual(['in', ['id', ['l1', 'l2']]]);
  });

  it('shows what they opened after getting in touch on its own', async () => {
    results.after = {
      data: [{ target_id: 'l3', target_label: '9 Elm St', occurred_at: '2026-11-09T10:00:00Z' }],
      error: null,
    };
    render(wrap(<LeadViewedListings lead={lead} />));

    expect(await screen.findByText('Opened 1 listing since contacting you')).toBeInTheDocument();
    expect(screen.getByText('9 Elm St')).toBeInTheDocument();
    expect(screen.queryByText(/before contacting you/)).toBeNull();
    expect(calls).toContainEqual(['gt', ['occurred_at', lead.created_at]]);
  });
});
