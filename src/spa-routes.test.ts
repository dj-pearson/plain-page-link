/**
 * Every route the app defines must be served by something (US-176).
 *
 * public/_redirects used to end in `/* /index.html 200`, so this was never a
 * question: everything answered 200 with the homepage, including URLs that did
 * not exist. Removing that catch-all is what lets Cloudflare Pages return a
 * real 404 from dist/404.html — and it means a route in App.tsx that is neither
 * prerendered to a file nor listed in _redirects is now a broken page rather
 * than a working one.
 *
 * This reads App.tsx and _redirects and asserts they agree, in both directions:
 * no route without a way to serve it, and no rule for a route that does not
 * exist. Reading is all it does. For months it agreed that every rule worked
 * while Pages answered each with a redirect to the homepage (US-692), so what
 * Pages really does with this file is checked by scripts/verify-routing.mjs in
 * CI, and the three rules it taught us are held below.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STATIC_ROUTES, locationRoutes } from './config/prerender-routes';
import { RESERVED_SEGMENT_NAMES, isReservedNonRoute } from '../functions/_lib/social-meta';

const ROOT = join(__dirname, '..');

/** Every `path` React Router is given, including the nested dashboard children. */
function appRoutes(): string[] {
  const source = readFileSync(join(ROOT, 'src', 'App.tsx'), 'utf8');
  const paths = new Set<string>();
  for (const match of source.matchAll(/<Route\b[^>]*?\bpath=\s*["']([^"']+)["']/gs)) {
    paths.add(match[1]);
  }
  // Multi-line <Route> elements put path= on its own line.
  for (const match of source.matchAll(/^\s*path=\s*["']([^"']+)["']/gm)) {
    paths.add(match[1]);
  }
  return [...paths];
}

/** Rule sources from _redirects, ignoring comments and blank lines. */
function redirectRules(): { from: string; to: string; status: string }[] {
  return readFileSync(join(ROOT, 'public', '_redirects'), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const [from, to, status] = line.split(/\s+/);
      return { from, to, status };
    });
}

/** Whether a rule source matches a concrete path, using Pages' own semantics. */
function ruleMatches(from: string, path: string): boolean {
  if (from === path) return true;
  if (from.endsWith('/*')) {
    const prefix = from.slice(0, -2);
    return path === prefix || path.startsWith(`${prefix}/`);
  }
  if (from === '/*') return true;
  // `/:name` matches exactly one segment; `/:name/review` one segment plus a
  // literal. Turn the placeholder into a single-segment matcher.
  if (from.includes('/:')) {
    const pattern = new RegExp(
      `^${from.replace(/\/:([A-Za-z0-9_]+)/g, '/[^/]+').replace(/[.]/g, '\\.')}$`
    );
    return pattern.test(path);
  }
  return false;
}

/** A concrete URL that exercises a route pattern. */
function sample(routePath: string): string {
  return routePath.replace(/:[A-Za-z0-9_]+/g, 'sample');
}

const PRERENDERED = new Set([
  ...STATIC_ROUTES.map((r) => r.path),
  ...locationRoutes().map((r) => r.path),
]);

/**
 * Route patterns whose concrete URLs are prerendered per row rather than as a
 * fixed list, so PRERENDERED cannot name them. /blog itself is one of them: it
 * is rendered from the same database read.
 *
 * A real /blog/{slug} is written to a file by the prerender; a made-up one is
 * meant to 404, which is the point of removing the catch-all.
 */
const PRERENDERED_PER_ROW = ['/blog', '/blog/:slug', '/blog/category/:category', '/for/:slug'];

/**
 * Routes a Pages Function serves, because no rule can: one segment is also
 * /robots.txt and /pricing, and rules run before files (US-692).
 */
const SERVED_BY_FUNCTION: Record<string, string> = {
  '/:slug': 'functions/[username].ts',
  '/:username/listing/:listingId': 'functions/[username]/listing/[listingId].ts',
};

/** Every file public/ puts at the site's root, plus the ones the build adds. */
function rootFiles(): string[] {
  const walk = (dir: string, prefix: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? walk(join(dir, entry.name), `${prefix}/${entry.name}`)
        : [`${prefix}/${entry.name}`]
    );
  return [
    ...walk(join(ROOT, 'public'), '').filter((f) => f !== '/_redirects' && f !== '/_headers'),
    '/index.html',
    '/sitemap.xml',
    '/assets/index-abc.js',
  ];
}

describe('every route the app defines', () => {
  const routes = appRoutes().filter(
    (p) =>
      p.startsWith('/') &&
      p !== '*' &&
      // Nested dashboard children are relative and covered by /dashboard/*.
      !PRERENDERED_PER_ROW.includes(p)
  );
  const rules = redirectRules();

  it('finds the routes at all', () => {
    // If the parse breaks, everything below passes vacuously.
    expect(routes.length).toBeGreaterThan(30);
    expect(routes).toContain('/pricing');
    expect(routes).toContain('/dashboard');
    expect(routes).toContain('/:slug');
  });

  it('is either prerendered to a file or covered by a rule', () => {
    const stranded = routes.filter((route) => {
      if (PRERENDERED.has(route) || route in SERVED_BY_FUNCTION) return false;
      const url = sample(route);
      return !rules.some((rule) => rule.status === '200' && ruleMatches(rule.from, url));
    });

    expect(
      stranded,
      'these routes are in App.tsx, are not prerendered, and no _redirects rule ' +
        'serves them. Without the old /* catch-all they now return 404. Add a ' +
        'rule, or prerender them.'
    ).toEqual([]);
  });
});

