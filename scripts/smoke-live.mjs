#!/usr/bin/env node
/**
 * Ask the deployed site for its key URLs and say plainly which are broken
 * (US-693).
 *
 *   node scripts/smoke-live.mjs https://agentbio.net
 *   node scripts/smoke-live.mjs http://127.0.0.1:8788 --functions=http://127.0.0.1:8000
 *
 * Nothing used to request the site after a deploy, so for weeks every agent's
 * page, /dashboard and /robots.txt redirected to the homepage unnoticed
 * (US-692). .github/workflows/smoke-live.yml runs this every hour.
 *
 * - GET only, no credentials, no dependencies. A redirect is judged, never
 *   followed blindly: "it redirects to the homepage" is the failure this exists
 *   to report.
 * - One agent's page is checked, picked from the site's own profile sitemap.
 *   Workflow logs are readable by others, so nothing printed names the agent:
 *   not the URL, not a redirect target, not the page's text.
 */
import { pathToFileURL } from 'node:url';

const PERSON = 'Mozilla/5.0 (compatible; AgentBioSmokeCheck/1.0)';
/** functions/_lib/social-meta.ts serves this one the share card. */
const LINK_PREVIEW = 'facebookexternalhit/1.1';
const TIMEOUT_MS = 20_000;
const RETRY_AFTER_MS = 5_000;

/** The canonical link of a page; `path` is '' for the homepage. */
const canonical = (path) =>
  new RegExp(
    `rel="canonical" href="https?://[^"/]+${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/?"`
  );
const HOMEPAGE = canonical('');

/**
 * The fixed URLs. `is` must match the body, `isNot` must not. `mayAddSlash`:
 * Pages serves a prerendered page at its trailing-slash form and redirects the
 * bare one there, which is the one redirect that is not a fault.
 */
export const CHECKS = [
  { name: 'the homepage', path: '/', type: 'text/html', is: HOMEPAGE },
  {
    name: 'the pricing page',
    path: '/pricing',
    type: 'text/html',
    is: canonical('/pricing'),
    mayAddSlash: true,
  },
  { name: 'the blog', path: '/blog', type: 'text/html', is: canonical('/blog'), mayAddSlash: true },
  { name: 'robots.txt', path: '/robots.txt', type: 'text/plain', is: /^Sitemap:/m },
  { name: 'sitemap.xml', path: '/sitemap.xml', type: 'xml', is: /<loc>[^<]+\/pricing<\/loc>/ },
  // Not prerendered, so its document is the app's own, which is the homepage's.
  { name: 'the dashboard', path: '/dashboard', type: 'text/html', is: /<div id="root"/ },
];

const PROFILE_SITEMAP = {
  name: 'sitemap-profiles.xml',
  path: '/sitemap-profiles.xml',
  type: 'xml',
  is: /<urlset/,
};

const HEALTH = {
  name: 'the functions health check',
  path: '/health',
  type: 'json',
  is: /"status"\s*:\s*"ok"/,
};

/** The two requests made for the agent's page. `secret` keeps details out of the log. */
export function profileChecks(path) {
  return [
    {
      name: "an agent's page, for a visitor",
      path,
      secret: true,
      type: 'text/html',
      // Only the profile route writes the agent's own manifest link.
      is: new RegExp(
        `rel="manifest" href="${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/manifest\\.json"`
      ),
    },
    {
      name: "an agent's page, for a link preview",
      path,
      secret: true,
      agent: LINK_PREVIEW,
      type: 'text/html',
      is: canonical(path),
      isNot: HOMEPAGE,
    },
  ];
}

/** The first agent's page a profile sitemap lists, as a path, or null. */
export function firstProfilePath(xml) {
  for (const [, loc] of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    let path;
    try {
      path = new URL(loc.replace(/&amp;/g, '&')).pathname;
    } catch {
      continue;
    }
    // One segment is an agent; /<agent>/listing/<id> is a listing.
    if (/^\/[^/]+$/.test(path)) return path;
  }
  return null;
}

/** Where a redirect goes, in words that never quote a secret address. */
function describeRedirect(check, location, base) {
  let target;
  try {
    target = new URL(location, base);
  } catch {
    return 'an address that cannot be read';
  }
  if (target.origin === new URL(base).origin && target.pathname === '/') return 'the homepage';
  return check.secret ? 'another address' : `${target.origin}${target.pathname}`;
}

