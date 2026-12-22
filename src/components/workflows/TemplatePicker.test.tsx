/** US-706: a template becomes the agent's own workflow, switched off. */
import { beforeEach, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, userEvent, waitFor } from '@/test/test-utils';

const { db, navigate } = vi.hoisted(() => ({
  db: { templates: [] as unknown[], inserted: [] as Record<string, unknown>[], fail: false },
  navigate: vi.fn(),
}));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'agent' } }),
}));
vi.mock('react-router-dom', async (original) => ({
  ...(await original<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: (table: string) =>
      table === 'workflow_templates'
        ? {
            select: () => ({
              eq: () => ({
                order: () =>
                  Promise.resolve(
                    db.fail
                      ? { data: null, error: new Error('down') }
                      : { data: db.templates, error: null }
                  ),
              }),
            }),
          }
        : {
            insert: (row: Record<string, unknown>) => {
              db.inserted.push(row);
              return {
                select: () => ({
                  single: () => Promise.resolve({ data: { id: 'new-id' }, error: null }),
                }),
              };
            },
          },
  },
}));

import TemplatePicker from './TemplatePicker';

const template = (name: string, subtype = 'send_email') => ({
  id: name,
  name,
  description: `About ${name}`,
  nodes: [
    { id: 't', type: 'trigger', subtype: 'lead_created', config: { leadTypes: ['buyer'] } },
    { id: 'a', type: 'action', subtype, config: { subject: 'Hello', body: 'Hi {{first_name}}' } },
  ],
  edges: [{ source: 't', target: 'a' }],
});

beforeEach(() => {
  db.templates = [template('New buyer'), template('Old webhook', 'webhook_call')];
  db.inserted = [];
  db.fail = false;
  navigate.mockClear();
});

it('copies the template switched off and opens the copy', async () => {
  renderWithProviders(<TemplatePicker onClose={vi.fn()} />);
  await userEvent.click(await screen.findByRole('button', { name: /New buyer/ }));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith('/dashboard/workflows/new-id'));
  expect(db.inserted).toHaveLength(1);
  expect(db.inserted[0]).toMatchObject({
    user_id: 'agent',
    name: 'New buyer',
    is_active: false,
    nodes: [{ id: 't' }, { id: 'a', label: 'Email: Hello', config: { subject: 'Hello' } }],
    edges: [{ source: 't', target: 'a' }],
  });
});

it('does not offer a template with a step that does not run', async () => {
  renderWithProviders(<TemplatePicker onClose={vi.fn()} />);
  await screen.findByRole('button', { name: /New buyer/ });
  expect(screen.queryByText('Old webhook')).not.toBeInTheDocument();
});

it('says so when the templates did not load', async () => {
  db.fail = true;
  renderWithProviders(<TemplatePicker onClose={vi.fn()} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('The templates did not load.');
});