describe('routes served by a Pages Function', () => {
  it.each(Object.entries(SERVED_BY_FUNCTION))('%s has %s behind it', (route, file) => {
    expect(appRoutes()).toContain(route);
    expect(readFileSync(join(ROOT, file), 'utf8')).toContain('export const onRequestGet');
  });
});

describe('the redirect rules', () => {
  const rules = redirectRules();

  it('never rewrite to /index.html, which Pages turns into a redirect to / (US-692)', () => {
    // `/x /index.html 200` answers 308 with Location: /, and `/x/* /index.html
    // 200` is dropped. The app is reached by rewriting to `/`.
    const broken = rules.filter((rule) => /\/index(\.html)?$/.test(rule.to));
    expect(broken).toEqual([]);
    const elsewhere = rules.filter((rule) => rule.status === '200' && rule.to !== '/');
    expect(elsewhere, 'a rewrite serves the app, and the app is /').toEqual([]);
  });

  it('hide no file and no prerendered page, because Pages runs them first (US-692)', () => {
    const files = [...rootFiles(), ...PRERENDERED, '/blog', '/blog/a-post', '/version.json'];
    const hidden = files.flatMap((file) =>
      rules
        .filter((rule) => ruleMatches(rule.from, file))
        .map((rule) => `${rule.from} hides ${file}`)
    );
    expect(hidden).toEqual([]);
  });

  it('no longer contain the catch-all that made every URL a 200', () => {
    expect(rules.some((rule) => rule.from === '/*')).toBe(false);
  });

  it('do not shadow a path the build prerenders', () => {
    const overlapping = rules.filter((rule) => PRERENDERED.has(rule.from));
    expect(overlapping.map((r) => r.from)).toEqual([]);
  });

  it('serve nothing that App.tsx does not route', () => {
    const routes = appRoutes();
    const unroutable = rules
      .filter((rule) => rule.status === '200')
      .filter((rule) => !routes.some((route) => ruleMatches(rule.from, sample(route))));

    expect(
      unroutable.map((r) => r.from),
      'a 200 rewrite for a path with no route behind it recreates the soft 404 ' +
        'this story removed'
    ).toEqual([]);
  });
});

/**
 * The words the profile route refuses to look up as usernames (US-435).
 *
 * functions/[username].ts runs before _redirects for every single-segment URL.
 * A reserved segment either falls through (a route, or a prefix _redirects
 * sends home with a 301) or, if nothing serves it, answers dist/404.html. Each
 * entry has to be exactly one of those, or a bare /about is a 200 homepage
 * again, or a real page is a 404.
 */
describe('reserved username segments', () => {
  const routes = new Set(appRoutes());
  const permanentRedirects = new Set(
    redirectRules()
      .filter((rule) => rule.status === '301')
      .map((rule) => rule.from)
  );
  // Names with a dot are files (robots.txt, sw.js); the static asset server
  // answers them before any function runs.
  const named = RESERVED_SEGMENT_NAMES.filter((name) => !name.includes('.'));

  it('finds the reserved names at all', () => {
    expect(named).toContain('dashboard');
    expect(named).toContain('about');
  });

  it('marks a segment a 404 only when nothing serves it', () => {
    const served = named
      .filter((name) => isReservedNonRoute(name))
      .filter((name) => routes.has(`/${name}`) || permanentRedirects.has(`/${name}`));
    expect(served, 'these are real pages but the profile route 404s them').toEqual([]);
  });

  it('leaves no reserved segment answering 200 with the homepage', () => {
    const soft404 = named
      .filter((name) => !isReservedNonRoute(name))
      .filter((name) => !routes.has(`/${name}`) && !permanentRedirects.has(`/${name}`));
    expect(soft404, 'not a route and not redirected: add to RESERVED_NON_ROUTE_SEGMENTS').toEqual(
      []
    );
  });

  it('includes the six bare words that were soft 404s', () => {
    for (const name of ['legal', 'about', 'contact', 'help', 'support', 'api']) {
      expect(isReservedNonRoute(name), name).toBe(true);
    }
  });
});

describe('the 404 document', () => {
  it('is a route App.tsx serves, so the prerender can write it', () => {
    expect(appRoutes()).toContain('/404');
  });

  it('is registered for prerendering and kept out of the sitemap', () => {
    const route = STATIC_ROUTES.find((r) => r.path === '/404');
    expect(route, '/404 must be prerendered — Pages needs dist/404.html').toBeDefined();
    expect(route?.sitemap).toBe(false);
  });

  it('is not reachable through a redirect rule, which would make it a 200', () => {
    expect(redirectRules().some((rule) => rule.to === '/404.html')).toBe(false);
  });
});

describe('the built output', () => {
  const dist = join(ROOT, 'dist', '404.html');

  it.skipIf(!existsSync(dist))('has 404.html at the root, not only /404/index.html', () => {
    const html = readFileSync(dist, 'utf8');
    expect(html).toContain('Page not found');
    expect(html).toMatch(/<meta[^>]*name="robots"[^>]*noindex/i);
  });
});
