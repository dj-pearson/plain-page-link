/**
 * US-699: the PQ TLS probe's parsing and verdicts. The live hosts are probed
 * from GitHub Actions (.github/workflows/pqc-tls-probe.yml); here the socket is
 * faked so the pass/fail logic is pinned without the network.
 */
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConnectionOptions, TLSSocket } from 'node:tls';
import { describe, expect, it } from 'vitest';
import {
  classify,
  DEFAULT_HOSTS,
  formatResult,
  githubError,
  handshake,
  HYBRID_GROUP,
  opensslSupportsMlkem,
  parseArgs,
  parseTarget,
  probeTarget,
} from './pqc-tls-probe.mjs';

describe('opensslSupportsMlkem', () => {
  it('needs OpenSSL 3.5 or later', () => {
    expect(opensslSupportsMlkem('3.5.9')).toBe(true);
    expect(opensslSupportsMlkem('3.6.0')).toBe(true);
    expect(opensslSupportsMlkem('4.0.0')).toBe(true);
    expect(opensslSupportsMlkem('3.0.13+quic')).toBe(false);
    expect(opensslSupportsMlkem('3.4.1')).toBe(false);
    expect(opensslSupportsMlkem(undefined)).toBe(false);
  });
});

describe('parseTarget / parseArgs', () => {
  it('reads host and host:port, defaulting to 443', () => {
    expect(parseTarget('Functions.AgentBio.net')).toEqual({
      host: 'functions.agentbio.net',
      port: 443,
    });
    expect(parseTarget('localhost:9443')).toEqual({ host: 'localhost', port: 9443 });
    for (const bad of ['https://agentbio.net', 'a b', 'x:0', 'x:70000', ''])
      expect(() => parseTarget(bad)).toThrow();
  });

  it('takes hosts from the arguments, then PQC_PROBE_HOSTS, then the defaults', () => {
    expect(parseArgs(['a.test', 'b.test:8443']).targets).toEqual([
      { host: 'a.test', port: 443 },
      { host: 'b.test', port: 8443 },
    ]);
    expect(parseArgs([], { PQC_PROBE_HOSTS: 'x.test, y.test' }).targets.map((t) => t.host)).toEqual(
      ['x.test', 'y.test']
    );
    expect(parseArgs([]).targets.map((t) => t.host)).toEqual(DEFAULT_HOSTS);
    expect(DEFAULT_HOSTS).toEqual([
      'agentbio.net',
      'www.agentbio.net',
      'api.agentbio.net',
      'functions.agentbio.net',
    ]);
  });

  it('reads --ca and --timeout-ms and refuses unknown options', () => {
    expect(parseArgs(['--ca', 'ca.pem', '--timeout-ms', '500', 'h.test'])).toMatchObject({
      ca: 'ca.pem',
      timeoutMs: 500,
    });
    expect(() => parseArgs(['--nope'])).toThrow('unknown option');
    expect(() => parseArgs(['--timeout-ms', 'soon'])).toThrow();
  });
});

describe('classify', () => {
  it('passes a TLS 1.3 handshake on the one hybrid group offered (Node reports {} for ML-KEM)', () => {
    expect(classify({ offered: HYBRID_GROUP, protocol: 'TLSv1.3', keyInfo: {} })).toEqual({
      ok: true,
      group: HYBRID_GROUP,
      protocol: 'TLSv1.3',
      reason: null,
    });
  });

  it('fails TLS 1.2, an unoffered group and a connection error', () => {
    expect(classify({ offered: HYBRID_GROUP, protocol: 'TLSv1.2', keyInfo: {} }).ok).toBe(false);
    const other = classify({
      offered: HYBRID_GROUP,
      protocol: 'TLSv1.3',
      keyInfo: { name: 'X25519' },
    });
    expect(other).toMatchObject({ ok: false, group: 'X25519' });
    expect(classify({ offered: HYBRID_GROUP, error: 'ECONNREFUSED: nope' })).toMatchObject({
      ok: false,
      reason: 'ECONNREFUSED: nope',
    });
  });

  it('reads a classical group from keyInfo', () => {
    expect(
      classify({ offered: 'X25519', protocol: 'TLSv1.3', keyInfo: { name: 'X25519' } })
    ).toMatchObject({ ok: true, group: 'X25519' });
  });
});

