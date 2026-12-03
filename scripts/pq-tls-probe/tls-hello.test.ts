/**
 * US-709: the handshake reader behind the vendor key-exchange measurement.
 * The hellos are built byte by byte from RFC 8446, so the parser is held to
 * the wire format rather than to itself. The CI controls (pq-runtime.yml)
 * then check it against real Deno, Go and OpenSSL handshakes.
 */
import { describe, it, expect, afterEach } from 'vitest';
import net from 'node:net';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  createHelloObserver,
  groupName,
  parseClientHello,
  parseServerHello,
} from './tls-hello.mjs';
import {
  NOT_CALLED_AT_RUNTIME,
  VENDOR_HOSTS,
  failedExpectations,
  markdownTable,
  parseArgs,
  startObservingProxy,
  summarise,
} from './vendor-groups.mjs';

const X25519 = 0x001d;
const MLKEM = 0x11ec;
const P256 = 0x0017;
const HRR_RANDOM = Buffer.from(
  'cf21ad74e59a6111be1d8c021e65b891c2a211167abb8c5e079e09e2c8a8339c',
  'hex'
);

const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff]);
const u24 = (n: number) => Buffer.from([n >> 16, (n >> 8) & 0xff, n & 0xff]);
const vec8 = (b: Buffer) => Buffer.concat([Buffer.from([b.length]), b]);
const vec16 = (b: Buffer) => Buffer.concat([u16(b.length), b]);
const ext = (type: number, data: Buffer) => Buffer.concat([u16(type), vec16(data)]);
const handshake = (type: number, body: Buffer) =>
  Buffer.concat([Buffer.from([type]), u24(body.length), body]);
const record = (type: number, payload: Buffer) =>
  Buffer.concat([Buffer.from([type, 3, 3]), u16(payload.length), payload]);

function clientHello(opts: { sni: string; groups: number[]; shares: number[] }) {
  const sniName = Buffer.from(opts.sni);
  const exts = Buffer.concat([
    ext(0x0000, vec16(Buffer.concat([Buffer.from([0]), vec16(sniName)]))),
    ext(0x000a, vec16(Buffer.concat(opts.groups.map(u16)))),
    ext(0x002b, vec8(Buffer.concat([u16(0x0304), u16(0x0303)]))),
    ext(
      0x0033,
      vec16(
        Buffer.concat(
          opts.shares.map((g) =>
            Buffer.concat([u16(g), vec16(Buffer.alloc(g === MLKEM ? 1216 : 32, 7))])
          )
        )
      )
    ),
  ]);
  const body = Buffer.concat([
    u16(0x0303),
    Buffer.alloc(32, 1),
    vec8(Buffer.alloc(32, 2)),
    vec16(u16(0x1301)),
    vec8(Buffer.from([0])),
    vec16(exts),
  ]);
  return handshake(1, body);
}

function serverHello(opts: { group: number; hrr?: boolean; tls12?: boolean; suite?: number }) {
  const exts = opts.tls12
    ? Buffer.alloc(0)
    : Buffer.concat([
        ext(0x002b, u16(0x0304)),
        ext(
          0x0033,
          opts.hrr ? u16(opts.group) : Buffer.concat([u16(opts.group), vec16(Buffer.alloc(32, 9))])
        ),
      ]);
  const random = opts.hrr ? HRR_RANDOM : Buffer.alloc(32, 3);
  const body = Buffer.concat([
    u16(0x0303),
    random,
    vec8(Buffer.alloc(32, 2)),
    u16(opts.suite ?? 0x1301),
    Buffer.from([0]),
    vec16(exts),
  ]);
  return handshake(2, body);
}

const serverKeyExchange = (group: number) =>
  handshake(12, Buffer.concat([Buffer.from([3]), u16(group), vec8(Buffer.alloc(32, 4))]));

/** Feed a buffer in awkward pieces, as TCP may deliver it. */
function feedInPieces(feed: (c: Uint8Array) => void, bytes: Buffer, size: number) {
  for (let i = 0; i < bytes.length; i += size) feed(bytes.subarray(i, i + size));
}

