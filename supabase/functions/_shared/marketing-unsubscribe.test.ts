/**
 * US-425: the free-tool drips' unsubscribe link went to a route that did not
 * exist, the bio drip had none, and nothing checked for an opt-out.
 *
 * These pin the parts that decide whether an opt-out works: tokens that cannot
 * be forged or moved to another capture, links that reach both the page and
 * the RFC 8058 endpoint, and a suppression check that blocks a send (and
 * refuses to guess when the database cannot answer).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  isSuppressed,
  SuppressionCheckUnavailable,
  parseUnsubscribeRequest,
  postalAddress,
  signUnsubscribe,
  unsubscribeFooterHtml,
  unsubscribeFooterText,
  unsubscribeHeaders,
  unsubscribeLinks,
  unsubscribeSecret,
  verifyUnsubscribe,
  signUnsubscribeV2,
  isV2UnsubscribeToken,
  V1_TOKENS_ACCEPTED_UNTIL,
  type SuppressionClient,
  type SuppressionQuery,
  likePrefix,
} from './marketing-unsubscribe.ts';
import { emailLookupHash } from './spam-guard.ts';
import { parseKeyring } from './keyring.ts';
import { writeLookupHash } from './lookup-hash.ts';

const SECRET = 'test-secret-value';
const V1 = { secret: SECRET };
const BEFORE_CUTOFF = new Date('2027-06-01T00:00:00Z');
const CAPTURE = '3f2b6c1e-9a4d-4e8b-8c2f-1a2b3c4d5e6f';
const OTHER = '11111111-2222-4333-8444-555555555555';
const ORIGINS = { siteUrl: 'https://agentbio.net', functionsUrl: 'https://functions.agentbio.net' };

afterEach(() => {
  delete (globalThis as Record<string, unknown>).Deno;
});

describe('unsubscribe tokens', () => {
  it('verifies a token for the list and capture it was made for', async () => {
    const token = await signUnsubscribe('listing', CAPTURE, SECRET);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(await verifyUnsubscribe('listing', CAPTURE, token, V1, BEFORE_CUTOFF)).toBe(true);
    expect(await verifyUnsubscribe('listing', CAPTURE.toUpperCase(), token, V1, BEFORE_CUTOFF)).toBe(true);
  });

  it('rejects the token on another capture, another list, or another key', async () => {
    const token = await signUnsubscribe('listing', CAPTURE, SECRET);
    expect(await verifyUnsubscribe('listing', OTHER, token, V1, BEFORE_CUTOFF)).toBe(false);
    expect(await verifyUnsubscribe('bio', CAPTURE, token, V1, BEFORE_CUTOFF)).toBe(false);
    expect(await verifyUnsubscribe('listing', CAPTURE, token, { secret: 'another-secret' }, BEFORE_CUTOFF)).toBe(false);
  });

  it('rejects malformed tokens and capture ids without throwing', async () => {
    expect(await verifyUnsubscribe('listing', CAPTURE, 'abc', V1, BEFORE_CUTOFF)).toBe(false);
    expect(await verifyUnsubscribe('listing', 'not-a-uuid', 'a'.repeat(64), V1, BEFORE_CUTOFF)).toBe(false);
  });

  it('is not the same value as the lead email hash made with the same key', async () => {
    const token = await signUnsubscribe('listing', CAPTURE, SECRET);
    expect(token).not.toBe(await emailLookupHash(`listing:${CAPTURE}`, SECRET));
  });
});

describe('unsubscribeLinks / headers / footer', () => {
  it('points the body link at /unsubscribe and the header at the one-click function', async () => {
    const links = await unsubscribeLinks('bio', CAPTURE, { secret: SECRET }, ORIGINS);
    const page = new URL(links.pageUrl);
    expect(page.origin + page.pathname).toBe('https://agentbio.net/unsubscribe');
    expect(page.searchParams.get('l')).toBe('bio');
    expect(page.searchParams.get('c')).toBe(CAPTURE);
    const oneClick = new URL(links.oneClickUrl);
    expect(oneClick.origin + oneClick.pathname).toBe('https://functions.agentbio.net/email-unsubscribe');
    expect(oneClick.search).toBe(page.search);
    expect(await verifyUnsubscribe('bio', CAPTURE, page.searchParams.get('t')!, V1, BEFORE_CUTOFF)).toBe(true);
  });

  it('sends RFC 8058 one-click headers', async () => {
    const links = await unsubscribeLinks('listing', CAPTURE, { secret: SECRET }, ORIGINS);
    expect(unsubscribeHeaders(links)).toEqual({
      'List-Unsubscribe': `<${links.oneClickUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
  });

  it('escapes the ampersands in the footer href', async () => {
    const links = await unsubscribeLinks('listing', CAPTURE, { secret: SECRET }, ORIGINS);
    const html = unsubscribeFooterHtml(links, 'Because.');
    expect(html).toContain(links.pageUrl.replace(/&/g, '&amp;'));
    expect(html).toContain('>Unsubscribe</a>');
  });
});

describe('postal address in the drip footer (US-447, CAN-SPAM)', () => {
  function stubEnv(env: Record<string, string>) {
    (globalThis as Record<string, unknown>).Deno = { env: { get: (k: string) => env[k] } };
  }

  it('is read from COMPANY_POSTAL_ADDRESS, lines joined with commas', () => {
    stubEnv({ COMPANY_POSTAL_ADDRESS: ' 123 Main St, Suite 4\n Salt Lake City, UT 84101 \n' });
    expect(postalAddress()).toBe('123 Main St, Suite 4, Salt Lake City, UT 84101');
  });

  it('is undefined when unset, blank, or outside Deno', () => {
    expect(postalAddress()).toBeUndefined();
    stubEnv({});
    expect(postalAddress()).toBeUndefined();
    stubEnv({ COMPANY_POSTAL_ADDRESS: '  \n ' });
    expect(postalAddress()).toBeUndefined();
  });

  it('prints the configured address in both the HTML and the text footer', async () => {
    stubEnv({ COMPANY_POSTAL_ADDRESS: '123 Main St\nSalt Lake City, UT 84101' });
    const links = await unsubscribeLinks('listing', CAPTURE, { secret: SECRET }, ORIGINS);
    expect(unsubscribeFooterHtml(links, 'Because.')).toContain('AgentBio, 123 Main St, Salt Lake City, UT 84101');
    expect(unsubscribeFooterText(links, 'Because.')).toBe(
      `Because. Unsubscribe: ${links.pageUrl}\nAgentBio, 123 Main St, Salt Lake City, UT 84101`
    );
  });

  it('escapes the address for HTML', async () => {
    const links = await unsubscribeLinks('bio', CAPTURE, { secret: SECRET }, ORIGINS);
    const html = unsubscribeFooterHtml(links, 'Because.', 'PO Box 1 <b>&</b>');
    expect(html).toContain('PO Box 1 &lt;b&gt;&amp;&lt;/b&gt;');
    expect(html).not.toContain('<b>');
  });

  it('omits the line rather than printing a placeholder when no address is set', async () => {
    const links = await unsubscribeLinks('bio', CAPTURE, { secret: SECRET }, ORIGINS);
    expect(unsubscribeFooterHtml(links, 'Because.')).not.toContain('AgentBio,');
    expect(unsubscribeFooterText(links, 'Because.')).toBe(`Because. Unsubscribe: ${links.pageUrl}`);
  });
});

describe('free-tool drip senders (US-447)', () => {
  const SENDERS = [
    'send-listing-generator-email/index.ts',
    'send-scheduled-listing-emails/index.ts',
    'send-bio-analyzer-email/index.ts',
    'send-scheduled-bio-emails/index.ts',
  ];
  const read = (rel: string) => readFileSync(join(process.cwd(), 'supabase/functions', rel), 'utf-8');

  it.each(SENDERS)('%s ends every email with the shared footer (unsubscribe + postal address)', (rel) => {
    const src = read(rel);
    expect(src).toMatch(/unsubscribeFooterHtml\(/);
    // No hand-rolled unsubscribe link that would skip the address.
    expect(src).not.toMatch(/unsubscribe\.pageUrl\.replace/);
  });

  it.each([...SENDERS, '_shared/bio-drip-emails.ts'])('%s has no gradient or thick side-stripe callouts', (rel) => {
    const src = read(rel);
    expect(src).not.toMatch(/linear-gradient|radial-gradient/);
    const stripes = src.match(/border-(left|right)\s*:\s*(\d+)px/g) ?? [];
    for (const stripe of stripes) {
      expect(Number(/(\d+)px/.exec(stripe)![1]), stripe).toBeLessThanOrEqual(1);
    }
  });
});

describe('parseUnsubscribeRequest', () => {
  const token = 'a'.repeat(64);

  it('reads a one-click POST from the query string', () => {
    const url = new URL(`https://functions.agentbio.net/email-unsubscribe?l=listing&c=${CAPTURE}&t=${token}`);
    expect(parseUnsubscribeRequest(url, null)).toEqual({ list: 'listing', captureId: CAPTURE, token });
  });

  it('reads the page POST from the JSON body', () => {
    const url = new URL('https://functions.agentbio.net/email-unsubscribe');
    expect(parseUnsubscribeRequest(url, { list: 'bio', captureId: CAPTURE, token })).toEqual({
      list: 'bio',
      captureId: CAPTURE,
      token,
    });
  });

  it('refuses an unknown list, a bad id or a bad token', () => {
    const url = new URL('https://functions.agentbio.net/email-unsubscribe');
    expect(parseUnsubscribeRequest(url, { list: 'agents', captureId: CAPTURE, token })).toBeNull();
    expect(parseUnsubscribeRequest(url, { list: 'bio', captureId: 'x', token })).toBeNull();
    expect(parseUnsubscribeRequest(url, { list: 'bio', captureId: CAPTURE, token: 'zz' })).toBeNull();
    expect(parseUnsubscribeRequest(url, null)).toBeNull();
  });
});

describe('unsubscribeSecret', () => {
  it('uses the PII key, falling back to ENCRYPTION_KEY, and is undefined when neither is set', () => {
    const env: Record<string, string> = {};
    (globalThis as Record<string, unknown>).Deno = { env: { get: (k: string) => env[k] } };
    expect(unsubscribeSecret()).toBeUndefined();
    env.ENCRYPTION_KEY = 'fallback';
    expect(unsubscribeSecret()).toBe('fallback');
    env.PII_ENCRYPTION_KEY = 'primary';
    expect(unsubscribeSecret()).toBe('primary');
  });
});

/** LIKE with `%` and `_` wildcards and `\\` escapes, as Postgres reads it. */
function likeToRegExp(pattern: string): RegExp {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\') re += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    else if (c === '%') re += '.*';
    else if (c === '_') re += '.';
    else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 's');
}

