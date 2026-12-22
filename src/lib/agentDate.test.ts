/**
 * US-549: an agent based in Los Angeles, on a laptop still set to Tokyo. The
 * dashboard's due dates must be the ones the morning email works from;
 * scheduled-maintenance/due-day.test.ts holds the two together.
 */
process.env.TZ = 'Asia/Tokyo';

import { describe, expect, it } from 'vitest';
import { agentDateInDays, agentDueDateToIso, agentTaskDueAt, endOfAgentToday } from './agentDate';

const LA = 'America/Los_Angeles';
// 7:30am on Monday 26 October in Los Angeles; 11:30pm that day in Tokyo.
const MORNING = new Date('2026-10-26T14:30:00.000Z');
// 10:30am in Los Angeles, already 2:30am on the 27th in Tokyo.
const LATE_MORNING = new Date('2026-10-26T17:30:00.000Z');

describe('due dates in the saved zone', () => {
  it('runs on a device that is a day ahead', () => {
    expect(LATE_MORNING.getDate()).toBe(27);
  });

  it('prefills the day it is where the agent is', () => {
    expect(agentDateInDays(0, LA, LATE_MORNING)).toBe('2026-10-26');
    expect(agentDateInDays(7, LA, LATE_MORNING)).toBe('2026-11-02');
  });

  it('ends today where the agent is', () => {
    for (const at of [MORNING, LATE_MORNING]) {
      const due = agentDueDateToIso(agentDateInDays(0, LA, at), LA);
      expect(due).toBe('2026-10-27T06:59:59.999Z');
      expect(endOfAgentToday(LA, at)).toBe(due);
    }
  });

  it('ends the day the clocks change at its own midnight', () => {
    expect(agentDueDateToIso('2026-11-01', LA)).toBe('2026-11-02T07:59:59.999Z');
  });

  it('reads an old bare-day value as that day where the agent is', () => {
    expect(agentTaskDueAt('2026-10-26T00:00:00+00:00', LA)?.toISOString()).toBe(
      '2026-10-27T06:59:59.999Z'
    );
    expect(agentTaskDueAt('2026-10-26T12:00:00Z', LA)?.toISOString()).toBe(
      '2026-10-26T12:00:00.000Z'
    );
    expect(agentTaskDueAt(null, LA)).toBeNull();
  });

  it('refuses what is not a day', () => {
    expect(agentDueDateToIso('', LA)).toBeNull();
    expect(agentDueDateToIso('2026-02-31', LA)).toBeNull();
  });
});

it('uses the device when no zone is saved', () => {
  expect(agentDateInDays(0, null, LATE_MORNING)).toBe('2026-10-27');
  expect(agentDueDateToIso('2026-10-27', null)).toBe('2026-10-27T14:59:59.999Z');
});
