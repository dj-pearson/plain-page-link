/** US-709: nothing goes out before the button that says how many people it is for. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fireEvent,
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from '@/test/test-utils';

const call = vi.fn();
vi.mock('@/lib/edgeFunctions', async (original) => ({
  ...(await original<typeof import('@/lib/edgeFunctions')>()),
  callEdgeFunction: (...args: unknown[]) => call(...args),
}));
vi.mock('@/hooks/useListingMatches', () => ({
  useBuyersForListing: () => ({
    matches: [
      {
        contact_id: 'a',
        deal_id: 'd',
        client_name: 'Ann Lee',
        stage: 'touring',
        is_match: true,
        reason: '3 beds',
      },
    ],
    isError: false,
    refetch: vi.fn(),
  }),
}));

import { MatchingBuyersDialog } from './MatchingBuyersDialog';

const buyer = (contact_id: string, name: string, over = {}) => ({
  contact_id,
  name,
  stage: 'touring',
  under_contract: false,
  fit: '3 beds',
  outcome: 'ready',
  reason: null,
  message: null,
  ...over,
});
const preview = {
  blocked: null,
  subject: 'A listing you may want to see: 12 Oak St',
  message: 'Hello,',
  buyers: [
    buyer('a', 'Ann Lee'),
    buyer('b', 'Bo Diaz'),
    buyer('c', 'Cy Park', { stage: 'under_contract', under_contract: true }),
    buyer('d', 'Di Wu', { outcome: 'refused', reason: 'no_consent', message: 'No agreement yet.' }),
    buyer('e', 'Ed Fox', { outcome: 'already_sent' }),
  ],
  to_check: [{ contact_id: 'f', name: 'Flo Ng', fit: 'Price could not be compared' }],
  emails_left: 40,
};
const answer = (...results: [string, string, object?][]) => ({
  results: results.map(([contact_id, outcome, over]) => ({
    contact_id,
    outcome,
    reason: null,
    message: null,
    retryable: false,
    ...over,
  })),
});
const onClose = vi.fn();
const sends = () => call.mock.calls.filter(([, o]) => o.body.action === 'send');

async function open(shown: object = preview) {
  call.mockResolvedValueOnce(shown);
  renderWithProviders(
    <MatchingBuyersDialog listing={{ id: 'L', address: '12 Oak St' }} onClose={onClose} />
  );
  await userEvent.click(screen.getByRole('button', { name: 'Email this listing to them' }));
}

beforeEach(() => {
  call.mockReset();
  onClose.mockReset();
});

describe('SendListing', () => {
  it('shows who gets it and who does not, and sends the edited words to those ticked', async () => {
    const user = userEvent.setup();
    await open();
    expect(await screen.findByRole('checkbox', { name: /Ann Lee/ })).toBeChecked();
    const underContract = screen.getByRole('checkbox', { name: /Cy Park.*under contract/i });
    expect(underContract).not.toBeChecked();
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    const not = screen.getByRole('region', { name: 'Who does not' });
    expect(not).toHaveTextContent('No agreement yet.');
    expect(within(not).getByRole('link', { name: 'Di Wu' })).toHaveAttribute(
      'href',
      '/dashboard/clients?client=d'
    );
    expect(not).toHaveTextContent('Ed Fox');
    expect(screen.getByRole('region', { name: 'Check these yourself' })).toHaveTextContent(
      'Flo Ng'
    );

    await user.click(underContract);
    await user.click(screen.getByRole('checkbox', { name: /Bo Diaz/ }));
    await user.clear(screen.getByLabelText('Subject'));
    await user.type(screen.getByLabelText('Subject'), 'Mine');
    expect(sends()).toHaveLength(0);

    call.mockResolvedValueOnce(answer(['a', 'sent'], ['c', 'sent']));
    await user.click(screen.getByRole('button', { name: 'Send to 2 people' }));
    expect(await screen.findByRole('region', { name: 'Sent to 2 people' })).toHaveTextContent(
      'Ann Lee, Cy Park'
    );
    expect(sends()).toEqual([
      [
        'send-listing',
        {
          auth: true,
          body: {
            action: 'send',
            listing_id: 'L',
            contact_ids: ['a', 'c'],
            subject: 'Mine',
            message: 'Hello,',
          },
        },
      ],
    ]);
  });

  it('sends once on a double click, and stays open until it is done', async () => {
    let finish: (value: unknown) => void = () => undefined;
    await open();
    const button = await screen.findByRole('button', { name: 'Send to 2 people' });
    call.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByText('0 of 2 people done')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    finish(answer(['a', 'sent'], ['b', 'sent']));
    await screen.findByRole('region', { name: 'Sent to 2 people' });
    expect(sends()).toHaveLength(1);
  });

  it('keeps not sent and not known apart, and tries again only for those worth it', async () => {
    await open();
    call.mockResolvedValueOnce(
      answer(
        ['a', 'unknown', { retryable: true }],
        ['b', 'refused', { reason: 'quota_used', message: 'Used up.' }]
      )
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Send to 2 people' }));
    expect(await screen.findByRole('region', { name: 'Not sent to 1 person' })).toHaveTextContent(
      'Used up.Bo Diaz'
    );
    expect(screen.getByRole('region', { name: 'May or may not have been sent' })).toHaveTextContent(
      'Ann Lee'
    );
    expect(screen.queryByRole('region', { name: /^Sent/ })).not.toBeInTheDocument();

    call.mockResolvedValueOnce(answer(['a', 'already_sent']));
    await userEvent.click(screen.getByRole('button', { name: 'Try again for 1 person' }));
    await screen.findByRole('region', { name: 'Sent earlier, so not sent again' });
    expect(sends()[1][1].body.contact_ids).toEqual(['a']);
  });

  it('does not offer more emails than the plan has left', async () => {
    await open({ ...preview, emails_left: 1 });
    expect(await screen.findByRole('button', { name: 'Send to 2 people' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'has 1 client email left this month. Untick 1 person'
    );
    await userEvent.click(screen.getByRole('checkbox', { name: /Bo Diaz/ }));
    expect(screen.getByRole('button', { name: 'Send to 1 person' })).toBeEnabled();
  });

  it('says why a listing cannot be sent, and when the check failed', async () => {
    await open({
      ...preview,
      blocked: { reason: 'page_unpublished', message: 'Publish your page first.' },
      buyers: [],
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Publish your page first.');
    expect(screen.queryByRole('button', { name: /^Send/ })).not.toBeInTheDocument();
    call.mockRejectedValueOnce(new Error('down'));
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    await userEvent.click(screen.getByRole('button', { name: 'Email this listing to them' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('could not check who can get this')
    );
  });
});
