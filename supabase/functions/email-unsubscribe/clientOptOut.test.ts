/** US-703: an unsubscribe link stops one agent's emails, and only when asked. */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { optOutOfAgent, unsubscribeAgentName, type OptOutStore } from './clientOptOut.ts';
import { parseUnsubscribeRequest, signUnsubscribe, verifyUnsubscribe } from '../_shared/marketing-unsubscribe.ts';

const SEND = '44444444-4444-4444-8444-444444444444';
const row = { user_id: 'u', email_hash: 'h', agent_email_hash: 'a', contact_id: 'c', lead_id: null };
const store = (send: typeof row | null) => ({
  send: vi.fn(async () => send),
  agentName: vi.fn(async () => 'Alex Agent'),
  addOptOut: vi.fn(async () => undefined),
}) satisfies OptOutStore;

describe('client unsubscribe links', () => {
  it('opt the address out of the agent who sent the email', async () => {
    const s = store(row);
    await optOutOfAgent(s, SEND, 'one_click');
    expect(s.addOptOut).toHaveBeenCalledWith({ ...row, method: 'one_click' });
  });

  it('name the agent without opting anyone out', async () => {
    const s = store(row);
    expect(await unsubscribeAgentName(s, SEND)).toBe('Alex Agent');
    expect(s.addOptOut).not.toHaveBeenCalled();
  });

  it('are harmless once the account is closed, and fail loudly when nothing was stored', async () => {
    const gone = store(null);
    await optOutOfAgent(gone, SEND, 'link');
    expect(gone.addOptOut).not.toHaveBeenCalled();
    const broken = { ...store(row), addOptOut: vi.fn(async () => { throw new Error('down'); }) };
    await expect(optOutOfAgent(broken, SEND, 'link')).rejects.toThrow('down');
  });

  it('cannot be made for another send or reused from a free-tool list', async () => {
    const token = await signUnsubscribe('client', SEND, 's');
    expect(await verifyUnsubscribe('client', SEND, token, 's')).toBe(true);
    expect(await verifyUnsubscribe('client', SEND.replace('4', '5'), token, 's')).toBe(false);
    expect(await verifyUnsubscribe('client', SEND, await signUnsubscribe('bio', SEND, 's'), 's')).toBe(false);
    expect(parseUnsubscribeRequest(new URL(`https://f.test/?l=client&c=${SEND}&t=${token}`), null)).toMatchObject({
      list: 'client',
    });
  });

  it('are checked before the handler reads or writes a send', () => {
    const source = readFileSync('supabase/functions/email-unsubscribe/index.ts', 'utf8');
    const verify = source.indexOf('await verifyUnsubscribe(');
    expect(verify).toBeGreaterThan(0);
    expect(source.indexOf("request.list === 'client'")).toBeGreaterThan(verify);
    expect(source.indexOf('if (isPreview) {')).toBeLessThan(source.indexOf('await optOutOfAgent('));
  });
});
