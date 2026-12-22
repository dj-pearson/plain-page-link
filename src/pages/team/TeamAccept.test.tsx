import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders, screen } from '@/test/test-utils';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@/lib/edgeFunctions', () => ({ edgeFunctions: { invoke } }));

import TeamAccept from './TeamAccept';

describe('TeamAccept', () => {
  beforeEach(() => {
    invoke.mockReset();
    window.history.pushState({}, '', `/team/accept?team=team-1&token=${'a'.repeat(64)}`);
  });

  it('says why an agent already on a team cannot join, and where to leave it (US-420)', async () => {
    const message = 'You’re already on a team. Leave it on the Team page first.';
    invoke.mockResolvedValue({
      data: null,
      error: Object.assign(new Error(message), { status: 409, code: 'ALREADY_ON_A_TEAM' }),
    });
    renderWithProviders(<TeamAccept />);
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the Team page' })).toHaveAttribute(
      'href',
      '/dashboard/team'
    );
    expect(screen.queryByText(/not valid/)).toBeNull();
  });

  it('still tells a used invitation from a failure', async () => {
    invoke.mockResolvedValue({
      data: null,
      error: Object.assign(new Error('x'), { status: 404, code: 'NOT_FOUND' }),
    });
    renderWithProviders(<TeamAccept />);
    expect(await screen.findByText('This invitation is not valid')).toBeInTheDocument();
  });

  it('joins', async () => {
    invoke.mockResolvedValue({ data: { success: true }, error: null });
    renderWithProviders(<TeamAccept />);
    expect(await screen.findByText(/on the team/)).toBeInTheDocument();
  });
});
