#!/usr/bin/env node
/**
 * Ask the real Cloudflare Pages asset server what every kind of URL answers
 * (US-692).
 *
 * src/spa-routes.test.ts reads public/_redirects and reasons about it. That
 * reasoning was wrong in three ways for months, and nothing could say so:
 *   - `/x /index.html 200` does not serve the app. Pages canonicalises
 *     /index.html to /, so the rewrite answers 308 with Location: /.
 *   - `/x/* /index.html 200` is dropped at parse time as an infinite loop.
 *   - rules run BEFORE static assets, so a `/:username` rule also caught
 *     /robots.txt, /sitemap.xml and /pricing.
 * Every agent's page, the dashboard and the sitemap redirected to the homepage
 * in production while every test passed.
 *
 * This runs `wrangler pages dev` — the same redirect, header and asset code
 * Pages deploys — over dist/ and functions/, with a local stand-in for
 * Supabase, and checks a table of URLs. It contacts nothing outside this
 * machine.
 *
 *   npm run build && npm run verify:routing
 *
 * wrangler is not a dependency of this project. Point WRANGLER_BIN at an
 * installed one, or let npx fetch the pinned version.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const PORT = Number(process.env.ROUTING_PORT || 8797);
const BASE = `http://127.0.0.1:${PORT}`;
const WRANGLER_VERSION = '4.176.2';

const HUMAN =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const FACEBOOK = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';
const GPTBOT = 'Mozilla/5.0 (compatible; GPTBot/1.1; +https://openai.com/gptbot)';
const EVERYONE = { person: HUMAN, googlebot: GOOGLEBOT, facebook: FACEBOOK };

// --- What a body must look like --------------------------------------------

const HOME_CANONICAL = 'rel="canonical" href="https://agentbio.net"';
/** The app: index.html, whichever URL it was served for. */
const APP = { has: ['id="root"', HOME_CANONICAL, '/assets/index-'] };
/** The app on an agent's page, with the agent's own web app manifest. */
const AGENT_APP = {
  has: [...APP.has, 'href="/jane/manifest.json"'],
  not: ['href="/manifest.json"'],
};
const AGENT_CARD = {
  has: ['Jane Doe', '"RealEstateAgent"', 'href="/jane/manifest.json"'],
  not: [HOME_CANONICAL, '"SoftwareApplication"'],
};
const LISTING_CARD = { has: ['412 Maple Avenue'], not: [HOME_CANONICAL] };
const NOT_FOUND = { has: ['Page not found'], not: [HOME_CANONICAL] };
const page = (path) => ({ has: [`rel="canonical" href="https://agentbio.net${path}"`] });

