/**
 * US-518 (US-445): the agent chooses the morning email's hour, on their own
 * clock.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { digestHourOf } from '@/hooks/useNotificationPreferences';
import { digestSchedule } from '../../../supabase/functions/scheduled-maintenance/digests';

const mutate = vi.fn();
let prefs: { digestMode: 'daily' | 'weekly' | 'off'; digestHour: number };
let zone: { timeZone: string | null; detected: string | null };
let failed = false;
const refetch = vi.fn();

vi.mock('@/hooks/useNotificationPreferences', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useNotificationPreferences')>()),
  useNotificationPreferences: () => ({
    leadMode: 'instant',
    slaHours: 2,
    setupTips: true,
    ...prefs,
    isLoading: false,
    isError: failed,
    refetch,
    update: { mutate, isPending: false },
  }),
}));
vi.mock('@/hooks/useAgentTimeZone', () => ({
  useAgentTimeZone: () => ({ ...zone, isLoading: false, isKnown: true }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { LeadNotificationPreferences } from './LeadNotificationPreferences';

const hourControl = () => screen.queryByRole('combobox', { name: 'Send it at' });

describe('LeadNotificationPreferences morning email hour (US-518)', () => {
  beforeEach(() => {
    mutate.mockClear();
    failed = false;
    prefs = { digestMode: 'daily', digestHour: 7 };
    zone = { timeZone: 'Europe/London', detected: 'America/Chicago' };
  });

  it('shows the stored hour and the zone it is read in', () => {
    prefs.digestHour = 9;
    render(<LeadNotificationPreferences />);
    expect(hourControl()).toHaveTextContent('9am');
    expect(screen.getByText(/Your time: Europe \/ London/)).toBeInTheDocument();
    expect(hourControl()).not.toBeDisabled();
  });

  it('falls back to the device zone before one is saved', () => {
    zone.timeZone = null;
    render(<LeadNotificationPreferences />);
    expect(screen.getByText(/Your time: America \/ Chicago/)).toBeInTheDocument();
    expect(hourControl()).not.toBeDisabled();
  });

  it('is off, and says why, when no zone is known at all', () => {
    zone = { timeZone: null, detected: null };
    render(<LeadNotificationPreferences />);
    expect(hourControl()).toBeDisabled();
    expect(screen.getByText('Set your time zone below to choose the hour.')).toBeInTheDocument();
  });

  it('is hidden while the morning email is off', () => {
    prefs.digestMode = 'off';
    render(<LeadNotificationPreferences />);
    expect(hourControl()).toBeNull();
  });
});

describe('LeadNotificationPreferences failed load (US-612)', () => {
  beforeEach(() => {
    failed = true;
    refetch.mockClear();
    prefs = { digestMode: 'daily', digestHour: 7 };
    zone = { timeZone: 'Europe/London', detected: null };
  });

  it('says the settings did not load instead of showing the defaults as choices', async () => {
    render(<LeadNotificationPreferences />);
    expect(screen.getByRole('alert')).toHaveTextContent('Your notification settings did not load.');
    expect(screen.queryByRole('combobox')).toBeNull();
    await userEvent.click(
      screen.getByRole('button', { name: 'Retry loading notification settings' })
    );
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});

describe('digestHourOf (US-518)', () => {
  it('shows the hour the job sends at when none is chosen (US-528)', () => {
    // 7am in Denver is 14:00 UTC in winter; an hour earlier nothing is due.
    const at = (iso: string) => digestSchedule(new Date(iso), { timeZone: 'America/Denver' });
    expect(at('2026-12-22T13:59:00Z')).toBeNull();
    const local = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      hourCycle: 'h23',
      timeZone: 'America/Denver',
    }).format(at('2026-12-22T14:00:00Z')!.anchor);
    expect(digestHourOf({})).toBe(Number(local));
  });

  it('reads a stored hour from 5 to 10, and the default otherwise', () => {
    expect(digestHourOf({ digest_hour: 5 })).toBe(5);
    expect(digestHourOf({ digest_hour: 10 })).toBe(10);
    expect(digestHourOf({})).toBe(7);
    expect(digestHourOf({ digest_hour: 11 })).toBe(7);
    expect(digestHourOf({ digest_hour: '8' })).toBe(7);
  });
});

describe('setup tips (US-702)', () => {
  it('can be switched off', async () => {
    failed = false;
    prefs = { digestMode: 'daily', digestHour: 7 };
    mutate.mockClear();
    render(<LeadNotificationPreferences />);
    const tips = screen.getByRole('switch', { name: /Setup tips/ });
    expect(tips).toBeChecked();
    await userEvent.click(tips);
    expect(mutate.mock.calls[0][0]).toEqual({ setup_tips: 'off' });
  });
});
