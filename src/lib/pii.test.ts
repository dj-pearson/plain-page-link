import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  encryptPII,
  isEncryptedPII,
  encryptPIIBatch,
  decryptLeadContacts,
  decryptOwnProfilePhone,
  findContactsMatchingLead,
  findContactsMatchingDetails,
  indexOwnContacts,
  withoutCiphertext,
} from './pii';

/**
 * Since US-066 the crypto lives in the `pii-crypto` Edge Function and the key
 * never reaches the browser, so these tests exercise the client half: the local
 * short-circuits, position preservation across an encrypt batch, and the
 * failure behaviour.
 *
 * US-119 changed the decrypt contract. It used to post raw ciphertext and get
 * plaintext back, for any valid JWT, with no check that the caller could ever
 * have read those rows — and audit_table_change stores to_jsonb(NEW) for
 * `leads`, so audit_logs held a copy of every ciphertext ever written. Decrypt
 * is addressed by row id now, and the function filters to rows the caller owns.
 * The invariant these protect is that the client never sends a ciphertext to be
 * opened.
 */

const PREFIX = 'enc:v1:';
let invocations: { op: string; body: Record<string, unknown> }[] = [];
let failNextCall = false;
let echoPlaintextNextCall = false;
let profilePhoneReply: string | null = '+1 555 000 1111';
let profileReplyExtra: Record<string, unknown> = {};
/** Replies to match_contacts_for_lead, one per call; the last one repeats. */
let matchReplies: { matches: unknown[]; complete: boolean }[] = [];

// pii.ts calls pii-crypto through callEdgeFunction (US-622). Route it into the
// invoke mock below so the existing replies and failure switches still apply.
vi.mock('@/lib/edgeFunctions', async () => {
  const { supabase } = await import('@/integrations/supabase/client');
  return {
    callEdgeFunction: async (name: string, opts: { body: Record<string, unknown> }) => {
      const { data, error } = await (
        supabase.functions.invoke as unknown as (
          n: string,
          o: { body: Record<string, unknown> }
        ) => Promise<{ data: unknown; error: unknown }>
      )(name, { body: opts.body });
      if (error) throw error;
      return data;
    },
  };
});

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    functions: {
      invoke: vi.fn(async (_name: string, opts: { body: Record<string, unknown> }) => {
        const body = opts.body;
        invocations.push({ op: String(body.op), body });

        if (failNextCall) {
          failNextCall = false;
          return { data: null, error: new Error('edge function unreachable') };
        }

        if (body.op === 'encrypt' && echoPlaintextNextCall) {
          // What pii-crypto did before US-694 when a value failed to encrypt.
          echoPlaintextNextCall = false;
          return { data: { values: body.values }, error: null };
        }

        if (body.op === 'encrypt') {
          const values = body.values as string[];
          return {
            data: { values: values.map((v) => PREFIX + btoa(unescape(encodeURIComponent(v)))) },
            error: null,
          };
        }

        if (body.op === 'decrypt_leads') {
          const ids = body.leadIds as string[];
          // The real function returns only rows the caller owns; 'not-mine'
          // stands in for one they do not.
          return {
            data: {
              leads: ids
                .filter((id) => id !== 'not-mine')
                .map((id) =>
                  id === 'bad-key'
                    ? { id, email: null, phone: `phone-${id}`, undecryptable: ['email'] }
                    : { id, email: `${id}@example.com`, phone: `phone-${id}` }
                ),
            },
            error: null,
          };
        }

        if (body.op === 'match_contacts_for_lead' || body.op === 'match_contacts_for_details') {
          const reply = matchReplies.length > 1 ? matchReplies.shift() : matchReplies[0];
          return { data: reply ?? null, error: null };
        }

        if (body.op === 'index_contacts') {
          return { data: { hashed: 1, failed: 0, complete: true }, error: null };
        }

        if (body.op === 'decrypt_profile') {
          return { data: { phone: profilePhoneReply, ...profileReplyExtra }, error: null };
        }

        return { data: null, error: new Error(`unexpected op ${String(body.op)}`) };
      }),
    },
  },
}));

beforeEach(() => {
  invocations = [];
  failNextCall = false;
  echoPlaintextNextCall = false;
});

describe('isEncryptedPII', () => {
  it('recognises the envelope and nothing else', () => {
    expect(isEncryptedPII(`${PREFIX}abc`)).toBe(true);
    expect(isEncryptedPII('enc:v2:k2026a:abc')).toBe(true);
    expect(isEncryptedPII('enc:v3:abc')).toBe(false);
    expect(isEncryptedPII('+1 555 000 1111')).toBe(false);
    expect(isEncryptedPII(null)).toBe(false);
    expect(isEncryptedPII(undefined)).toBe(false);
    expect(isEncryptedPII('')).toBe(false);
  });
});

const ROW = '6f1c2a54-9b0e-4c7f-8d2e-1a3b5c7d9e0f';
const OTHER = '0a9b8c7d-6e5f-4a3b-9c2d-1e0f2a3b4c5d';
const at = (field: Parameters<typeof encryptPII>[1]['field'], rowId = ROW) => ({ field, rowId });
const four = [
  at('leads.encrypted_email'),
  at('leads.encrypted_phone'),
  at('contacts.encrypted_email', OTHER),
  at('contacts.encrypted_phone', OTHER),
];