describe('ClientHello and ServerHello parsing (US-709)', () => {
  it('reads the name, offered groups in order, and the key shares sent up front', () => {
    const ch = clientHello({
      sni: 'api.stripe.com',
      groups: [X25519, MLKEM, P256],
      shares: [X25519],
    });
    expect(parseClientHello(ch.subarray(4))).toEqual({
      sni: 'api.stripe.com',
      groups: ['X25519', 'X25519MLKEM768', 'secp256r1'],
      keyShares: ['X25519'],
      versions: [0x0304, 0x0303],
    });
  });

  it('tells a HelloRetryRequest from a ServerHello', () => {
    expect(parseServerHello(serverHello({ group: MLKEM, hrr: true }).subarray(4))).toEqual({
      hrr: true,
      version: 0x0304,
      group: 'X25519MLKEM768',
      cipherSuite: 0x1301,
    });
    expect(parseServerHello(serverHello({ group: X25519 }).subarray(4))).toEqual({
      hrr: false,
      version: 0x0304,
      group: 'X25519',
      cipherSuite: 0x1301,
    });
  });

  it('names unknown groups by number', () => {
    expect(groupName(0x1234)).toBe('0x1234');
  });
});

describe('createHelloObserver (US-709)', () => {
  it('a server that takes the X25519 share: classical, no retry', () => {
    const o = createHelloObserver();
    o.client(record(22, clientHello({ sni: 'a.test', groups: [X25519, MLKEM], shares: [X25519] })));
    o.server(record(22, serverHello({ group: X25519 })));
    expect(o.result()).toMatchObject({
      sni: 'a.test',
      tls: '1.3',
      group: 'X25519',
      hrr: false,
      postQuantum: false,
      keyShares: ['X25519'],
    });
  });

  it('a server that insists on ML-KEM: retry, then the hybrid group', () => {
    const o = createHelloObserver();
    o.client(record(22, clientHello({ sni: 'b.test', groups: [X25519, MLKEM], shares: [X25519] })));
    o.server(
      Buffer.concat([
        record(22, serverHello({ group: MLKEM, hrr: true })),
        record(20, Buffer.from([1])),
      ])
    );
    o.client(
      Buffer.concat([
        record(20, Buffer.from([1])),
        record(22, clientHello({ sni: 'b.test', groups: [X25519, MLKEM], shares: [MLKEM] })),
      ])
    );
    o.server(
      Buffer.concat([record(22, serverHello({ group: MLKEM })), record(23, Buffer.alloc(40, 5))])
    );
    expect(o.result()).toMatchObject({
      tls: '1.3',
      group: 'X25519MLKEM768',
      hrr: true,
      hrrGroup: 'X25519MLKEM768',
      postQuantum: true,
      keyShares: ['X25519'],
    });
  });

  it('reassembles hellos split across records and delivered a byte at a time', () => {
    const ch = clientHello({ sni: 'c.test', groups: [MLKEM, X25519], shares: [MLKEM, X25519] });
    const half = Math.floor(ch.length / 2);
    const o = createHelloObserver();
    feedInPieces(
      o.client,
      Buffer.concat([record(22, ch.subarray(0, half)), record(22, ch.subarray(half))]),
      1
    );
    feedInPieces(o.server, record(22, serverHello({ group: MLKEM })), 3);
    expect(o.result()).toMatchObject({
      sni: 'c.test',
      group: 'X25519MLKEM768',
      keyShares: ['X25519MLKEM768', 'X25519'],
      hrr: false,
    });
  });

  it('TLS 1.2: the group comes from the ECDHE ServerKeyExchange', () => {
    const o = createHelloObserver();
    o.client(record(22, clientHello({ sni: 'd.test', groups: [X25519, P256], shares: [X25519] })));
    // ServerHello, Certificate (type 11) and ServerKeyExchange in one record.
    o.server(
      record(
        22,
        Buffer.concat([
          serverHello({ group: 0, tls12: true, suite: 0xc02f }),
          handshake(11, Buffer.alloc(10)),
          serverKeyExchange(P256),
        ])
      )
    );
    expect(o.result()).toMatchObject({ tls: '1.2', group: 'secp256r1', postQuantum: false });
  });

  it('TLS 1.2 DHE: a ServerKeyExchange whose p length starts 0x03 is not read as a curve', () => {
    const o = createHelloObserver();
    o.client(record(22, clientHello({ sni: 'e.test', groups: [X25519], shares: [X25519] })));
    const dhe = handshake(
      12,
      Buffer.concat([u16(0x0300), Buffer.alloc(0x300, 5), u16(1), Buffer.from([2])])
    );
    o.server(
      record(22, Buffer.concat([serverHello({ group: 0, tls12: true, suite: 0x009e }), dhe]))
    );
    expect(o.result()).toMatchObject({ tls: '1.2', group: null });
  });

  it('TLS 1.2: stops at the server ChangeCipherSpec, before the encrypted Finished', () => {
    const o = createHelloObserver();
    o.client(record(22, clientHello({ sni: 'f.test', groups: [X25519], shares: [X25519] })));
    // A resumed handshake: no ServerKeyExchange, then CCS and an encrypted
    // Finished that happens to look like a ServerKeyExchange.
    o.server(
      Buffer.concat([
        record(22, serverHello({ group: 0, tls12: true, suite: 0xc02f })),
        record(20, Buffer.from([1])),
        record(22, serverKeyExchange(P256)),
      ])
    );
    expect(o.result()).toMatchObject({ tls: '1.2', group: null });
  });

  it('never throws on garbage; it just reports nothing', () => {
    const o = createHelloObserver();
    o.client(Buffer.from('GET / HTTP/1.1\r\nHost: x\r\n\r\n'));
    o.server(record(22, handshake(2, Buffer.alloc(5))));
    expect(o.result()).toMatchObject({ group: null, tls: null, postQuantum: false });
    expect(o.result().errors.length).toBe(1);
  });
});

