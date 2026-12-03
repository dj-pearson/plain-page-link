#!/usr/bin/env node
/* global process, console, Buffer */
/**
 * US-709: which key-exchange group does each vendor the edge functions call
 * actually negotiate with the production runtime?
 *
 *   node scripts/pq-tls-probe/vendor-groups.mjs [--summary out.md] [--json out.json]
 *        [--expect host:port=GROUP ...] -- <command that makes the requests>
 *   node scripts/pq-tls-probe/vendor-groups.mjs --list-hosts
 *
 * Starts an HTTP CONNECT proxy on 127.0.0.1 and runs the command with
 * HTTPS_PROXY pointing at it. CONNECT only tunnels bytes: TLS stays end to
 * end between the runtime and the vendor, and nothing is decrypted. The proxy
 * reads the plaintext ClientHello and ServerHello as they pass
 * (tls-hello.mjs) and reports, per host, the group the server chose, whether
 * it needed a HelloRetryRequest, and which key shares the client led with.
 *
 * In CI the command is the edge-functions image running fetch-hosts.ts with
 * its own Deno and fetch (.github/workflows/pq-runtime.yml). --expect makes a
 * control fail the run when a host did not settle on the named group.
 *
 * Exit 0 when every expectation held and at least one handshake was seen;
 * 1 otherwise; 2 on bad usage.
 */
import net from 'node:net';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHelloObserver } from './tls-hello.mjs';

/**
 * Every host the edge functions call at run time. The source guard in
 * tls-hello.test.ts fails when a function starts calling a host that is in
 * neither this list nor NOT_CALLED_AT_RUNTIME.
 */
export const VENDOR_HOSTS = Object.freeze([
  'api.agentbio.net', // SUPABASE_URL: Kong, every function
  'api.stripe.com',
  'api.resend.com',
  'api.openai.com',
  'api.anthropic.com',
  'ai.gateway.lovable.dev',
  'lovable.app',
  'oauth2.googleapis.com',
  'accounts.google.com',
  'www.googleapis.com',
  'indexing.googleapis.com',
  'analyticsdata.googleapis.com',
  'analyticsadmin.googleapis.com',
  'chromeuxreport.googleapis.com',
  'appleid.apple.com',
  'login.microsoftonline.com',
  'ssl.bing.com',
  'api.bing.microsoft.com',
  'oauth.yandex.ru',
  'api.webmaster.yandex.net',
  'hooks.zapier.com', // agents' Zapier webhooks: lead PII (submit-lead)
  'hook.us1.make.com', // agents' Make webhooks: lead PII (isValidWebhookUrl)
  'hook.eu1.make.com',
  'hook.eu2.make.com',
  'hooks.slack.com', // SEO alerts (send-seo-notification)
  'api.cloudflare.com', // CLOUDFLARE_DEPLOY_HOOK_URL (trigger-rebuild)
]);

/**
 * Destinations that cannot be measured centrally, because the customer or
 * agent chooses the host: an enterprise customer's IdP token endpoint
 * (sso-callback), and a webhook URL an agent typed (send-seo-notification's
 * generic webhook_url). Their key exchange is whatever that server picks.
 */
export const DYNAMIC_DESTINATIONS = Object.freeze([
  'enterprise SSO IdP token endpoints (sso-callback)',
  'generic alert webhooks an agent configures (send-seo-notification)',
]);

/** Hosts named in the functions' source that the functions do not call at run time. */
export const NOT_CALLED_AT_RUNTIME = Object.freeze({
  'esm.sh': 'imports, cached into the image at build time',
  'deno.land': 'imports, cached into the image at build time',
  'agentbio.net': 'our own site: links and CORS origins (probed by pqc-tls-probe.yml)',
  'www.agentbio.net': 'our own site: links and CORS origins',
  'staging.agentbio.net': 'CORS origin',
  'functions.agentbio.net': 'this service itself',
  'schema.org': 'JSON-LD @context, not fetched',
  'developers.google.com': 'documentation link in a comment',
  'hook.integromat.com': 'CORS origin only; isValidWebhookUrl refuses it',
  'lh3.googleusercontent.com': 'image URL handed to the browser',
  'calendly.com': 'link handed to the browser',
});

