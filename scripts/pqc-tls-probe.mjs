#!/usr/bin/env node
/* global process, console, setTimeout, clearTimeout */
/**
 * US-699: does each production host negotiate hybrid post-quantum key
 * exchange (X25519MLKEM768, FIPS 203 ML-KEM-768 + X25519) over TLS 1.3?
 *
 *   node scripts/pqc-tls-probe.mjs                      # the default hosts
 *   node scripts/pqc-tls-probe.mjs functions.agentbio.net api.agentbio.net:443
 *   PQC_PROBE_HOSTS="a.example b.example" node scripts/pqc-tls-probe.mjs
 *   node scripts/pqc-tls-probe.mjs --ca ca.pem localhost:9443   # a test server
 *
 * How: the client offers X25519MLKEM768 and nothing else, and requires TLS 1.3.
 * A server can only complete that handshake by choosing the hybrid group (a
 * HelloRetryRequest may only ask for a group the client offered), so success
 * is the proof. Node reports no key-exchange details for ML-KEM groups
 * (getEphemeralKeyInfo() returns {}), so the group is inferred from the offer.
 * A second, classical-only handshake (X25519) is reported for information: a
 * host that still accepts it is normal (old clients), not a failure.
 *
 * Needs Node built against OpenSSL 3.5 or later (Node 22.20+ / 24). Run it
 * from GitHub Actions or a workstation: a sandbox whose egress proxy
 * terminates TLS measures the proxy, not the host.
 *
 * Exit 0 when every host negotiated the hybrid group, 1 otherwise (each
 * failing host named, with a GitHub ::error:: annotation), 2 on bad usage.
 */
import tls from 'node:tls';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const HYBRID_GROUP = 'X25519MLKEM768';
export const DEFAULT_HOSTS = [
  'agentbio.net',
  'www.agentbio.net',
  'api.agentbio.net',
  'functions.agentbio.net',
];

/** True when this OpenSSL version string (e.g. "3.5.9", "3.0.13+quic") supports ML-KEM groups. */
export function opensslSupportsMlkem(version) {
  const m = /^(\d+)\.(\d+)/.exec(String(version ?? ''));
  if (!m) return false;
  const [major, minor] = [Number(m[1]), Number(m[2])];
  return major > 3 || (major === 3 && minor >= 5);
}

/** "host" or "host:port" -> { host, port }. Throws on anything else. */
export function parseTarget(value) {
  const m = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(String(value).trim());
  if (!m) throw new Error(`not a host or host:port: ${JSON.stringify(value)}`);
  const port = m[2] ? Number(m[2]) : 443;
  if (port < 1 || port > 65535) throw new Error(`port out of range: ${value}`);
  return { host: m[1].toLowerCase(), port };
}

/** Command line and environment -> what to probe. */
export function parseArgs(argv, env = {}) {
  const out = { targets: [], ca: undefined, timeoutMs: 10_000 };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--ca') out.ca = argv[++i];
    else if (a === '--timeout-ms') out.timeoutMs = Number(argv[++i]);
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else rest.push(a);
  }
  if (out.ca === undefined && argv.includes('--ca')) throw new Error('--ca needs a file');
  if (!Number.isFinite(out.timeoutMs) || out.timeoutMs <= 0)
    throw new Error('--timeout-ms must be a positive number');
  const fromEnv = (env.PQC_PROBE_HOSTS ?? '').split(/[\s,]+/).filter(Boolean);
  const names = rest.length ? rest : fromEnv.length ? fromEnv : DEFAULT_HOSTS;
  out.targets = names.map(parseTarget);
  return out;
}

/**
 * What one handshake means. `offered` is the single group the client offered;
 * `protocol` and `keyInfo` come from the socket, `error` from a failed connect.
 */
