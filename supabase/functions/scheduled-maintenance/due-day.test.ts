/**
 * US-549: the dashboard's "today" is the morning email's "today".
 *
 * An agent based in Los Angeles on a laptop still set to Tokyo. What the
 * follow-up form prefills and stores (src/lib/agentDate.ts) must fall in the
 * same edition the digest job builds from profiles.timezone.
 */
process.env.TZ = 'Asia/Tokyo';

import { describe, expect, it } from 'vitest';
import { agentDateInDays, agentDueDateToIso, endOfAgentToday } from '../../../src/lib/agentDate';
import { digestSchedule, editionWindows } from './digests.ts';

const ZONES = ['America/Los_Angeles', 'America/St_Johns', 'Europe/London', 'Pacific/Auckland', 'Asia/Tokyo'];
// Just after 7am in each zone, on an ordinary day and on the days clocks change.
const DAYS = ['2026-10-26', '2026-11-01', '2027-03-14', '2026-10-25'];

describe('due today, in the form and in the morning email', () => {
  it.each(ZONES)('agree in %s', (timeZone) => {
    for (const day of DAYS) {
      const { anchor } = digestSchedule(new Date(`${day}T12:00:00Z`), { timeZone, force: true })!;
      const now = new Date(anchor.getTime() + 60_000);
      const edition = editionWindows(digestSchedule(now, { timeZone, force: true })!, 'https://x.test');

      const today = agentDateInDays(0, timeZone, now);
      expect(today).toBe(edition.day);
      expect(agentDueDateToIso(today, timeZone)).toBe(edition.endOfDay);
      expect(endOfAgentToday(timeZone, now)).toBe(edition.endOfDay);
      const tomorrow = agentDueDateToIso(agentDateInDays(1, timeZone, now), timeZone)!;
      expect(tomorrow > edition.endOfDay).toBe(true);
    }
  });
});