export function parseArgs(argv) {
  const out = { summary: undefined, json: undefined, expect: [], command: [] };
  const dash = argv.indexOf('--');
  const opts = dash === -1 ? argv : argv.slice(0, dash);
  out.command = dash === -1 ? [] : argv.slice(dash + 1);
  for (let i = 0; i < opts.length; i++) {
    const a = opts[i];
    const value = () => {
      const v = opts[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--summary') out.summary = value();
    else if (a === '--json') out.json = value();
    else if (a === '--expect') {
      const m = /^([A-Za-z0-9.-]+:\d{1,5})=([A-Za-z0-9]+)$/.exec(value());
      if (!m) throw new Error(`--expect takes host:port=GROUP`);
      out.expect.push({ target: m[1].toLowerCase(), group: m[2] });
    } else throw new Error(`unknown option ${a}`);
  }
  if (out.command.length === 0) throw new Error('give the command to run after --');
  return out;
}

/** One row per host: its first completed handshake, else its first attempt. */
export function summarise(observations) {
  const byTarget = new Map();
  for (const o of observations) {
    const held = byTarget.get(o.target);
    if (!held || (held.group === null && o.group !== null)) byTarget.set(o.target, o);
  }
  return [...byTarget.values()].sort((a, b) => a.target.localeCompare(b.target));
}

export function markdownTable(rows, date) {
  const lines = [
    `Measured ${date} from the edge-functions image (its own Deno and fetch).`,
    '',
    '| Host | TLS | Group negotiated | Post-quantum | HelloRetryRequest | Client led with |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const r of rows) {
    const group = r.group ?? (r.error ? `no handshake (${r.error})` : 'unknown');
    lines.push(
      `| ${r.target} | ${r.tls ?? '—'} | ${group} | ${r.postQuantum ? 'yes' : 'no'} | ${
        r.hrr ? `yes (asked for ${r.hrrGroup})` : 'no'
      } | ${r.keyShares.join(', ') || '—'} |`
    );
  }
  return lines.join('\n');
}

/** Expectations that did not hold, as messages. */
export function failedExpectations(rows, expect) {
  const out = [];
  for (const e of expect) {
    const row = rows.find((r) => r.target === e.target);
    if (!row) out.push(`${e.target}: no connection was made`);
    else if (row.group !== e.group)
      out.push(`${e.target}: negotiated ${row.group ?? 'nothing'}, expected ${e.group}`);
  }
  return out;
}

/** The CONNECT proxy. Resolves to { port, observations, close }. */
export function startObservingProxy() {
  const observations = [];
  const server = net.createServer((client) => {
    // A reset before the CONNECT line is parsed must not kill the run.
    client.on('error', () => {});
    let head = Buffer.alloc(0);
    const onHead = (chunk) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end === -1) {
        if (head.length > 8192) client.destroy();
        return;
      }
      client.off('data', onHead);
      client.pause();
      const line = head.subarray(0, head.indexOf('\r\n')).toString('latin1');
      const m = /^CONNECT ([A-Za-z0-9.-]+):(\d{1,5}) HTTP\/1\.[01]$/.exec(line);
      if (!m) {
        client.end('HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n');
        return;
      }
      const target = `${m[1].toLowerCase()}:${m[2]}`;
      const record = { target, error: null, seen: createHelloObserver() };
      observations.push(record);
      const rest = head.subarray(end + 4);
      // The test servers bind 127.0.0.1 only; do not depend on ::1 fallback.
      const host = m[1].toLowerCase() === 'localhost' ? '127.0.0.1' : m[1];
      const upstream = net.connect(Number(m[2]), host, () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (rest.length) {
          record.seen.client(rest);
          upstream.write(rest);
        }
        client.on('data', (c) => {
          record.seen.client(c);
          upstream.write(c);
        });
        upstream.on('data', (c) => {
          record.seen.server(c);
          client.write(c);
        });
        client.resume();
      });
      upstream.on('error', (err) => {
        record.error = err.code ?? err.message;
        client.destroy();
      });
      client.on('error', () => upstream.destroy());
      // Half-close passes through, so nothing still in flight is cut off.
      upstream.on('end', () => client.end());
      client.on('end', () => upstream.end());
      client.on('close', () => upstream.destroy());
    };
    client.on('data', onHead);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: server.address().port,
        observations,
        /** What each connection showed, including ones still open. */
        results: () =>
          observations.map(({ target, error, seen }) => ({ target, error, ...seen.result() })),
        close: () => new Promise((r) => server.close(() => r())),
      })
    );
  });
}

function run(command, proxyUrl) {
  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), {
      stdio: 'inherit',
      env: {
        ...process.env,
        HTTPS_PROXY: proxyUrl,
        https_proxy: proxyUrl,
        // Everything goes through the proxy, localhost controls included.
        NO_PROXY: '',
        no_proxy: '',
      },
    });
    child.on('error', (err) => {
      console.error(`could not start ${command[0]}: ${err.message}`);
      resolve(127);
    });
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

async function main() {
  if (process.argv[2] === '--list-hosts') {
    console.log(VENDOR_HOSTS.join(' '));
    return 0;
  }
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    return 2;
  }
  const proxy = await startObservingProxy();
  const code = await run(args.command, `http://127.0.0.1:${proxy.port}`);
  const rows = summarise(proxy.results());
  await proxy.close();

  const table = markdownTable(rows, new Date().toISOString().slice(0, 10));
  console.log(table);
  if (args.summary) fs.appendFileSync(args.summary, `${table}\n\n`);
  if (args.json) fs.writeFileSync(args.json, JSON.stringify(rows, null, 2));

  const failures = failedExpectations(rows, args.expect);
  for (const f of failures) console.log(`::error::${f}`);
  if (rows.every((r) => r.group === null)) {
    console.log(`::error::No TLS handshake was observed (the command exited ${code}).`);
    return 1;
  }
  return failures.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  main().then((code) => process.exit(code));
}