/** [method, path, who, expected]. `who` is a key of EVERYONE or 'gptbot'. */
function table() {
  const rows = [];
  const add = (who, path, expected, method = 'GET') => rows.push({ who, path, expected, method });
  const all = (path, expected) => {
    for (const who of Object.keys(EVERYONE)) add(who, path, expected);
  };

  all('/', { status: 200, ...APP });

  // Agent pages.
  add('person', '/jane', { status: 200, ...AGENT_APP });
  add('person', '/jane?utm_source=ig', { status: 200, ...AGENT_APP });
  add('person', '/jane/', { status: 200, ...AGENT_APP });
  add('person', '/jane', { status: 200 }, 'HEAD');
  add('googlebot', '/jane', { status: 200 }, 'HEAD');
  add('googlebot', '/nobody', { status: 404 }, 'HEAD');
  add('googlebot', '/jane/listing/abc-123', { status: 200 }, 'HEAD');
  add('googlebot', '/sitemap-profiles.xml', { status: 200 }, 'HEAD');
  for (const who of ['googlebot', 'facebook', 'gptbot']) {
    add(who, '/jane', { status: 200, ...AGENT_CARD });
    add(who, '/jane/listing/abc-123', { status: 200, ...LISTING_CARD });
    add(who, '/nobody', { status: 404, ...NOT_FOUND });
  }
  add('googlebot', '/jane/listing/gone', { status: 404, has: ['Jane Doe'] });
  add('person', '/jane/listing/abc-123', { status: 200, ...AGENT_APP });
  all('/jane/review', { status: 200, ...APP, robots: /noindex/ });
  add('googlebot', '/nobody/listing/abc-123', { status: 404, ...NOT_FOUND });
  all('/Jane', { status: 301, location: '/jane' });
  add('person', '/jane/manifest.json', { status: 200, type: 'manifest+json', has: ['Jane Doe'] });

  // The app's own routes.
  for (const path of [
    '/dashboard',
    '/dashboard/leads',
    '/dashboard/workflows/1',
    '/admin',
    '/admin/health',
  ]) {
    all(path, { status: 200, ...APP, robots: /noindex/ });
  }
  add('person', '/dashboard', { status: 200 }, 'HEAD');
  all('/auth/callback', { status: 200, ...APP, robots: /noindex/ });
  add('person', '/auth/callback?code=x&state=y', { status: 200, ...APP });
  for (const path of ['/onboarding/wizard', '/team/accept']) {
    add('person', path, { status: 200, ...APP, robots: /noindex/ });
  }
  for (const path of ['/open-house/x', '/p/some-page', '/unsubscribe', '/unsubscribe?token=x']) {
    all(path, { status: 200, ...APP });
  }

  // Files at the root.
  all('/robots.txt', { status: 200, type: 'text/plain', has: ['Sitemap:'] });
  all('/sitemap.xml', { status: 200, type: 'xml', has: ['<urlset', '/pricing'] });
  all('/llms.txt', { status: 200, type: 'text/plain', not: ['<html'] });
  all('/manifest.json', { status: 200, type: 'json', has: ['"start_url"'] });
  add('person', '/sw.js', { status: 200, type: 'javascript', not: ['<html'] });
  add('person', '/Cover.png', { status: 200, type: 'image/png' });
  add('googlebot', '/sitemap-profiles.xml', { status: 200, type: 'xml', has: ['/jane</loc>'] });

  // Prerendered pages. Pages adds the slash; the page is the page's own.
  for (const path of [
    '/pricing',
    '/blog',
    '/tools',
    '/privacy',
    '/terms',
    '/press',
    '/for-real-estate-agents',
    '/instagram-bio-for-realtors',
    '/features/lead-capture',
    '/vs/linktree',
  ]) {
    all(path, { status: 308, location: `${path}/` });
    all(`${path}/`, { status: 200, ...page(path), not: [`href="${path}/manifest.json"`] });
  }
  all('/auth/login/', { status: 200, has: ['<title>Log in to AgentBio'] });
  all('/auth/sso/callback?code=x', { status: 308, location: '/auth/sso/callback/?code=x' });
  all('/Pricing', { status: 301, location: '/pricing' });

  // Redirects on purpose.
  add('person', '/features', { status: 301, location: '/' });
  add('person', '/for', { status: 301, location: '/' });

  // Real 404s.
  for (const path of [
    '/blog/nope',
    '/features/nope',
    '/tools/nope',
    '/vs/nope',
    '/for/nope',
    '/no-such-section/no-such-page',
    '/auth/nope',
    '/about',
    '/legal',
    '/api',
    '/auth',
    '/onboarding',
    '/assets',
    '/nope.txt',
  ]) {
    all(path, { status: 404, ...NOT_FOUND });
  }
  return rows;
}

// --- A stand-in for PostgREST ----------------------------------------------

const PROFILE = {
  id: 'profile-jane',
  username: 'jane',
  full_name: 'Jane Doe',
  bio: 'Fifteen years on the east bench.',
  avatar_url: null,
  title: 'Associate Broker',
  brokerage_name: 'Summit Realty',
  service_cities: ['Salt Lake City'],
  updated_at: '2026-01-01T00:00:00Z',
};
const LISTING = {
  id: 'abc-123',
  user_id: 'profile-jane',
  status: 'active',
  address: '412 Maple Avenue',
  city: 'Salt Lake City',
  state: 'UT',
  price: '525000',
  bedrooms: 3,
  bathrooms: 2,
  square_feet: 1980,
  photos: [],
  updated_at: '2026-01-01T00:00:00Z',
};

function startDatabase() {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const eq = (row, column) => {
      const wanted = url.searchParams.get(column);
      return !wanted?.startsWith('eq.') || wanted.slice(3) === row[column];
    };
    let rows = [];
    if (url.pathname.endsWith('/profiles')) rows = [PROFILE].filter((r) => eq(r, 'username'));
    if (url.pathname.endsWith('/listings')) rows = [LISTING].filter((r) => eq(r, 'id'));
    // PostgREST answers past the last page with nothing.
    if (Number(url.searchParams.get('offset') ?? 0) > 0) rows = [];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(rows));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// --- Running it ------------------------------------------------------------

