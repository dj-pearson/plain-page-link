/**
 * US-733: the free tools' emails say "Hit reply", and went out from noreply@
 * with nowhere for a reply to go.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sendEmail, SUPPORT_EMAIL } from './email.ts';

const read = (path: string) => readFileSync(resolve(path), 'utf8');

afterEach(() => vi.unstubAllGlobals());

describe('replies to the free-tool emails', () => {
  it.each([
    'send-bio-analyzer-email',
    'send-scheduled-bio-emails',
    'send-listing-generator-email',
    'send-scheduled-listing-emails',
  ])('%s sends them to support', (name) => {
    const calls = [...read(`supabase/functions/${name}/index.ts`).matchAll(/await sendEmail\(\{([\s\S]*?)\n\s*\}\)/g)];
    expect(calls.length).toBeGreaterThan(0);
    for (const [, options] of calls) expect(options).toContain('replyTo: SUPPORT_EMAIL');
  });

  it('is the address the site publishes', () => {
    expect(read('src/config/seo.config.ts')).toContain(`email: '${SUPPORT_EMAIL}'`);
    expect(read('src/pages/legal/TermsOfService.tsx')).toContain(`Support: ${SUPPORT_EMAIL}`);
  });

  it('reaches Resend as the reply-to', async () => {
    vi.stubGlobal('Deno', { env: { get: (key: string) => (key === 'RESEND_API_KEY' ? 'k' : undefined) } });
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response('{"id":"m1"}'));
    vi.stubGlobal('fetch', fetchMock);
    await sendEmail({ to: 'agent@example.test', subject: 's', body: 'b', replyTo: SUPPORT_EMAIL });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body)).reply_to).toBe('support@agentbio.net');
  });
});
