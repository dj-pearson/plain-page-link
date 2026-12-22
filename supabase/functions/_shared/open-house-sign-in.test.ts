import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HELD_SIGN_IN_MAX_HOURS,
  OPEN_HOUSE_ENDED_MESSAGE,
  openHouseSignInRefusal,
  readHeldMs,
  signInLeadId,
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
    const check = source.indexOf('openHouseSignInRefusal(openHouse, leadData.user_id, Date.now(), heldMs)');
    expect(source).toContain(".select('id, user_id, listing_id, status, ends_at')");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(source.search(/await insertLead\b/));
  });
});

const HOUR = 60 * 60 * 1000;

describe('a sign-in held on the kiosk until it had a signal (US-719)', () => {
  it('is accepted after the window when it was taken inside it', () => {
    // Taken at 21:00, an hour after the end; sent two days later.
    const now = at('2026-10-05T21:00:00Z');
    expect(openHouseSignInRefusal(openHouse, AGENT, now)).toBe(OPEN_HOUSE_ENDED_MESSAGE);
    expect(openHouseSignInRefusal(openHouse, AGENT, now, readHeldMs(48 * HOUR))).toBeNull();
  });

  it('is refused when it was taken after the window, or for a cancelled open house', () => {
    const now = at('2026-10-05T21:00:00Z');
    expect(openHouseSignInRefusal(openHouse, AGENT, now, 10 * HOUR)).toBe(OPEN_HOUSE_ENDED_MESSAGE);
    expect(
      openHouseSignInRefusal({ ...openHouse, status: 'cancelled' }, AGENT, now, 48 * HOUR)
    ).not.toBeNull();
  });

  it('cannot reach an old open house, however long a wait is claimed', () => {
    const now = at('2026-10-04T08:00:00Z') + HELD_SIGN_IN_MAX_HOURS * HOUR;
    for (const claim of [72 * HOUR, 73 * HOUR, 1e12, Infinity]) {
      expect(openHouseSignInRefusal(openHouse, AGENT, now, readHeldMs(claim))).toBe(
        OPEN_HOUSE_ENDED_MESSAGE
      );
    }
  });

  it('reads anything but a sensible wait as none', () => {
    for (const raw of [undefined, null, '5000', -1, NaN, Infinity, 73 * HOUR]) {
      expect(readHeldMs(raw)).toBe(0);
    }
    expect(readHeldMs(5000)).toBe(5000);
  });
});

describe('signInLeadId (US-719)', () => {
  const OPEN_HOUSE = '22222222-2222-2222-2222-222222222222';
  const SUBMISSION = '9b2f3a10-5c1d-4e7a-8a55-0c5e3f7b1d22';

  it('gives one sign-in the same lead id every time it is sent', async () => {
    const id = await signInLeadId(AGENT, OPEN_HOUSE, SUBMISSION);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await signInLeadId(AGENT, OPEN_HOUSE, SUBMISSION.toUpperCase())).toBe(id);
  });

  it('never the id the browser sent, nor one shared with another agent or open house', async () => {
    const ids = await Promise.all([
      signInLeadId(AGENT, OPEN_HOUSE, SUBMISSION),
      signInLeadId('agent-2', OPEN_HOUSE, SUBMISSION),
      signInLeadId(AGENT, '33333333-3333-3333-3333-333333333333', SUBMISSION),
    ]);
    expect(new Set([...ids, SUBMISSION]).size).toBe(4);
  });

  it('is null for an older kiosk page that sends no id', async () => {
    expect(await signInLeadId(AGENT, OPEN_HOUSE, undefined)).toBeNull();
    expect(await signInLeadId(AGENT, OPEN_HOUSE, 'not-a-uuid')).toBeNull();
  });

  it('is looked for before anything can refuse the sign-in, and again if storing it fails', () => {
    const source = readFileSync(resolve(__dirname, '../submit-lead/index.ts'), 'utf8');
    const first = source.indexOf('if (signInId && (await isStored(signInId))) return successResponse');
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(source.indexOf('openHouseSignInRefusal(openHouse'));
    expect(source.indexOf('(await isStored(signInId))', first + 40)).toBeGreaterThan(
      source.search(/await insertLead\b/)
    );
  });
});