function startWrangler(databasePort, scratch) {
  const bin = process.env.WRANGLER_BIN;
  const [command, lead] = bin ? [bin, []] : ['npx', ['--yes', `wrangler@${WRANGLER_VERSION}`]];
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' };
  // Everything here is on this machine; a proxy would only get in the way.
  // npx still needs it to download wrangler.
  if (bin) {
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) delete env[key];
  }
  const child = spawn(
    command,
    [
      ...lead,
      'pages',
      'dev',
      DIST,
      '--ip=127.0.0.1',
      `--port=${PORT}`,
      '--compatibility-date=2024-09-23',
      `--persist-to=${scratch}`,
      `--binding=VITE_SUPABASE_URL=http://127.0.0.1:${databasePort}`,
      '--binding=VITE_SUPABASE_ANON_KEY=local',
    ],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true }
  );
  const log = [];
  child.stdout.on('data', (chunk) => log.push(String(chunk)));
  child.stderr.on('data', (chunk) => log.push(String(chunk)));
  return { child, log };
}

async function waitUntilUp({ child, log }) {
  for (let attempt = 0; attempt < 180; attempt++) {
    if (child.exitCode !== null) break;
    const up = await fetch(`${BASE}/robots.txt`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(2000),
    }).catch(() => null);
    if (up) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`wrangler pages dev never answered:\n${log.join('').slice(-4000)}`);
}

async function ask({ who, path, method }) {
  const response = await fetch(BASE + path, {
    method,
    redirect: 'manual',
    headers: { 'user-agent': EVERYONE[who] ?? GPTBOT },
    signal: AbortSignal.timeout(20_000),
  });
  const location = response.headers.get('location');
  return {
    status: response.status,
    location: location && location.replace(BASE, ''),
    type: response.headers.get('content-type') ?? '',
    robots: response.headers.get('x-robots-tag') ?? '',
    body: await response.text(),
  };
}

function problemsWith(answer, expected) {
  const problems = [];
  if (answer.status !== expected.status) problems.push(`wanted ${expected.status}`);
  if (expected.location && answer.location !== expected.location) {
    problems.push(`wanted Location: ${expected.location}`);
  }
  if (expected.type && !answer.type.includes(expected.type)) {
    problems.push(`content type is ${answer.type || 'missing'}`);
  }
  // Only a rule from _headers says nofollow or follow; bare noindex is what the
  // middleware puts on every response from a host that is not production's.
  if (expected.robots && !/follow/.test(answer.robots)) {
    problems.push(`X-Robots-Tag is "${answer.robots}"`);
  }
  for (const text of expected.has ?? []) {
    if (!answer.body.includes(text)) problems.push(`body lacks ${text}`);
  }
  for (const text of expected.not ?? []) {
    if (answer.body.includes(text)) problems.push(`body should not have ${text}`);
  }
  return problems;
}

async function main() {
  if (!existsSync(join(DIST, '404.html'))) {
    throw new Error('dist/404.html not found. Run `npm run build` first.');
  }
  const scratch = mkdtempSync(join(tmpdir(), 'verify-routing-'));
  const database = await startDatabase();
  const wrangler = startWrangler(database.address().port, scratch);
  let failures = 0;
  try {
    await waitUntilUp(wrangler);
    const rows = table();
    for (const row of rows) {
      const answer = await ask(row);
      const problems = problemsWith(answer, row.expected);
      if (problems.length) failures++;
      const to = answer.location ? ` -> ${answer.location}` : '';
      const line = `${problems.length ? 'FAIL' : ' ok '} ${row.who.padEnd(9)} ${row.method.padEnd(4)} ${row.path}  ${answer.status}${to}`;
      if (problems.length) console.error(`${line}  (${problems.join('; ')})`);
      else if (process.argv.includes('--verbose')) console.log(line);
    }
    // A rule Pages cannot use is dropped with a warning, not an error.
    const invalid = wrangler.log.join('').match(/Found \d+ invalid redirect rules?[\s\S]{0,600}/);
    if (invalid) {
      failures++;
      console.error(`FAIL public/_redirects: ${invalid[0].trim()}`);
    }
    console.log(`[verify-routing] ${rows.length} requests, ${failures} failure(s)`);
  } finally {
    try {
      process.kill(-wrangler.child.pid, 'SIGTERM');
    } catch {
      // already gone
    }
    database.close();
    rmSync(scratch, { recursive: true, force: true });
  }
  if (failures) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`[verify-routing] ${error.message}`);
  process.exitCode = 1;
});