function fakeClient(rows: string[], error: { message: string } | null = null) {
  const seen: Array<{ table: string; column: string; values: string[] }> = [];
  const client: SuppressionClient = {
    from: (table) => ({
      select: () => {
        const filters: ((v: string) => boolean)[] = [];
        let inValues: { column: string; values: string[] } | null = null;
        const q: SuppressionQuery = {
          in: (column, values) => ((inValues = { column, values }), filters.push((v) => values.includes(v)), q),
          like: (_c, p) => (filters.push((v) => likeToRegExp(p).test(v)), q),
          not: (_c, _op, p) => (filters.push((v) => !likeToRegExp(p).test(v)), q),
          limit: async (n) => {
            if (inValues) seen.push({ table, column: inValues.column, values: inValues.values });
            const hits = rows.filter((v) => filters.every((f) => f(v))).slice(0, n);
            return { data: error ? null : hits.map((email_hash) => ({ email_hash })), error };
          },
        };
        return q;
      },
    }),
  };
  return { client, seen };
}

describe('isSuppressed', () => {
  const LEGACY = { keyring: null, legacySecret: SECRET };

  it('looks the address up by its keyed hash, case- and space-insensitively', async () => {
    const hash = await emailLookupHash('dana@example.com', SECRET);
    const { client, seen } = fakeClient([hash]);
    expect(await isSuppressed(client, '  Dana@Example.com ', LEGACY)).toBe(true);
    expect(seen).toEqual([{ table: 'email_suppressions', column: 'email_hash', values: [hash] }]);
    expect(seen[0].values.join()).not.toContain('dana');
  });

  it('is false for an address that never opted out', async () => {
    const { client } = fakeClient([]);
    expect(await isSuppressed(client, 'sam@example.com', LEGACY)).toBe(false);
  });

  it('throws rather than answering false when the lookup fails', async () => {
    const { client } = fakeClient([], { message: 'connection refused' });
    await expect(isSuppressed(client, 'sam@example.com', LEGACY)).rejects.toThrow(/email_suppressions/);
  });
});

