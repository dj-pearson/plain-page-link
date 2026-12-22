import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders, screen, userEvent, waitFor } from '@/test/test-utils';
import { fireEvent } from '@testing-library/react';
import { limitStatus } from '@/lib/planLimits';
import type { ImportBatchRequest } from '@/lib/contactCsvImport';

const { send, usage } = vi.hoisted(() => ({ send: vi.fn(), usage: { used: 3, limit: 50 } }));

vi.mock('@/lib/edgeFunctions', async () => ({
  ...(await vi.importActual<object>('@/lib/edgeFunctions')),
  callEdgeFunction: (name: string, options: unknown) => send(name, options),
}));
vi.mock('@/hooks/usePlanUsage', () => ({
  usePlanUsage: () => {
    const status = () => limitStatus(usage.used, usage.limit);
    return { plan: {}, isLoading: false, status, canAdd: () => status().canAdd };
  },
}));

import { ImportContactsDialog } from './ImportContactsDialog';

const CSV = [
  'Client,E-mail,Cell,DOB,Closed on',
  'Dana Lee,dana@example.com,512-555-0142,5/14,8/20/2021',
  'Sam Poe,sam@example.com,,2/30/1980,',
  'Ana Ruiz,ana@example.com,,,',
].join('\n');

const choose = (content: string, name = 'clients.csv') => {
  const file = new File([content], name, { type: 'text/csv' });
  // jsdom's File has no arrayBuffer().
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => new TextEncoder().encode(content).buffer,
  });
  fireEvent.change(document.getElementById('contacts-csv') as HTMLInputElement, {
    target: { files: [file] },
  });
};

describe('ImportContactsDialog (US-700)', () => {
  beforeEach(() => {
    send.mockReset();
    Object.assign(usage, { used: 3, limit: 50 });
  });

  it('matches columns, lets the agent fix one, previews, imports and reports', async () => {
    const user = userEvent.setup();
    send.mockImplementation(async (_name: string, o: { body: ImportBatchRequest }) => ({
      status: 'done',
      results: o.body.rows.map(({ row }) => ({ row, status: row === 4 ? 'duplicate' : 'added' })),
    }));
    renderWithProviders(<ImportContactsDialog open onOpenChange={vi.fn()} />);
    choose(CSV);

    expect(await screen.findByLabelText('Full name')).toHaveDisplayValue('Client');
    expect(screen.getByLabelText('Birthday')).toHaveDisplayValue('DOB');
    // "Closed on" is not a name we know, so the agent says what it is.
    expect(screen.getByLabelText('Closing date')).toHaveDisplayValue('Not in my file');
    await user.selectOptions(screen.getByLabelText('Closing date'), 'Closed on');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(screen.getByRole('heading', { name: 'Check before importing' })).toHaveFocus();
    expect(screen.getByText('2 people ready to import, 1 row with a problem')).toBeInTheDocument();
    expect(
      screen.getByText(/includes 50 clients and you have 3, so everyone here fits/)
    ).toBeInTheDocument();
    expect(screen.getByText(/Birthday May 14 · Home anniversary Aug 20, 2021/)).toBeInTheDocument();
    expect(screen.getByText(/"2\/30\/1980" is not a real date/)).toBeInTheDocument();
    expect(screen.getByLabelText('Dates in this file are')).toHaveDisplayValue(/Month first/);
    expect(send).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Import 2 people' }));
    expect(await screen.findByText('1 person added')).toBeInTheDocument();
    expect(screen.getByText(/1 person skipped: already a client/)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Download the 2 rows not added/ })
    ).toBeInTheDocument();

    const [name, options] = send.mock.calls[0];
    expect(name).toBe('import-contacts');
    expect(options).toMatchObject({ auth: true, body: { relationship: 'past_client' } });
    expect(options.body.rows.map((r: { row: number }) => r.row)).toEqual([2, 4]);
  });

  it('says how many fit before anything is sent', async () => {
    usage.used = 49;
    const user = userEvent.setup();
    renderWithProviders(<ImportContactsDialog open onOpenChange={vi.fn()} />);
    choose(CSV);
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    expect(screen.getByText('Room for 1 more person')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See plans' })).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it('does not start when the plan is full', async () => {
    usage.used = 50;
    const user = userEvent.setup();
    renderWithProviders(<ImportContactsDialog open onOpenChange={vi.fn()} />);
    choose(CSV);
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    expect(screen.getByText('Your plan has no room for more clients')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Import / })).toBeDisabled();
  });

  it('warns when dates look day-first, and rereads them when told', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ImportContactsDialog open onOpenChange={vi.fn()} />);
    choose('Name,Birthday\nA,14/05/1980\nB,05/06/1980');
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    expect(screen.getByText(/Some dates in this file have the day first/)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Dates in this file are'), 'dmy');
    expect(screen.getByText('2 people ready to import')).toBeInTheDocument();
    expect(screen.getByText(/Birthday Jun 5, 1980/)).toBeInTheDocument();
  });

  it('explains an Excel workbook and needs a name column', async () => {
    renderWithProviders(<ImportContactsDialog open onOpenChange={vi.fn()} />);
    choose('x', 'clients.xlsx');
    expect(await screen.findByRole('alert')).toHaveTextContent('not a CSV');
    choose('Email,Phone\na@b.co,512-555-0142');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled());
    expect(screen.getByRole('alert')).toHaveTextContent("people's names");
  });

  it('stays open while importing', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    send.mockReturnValue(new Promise(() => undefined));
    renderWithProviders(<ImportContactsDialog open onOpenChange={onOpenChange} />);
    choose(CSV);
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: /^Import 2/ }));
    await user.keyboard('{Escape}');
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
  });
});
