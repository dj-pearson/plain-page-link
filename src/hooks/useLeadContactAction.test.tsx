/** US-716: a second tap on the same link is not a second call. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { mockLead } from '@/test/fixtures/lead';

const h = vi.hoisted(() => ({ logCall: vi.fn(), logEmail: vi.fn(), logActivity: vi.fn() }));
vi.mock('@/hooks/useLeadActivities', () => ({ useLeadActivities: () => h }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: () => ({ update: () => ({ eq: async () => ({ error: null }) }) }) },
}));

import { useLeadContactAction } from './useLeadContactAction';

beforeEach(() => Object.values(h).forEach((fn) => fn.mockReset()));

describe('useLeadContactAction', () => {
  it('logs a double tap once, and each channel and each lead for itself', async () => {
    const { result } = renderHook(() => useLeadContactAction());
    await result.current(mockLead, 'call');
    await result.current(mockLead, 'call');
    await result.current(mockLead, 'sms');
    await result.current({ ...mockLead, id: 'other' }, 'call');
    expect(h.logCall).toHaveBeenCalledTimes(2);
    expect(h.logActivity).toHaveBeenCalledTimes(1);
  });

  it('logs the next tap when the first could not be logged', async () => {
    h.logCall.mockImplementationOnce((_params, options) => options.onError());
    const { result } = renderHook(() => useLeadContactAction());
    await result.current(mockLead, 'call');
    await result.current(mockLead, 'call');
    expect(h.logCall).toHaveBeenCalledTimes(2);
  });

  it('logs every message that was written and sent', async () => {
    const { result } = renderHook(() => useLeadContactAction());
    await result.current(mockLead, 'email', { body: 'One' });
    await result.current(mockLead, 'email', { body: 'Two' });
    expect(h.logEmail).toHaveBeenCalledTimes(2);
  });
});