describe('the observing CONNECT proxy (US-709)', () => {
  const closers: (() => Promise<void> | void)[] = [];
  afterEach(async () => {
    while (closers.length) await closers.pop()!();
  });

  it('tunnels bytes unchanged both ways and reads the handshake as it passes', async () => {
    const ch = record(
      22,
      clientHello({ sni: 'localhost', groups: [X25519, MLKEM], shares: [X25519] })
    );
    const sh = Buffer.concat([record(22, serverHello({ group: MLKEM, hrr: true }))]);
    let serverGot = Buffer.alloc(0);
    const upstream = net.createServer((s) => {
      s.on('data', (d) => {
        serverGot = Buffer.concat([serverGot, d]);
        if (serverGot.length >= ch.length) s.end(sh);
      });
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    closers.push(() => new Promise<void>((r) => upstream.close(() => r())));
    const upstreamPort = (upstream.address() as net.AddressInfo).port;

    const proxy = await startObservingProxy();
    closers.push(proxy.close);

    const clientGot = await new Promise<Buffer>((resolve, reject) => {
      const c = net.connect(proxy.port, '127.0.0.1', () =>
        c.write(`CONNECT 127.0.0.1:${upstreamPort} HTTP/1.1\r\nHost: x\r\n\r\n`)
      );
      let buf = Buffer.alloc(0);
      let open = false;
      c.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        if (!open && buf.includes('\r\n\r\n')) {
          expect(buf.toString('latin1')).toMatch(/^HTTP\/1\.1 200 /);
          buf = buf.subarray(buf.indexOf('\r\n\r\n') + 4);
          open = true;
          c.write(ch);
        }
      });
      c.on('end', () => resolve(buf));
      c.on('error', reject);
    });

    expect(serverGot.equals(ch)).toBe(true);
    expect(clientGot.equals(sh)).toBe(true);
    const [row] = summarise(proxy.results());
    expect(row).toMatchObject({
      target: `127.0.0.1:${upstreamPort}`,
      sni: 'localhost',
      hrr: true,
      hrrGroup: 'X25519MLKEM768',
      keyShares: ['X25519'],
    });
  });

  it('refuses anything but CONNECT', async () => {
    const proxy = await startObservingProxy();
    closers.push(proxy.close);
    const reply = await new Promise<string>((resolve) => {
      const c = net.connect(proxy.port, '127.0.0.1', () =>
        c.write('GET http://example.test/ HTTP/1.1\r\n\r\n')
      );
      let s = '';
      c.on('data', (d) => (s += d.toString()));
      c.on('close', () => resolve(s));
    });
    expect(reply).toMatch(/^HTTP\/1\.1 405 /);
    expect(proxy.results()).toEqual([]);
  });
});