describe('encryptPIIBatch', () => {
  it('preserves positions and only sends what needs work', async () => {
    const result = await encryptPIIBatch(['one', null, '', 'two'], four);

    expect(result[1]).toBeNull();
    expect(result[2]).toBe('');
    expect(isEncryptedPII(result[0] as string)).toBe(true);
    expect(isEncryptedPII(result[3] as string)).toBe(true);
    expect(invocations).toHaveLength(1);
    expect(invocations[0].body.values).toEqual(['one', 'two']);
  });

  it('sends each value with the column and row it will be stored in (US-705)', async () => {
    await encryptPIIBatch(['a@x.co', null, '', '555'], four);
    // Targets travel with the values they belong to, skipped values and all.
    expect(invocations[0].body.targets).toEqual([four[0], four[3]]);
  });

  it('refuses a batch without one target per value', async () => {
    await expect(encryptPIIBatch(['a', 'b'], [four[0]])).rejects.toThrow(/one target per value/);
    expect(invocations).toHaveLength(0);
  });

  it('makes no request when nothing needs encrypting', async () => {
    await encryptPIIBatch([null, undefined, ''], four.slice(0, 3));
    expect(invocations).toHaveLength(0);
  });

  it('fails closed, so plaintext is never written into an encrypted column', async () => {
    failNextCall = true;
    await expect(encryptPIIBatch(['secret'], [four[0]])).rejects.toThrow();
  });

  it('refuses a reply that hands back plaintext instead of ciphertext (US-694)', async () => {
    echoPlaintextNextCall = true;
    await expect(encryptPIIBatch(['jane@example.com'], [four[0]])).rejects.toThrow(/not encrypted/);
  });
});

describe('encryptPII', () => {
  it('passes empty values through without a request', async () => {
    expect(await encryptPII(null, four[0])).toBeNull();
    expect(await encryptPII(undefined, four[0])).toBeUndefined();
    expect(await encryptPII('', four[0])).toBe('');
    expect(invocations).toHaveLength(0);
  });
});

describe('decryptLeadContacts', () => {
  it('sends ids, never ciphertext', async () => {
    await decryptLeadContacts(['lead-1', 'lead-2']);

    expect(invocations).toHaveLength(1);
    expect(invocations[0].op).toBe('decrypt_leads');
    expect(invocations[0].body.leadIds).toEqual(['lead-1', 'lead-2']);
    // The whole point: no ciphertext leaves the browser to be opened.
    expect(invocations[0].body).not.toHaveProperty('values');
  });

  it('returns a map keyed by id', async () => {
    const map = await decryptLeadContacts(['lead-1']);
    expect(map.get('lead-1')).toEqual({
      id: 'lead-1',
      email: 'lead-1@example.com',
      phone: 'phone-lead-1',
    });
  });

  it('passes through which fields would not decrypt (US-707)', async () => {
    const map = await decryptLeadContacts(['bad-key']);
    expect(map.get('bad-key')).toEqual({
      id: 'bad-key',
      email: null,
      phone: 'phone-bad-key',
      undecryptable: ['email'],
    });
  });

  it('omits a row the caller does not own rather than erroring', async () => {
    const map = await decryptLeadContacts(['lead-1', 'not-mine']);
    expect(map.has('lead-1')).toBe(true);
    expect(map.has('not-mine')).toBe(false);
  });

  it('de-duplicates and skips empty ids', async () => {
    await decryptLeadContacts(['lead-1', 'lead-1', '']);
    expect(invocations[0].body.leadIds).toEqual(['lead-1']);
  });

  it('makes no request for an empty list', async () => {
    const map = await decryptLeadContacts([]);
    expect(map.size).toBe(0);
    expect(invocations).toHaveLength(0);
  });

  it('fails open: an unreachable function empties the map rather than throwing', async () => {
    failNextCall = true;
    const map = await decryptLeadContacts(['lead-1']);
    expect(map.size).toBe(0);
  });
});

describe('decryptOwnProfilePhone', () => {
  it('names no row — the function picks it from the JWT', async () => {
    const phone = await decryptOwnProfilePhone();

    expect(phone).toBe('+1 555 000 1111');
    expect(invocations[0].op).toBe('decrypt_profile');
    expect(Object.keys(invocations[0].body)).toEqual(['op']);
  });

  // US-237: it used to return null here, and useProfile substituted the stored
  // column — ciphertext — which the form then showed and re-encrypted on save.
  it('throws when the call fails, rather than letting ciphertext stand in', async () => {
    failNextCall = true;
    await expect(decryptOwnProfilePhone()).rejects.toThrow();
  });

  it('throws when pii-crypto reports the value as undecryptable (US-707)', async () => {
    profilePhoneReply = null;
    profileReplyExtra = { undecryptable: ['phone'] };
    try {
      await expect(decryptOwnProfilePhone()).rejects.toThrow(/could not be decrypted/);
    } finally {
      profilePhoneReply = '+1 555 000 1111';
      profileReplyExtra = {};
    }
  });

  it('throws when pii-crypto hands the value back still encrypted', async () => {
    profilePhoneReply = `${PREFIX}eyJjaXBoZXJ0ZXh0IjoiIn0=`;
    try {
      await expect(decryptOwnProfilePhone()).rejects.toThrow(/could not be decrypted/);
    } finally {
      profilePhoneReply = '+1 555 000 1111';
    }
  });

  it('returns null for a profile with no phone', async () => {
    profilePhoneReply = null;
    try {
      expect(await decryptOwnProfilePhone()).toBeNull();
    } finally {
      profilePhoneReply = '+1 555 000 1111';
    }
  });
});