/** Whether a redirect only adds the trailing slash to the path asked for. */
export function onlyAddsSlash(check, answer, base) {
  if (!check.mayAddSlash || ![301, 302, 307, 308].includes(answer.status) || !answer.location) {
    return false;
  }
  try {
    const target = new URL(answer.location, base);
    return target.origin === new URL(base).origin && target.pathname === `${check.path}/`;
  } catch {
    return false;
  }
}

/**
 * What is wrong with an answer, as one line, or null.
 * `answer` is { status, type, location, body, challenged } or { error }.
 */
export function judge(check, answer, base) {
  const says = (problem) => `${check.name}: ${problem}`;
  if (answer.error) return says(`no answer (${answer.error})`);
  if (answer.challenged) {
    return says(
      `answered ${answer.status} because Cloudflare challenged this check, so nothing is known about the page`
    );
  }
  if (answer.status >= 300 && answer.status < 400) {
    return says(
      `redirects (${answer.status}) to ${describeRedirect(check, answer.location ?? '', base)}`
    );
  }
  if (answer.status !== 200) return says(`answered ${answer.status}, not 200`);
  if (!answer.type.includes(check.type)) {
    return says(`is served as "${answer.type || 'nothing'}", not ${check.type}`);
  }
  if (!check.is.test(answer.body) || check.isNot?.test(answer.body)) {
    return says(
      HOMEPAGE.test(answer.body) && check.path !== '/'
        ? 'shows the homepage instead'
        : 'answered 200 but the content is not what belongs there'
    );
  }
  return null;
}

async function request(url, check) {
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      headers: { 'user-agent': check.agent ?? PERSON, 'cache-control': 'no-cache' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return {
      status: response.status,
      type: response.headers.get('content-type') ?? '',
      location: response.headers.get('location'),
      challenged: response.headers.has('cf-mitigated'),
      body: await response.text(),
    };
  } catch (error) {
    // A code or a class name only: a message can carry the address.
    return { error: error?.cause?.code ?? error?.name ?? 'unknown' };
  }
}

async function once(check, base) {
  let answer = await request(new URL(check.path, base), check);
  if (onlyAddsSlash(check, answer, base)) {
    answer = await request(new URL(`${check.path}/`, base), check);
  }
  return { answer, problem: judge(check, answer, base) };
}

/** Two tries, so one dropped connection does not raise an alarm. */
async function run(check, base, retryAfter) {
  const first = await once(check, base);
  if (!first.problem) return first;
  await new Promise((resolve) => setTimeout(resolve, retryAfter));
  return once(check, base);
}

/** Every check against `site`; returns the failures, one line each. */
export async function smoke(site, functions, { log = () => {}, retryAfter = RETRY_AFTER_MS } = {}) {
  const failures = [];
  const report = (check, problem) => {
    if (problem) failures.push(problem);
    else log(`ok    ${check.name}`);
  };

  for (const check of CHECKS) report(check, (await run(check, site, retryAfter)).problem);

  const sitemap = await run(PROFILE_SITEMAP, site, retryAfter);
  report(PROFILE_SITEMAP, sitemap.problem);
  const profile = sitemap.problem ? null : firstProfilePath(sitemap.answer.body);
  if (profile) {
    for (const check of profileChecks(profile)) {
      report(check, (await run(check, site, retryAfter)).problem);
    }
  } else {
    failures.push(
      sitemap.problem
        ? "an agent's page: not checked, because the profile sitemap could not be read"
        : "an agent's page: not checked, because the profile sitemap lists no agent"
    );
  }

  report(HEALTH, (await run(HEALTH, functions, retryAfter)).problem);
  return failures;
}

/** { site, functions } from the command line; functions.<host> unless told. */
export function parseArguments(argv) {
  const given = argv.find((arg) => arg.startsWith('--functions='))?.slice('--functions='.length);
  const site = new URL(argv.find((arg) => !arg.startsWith('--')) ?? '');
  if (!/^https?:$/.test(site.protocol)) throw new Error('not a web address');
  const functions = given
    ? new URL(given)
    : new URL(`${site.protocol}//functions.${site.host.replace(/^www\./, '')}`);
  return { site: site.origin, functions: functions.origin };
}

async function main() {
  let targets;
  try {
    targets = parseArguments(process.argv.slice(2));
  } catch {
    console.error(
      'Usage: node scripts/smoke-live.mjs <site address> [--functions=<functions address>]'
    );
    process.exitCode = 2;
    return;
  }
  const failures = await smoke(targets.site, targets.functions, { log: console.log });
  for (const failure of failures) console.error(`FAIL  ${failure}`);
  console.log(
    failures.length
      ? `${failures.length} problem(s) on ${targets.site}`
      : `Everything answered as it should on ${targets.site}`
  );
  if (failures.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
