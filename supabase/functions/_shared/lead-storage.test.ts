/**
 * US-694: an enquiry is stored, and the agent told, when the database is
 * behind the code. The other half matters as much: a real error must still be
 * an error, and "could not tell whether this lead is locked" must never read
 * as "not locked".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  checkLeadLock,
  checkLeadRateLimit,
  createLocalLimiter,
  findEarlierLead,
  insertLead,
  missingColumn,
  OPTIONAL_LEAD_COLUMNS,
  withoutMissingColumns,
  type DbError,
} from './lead-storage.ts';
import { getAgentContact } from './agent-contact.ts';
import { RATE_LIMITS } from './rate-limiter.ts';

const unknownToPostgrest = (column: string, table = 'leads'): DbError => ({
  code: 'PGRST204',
  message: `Could not find the '${column}' column of '${table}' in the schema cache`,
});
const undefinedOnWrite = (column: string, table = 'leads'): DbError => ({
  code: '42703',
  message: `column "${column}" of relation "${table}" does not exist`,
});
const undefinedOnRead = (column: string, table = 'leads'): DbError => ({
  code: '42703',
  message: `column ${table}.${column} does not exist`,
});

/** A leads table that has only `has`, refusing one unknown column at a time as PostgREST does. */
function leadsTable(has: string[], refuse = unknownToPostgrest) {
  const attempts: Record<string, unknown>[] = [];
  const insert = async (row: Record<string, unknown>) => {
    attempts.push(row);
    const unknown = Object.keys(row).find((column) => !has.includes(column));
    return unknown
      ? { data: null, error: refuse(unknown) }
      : { data: { id: 'lead-1', created_at: '2026-12-21T00:00:00Z' }, error: null };
  };
  return { insert, attempts };
}

const BASELINE = ['user_id', 'name', 'lead_type', 'message', 'encrypted_email', 'encrypted_phone', 'form_data'];
const enquiry = {
  user_id: 'agent-1',
  name: 'Sam',
  lead_type: 'contact',
  message: 'Is 12 Main St still for sale?',
  encrypted_email: 'enc:v1:a',
  encrypted_phone: null,
  email_hash: 'aa',
  phone_hash: null,
  visitor_id: '7e0a7d1c-0000-4000-8000-000000000000',
  form_data: undefined,
};

describe('missingColumn', () => {
  it.each([
    ['a write PostgREST refuses', unknownToPostgrest('email_hash')],
    ['a write Postgres refuses', undefinedOnWrite('email_hash')],
    ['a read or filter', undefinedOnRead('email_hash')],
  ])('names the column for %s', (_name, error) => {
    expect(missingColumn(error, 'leads')).toBe('email_hash');
  });

  it.each([
    ['no error', null],
    ['another table', undefinedOnWrite('email_hash', 'contacts')],
    ['a trigger naming a field NEW lacks', { code: '42703', message: 'record "new" has no field "email_hash"' }],
    ['a column with no table named', { code: '42703', message: 'column "email_hash" does not exist' }],
    ['the same words under another code', { code: 'P0001', message: undefinedOnWrite('email_hash').message }],
    ['a missing table', { code: 'PGRST205', message: "Could not find the table 'public.leads' in the schema cache" }],
  ])('is null for %s', (_name, error) => {
    expect(missingColumn(error, 'leads')).toBeNull();
  });
});

