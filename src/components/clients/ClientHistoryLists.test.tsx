/** US-715: a client's record lists every enquiry and deal, each opening the real one. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders, screen, userEvent, waitFor } from '@/test/test-utils';
import { createQueryBuilder, type MockQueryResult } from '@/test/mocks/supabase';

const { tables, rpc, written } = vi.hoisted(() => ({
  tables: {} as Record<string, unknown>,
  rpc: vi.fn(),
  written: [] as unknown[],
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc,
    from: (table: string) => {
      const builder = createQueryBuilder(tables[table] as MockQueryResult);
      builder.update = (values: unknown) => {
        written.push([table, values]);
        return builder;
      };
      return builder;
    },
  },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: <T,>(select: (s: { user: { id: string } }) => T) => select({ user: { id: 'u-1' } }),
}));

import { toast } from 'sonner';
import { ClientHistoryLists } from './ClientHistoryLists';

const lead = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  lead_type: 'buyer',
  status: 'new',
  property_address: null,
  created_at: '2026-03-02T12:00:00Z',
  ...over,
});
const deal = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  side: 'buy',
  stage: 'touring',
  status: 'open',
  property_address: null,
  actual_close_date: null,
  created_at: '2026-03-02T12:00:00Z',
  ...over,
});
const show = (lead_id: string | null = 'l-1') =>
  renderWithProviders(<ClientHistoryLists contact={{ id: 'c-1', lead_id }} />);
const hrefs = () => screen.getAllByRole('link').map((a) => a.getAttribute('href'));

beforeEach(() => {
  vi.clearAllMocks();
  written.length = 0;
  rpc.mockResolvedValue({ data: true, error: null });
  tables.contacts = { data: [{ id: 'c-1' }], error: null };
  tables.contact_leads = { data: [], error: null };
  tables.leads = { data: null, error: null };
  tables.deals = { data: [], error: null };
});

describe('ClientHistoryLists', () => {
  it('lists every enquiry, newest first, and leaves out one that cannot be seen', async () => {
    tables.contact_leads = {
      data: [
        { leads: lead('l-1', { created_at: '2024-03-02T12:00:00Z' }) },
        { leads: null },
        { leads: lead('l-2', { lead_type: 'valuation', property_address: '9 Elm St' }) },
      ],
      error: null,
    };
    show();
    expect(await screen.findByRole('heading', { name: 'Enquiries' })).toBeInTheDocument();
    expect(hrefs()).toEqual(['/dashboard/leads?lead=l-2', '/dashboard/leads?lead=l-1']);
    expect(screen.getByText('9 Elm St · Mar 2, 2026 · New')).toBeInTheDocument();
  });

  it('opens an open deal on the pipeline and an ended one in the closed list', async () => {
    tables.deals = {
      data: [
        deal('d-1', { property_address: '1 Oak' }),
        deal('d-2', { side: 'sell', status: 'won', actual_close_date: '2025-06-30' }),
      ],
      error: null,
    };
    show();
    expect(await screen.findByText('1 Oak · Touring homes')).toBeInTheDocument();
    expect(screen.getByText('Closed Jun 30, 2025')).toBeInTheDocument();
    expect(hrefs()).toEqual([
      '/dashboard/pipeline?side=buy&deal=d-1',
      '/dashboard/pipeline?side=sell&deal=d-2&closed=1',
    ]);
  });

  it('shows the one lead there is on a database without either table', async () => {
    tables.contact_leads = { data: null, error: { message: '', code: 'PGRST205' } };
    tables.deals = { data: null, error: { message: '', code: 'PGRST205' } };
    tables.leads = { data: lead('l-1'), error: null };
    show('l-1');
    await waitFor(() => expect(hrefs()).toEqual(['/dashboard/leads?lead=l-1']));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says when they did not load, rather than showing none', async () => {
    tables.contact_leads = { data: null, error: { message: 'down', code: '500' } };
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('enquiries did not load');
  });
});

describe('unlinking an enquiry (US-743)', () => {
  const startUnlink = async () => {
    show('l-1');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Unlink enquiry: Looking to buy, Mar 2, 2026' })
    );
  };
  const confirm = () => userEvent.click(screen.getByRole('button', { name: 'Unlink' }));

  beforeEach(() => {
    tables.contact_leads = { data: [{ leads: lead('l-1') }], error: null };
  });

  it('asks first, and does nothing when the agent keeps it', async () => {
    await startUnlink();
    expect(screen.getByRole('alertdialog')).toHaveTextContent('It stays in your leads');
    await userEvent.click(screen.getByRole('button', { name: 'Keep it linked' }));
    expect(rpc).not.toHaveBeenCalled();
  });

  it('unlinks the one chosen', async () => {
    await startUnlink();
    await confirm();
    expect(rpc).toHaveBeenCalledWith('unlink_client_enquiry', {
      p_contact_id: 'c-1',
      p_lead_id: 'l-1',
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(written).toEqual([]);
  });

  it('clears the one link there is on a database without contact_leads', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: '', code: 'PGRST202' } });
    tables.contact_leads = { data: null, error: { message: '', code: 'PGRST205' } };
    tables.leads = { data: lead('l-1'), error: null };
    await startUnlink();
    await confirm();
    await waitFor(() => expect(written).toEqual([['contacts', { lead_id: null }]]));
    expect(toast.success).toHaveBeenCalled();
  });

  it('says so, and changes nothing, when the table is there but the function is not', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: '', code: 'PGRST202' } });
    await startUnlink();
    await confirm();
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(written).toEqual([]);
  });
});
