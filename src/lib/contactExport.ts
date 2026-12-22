/**
 * Downloading the client list as a CSV file (US-722). Loaded on click.
 *
 * The first twelve columns are the import template's, so the file goes back in
 * through Import (US-700); the rest are for reading and the import skips them.
 *
 * Email and phone are opened by pii-crypto, a hundred clients a call, which
 * keeps the details of a client copied from a locked lead shut. Those people
 * are still in the file, without them, and the agent is told how many.
 */
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import {
  contactName,
  MISSING_COLUMN_CODE,
  relationshipLabel,
  toHousehold,
} from '@/hooks/useContacts';
import { downloadCsv, TEMPLATE_HEADERS } from '@/lib/contactCsvImport';
import { toCsv } from '@/lib/csv';
import { formatDate } from '@/lib/dateFormat';
import { errorHandler } from '@/lib/errorHandler';
import { HOUSEHOLD_RELATIONS } from '@/lib/householdRelations';
import { parseCalendarDate, toCalendarDate } from '@/lib/keyDates';
import {
  DECRYPT_BATCH,
  decryptContactBatch,
  isEncryptedPII,
  type DecryptedContactDetails,
} from '@/lib/pii';
import { readAllRows } from '@/lib/readAllRows';
import { useAuthStore } from '@/stores/useAuthStore';

const COLUMNS =
  'id, first_name, last_name, encrypted_email, encrypted_phone, relationship, address, city, state, zip_code, occupation, employer, referred_by, source, household, interests, tags, notes, last_contacted_at, next_touch_at, created_at';
const COLUMNS_WITH_REFERRER = `${COLUMNS}, referred_by_contact_id` as const;

export interface ExportKeyDate {
  contact_id: string;
  kind: string;
  label: string;
  person_name: string | null;
  event_date: string;
  year_known: boolean;
}

const readContactColumns = (userId: string, columns: typeof COLUMNS_WITH_REFERRER) =>
  readAllRows((from, to, counted) =>
    supabase
      .from('contacts')
      .select(columns, counted ? { count: 'exact' } : undefined)
      .eq('user_id', userId)
      .order('first_name', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to)
  );
export type ExportContact = Awaited<ReturnType<typeof readContactColumns>>[number];

/** The app can go out before the database has the referrer column (US-724). */
async function readContacts(userId: string): Promise<ExportContact[]> {
  try {
    return await readContactColumns(userId, COLUMNS_WITH_REFERRER);
  } catch (error) {
    if ((error as { code?: string }).code !== MISSING_COLUMN_CODE) throw error;
    return readContactColumns(userId, COLUMNS as typeof COLUMNS_WITH_REFERRER);
  }
}

const readKeyDates = (userId: string) =>
  readAllRows((from, to, counted) =>
    supabase
      .from('contact_key_dates')
      .select(
        'id, contact_id, kind, label, person_name, event_date, year_known',
        counted ? { count: 'exact' } : undefined
      )
      .eq('user_id', userId)
      .order('event_date', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to)
  );

export const EXPORT_HEADERS = [
  ...TEMPLATE_HEADERS,
  'Relationship',
  'Interests',
  'Household',
  'Other dates',
  'Occupation',
  'Employer',
  'Referred by',
  'Source',
  'Last contacted',
  'Next reminder',
  'Added',
];

const day = (timestamp: string | null): string =>
  timestamp ? toCalendarDate(new Date(timestamp)) : '';

/** "1980-05-14", which reads the same in every country, or "May 14" without a year. */
function dateCell(d: ExportKeyDate | undefined): string {
  if (!d) return '';
  const date = parseCalendarDate(d.event_date);
  return d.year_known || !date ? d.event_date : formatDate(date, 'MMM d');
}

const latest = (a: ExportKeyDate, b: ExportKeyDate) =>
  Number(b.year_known) - Number(a.year_known) || b.event_date.localeCompare(a.event_date);

export function exportRow(
  c: ExportContact,
  details: DecryptedContactDetails | undefined,
  dates: readonly ExportKeyDate[],
  /** The name of the client who referred them, if one did. */
  referrer = ''
): string[] {
  const readable = (value: string | null | undefined) => (isEncryptedPII(value) ? '' : value) || '';
  // Their own birthday. A partner's or child's says whose it is.
  const birthday = dates.find((d) => d.kind === 'birthday' && !d.person_name);
  const closing = dates
    .filter((d) => d.kind === 'home_anniversary' || d.kind === 'closing')
    .sort(latest)[0];
  const relation = (value: string) =>
    HOUSEHOLD_RELATIONS.find((r) => r.value === value)?.label ?? value;

  return [
    c.first_name,
    c.last_name ?? '',
    readable(details?.email),
    readable(details?.phone),
    dateCell(birthday),
    dateCell(closing),
    c.tags.join('; '),
    c.address ?? '',
    c.city ?? '',
    c.state ?? '',
    c.zip_code ?? '',
    c.notes ?? '',
    relationshipLabel(c.relationship),
    c.interests.join('; '),
    toHousehold(c.household)
      .map((m) => `${m.name} (${[relation(m.relation), m.notes].filter(Boolean).join(': ')})`)
      .join('; '),
    dates
      .filter((d) => d !== birthday && d !== closing)
      .map((d) => `${d.label}${d.person_name ? ` (${d.person_name})` : ''}: ${dateCell(d)}`)
      .join('; '),
    c.occupation ?? '',
    c.employer ?? '',
    [...new Set([referrer, c.referred_by?.trim()])].filter(Boolean).join('; '),
    c.source ?? '',
    day(c.last_contacted_at),
    day(c.next_touch_at),
    day(c.created_at),
  ];
}