describe('findContactsMatchingLead (US-629)', () => {
  const dana = {
    id: 'c1',
    first_name: 'Dana',
    last_name: 'Reyes',
    lead_id: null,
    matched_on: 'email',
  };

  it('sends only the lead id and returns the matches', async () => {
    matchReplies = [{ matches: [dana], complete: true }];
    expect(await findContactsMatchingLead('lead-1')).toEqual([dana]);
    expect(invocations).toEqual([
      { op: 'match_contacts_for_lead', body: { op: 'match_contacts_for_lead', leadId: 'lead-1' } },
    ]);
  });

  it('asks again while pii-crypto is still fingerprinting the sphere', async () => {
    matchReplies = [
      { matches: [], complete: false },
      { matches: [], complete: false },
      { matches: [dana], complete: true },
    ];
    expect(await findContactsMatchingLead('lead-1')).toEqual([dana]);
    expect(invocations).toHaveLength(3);
  });

  it('stops after a fixed number of rounds on a very large sphere', async () => {
    matchReplies = [{ matches: [], complete: false }];
    expect(await findContactsMatchingLead('lead-1')).toEqual([]);
    expect(invocations).toHaveLength(8);
  });

  it('throws when pii-crypto cannot answer, so the caller can decide', async () => {
    failNextCall = true;
    await expect(findContactsMatchingLead('lead-1')).rejects.toThrow();
  });
});

describe('findContactsMatchingDetails (US-670)', () => {
  const dana = {
    id: 'c1',
    first_name: 'Dana',
    last_name: 'Reyes',
    lead_id: null,
    matched_on: 'email',
  };

  it('sends the trimmed details and the contact being edited', async () => {
    matchReplies = [{ matches: [dana], complete: true }];
    expect(
      await findContactsMatchingDetails({
        email: ' dana@example.com ',
        phone: '',
        excludeContactId: 'c9',
      })
    ).toEqual([dana]);
    expect(invocations).toEqual([
      {
        op: 'match_contacts_for_details',
        body: {
          op: 'match_contacts_for_details',
          email: 'dana@example.com',
          phone: null,
          excludeContactId: 'c9',
        },
      },
    ]);
  });

  it('asks nothing when there is no email or phone', async () => {
    expect(await findContactsMatchingDetails({ email: ' ', phone: null })).toEqual([]);
    expect(invocations).toHaveLength(0);
  });

  it('asks again while fingerprinting, but stops at a match or after three rounds', async () => {
    matchReplies = [
      { matches: [], complete: false },
      { matches: [dana], complete: false },
      { matches: [], complete: true },
    ];
    expect(await findContactsMatchingDetails({ email: 'dana@example.com' })).toEqual([dana]);
    expect(invocations).toHaveLength(2);

    invocations = [];
    matchReplies = [{ matches: [], complete: false }];
    expect(await findContactsMatchingDetails({ email: 'dana@example.com' })).toEqual([]);
    expect(invocations).toHaveLength(3);
  });

  it('throws when pii-crypto cannot answer, so the form can save without it', async () => {
    failNextCall = true;
    await expect(findContactsMatchingDetails({ phone: '512 555 0142' })).rejects.toThrow();
  });
});

describe('indexOwnContacts (US-640)', () => {
  it('sends only the op: the rows are chosen by the JWT, not the caller', async () => {
    expect(await indexOwnContacts()).toBe(true);
    expect(invocations).toEqual([{ op: 'index_contacts', body: { op: 'index_contacts' } }]);
  });

  it('never throws when pii-crypto is unreachable', async () => {
    failNextCall = true;
    await expect(indexOwnContacts()).resolves.toBe(false);
  });
});

describe('withoutCiphertext (US-707)', () => {
  it('nulls a value still in an envelope and names it, so it is never shown or saved back', () => {
    expect(
      withoutCiphertext({ id: 'l', email: 'enc:v1:abc', phone: '801', undecryptable: undefined })
    ).toEqual({ id: 'l', email: null, phone: '801', undecryptable: ['email'] });
    expect(
      withoutCiphertext({ id: 'l', email: null, phone: 'enc:v2:k:x', undecryptable: ['email'] })
    ).toEqual({ id: 'l', email: null, phone: null, undecryptable: ['email', 'phone'] });
  });

  it('leaves a clean row as it is', () => {
    const row = { id: 'l', email: 'a@b.co', phone: null };
    expect(withoutCiphertext(row)).toBe(row);
  });
});
