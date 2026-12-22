/** US-722: finding a client by email or phone, and the Export button. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderWithProviders, screen, userEvent, waitFor } from '@/test/test-utils';

const h = vi.hoisted(() => ({ lookUp: vi.fn(), exportShown: vi.fn(), used: 0 }));
vi.mock('@/lib/pii', async (original) => ({
  ...(await original<typeof import('@/lib/pii')>()),
  lookUpContactsByDetails: h.lookUp,
}));
vi.mock('@/lib/contactExport', () => ({ exportShown: h.exportShown }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/stores/useAuthStore', () => {
  const state = { user: { id: 'u1' } };
  return { useAuthStore: (pick?: (s: typeof state) => unknown) => (pick ? pick(state) : state) };
});
vi.mock('@/hooks/usePlanUsage', async (original) => ({
  ...(await original<typeof import('@/hooks/usePlanUsage')>()),
  usePlanUsage: () => ({
    canAdd: () => true,
    planName: 'free',
    plan: null,
    status: () => ({ level: 'ok', used: h.used, limit: 10, percent: 0 }),
  }),
}));
vi.mock('@/hooks/useContacts', async (original) => {
  const person = (id: string, first_name: string, relationship: string) => ({
    id,
    first_name,
    last_name: null,
    relationship,
    city: null,
    household: [],
    interests: [],
    tags: [],
    last_contacted_at: null,
    next_touch_at: null,
  });
  const contacts = [person('c1', 'Jordan', 'past_client'), person('c2', 'Priya', 'sphere')];
  return {
    ...(await original<typeof import('@/hooks/useContacts')>()),
    useContacts: () => ({ contacts, isLoading: false, error: null, refetch: vi.fn() }),
  };
});

import { toast } from 'sonner';
import Clients from './Clients';

const found = (...ids: string[]) => ({ matches: ids.map((id) => ({ id })), complete: true });
const search = async (text: string) => {
  renderWithProviders(<Clients />);
  await userEvent.type(screen.getByLabelText('Search'), text);
};
const settle = () => new Promise((r) => setTimeout(r, 750));

beforeEach(() => {
  vi.clearAllMocks();
  h.used = 0;
  h.lookUp.mockResolvedValue(found('c2'));
  h.exportShown.mockResolvedValue(undefined);
});

describe('searching by email or phone', () => {
  it.each([
    ['Priya@Example.com', { email: 'priya@example.com' }],
    ['(512) 555-0142', { phone: '(512) 555-0142' }],
  ])('finds the client with %s, asking once', async (text, asked) => {
    await search(text);
    expect(await screen.findByText('Priya')).toBeInTheDocument();
    expect(screen.queryByText('Jordan')).not.toBeInTheDocument();
    expect(h.lookUp).toHaveBeenCalledTimes(1);
    expect(h.lookUp).toHaveBeenCalledWith(asked);
  });

  it('never sends a name or part of a number, and says what is needed', async () => {
    await search('Nobody');
    expect(screen.getByText('No clients match.')).toBeInTheDocument();
    const box = screen.getByLabelText('Search');
    await userEvent.clear(box);
    await userEvent.type(box, '555-01');
    expect(await screen.findByRole('status')).toHaveTextContent(
      'To find someone by phone number, type the whole phone number, with the area code.'
    );
    await userEvent.clear(box);
    await userEvent.type(box, 'priya@exam');
    expect(await screen.findByRole('status')).toHaveTextContent('type the whole email address');
    await settle();
    expect(h.lookUp).not.toHaveBeenCalled();
  });

  it('says so when nobody has it, and that locked clients are not searched', async () => {
    h.lookUp.mockResolvedValue(found());
    h.used = 11;
    await search('a@b.co');
    expect(await screen.findByRole('status')).toHaveTextContent('Looking for that email…');
    expect(await screen.findByText(/No client found with that email/)).toHaveTextContent(
      /locked cannot be found this way/
    );
  });

  it('does not say nobody has it when it could not tell', async () => {
    h.lookUp.mockRejectedValueOnce(new Error('down'));
    await search('a@b.co');
    expect(await screen.findByText(/could not look up that email/)).toBeInTheDocument();
    h.lookUp.mockResolvedValueOnce({ matches: [], complete: false });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/have not been checked/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Priya')).toBeInTheDocument();
  });

  it('says the match is hidden by a filter', async () => {
    await search('a@b.co');
    await screen.findByText('Priya');
    await userEvent.click(screen.getByRole('button', { name: /Due for a touch/ }));
    expect(await screen.findByRole('status')).toHaveTextContent(/your filters hide them/);
  });
});

describe('exporting', () => {
  it('exports who the search leaves, showing how far it has got', async () => {
    let finish: () => void = () => undefined;
    h.exportShown.mockReturnValue(new Promise<void>((r) => (finish = r)));
    await search('Jordan');
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(h.exportShown).toHaveBeenCalled());
    const [shown, total, onProgress] = h.exportShown.mock.calls[0];
    expect(shown.map((c: { id: string }) => c.id)).toEqual(['c1']);
    expect(total).toBe(2);
    act(() => onProgress(1));
    expect(screen.getByRole('button', { name: 'Exporting 1 of 1' })).toBeDisabled();
    await act(async () => finish());
    expect(screen.getByRole('button', { name: 'Export' })).toBeEnabled();
  });

  it('reports a failure', async () => {
    h.exportShown.mockRejectedValue(new Error('down'));
    renderWithProviders(<Clients />);
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Export' })).toBeEnabled();
  });
});