const MAX_RETRIES = 3;

/**
 * One batch, tried again when the answer was lost or the per-minute limit was
 * reached. Throws rather than leave people without details: a file with gaps
 * looks complete.
 */
async function openBatch(
  ids: string[],
  sleep: (ms: number) => Promise<void>
): Promise<DecryptedContactDetails[]> {
  for (let retries = 1; ; retries++) {
    try {
      return await decryptContactBatch(ids);
    } catch (error) {
      const { status, retryAfterSeconds } = error as {
        status?: number;
        retryAfterSeconds?: number;
      };
      const worthRetrying = status === undefined || status === 429 || status >= 500;
      if (!worthRetrying || retries > MAX_RETRIES) throw error;
      await sleep(
        status === 429 ? Math.min(retryAfterSeconds ?? 30, 60) * 1000 : 1000 * 2 ** retries
      );
    }
  }
}

const people = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'client' : 'clients'}`;

export interface ExportResult {
  count: number;
  /** Whose email and phone are not in the file and why; empty when nobody. */
  leftOut: string;
}

export async function exportContacts(options: {
  userId: string;
  /** Null for everyone. */
  ids: string[] | null;
  onProgress?: (done: number) => void;
  sleep?: (ms: number) => Promise<void>;
}): Promise<ExportResult> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const [all, keyDates] = await Promise.all([
    readContacts(options.userId),
    readKeyDates(options.userId),
  ]);
  const wanted = options.ids && new Set(options.ids);
  const contacts = wanted ? all.filter((c) => wanted.has(c.id)) : all;

  const datesOf = new Map<string, ExportKeyDate[]>();
  for (const d of keyDates) datesOf.set(d.contact_id, [...(datesOf.get(d.contact_id) ?? []), d]);

  const details = new Map<string, DecryptedContactDetails>();
  for (let i = 0; i < contacts.length; i += DECRYPT_BATCH) {
    const batch = contacts.slice(i, i + DECRYPT_BATCH);
    const ids = batch.filter((c) => c.encrypted_email || c.encrypted_phone).map((c) => c.id);
    if (ids.length > 0) for (const d of await openBatch(ids, sleep)) details.set(d.id, d);
    options.onProgress?.(i + batch.length);
  }

  let locked = 0;
  let unread = 0;
  for (const c of contacts) {
    const d = details.get(c.id);
    if (d?.locked) locked++;
    else if (
      (c.encrypted_email && (!d?.email || isEncryptedPII(d.email))) ||
      (c.encrypted_phone && (!d?.phone || isEncryptedPII(d.phone)))
    ) {
      unread++;
    }
  }

  const names = new Map(all.map((c) => [c.id, contactName(c)]));
  downloadCsv(
    `clients-${toCalendarDate(new Date())}.csv`,
    toCsv([
      EXPORT_HEADERS,
      ...contacts.map((c) =>
        exportRow(
          c,
          details.get(c.id),
          datesOf.get(c.id) ?? [],
          names.get(c.referred_by_contact_id ?? '')
        )
      ),
    ])
  );
  return {
    count: contacts.length,
    leftOut: [
      locked &&
        `The email and phone of ${people(locked)} are not in the file: they came from leads over your plan's monthly limit.`,
      unread && `The email or phone of ${people(unread)} could not be read and is blank.`,
    ]
      .filter(Boolean)
      .join(' '),
  };
}

/** The Export button: the rows on the page, and what to tell the agent after. */
export async function exportShown(
  shown: readonly { id: string }[],
  total: number,
  onProgress: (done: number) => void
): Promise<void> {
  const userId = useAuthStore.getState().user?.id;
  if (!userId) throw new Error('User not authenticated');
  const everyone = shown.length === total;
  try {
    const { count, leftOut } = await exportContacts({
      userId,
      ids: everyone ? null : shown.map((c) => c.id),
      onProgress,
    });
    toast.success(everyone ? `Exported ${people(count)}` : `Exported the ${people(count)} shown`, {
      description: leftOut || undefined,
      duration: leftOut ? 15_000 : undefined,
    });
  } catch (error) {
    errorHandler.captureException(error as Error, {
      action: 'export_contacts',
      component: 'Clients',
    });
    throw error;
  }
}