describe('insertLead', () => {
  it('stores once, whole, when the database is up to date', async () => {
    const { insert, attempts } = leadsTable([...BASELINE, 'email_hash', 'phone_hash', 'visitor_id']);
    const { lead, dropped } = await insertLead(enquiry, insert);
    expect(lead).toMatchObject({ id: 'lead-1' });
    expect(dropped).toEqual([]);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ email_hash: 'aa', message: enquiry.message });
  });

  it.each([
    ['PGRST204', unknownToPostgrest],
    ['42703', undefinedOnWrite],
  ])('stores the lead without the optional columns that do not exist (%s)', async (_code, refuse) => {
    const { insert, attempts } = leadsTable(BASELINE, refuse);
    const { lead, dropped } = await insertLead(enquiry, insert);
    expect(lead).toMatchObject({ id: 'lead-1' });
    expect([...dropped].sort()).toEqual(['email_hash', 'phone_hash', 'visitor_id']);
    expect(attempts.at(-1)).toEqual({
      user_id: 'agent-1',
      name: 'Sam',
      lead_type: 'contact',
      message: enquiry.message,
      encrypted_email: 'enc:v1:a',
      encrypted_phone: null,
    });
  });

  it.each(['encrypted_email', 'encrypted_phone', 'user_id', 'message'])(
    'fails when %s is what is missing, rather than storing a lead without it',
    async (column) => {
      const { insert } = leadsTable([...BASELINE, 'email_hash', 'phone_hash', 'visitor_id'].filter((c) => c !== column));
      await expect(insertLead(enquiry, insert)).rejects.toThrow(column);
    }
  );

  it('keeps contact details and the visitor\'s words off the optional list', () => {
    for (const column of ['user_id', 'name', 'lead_type', 'encrypted_email', 'encrypted_phone', 'message', 'form_data']) {
      expect(OPTIONAL_LEAD_COLUMNS).not.toContain(column);
    }
  });

  it.each([
    ['23503', 'insert or update on table "leads" violates foreign key constraint'],
    ['23514', 'new row violates check constraint'],
    ['57014', 'canceling statement due to statement timeout'],
    ['PGRST205', "Could not find the table 'public.leads' in the schema cache"],
  ])('throws a real error (%s) after one attempt, with its code', async (code, message) => {
    const insert = vi.fn(async () => ({ data: null, error: { code, message } }));
    const failure = insertLead(enquiry, insert);
    await expect(failure).rejects.toBeInstanceOf(Error);
    await expect(failure).rejects.toThrow(`${message} (${code})`);
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it('throws a real error met on a retry', async () => {
    const insert = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: unknownToPostgrest('email_hash') })
      .mockResolvedValueOnce({ data: null, error: { code: '23505', message: 'duplicate key' } });
    await expect(insertLead(enquiry, insert)).rejects.toThrow('duplicate key');
    expect(insert).toHaveBeenCalledTimes(2);
  });

  it('stops when the database keeps naming a column already given up', async () => {
    const insert = vi.fn(async () => ({ data: null, error: unknownToPostgrest('email_hash') }));
    await expect(insertLead(enquiry, insert)).rejects.toThrow('email_hash');
    expect(insert).toHaveBeenCalledTimes(2);
  });
});

describe('findEarlierLead', () => {
  it('returns the earlier lead', async () => {
    const lookup = async () => ({ data: { id: 'old' }, error: null });
    expect(await findEarlierLead('email_hash', lookup)).toEqual({ earlier: { id: 'old' }, missing: null });
  });

  it('finds none when the lookup column does not exist, and says which', async () => {
    const lookup = async () => ({ data: null, error: undefinedOnRead('email_hash') });
    expect(await findEarlierLead('email_hash', lookup)).toEqual({ earlier: null, missing: 'email_hash' });
  });

  it.each([
    ['another missing column', undefinedOnRead('message')],
    ['a permission error', { code: '42501', message: 'permission denied for table leads' }],
    ['a failure with no code', { message: 'TypeError: fetch failed' }],
  ])('throws on %s', async (_name, error) => {
    await expect(findEarlierLead('email_hash', async () => ({ data: null, error }))).rejects.toThrow(error.message);
  });
});

describe('withoutMissingColumns on a read', () => {
  it('returns a real error to the caller untouched', async () => {
    const error = { code: '08006', message: 'connection failure' };
    const { result, dropped } = await withoutMissingColumns({
      table: 'leads',
      columns: ['id', 'timeline'],
      optional: ['timeline'],
      run: async () => ({ data: null, error }),
    });
    expect(result.error).toBe(error);
    expect(dropped).toEqual([]);
  });
});