export function classify({ offered, protocol, keyInfo, error }) {
  if (error) return { ok: false, group: null, protocol: protocol ?? null, reason: error };
  if (protocol !== 'TLSv1.3')
    return { ok: false, group: null, protocol, reason: `negotiated ${protocol}, not TLSv1.3` };
  // Node fills keyInfo for classical groups only; an empty object with a
  // single offered group means that group was used.
  const named = keyInfo && typeof keyInfo.name === 'string' ? keyInfo.name : null;
  const group = named ?? offered;
  if (group !== offered)
    return { ok: false, group, protocol, reason: `server used ${group}, which was not offered` };
  return { ok: true, group, protocol, reason: null };
}

/** One handshake offering only `group`. Resolves, never rejects. */
export function handshake(
  { host, port },
  group,
  { ca, timeoutMs = 10_000, connect = tls.connect } = {}
) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {
        /* already closed */
      }
      resolve(classify({ offered: group, ...r }));
    };
    const socket = connect({
      host,
      port,
      servername: host,
      ecdhCurve: group,
      minVersion: 'TLSv1.3',
      ...(ca ? { ca } : {}),
    });
    const timer = setTimeout(
      () => finish({ error: `no handshake within ${timeoutMs} ms` }),
      timeoutMs
    );
    socket.once('secureConnect', () =>
      finish({ protocol: socket.getProtocol(), keyInfo: socket.getEphemeralKeyInfo?.() ?? {} })
    );
    socket.once('error', (e) =>
      finish({ error: `${e.code ?? 'ERROR'}: ${String(e.message).split('\n')[0]}` })
    );
  });
}

/** The PQ handshake (decides pass/fail) and the classical one (informational) for one host. */
export async function probeTarget(target, options = {}) {
  const pq = await handshake(target, HYBRID_GROUP, options);
  const classical = await handshake(target, 'X25519', options);
  return { target, pq, classical };
}

export function formatResult({ target, pq, classical }) {
  const name = `${target.host}:${target.port}`;
  const legacy = classical.ok ? 'also accepts X25519 alone' : 'refuses X25519 alone';
  return pq.ok
    ? `PASS ${name}: ${pq.protocol} with ${pq.group} (${legacy})`
    : `FAIL ${name}: no ${HYBRID_GROUP} over TLS 1.3 (${pq.reason})`;
}

/** GitHub Actions annotation for a failing host; '%', CR and LF are escaped as the runner requires. */
export function githubError({ target, pq }) {
  const msg = `${target.host}:${target.port} did not negotiate ${HYBRID_GROUP} over TLS 1.3: ${pq.reason}`;
  return `::error title=PQ TLS probe::${msg.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2), process.env);
  } catch (e) {
    console.error(
      `usage: pqc-tls-probe.mjs [--ca file] [--timeout-ms n] [host[:port] ...]\n${e.message}`
    );
    process.exit(2);
  }
  if (!opensslSupportsMlkem(process.versions.openssl)) {
    console.error(
      `This Node (OpenSSL ${process.versions.openssl}) cannot offer ${HYBRID_GROUP}; use Node 22.20+ or 24 (OpenSSL 3.5+).`
    );
    process.exit(2);
  }
  const ca = args.ca ? fs.readFileSync(args.ca) : undefined;
  console.log(`PQ TLS probe: Node ${process.version}, OpenSSL ${process.versions.openssl}`);
  const results = [];
  for (const target of args.targets) {
    const r = await probeTarget(target, { ca, timeoutMs: args.timeoutMs });
    console.log(formatResult(r));
    results.push(r);
  }
  const failed = results.filter((r) => !r.pq.ok);
  if (failed.length) {
    if (process.env.GITHUB_ACTIONS === 'true') for (const r of failed) console.log(githubError(r));
    console.error(
      `${failed.length} of ${results.length} host(s) did not negotiate ${HYBRID_GROUP}: ${failed.map((r) => `${r.target.host}:${r.target.port}`).join(', ')}`
    );
    process.exit(1);
  }
  console.log(`All ${results.length} host(s) negotiated ${HYBRID_GROUP}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  await main();
}