describe('every free-tool drip sender checks for an opt-out and links one', () => {
  const senders = [
    'send-listing-generator-email',
    'send-scheduled-listing-emails',
    'send-bio-analyzer-email',
    'send-scheduled-bio-emails',
  ];
  for (const name of senders) {
    it(name, () => {
      const src = readFileSync(join(process.cwd(), 'supabase/functions', name, 'index.ts'), 'utf-8');
      expect(src).toContain('isSuppressed(');
      expect(src).toContain('unsubscribeLinks(');
      expect(src).toContain('unsubscribeHeaders(');
      // The old dead link, with no parameters, must not come back.
      expect(src).not.toMatch(/\/unsubscribe["'`]/);
    });
  }
});

describe('v2 unsubscribe tokens (US-696)', () => {
  const key = (seed: number) =>
    btoa(String.fromCharCode(...Uint8Array.from({ length: 32 }, (_, i) => (i * 17 + seed * 11 + 1) & 0xff)));
  const RING_A = parseKeyring(`kA:${key(1)}`, 'kA');
  const RING_AB = parseKeyring(`kA:${key(1)},kb:${key(2)}`, 'kb'); // kb now active, kA still held
  const RING_B = parseKeyring(`kb:${key(2)}`, 'kb'); // kA retired

  it('new links carry a v2 token: u2.<kid>.<HMAC-SHA-384 hex>', async () => {
    const links = await unsubscribeLinks('listing', CAPTURE, { secret: SECRET, keyring: RING_A }, ORIGINS);
    const token = new URL(links.pageUrl).searchParams.get('t')!;
    expect(token).toMatch(/^u2\.kA\.[0-9a-f]{96}$/);
    expect(new URL(links.oneClickUrl).searchParams.get('t')).toBe(token);
    expect(await verifyUnsubscribe('listing', CAPTURE, token, { keyring: RING_A })).toBe(true);
  });

  it('is bound to the list and capture', async () => {
    const token = await signUnsubscribeV2('listing', CAPTURE, RING_A);
    expect(await verifyUnsubscribe('bio', CAPTURE, token, { keyring: RING_A })).toBe(false);
    expect(await verifyUnsubscribe('listing', OTHER, token, { keyring: RING_A })).toBe(false);
    const flipped = token.slice(0, -1) + (token.endsWith('0') ? '1' : '0');
    expect(await verifyUnsubscribe('listing', CAPTURE, flipped, { keyring: RING_A })).toBe(false);
  });

  it('a change of active kid breaks no link already sent; retiring the kid does', async () => {
    const sent = await signUnsubscribeV2('bio', CAPTURE, RING_A);
    expect(await verifyUnsubscribe('bio', CAPTURE, sent, { keyring: RING_AB })).toBe(true);
    expect(await verifyUnsubscribe('bio', CAPTURE, sent, { keyring: RING_B })).toBe(false);
    // A token naming a kid under another kid's MAC does not verify.
    const relabelled = sent.replace('u2.kA.', 'u2.kb.');
    expect(await verifyUnsubscribe('bio', CAPTURE, relabelled, { keyring: RING_AB })).toBe(false);
  });

  it('does not depend on PII_ENCRYPTION_KEY, and is refused without a keyring', async () => {
    const token = await signUnsubscribeV2('listing', CAPTURE, RING_A);
    expect(await verifyUnsubscribe('listing', CAPTURE, token, { keyring: RING_A })).toBe(true);
    expect(await verifyUnsubscribe('listing', CAPTURE, token, { secret: SECRET })).toBe(false);
  });

  it('keeps accepting v1 links already sent until the cutoff, then refuses them', async () => {
    const v1 = await signUnsubscribe('listing', CAPTURE, SECRET);
    const keys = { secret: SECRET, keyring: RING_A };
    expect(await verifyUnsubscribe('listing', CAPTURE, v1, keys, BEFORE_CUTOFF)).toBe(true);
    const justBefore = new Date(V1_TOKENS_ACCEPTED_UNTIL.getTime() - 1);
    expect(await verifyUnsubscribe('listing', CAPTURE, v1, keys, justBefore)).toBe(true);
    expect(await verifyUnsubscribe('listing', CAPTURE, v1, keys, V1_TOKENS_ACCEPTED_UNTIL)).toBe(false);
    expect(V1_TOKENS_ACCEPTED_UNTIL.toISOString()).toBe('2028-12-03T00:00:00.000Z');
  });

  it('falls back to a v1 token before the keyring is set, and refuses to sign with neither', async () => {
    const links = await unsubscribeLinks('bio', CAPTURE, { secret: SECRET, keyring: null }, ORIGINS);
    expect(new URL(links.pageUrl).searchParams.get('t')).toMatch(/^[0-9a-f]{64}$/);
    await expect(unsubscribeLinks('bio', CAPTURE, {}, ORIGINS)).rejects.toThrow();
  });

  it('parses a v2 token keeping its kid\'s case, and rejects malformed ones', async () => {
    const token = await signUnsubscribeV2('listing', CAPTURE, RING_A);
    const url = new URL(`https://x.test/?l=listing&c=${CAPTURE}&t=${token}`);
    expect(parseUnsubscribeRequest(url, null)).toEqual({ list: 'listing', captureId: CAPTURE, token });
    for (const bad of ['u2.kA.abc', 'u2..' + 'a'.repeat(96), `u2.kA.${'A'.repeat(96)}`, `u3.kA.${'a'.repeat(96)}`]) {
      expect(parseUnsubscribeRequest(new URL(`https://x.test/?l=listing&c=${CAPTURE}&t=${encodeURIComponent(bad)}`), null)).toBeNull();
    }
  });

  it('tells a v2 token from a v1 one, so the endpoint reads the keyring only for v2', async () => {
    expect(isV2UnsubscribeToken(await signUnsubscribeV2('bio', CAPTURE, RING_A))).toBe(true);
    expect(isV2UnsubscribeToken(await signUnsubscribe('bio', CAPTURE, SECRET))).toBe(false);
  });

  it('the endpoint never loads the keyring for a v1 link (a bad PII_KEYRING cannot break old links)', () => {
    const src = readFileSync(join(process.cwd(), 'supabase/functions/email-unsubscribe/index.ts'), 'utf-8');
    const gate = src.indexOf('if (isV2UnsubscribeToken(request.token))');
    expect(gate).toBeGreaterThan(-1);
    const loads = [...src.matchAll(/loadKeyring\(\)/g)].map((m) => m.index!);
    expect(loads.length).toBe(1);
    expect(loads[0]).toBeGreaterThan(gate);
    expect(src.slice(gate, loads[0])).toContain('try {');
  });
});

describe('isSuppressed across v1 and h2 (US-711)', () => {
  const key = (seed: number) =>
    btoa(String.fromCharCode(...Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + seed * 11 + 3) & 0xff)));

  it('honours an opt-out stored as v1, or as h2 under a kid that is no longer active', async () => {
    const ring = parseKeyring(`k1:${key(1)},k2:${key(2)}`, 'k2');
    const keys = { keyring: ring, legacySecret: SECRET };
    const v1 = await writeLookupHash({ keyring: null, legacySecret: SECRET }, 'email', 'dana@example.com');
    const oldKid = await writeLookupHash(
      { keyring: parseKeyring(`k1:${key(1)}`, 'k1'), legacySecret: null },
      'email',
      'sam@example.com'
    );
    const { client } = fakeClient([v1!, oldKid!]);
    expect(await isSuppressed(client, 'Dana@Example.com', keys)).toBe(true);
    expect(await isSuppressed(client, 'sam@example.com', keys)).toBe(true);
    expect(await isSuppressed(client, 'kim@example.com', keys)).toBe(false);
  });

  it('every drip sender loads the keyring before it asks isSuppressed, so a bad ring sends nothing', () => {
    for (const fn of [
      'send-scheduled-bio-emails',
      'send-listing-generator-email',
      'send-scheduled-listing-emails',
      'send-bio-analyzer-email',
    ]) {
      const src = readFileSync(join(process.cwd(), `supabase/functions/${fn}/index.ts`), 'utf-8');
      const load = src.indexOf('loadKeyring()');
      expect(load, fn).toBeGreaterThan(-1);
      expect(load, fn).toBeLessThan(src.indexOf('isSuppressed(supabase'));
      expect(src, fn).toContain('legacySecret: secret');
    }
  });
});

