import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isLeadTouch, LEAD_TOUCH_TYPES, NOT_A_TOUCH_SOURCE } from './leadTouch';

describe('isLeadTouch', () => {
  it('counts what the agent did, not the email that told them about the lead', () => {
    expect(isLeadTouch('email', null)).toBe(true);
    expect(isLeadTouch('email', 'client-email')).toBe(true);
    expect(isLeadTouch('email', 'notify-lead')).toBe(false);
    expect(isLeadTouch('note', null)).toBe(false);
    expect(isLeadTouch('task', null)).toBe(false);
  });

  it('is the rule in the database', () => {
    const sql = readFileSync(
      join(__dirname, '../../supabase/migrations/20261223000716_enquiry_touches_client.sql'),
      'utf8'
    );
    const body =
      /FUNCTION public\.lead_activity_is_touch[\s\S]*?\$function\$([\s\S]*?)\$function\$/.exec(
        sql
      )![1];
    const quoted = [...body.matchAll(/'([^']*)'/g)].map((m) => m[1]).filter(Boolean);
    expect(quoted).toEqual([...LEAD_TOUCH_TYPES, 'source', NOT_A_TOUCH_SOURCE]);
  });
});
