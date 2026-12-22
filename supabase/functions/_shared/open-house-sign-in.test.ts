import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  OPEN_HOUSE_ENDED_MESSAGE,
  openHouseSignInRefusal,
} from './open-house-sign-in';

const AGENT = 'agent-1';
const openHouse = { user_id: AGENT, status: 'scheduled', ends_at: '2026-10-03T20:00:00.000Z' };
const at = (iso: string) => new Date(iso).getTime();

describe('openHouseSignInRefusal (US-661)', () => {
  it('takes sign-ins before, during and for twelve hours after', () => {
    for (const now of ['2026-10-01T00:00:00Z', '2026-10-03T19:00:00Z', '2026-10-04T07:59:59Z']) {
      expect(openHouseSignInRefusal(openHouse, AGENT, at(now))).toBeNull();
    }
  });

  it('refuses one after that, saying the open house has ended', () => {
    for (const now of ['2026-10-04T08:00:00Z', '2027-03-01T00:00:00Z']) {
      expect(openHouseSignInRefusal(openHouse, AGENT, at(now))).toBe(OPEN_HOUSE_ENDED_MESSAGE);
    }
  });

  it("refuses a missing, cancelled or another agent's open house as before", () => {
    const now = at('2026-10-03T19:00:00Z');
    const refusal = 'That open house is not taking sign-ins';
    expect(openHouseSignInRefusal(null, AGENT, now)).toBe(refusal);
    expect(openHouseSignInRefusal({ ...openHouse, status: 'cancelled' }, AGENT, now)).toBe(refusal);
    expect(openHouseSignInRefusal(openHouse, 'agent-2', now)).toBe(refusal);
  });

  it('is what submit-lead asks before it stores anything, with ends_at read', () => {
    const source = readFileSync(resolve(__dirname, '../submit-lead/index.ts'), 'utf8');
    const check = source.indexOf('openHouseSignInRefusal(openHouse, leadData.user_id)');
    expect(source).toContain(".select('id, user_id, listing_id, status, ends_at')");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(source.search(/await insertLead\b/));
  });
});
