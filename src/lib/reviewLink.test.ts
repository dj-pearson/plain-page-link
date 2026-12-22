/** US-707: the link the app builds and the one close_deal() stores are the same. */
import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewUrl } from './reviewLink';

it('matches the address add_deal_review_task writes', () => {
  const sql = readFileSync(
    join(process.cwd(), 'supabase/migrations/20261222000707_close_deal.sql'),
    'utf8'
  );
  const [, origin, tail] = sql.match(/(https:\/\/\S+)\/' \|\| p\.username \|\| '([^']+)'/) ?? [];
  expect(reviewUrl('janedoe', origin)).toBe(`https://agentbio.net/janedoe${tail}`);
});