/** A socket that answers like a server which supports `groups` over `protocol`. */
function fakeServer(groups: string[], protocol = 'TLSv1.3') {
  const seen: ConnectionOptions[] = [];
  const connect = (o: ConnectionOptions) => {
    seen.push(o);
    const s = new EventEmitter() as EventEmitter & Partial<TLSSocket>;
    s.getProtocol = () => protocol;
    s.getEphemeralKeyInfo = () =>
      (o.ecdhCurve === HYBRID_GROUP
        ? {}
        : { type: 'ECDH', name: String(o.ecdhCurve), size: 253 }) as never;
    s.destroy = (() => s) as never;
    queueMicrotask(() => {
      if (groups.includes(String(o.ecdhCurve))) s.emit('secureConnect');
      else
        s.emit(
          'error',
          Object.assign(new Error('alert handshake failure\nmore'), { code: 'ERR_SSL_HANDSHAKE' })
        );
    });
    return s as TLSSocket;
  };
  return { connect, seen };
}

describe('handshake / probeTarget', () => {
  const T = { host: 'functions.agentbio.net', port: 443 };

  it('offers only the hybrid group, requires TLS 1.3 and sends SNI', async () => {
    const { connect, seen } = fakeServer([HYBRID_GROUP]);
    await handshake(T, HYBRID_GROUP, { connect });
    expect(seen[0]).toMatchObject({
      host: T.host,
      port: 443,
      servername: T.host,
      ecdhCurve: HYBRID_GROUP,
      minVersion: 'TLSv1.3',
    });
  });

  it('passes a PQ host, and reports whether it also accepts X25519 alone', async () => {
    const dual = await probeTarget(T, fakeServer([HYBRID_GROUP, 'X25519']));
    expect(dual.pq.ok).toBe(true);
    expect(formatResult(dual)).toBe(
      `PASS ${T.host}:443: TLSv1.3 with ${HYBRID_GROUP} (also accepts X25519 alone)`
    );
    const pqOnly = await probeTarget(T, fakeServer([HYBRID_GROUP]));
    expect(formatResult(pqOnly)).toContain('refuses X25519 alone');
  });

  it('fails a classical-only host and names it, with a one-line GitHub annotation', async () => {
    const r = await probeTarget(T, fakeServer(['X25519']));
    expect(r.pq.ok).toBe(false);
    expect(r.classical.ok).toBe(true);
    expect(formatResult(r)).toMatch(
      /^FAIL functions\.agentbio\.net:443: no X25519MLKEM768 over TLS 1\.3 \(ERR_SSL_HANDSHAKE: alert handshake failure\)$/
    );
    const line = githubError(r);
    expect(line.startsWith('::error title=PQ TLS probe::functions.agentbio.net:443')).toBe(true);
    expect(line).not.toContain('\n');
  });

  it('fails a TLS 1.2 host', async () => {
    const r = await probeTarget(T, fakeServer([HYBRID_GROUP], 'TLSv1.2'));
    expect(r.pq).toMatchObject({ ok: false, reason: 'negotiated TLSv1.2, not TLSv1.3' });
  });

  it('times out a host that never answers', async () => {
    const connect = () => {
      const s = new EventEmitter() as EventEmitter & Partial<TLSSocket>;
      s.destroy = (() => s) as never;
      return s as TLSSocket;
    };
    const r = await handshake(T, HYBRID_GROUP, { connect, timeoutMs: 20 });
    expect(r).toMatchObject({ ok: false, reason: 'no handshake within 20 ms' });
  });
});

describe('the workflow (US-699)', () => {
  const wf = readFileSync(join(process.cwd(), '.github/workflows/pqc-tls-probe.yml'), 'utf-8');

  it('runs weekly and on demand', () => {
    expect(wf).toMatch(/schedule:\s*\n\s*- cron: '[^']+'/);
    expect(wf).toContain('workflow_dispatch:');
  });

  it('proves the probe can both pass and fail before trusting it with the real hosts', () => {
    const pass = wf.indexOf('Control: a PQ-only server passes');
    const fail = wf.indexOf('Control: a classical-only server fails');
    const real = wf.indexOf('Probe the public hosts');
    expect(pass).toBeGreaterThan(-1);
    expect(fail).toBeGreaterThan(pass);
    expect(real).toBeGreaterThan(fail);
    expect(wf).toContain("grep -q '^FAIL localhost:8445: no X25519MLKEM768 over TLS 1.3'");
    expect(wf).toContain("grep -qi 'handshake failure'");
  });

  it('keeps production out of pull requests and writes the summary even when a host fails', () => {
    expect(wf).toContain("if: github.event_name != 'pull_request'");
    expect(wf).toMatch(/\|\| rc=\$\?[\s\S]*GITHUB_STEP_SUMMARY[\s\S]*exit "\$rc"/);
  });
});
