/** US-709: every person asked for gets one honest answer, whatever the network does. */
import { describe, expect, it, vi } from 'vitest';
import { EdgeFunctionError } from '@/lib/edgeFunctions';
import { groupResults, runSend, type PersonResult } from './sendListing';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`);
const result = (contact_id: string, outcome: PersonResult['outcome']): PersonResult => ({
  contact_id,
  outcome,
  reason: null,
  message: null,
  retryable: outcome !== 'sent',
});
const all = (outcome: PersonResult['outcome']) => async (batch: string[]) => ({
  results: batch.map((id) => result(id, outcome)),
});
const failure = (status: number, code?: string, message = 'raw') =>
  new EdgeFunctionError(message, {
    functionName: 'send-listing',
    status,
    code,
    retryAfterSeconds: 7,
  });
const outcomes = (results: Map<string, PersonResult>) =>
  [...results.values()].map((r) => r.outcome);

describe('runSend', () => {
  it('asks for ten at a time and carries on with those the function did not reach', async () => {
    const send = vi.fn(async (batch: string[]) => ({
      results: batch.map((id, i) => result(id, i < 6 ? 'sent' : 'not_started')),
    }));
    const { results, stopped } = await runSend(ids(12), { send });
    expect(stopped).toBeNull();
    expect(results.size).toBe(12);
    expect(new Set(outcomes(results))).toEqual(new Set(['sent']));
    expect(send.mock.calls.map(([b]) => b.length)).toEqual([10, 6]);
  });

  it('gives up rather than looping when nobody is reached', async () => {
    const send = vi.fn(all('not_started'));
    const { results, stopped } = await runSend(ids(2), { send });
    expect(send).toHaveBeenCalledTimes(1);
    expect(stopped).toMatch(/slow/);
    expect(outcomes(results)).toEqual(['not_started', 'not_started']);
  });

  it('does not claim to know about a request that got no answer, and does not repeat it', async () => {
    for (const error of [new TypeError('Failed to fetch'), failure(502)]) {
      const send = vi.fn().mockImplementationOnce(all('sent')).mockRejectedValueOnce(error);
      const { results, stopped } = await runSend(ids(25), { send });
      expect(stopped).toBe('We lost the connection.');
      expect(send).toHaveBeenCalledTimes(2);
      expect(outcomes(results).filter((o) => o === 'sent')).toHaveLength(10);
      expect(outcomes(results).filter((o) => o === 'no_answer')).toHaveLength(10);
      expect(outcomes(results).filter((o) => o === 'not_started')).toHaveLength(5);
    }
  });

  it('knows nothing was sent when the function itself said no', async () => {
    const send = vi
      .fn()
      .mockRejectedValue(
        failure(409, 'LISTING_NOT_SENDABLE', 'Only an active listing can be sent.')
      );
    const { results, stopped } = await runSend(ids(1), { send });
    expect(stopped).toBe('Only an active listing can be sent.');
    expect(outcomes(results)).toEqual(['not_started']);
    expect(
      (await runSend(ids(1), { send: vi.fn().mockRejectedValue(failure(400)) })).stopped
    ).not.toContain('raw');
  });

  it('waits when asked to slow down, and stops when told to', async () => {
    const sleep = vi.fn(async () => undefined);
    const send = vi.fn().mockRejectedValueOnce(failure(429)).mockImplementation(all('sent'));
    expect(outcomes((await runSend(ids(1), { send, sleep })).results)).toEqual(['sent']);
    expect(sleep).toHaveBeenCalledWith(7000);

    let asked = 0;
    const { results } = await runSend(ids(20), {
      send: all('sent'),
      shouldStop: () => asked++ > 0,
    });
    expect(outcomes(results).filter((o) => o === 'not_started')).toHaveLength(10);
  });
});

it('groups people by what happened to them', () => {
  const results = new Map(
    (
      ['sent', 'already_sent', 'refused', 'failed', 'unknown', 'not_started', 'no_answer'] as const
    ).map((o) => [o, result(o, o)])
  );
  const names = [...results.keys()].map((contact_id) => ({ contact_id, name: contact_id }));
  const groups = groupResults(names, results);
  expect(groups.sent.map((p) => p.name)).toEqual(['sent']);
  expect(groups.alreadySent.map((p) => p.name)).toEqual(['already_sent']);
  expect(groups.unsure.map((p) => p.name)).toEqual(['unknown', 'no_answer']);
  expect(groups.notSent.map((p) => p.name)).toEqual(['refused', 'failed', 'not_started']);
});
