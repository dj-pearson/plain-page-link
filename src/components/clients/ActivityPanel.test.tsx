/** US-743: a client's Activity includes what the agent logged on their enquiries. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, within } from '@/test/test-utils';
import { createQueryBuilder, type MockQueryResult } from '@/test/mocks/supabase';

const { tables, filters } = vi.hoisted(() => ({
  tables: {} as Record<string, unknown>,
  filters: [] as unknown[][],
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabaseConfig: { functionsUrl: 'https://functions.test' },
  supabase: {
    from: (table: string) => {
      const builder = createQueryBuilder(tables[table] as MockQueryResult);
      builder.returns = () => builder;
      for (const op of ['eq', 'in']) {
        builder[op] = (...args: unknown[]) => {
          filters.push([table, ...args]);
          return builder;
        };
      }
      return builder;
    },
  },
}));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: <T,>(select: (s: { user: { id: string } }) => T) => select({ user: { id: 'u-1' } }),
}));

import { ActivityPanel } from './ActivityPanel';

const own = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  kind: 'meeting',
  summary: null,
  occurred_at: '2026-03-02T12:00:00Z',
  appointment_id: null,
  ...over,
});
const onLead = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  lead_id: 'l-1',
  activity_type: 'call',
  title: 'Call',
  content: null,
  email_subject: null,
  activity_at: '2026-03-03T12:00:00Z',
  source: null,
  appointment_id: null,
  ...over,
});
const show = (firstLeadId: string | null = null) =>
  renderWithProviders(<ActivityPanel contactId="c-1" firstLeadId={firstLeadId} />);
const rows = async () =>
  within(await screen.findByRole('list', { name: 'Activity' })).getAllByRole('listitem');

beforeEach(() => {
  filters.length = 0;
  tables.contact_interactions = { data: [], error: null };
  tables.contact_leads = { data: [{ lead_id: 'l-1' }, { lead_id: 'l-2' }], error: null };
  tables.lead_activities = { data: [], error: null };
});

describe('ActivityPanel', () => {
  it('lists both logs together, newest first, and only its own can be deleted there', async () => {
    tables.contact_interactions = { data: [own('i-1', { summary: 'Coffee' })], error: null };
    tables.lead_activities = {
      data: [onLead('a-1', { activity_type: 'sms', content: 'See you at 3', lead_id: 'l-2' })],
      error: null,
    };
    show();
    const [text, met] = await rows();
    expect(text).toHaveTextContent('TextSee you at 3');
    expect(within(text).getByRole('link', { name: 'From an enquiry' })).toHaveAttribute(
      'href',
      '/dashboard/leads?lead=l-2'
    );
    expect(within(text).queryByRole('button')).toBeNull();
    expect(met).toHaveTextContent('Coffee');
    expect(within(met).getByRole('button', { name: /delete/i })).toBeInTheDocument();
    expect(filters).toContainEqual(['lead_activities', 'user_id', 'u-1']);
    expect(filters).toContainEqual(['lead_activities', 'lead_id', ['l-1', 'l-2']]);
  });

  it('leaves out the email that told the agent about the lead', async () => {
    tables.lead_activities = {
      data: [onLead('a-1', { activity_type: 'email', source: 'notify-lead' })],
      error: null,
    };
    show();
    expect(await screen.findByText('Nothing logged yet.')).toBeInTheDocument();
  });

  it('shows a completed appointment once when both logs have it', async () => {
    const meeting = { activity_type: 'meeting', title: 'Showing: 1 Oak' };
    tables.contact_interactions = {
      data: [own('i-1', { summary: 'Showing: 1 Oak', appointment_id: 'p-1' })],
      error: null,
    };
    tables.lead_activities = {
      data: [
        onLead('a-1', { ...meeting, appointment_id: 'p-1' }),
        onLead('a-2', { ...meeting, title: 'Showing: 2 Elm', appointment_id: 'p-2' }),
      ],
      error: null,
    };
    show();
    expect(await rows()).toHaveLength(2);
    expect(screen.getAllByText('Showing: 1 Oak')).toHaveLength(1);
    expect(screen.getByText('Showing: 2 Elm')).toBeInTheDocument();
  });

  it('keeps the client’s own log when the enquiries’ did not load', async () => {
    tables.contact_interactions = { data: [own('i-1', { summary: 'Coffee' })], error: null };
    tables.lead_activities = { data: null, error: { message: 'down', code: '500' } };
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('on their enquiries did not load');
    expect(screen.getByText('Coffee')).toBeInTheDocument();
  });

  it('reads the first enquiry on a database without contact_leads', async () => {
    tables.contact_leads = { data: null, error: { message: '', code: 'PGRST205' } };
    tables.lead_activities = { data: [onLead('a-1')], error: null };
    show('l-1');
    expect(await rows()).toHaveLength(1);
    expect(filters).toContainEqual(['lead_activities', 'lead_id', ['l-1']]);
  });
});
