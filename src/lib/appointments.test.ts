import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  appointmentEvent,
  appointmentKindLabel,
  APPOINTMENT_KINDS,
} from '../../supabase/functions/_shared/appointments';
import {
  appointmentInstants,
  defaultAppointmentTimes,
  isOnAgentToday,
  movedEnd,
  startOfAgentToday,
} from './appointments';

const CHICAGO = 'America/Chicago';

describe('appointment times (US-725)', () => {
  it("stores what the agent's own clock says, in summer and in winter", () => {
    const at = (date: string) =>
      appointmentInstants({ date, start: '14:00', end: '15:30' }, CHICAGO);
    expect(at('2026-07-01')).toEqual({
      starts_at: '2026-07-01T19:00:00.000Z',
      ends_at: '2026-07-01T20:30:00.000Z',
    });
    expect(at('2026-12-01')).toMatchObject({ starts_at: '2026-12-01T20:00:00.000Z' });
  });

  it('says what is wrong with the times', () => {
    const error = (v: Partial<{ date: string; start: string; end: string }>) =>
      appointmentInstants({ date: '2026-07-01', start: '14:00', end: '15:00', ...v }, CHICAGO);
    expect(error({ date: '' })).toEqual({ error: 'Choose a date.' });
    expect(error({ start: '' })).toEqual({ error: 'Choose a start time.' });
    expect(error({ end: '' })).toEqual({ error: 'Choose an end time.' });
    expect(error({ end: '14:00' })).toEqual({
      error: 'The end time must be after the start time.',
    });
  });

  it('keeps the length when the start moves', () => {
    expect(movedEnd('10:00', '11:30', '13:15')).toBe('14:45');
    expect(movedEnd('10:00', '11:30', '23:00')).toBe('23:59');
    expect(movedEnd('10:00', '09:00', '13:00')).toBe('09:00');
    expect(movedEnd('10:00', '11:00', '')).toBe('11:00');
  });

  it('starts from the next hour, or tomorrow morning once it is evening', () => {
    expect(defaultAppointmentTimes(CHICAGO, new Date('2026-07-01T18:20:00Z'))).toEqual({
      date: '2026-07-01',
      start: '14:00',
      end: '15:00',
    });
    expect(defaultAppointmentTimes(CHICAGO, new Date('2026-08-01T02:20:00Z'))).toEqual({
      date: '2026-08-01',
      start: '10:00',
      end: '11:00',
    });
  });

  it("takes today from the agent's zone, not from UTC", () => {
    // 9:30 PM on July 1 in Chicago is already July 2 in UTC.
    const now = new Date('2026-07-02T02:30:00Z');
    expect(startOfAgentToday(CHICAGO, now)).toBe('2026-07-01T05:00:00.000Z');
    expect(isOnAgentToday('2026-07-01T15:00:00Z', CHICAGO, now)).toBe(true);
    expect(isOnAgentToday('2026-07-02T15:00:00Z', CHICAGO, now)).toBe(false);
  });
});

describe('the calendar entry (US-726)', () => {
  const details = {
    id: '3f0c',
    kind: 'showing',
    starts_at: '2026-07-01T19:00:00Z',
    ends_at: '2026-07-01T20:00:00Z',
    location: ' 9 Oak Ave ',
    status: 'scheduled',
    sequence: 2,
    notes: 'Lockbox 4417',
  };

  it('is the appointment, under its own id and version, without the private notes', () => {
    const event = appointmentEvent(details, 'Dana Lee');
    expect(event).toMatchObject({
      uid: '3f0c',
      title: 'Showing with Dana Lee',
      location: '9 Oak Ave',
      sequence: 2,
      cancelled: false,
    });
    expect(JSON.stringify(event)).not.toContain('4417');
    expect(appointmentEvent({ ...details, status: 'cancelled' }, null)).toMatchObject({
      title: 'Showing',
      cancelled: true,
    });
  });
});

describe('appointment kinds', () => {
  it('are the ones the database accepts', () => {
    const sql = readFileSync('supabase/migrations/20261223000725_appointments.sql', 'utf8');
    const list = /CHECK \(kind IN \(([^)]+)\)\)/.exec(sql)![1];
    expect(list.match(/'(\w+)'/g)!.map((k) => k.slice(1, -1))).toEqual(
      Object.keys(APPOINTMENT_KINDS)
    );
  });

  it('call one this code does not know an appointment', () => {
    expect(appointmentKindLabel('showing')).toBe('Showing');
    expect(appointmentKindLabel('constructor')).toBe('Appointment');
  });
});