describe('vendor-groups report (US-709)', () => {
  const row = (target: string, group: string | null, extra = {}) => ({
    target,
    group,
    tls: group ? '1.3' : null,
    hrr: false,
    hrrGroup: null,
    keyShares: ['X25519'],
    postQuantum: group === 'X25519MLKEM768',
    error: null,
    ...extra,
  });

  it('parses its options and needs a command', () => {
    expect(
      parseArgs(['--expect', 'localhost:8443=X25519MLKEM768', '--', 'deno', 'run'])
    ).toMatchObject({
      expect: [{ target: 'localhost:8443', group: 'X25519MLKEM768' }],
      command: ['deno', 'run'],
    });
    expect(() => parseArgs(['--expect', 'nonsense', '--', 'x'])).toThrow();
    expect(() => parseArgs([])).toThrow(/command/);
  });

  it('keeps a completed handshake over a failed attempt for the same host', () => {
    expect(
      summarise([row('a:443', null, { error: 'ECONNRESET' }), row('a:443', 'X25519')])
    ).toEqual([row('a:443', 'X25519')]);
  });

  it('fails an expectation that did not hold, or a host never reached', () => {
    const rows = [row('a:443', 'X25519')];
    expect(failedExpectations(rows, [{ target: 'a:443', group: 'X25519' }])).toEqual([]);
    expect(failedExpectations(rows, [{ target: 'a:443', group: 'X25519MLKEM768' }])).toEqual([
      'a:443: negotiated X25519, expected X25519MLKEM768',
    ]);
    expect(failedExpectations(rows, [{ target: 'b:443', group: 'X25519' }])).toEqual([
      'b:443: no connection was made',
    ]);
  });

  it('writes a dated table with one row per host', () => {
    const md = markdownTable(
      [row('api.stripe.com:443', 'X25519MLKEM768', { hrr: true, hrrGroup: 'X25519MLKEM768' })],
      '2026-12-03'
    );
    expect(md).toContain('Measured 2026-12-03');
    expect(md).toContain(
      '| api.stripe.com:443 | 1.3 | X25519MLKEM768 | yes | yes (asked for X25519MLKEM768) | X25519 |'
    );
  });
});

describe('VENDOR_HOSTS covers every host the edge functions call (US-709)', () => {
  const PLACEHOLDER =
    /(^|\.)(example|test|localhost|invalid)$|(^|\.)(example\.(com|org|net)|evil\.com|acme\.com)$/;

  function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      if (name === 'node_modules') return [];
      const p = join(dir, name);
      if (statSync(p).isDirectory()) return sourceFiles(p);
      return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [p] : [];
    });
  }

  // Limit: it sees literal https://host strings in supabase/functions only.
  // Hosts built in template literals, read from env vars or the database are
  // listed by hand (api.cloudflare.com, hooks.slack.com) or are
  // DYNAMIC_DESTINATIONS.
  it('lists each one, or says why it is not called at run time', () => {
    const hosts = new Set<string>();
    for (const file of sourceFiles('supabase/functions')) {
      for (const m of readFileSync(file, 'utf8').matchAll(/https:\/\/([a-zA-Z0-9.-]+\.[a-z]{2,})/g))
        hosts.add(m[1].toLowerCase());
    }
    const unaccounted = [...hosts].filter(
      (h) => !PLACEHOLDER.test(h) && !VENDOR_HOSTS.includes(h) && !(h in NOT_CALLED_AT_RUNTIME)
    );
    expect(unaccounted).toEqual([]);
  });
});