describe('isSuppressed without PII_ENCRYPTION_KEY (US-717)', () => {
  const key = btoa(String.fromCharCode(...Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 14) & 0xff)));
  const ring = parseKeyring(`k1:${key}`, 'k1');
  const keyringOnly = { keyring: ring, legacySecret: null };

  it('refuses to answer while any v1 opt-out remains, so nothing is sent', async () => {
    const v1 = await writeLookupHash({ keyring: null, legacySecret: SECRET }, 'email', 'someone@example.com');
    const { client } = fakeClient([v1!]);
    await expect(isSuppressed(client, 'kim@example.com', keyringOnly)).rejects.toBeInstanceOf(SuppressionCheckUnavailable);
  });

  it('answers on the keyring alone once every opt-out is h2', async () => {
    const h2 = await writeLookupHash(keyringOnly, 'email', 'dana@example.com');
    const { client } = fakeClient([h2!]);
    expect(await isSuppressed(client, 'dana@example.com', keyringOnly)).toBe(true);
    expect(await isSuppressed(client, 'kim@example.com', keyringOnly)).toBe(false);
  });

  it('with the legacy key, v1 rows are matched and no refusal is needed', async () => {
    const v1 = await writeLookupHash({ keyring: null, legacySecret: SECRET }, 'email', 'dana@example.com');
    const { client } = fakeClient([v1!]);
    expect(await isSuppressed(client, 'kim@example.com', { keyring: ring, legacySecret: SECRET })).toBe(false);
  });

  it('every drip sender asks isSuppressed before it sends, outside any catch that would send anyway', () => {
    for (const fn of [
      'send-scheduled-bio-emails',
      'send-listing-generator-email',
      'send-scheduled-listing-emails',
      'send-bio-analyzer-email',
    ]) {
      const src = readFileSync(join(process.cwd(), `supabase/functions/${fn}/index.ts`), 'utf-8');
      const ask = src.indexOf('await isSuppressed(supabase');
      const send = ask + src.slice(ask).search(/await send[A-Za-z]*\(/);
      expect(ask, fn).toBeGreaterThan(-1);
      expect(send, fn).toBeGreaterThan(ask);
      // No catch between the question and the send swallows a refusal.
      expect(src.slice(ask, send), fn).not.toMatch(/catch\s*[({]/);
    }
  });

  it('refuses when an opt-out is stored under a kid no longer in the ring', async () => {
    const retired = await writeLookupHash(
      { keyring: parseKeyring(`old:${key}`, 'old'), legacySecret: null },
      'email',
      'gone@example.com'
    );
    const { client } = fakeClient([retired!]);
    await expect(isSuppressed(client, 'gone@example.com', { keyring: ring, legacySecret: SECRET })).rejects.toBeInstanceOf(
      SuppressionCheckUnavailable
    );
  });

  it('refuses with no key at all while any opt-out exists', async () => {
    const h2 = await writeLookupHash(keyringOnly, 'email', 'dana@example.com');
    const { client } = fakeClient([h2!]);
    await expect(isSuppressed(client, 'dana@example.com', { keyring: null, legacySecret: null })).rejects.toBeInstanceOf(
      SuppressionCheckUnavailable
    );
  });

  it('matches a kid literally: `_` in a kid is not a wildcard', async () => {
    expect(likePrefix('h2:a_b:')).toBe('h2:a\\_b:%');
    expect(likeToRegExp(likePrefix('h2:a_b:')).test('h2:aXb:00')).toBe(false);
    expect(likeToRegExp(likePrefix('h2:a_b:')).test('h2:a_b:00')).toBe(true);
  });
});

describe('the email functions run on PII_KEYRING alone (US-718)', () => {
  const key = btoa(String.fromCharCode(...Uint8Array.from({ length: 32 }, (_, i) => (i * 41 + 9) & 0xff)));
  const ring = parseKeyring(`k1:${key}`, 'k1');
  const CAPTURE = '0b6d3c55-2f6e-4a37-9c1e-6d1b2a3c4d5e';
  const read = (fn: string) => readFileSync(join(process.cwd(), `supabase/functions/${fn}/index.ts`), 'utf-8');

  it('links carry a v2 token that verifies with the keyring and no legacy secret', async () => {
    const links = await unsubscribeLinks('bio', CAPTURE, { keyring: ring }, { siteUrl: 'https://s', functionsUrl: 'https://f' });
    const token = new URL(links.pageUrl).searchParams.get('t')!;
    expect(token.startsWith('u2.k1.')).toBe(true);
    expect(await verifyUnsubscribe('bio', CAPTURE, token, { keyring: ring })).toBe(true);
  });

  it('each drip sender refuses only when neither key is set', () => {
    for (const fn of [
      'send-scheduled-bio-emails',
      'send-listing-generator-email',
      'send-scheduled-listing-emails',
      'send-bio-analyzer-email',
    ]) {
      const src = read(fn);
      expect(src, fn).toMatch(/if \(!secret && !keyring\) \{/);
      expect(src, fn).not.toMatch(/if \(!secret\) \{/);
      expect(src.indexOf('!secret && !keyring'), fn).toBeLessThan(src.indexOf('await isSuppressed(supabase'));
    }
  });

  it('resend-webhook needs either key; email-unsubscribe needs the legacy key only for a v1 link', () => {
    const webhook = read('resend-webhook');
    expect(webhook).toContain('(!hashSecret && !keyring)');
    expect(webhook.indexOf('loadKeyring()')).toBeLessThan(webhook.indexOf('(!hashSecret && !keyring)'));
    const unsub = read('email-unsubscribe');
    expect(unsub).toContain('if (!secret && !isV2UnsubscribeToken(request.token)) {');
    expect(unsub).not.toMatch(/if \(!secret\) \{/);
  });

  it('isSuppressed with the keyring and no legacy key matches h2 and refuses on v1', async () => {
    const h2 = await writeLookupHash({ keyring: ring, legacySecret: null }, 'email', 'dana@example.com');
    const onlyRing = { keyring: ring, legacySecret: undefined };
    expect(await isSuppressed(fakeClient([h2!]).client, 'Dana@example.com', onlyRing)).toBe(true);
    const v1 = await writeLookupHash({ keyring: null, legacySecret: SECRET }, 'email', 'sam@example.com');
    await expect(isSuppressed(fakeClient([h2!, v1!]).client, 'kim@example.com', onlyRing)).rejects.toBeInstanceOf(
      SuppressionCheckUnavailable
    );
  });
});