describe('checkLeadLock', () => {
  const client = (answer: () => Promise<{ data: unknown; error: DbError | null }>) => ({ rpc: vi.fn(answer) });

  it('asks about this lead and this agent', async () => {
    const db = client(async () => ({ data: [], error: null }));
    expect(await checkLeadLock(db, 'agent-1', 'lead-1')).toEqual({ state: 'unlocked' });
    expect(db.rpc).toHaveBeenCalledWith('locked_lead_ids', { _user_id: 'agent-1', _lead_ids: ['lead-1'] });
  });

  it('is locked when the lead is named', async () => {
    const db = client(async () => ({ data: ['lead-1'], error: null }));
    expect(await checkLeadLock(db, 'agent-1', 'lead-1')).toEqual({ state: 'locked' });
  });

  it.each([
    ['the function does not exist', async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } })],
    ['the call fails', async () => ({ data: null, error: { code: '57014', message: 'timeout' } })],
    ['the answer is not a list', async () => ({ data: null, error: null })],
    ['the call throws', async () => { throw new Error('network down'); }],
  ])('is unknown, with a reason to report, when %s', async (_name, answer) => {
    const lock = await checkLeadLock(client(answer), 'agent-1', 'lead-1');
    expect(lock.state).toBe('unknown');
    expect(lock).toHaveProperty('error', expect.any(Error));
  });
});

describe('the agent and the limiter on an older database', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function profiles(answer: (columns: string) => { data: unknown; error: DbError | null }) {
    return {
      from: () => ({ select: (columns: string) => ({ eq: () => ({ single: async () => answer(columns) }) }) }),
      auth: { admin: { getUserById: async () => ({ data: { user: { email: 'agent@example.com' } }, error: null }) } },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
  }

  it('still reaches the agent when a profile column is missing', async () => {
    const db = profiles((columns) =>
      columns.includes('notification_preferences')
        ? { data: null, error: undefinedOnRead('notification_preferences', 'profiles') }
        : { data: { full_name: 'Ann Agent' }, error: null }
    );
    expect(await getAgentContact(db, 'agent-1')).toMatchObject({
      email: 'agent@example.com',
      fullName: 'Ann Agent',
      notificationPreferences: null,
    });
  });

  it('still returns null when the profile read really fails', async () => {
    const db = profiles(() => ({ data: null, error: { code: '42501', message: 'permission denied' } }));
    expect(await getAgentContact(db, 'agent-1')).toBeNull();
  });

  const limiterDb = (error: DbError) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ({ rpc: async () => ({ data: null, error }) }) as any;

  it('limits in this process when check_rate_limit does not exist', async () => {
    const db = limiterDb({ code: 'PGRST202', message: 'Could not find the function' });
    const limit = createLocalLimiter(() => 0);
    const ask = () => checkLeadRateLimit(db, 'ip', 'submit-lead', RATE_LIMITS.submission, limit);
    for (let i = 0; i < 5; i++) expect(await ask()).toMatchObject({ allowed: true, functionMissing: true });
    expect((await ask()).allowed).toBe(false);
  });

  it('still refuses when the limiter fails for any other reason', async () => {
    const db = limiterDb({ code: '57014', message: 'timeout' });
    expect((await checkLeadRateLimit(db, 'ip', 'submit-lead', RATE_LIMITS.submission)).allowed).toBe(false);
  });

  it('opens a new window when the old one has passed', () => {
    let now = 0;
    const limit = createLocalLimiter(() => now);
    const config = { maxRequests: 1, windowSeconds: 60 };
    expect(limit('a', config).allowed).toBe(true);
    expect(limit('a', config).allowed).toBe(false);
    expect(limit('b', config).allowed).toBe(true);
    now = 60_000;
    expect(limit('a', config).allowed).toBe(true);
  });
});

describe('submit-lead and notify-lead use it', () => {
  const read = (name: string) => readFileSync(resolve(__dirname, `../${name}/index.ts`), 'utf8');

  it('hands contact details on only when the lead is known to be unlocked', () => {
    expect(read('submit-lead')).toContain("if (zapierWebhookUrl && lock.state === 'unlocked')");
    expect(read('notify-lead')).toContain("lock.state === 'unlocked'\n      ? await Promise.all([");
    for (const name of ['submit-lead', 'notify-lead']) {
      expect(read(name)).not.toMatch(/rpc\(['"]locked_lead_ids/);
    }
  });
});
