/**
 * The judging half of the live smoke check (US-693), and one run of the whole
 * thing against a local server.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CHECKS,
  firstProfilePath,
  judge,
  onlyAddsSlash,
  parseArguments,
  profileChecks,
  smoke,
} from './smoke-live.mjs';

const BASE = 'https://agentbio.net';
const HOME =
  '<html><head><link rel="canonical" href="https://agentbio.net" data-rh="true"></head><div id="root">';
const page = (path: string) =>
  `<html><head><link rel="canonical" href="https://agentbio.net${path}"></head><div id="root">`;
const html = (body: string) => ({ status: 200, type: 'text/html; charset=utf-8', body });
const check = (path: string) => CHECKS.find((c: { path: string }) => c.path === path)!;

describe('judge', () => {
  it('passes a page that is itself', () => {
    expect(judge(check('/'), html(HOME), BASE)).toBeNull();
    expect(judge(check('/pricing'), html(page('/pricing')), BASE)).toBeNull();
    expect(judge(check('/dashboard'), html(HOME), BASE)).toBeNull();
  });

  it('says so when a page redirects to the homepage, the US-692 fault', () => {
    const moved = { status: 308, type: '', location: '/', body: '' };
    for (const path of ['/pricing', '/robots.txt', '/dashboard']) {
      expect(judge(check(path), moved, BASE)).toMatch(/redirects \(308\) to the homepage$/);
    }
  });

  it('says so when a page is the homepage under a 200', () => {
    expect(judge(check('/pricing'), html(HOME), BASE)).toBe(
      'the pricing page: shows the homepage instead'
    );
  });

  it('reports status, type, content, a challenge and silence', () => {
    const robots = check('/robots.txt');
    const good = { status: 200, type: 'text/plain', body: 'User-agent: *\nSitemap: x' };
    expect(judge(robots, good, BASE)).toBeNull();
    expect(judge(robots, { ...good, status: 503 }, BASE)).toMatch(/503, not 200/);
    expect(judge(robots, { ...good, type: 'text/html' }, BASE)).toMatch(/served as "text\/html"/);
    expect(judge(robots, { ...good, body: 'hello' }, BASE)).toMatch(/not what belongs there/);
    expect(judge(robots, { ...good, status: 403, challenged: true }, BASE)).toMatch(/challenged/);
    expect(judge(robots, { error: 'ECONNRESET' }, BASE)).toBe('robots.txt: no answer (ECONNRESET)');
  });

  it('never names the agent, whatever went wrong', () => {
    const answers = [
      { status: 301, type: '', location: '/jane-doe/other', body: '' },
      { status: 404, type: 'text/html', body: 'jane-doe' },
      { status: 200, type: 'text/plain', body: 'jane-doe' },
      html('jane-doe'),
      html(HOME),
      { error: 'TimeoutError' },
    ];
    for (const profile of profileChecks('/jane-doe')) {
      for (const answer of answers) {
        const line = judge(profile, answer, BASE);
        expect(line).toMatch(/^an agent's page/);
        expect(line).not.toContain('jane');
      }
    }
  });

  it("wants the agent's manifest for a visitor and the agent's canonical for a preview", () => {
    const [visitor, preview] = profileChecks('/jane');
    const app = `${HOME}<link rel="manifest" href="/jane/manifest.json" />`;
    expect(judge(visitor, html(app), BASE)).toBeNull();
    expect(judge(visitor, html(HOME), BASE)).toMatch(/homepage/);
    expect(judge(preview, html(page('/jane')), BASE)).toBeNull();
    expect(judge(preview, html(app), BASE)).toMatch(/homepage/);
  });
});

describe('onlyAddsSlash', () => {
  const to = (location: string, status = 308) => ({ status, location, type: '', body: '' });

  it('accepts the slash Pages adds to a prerendered page, and nothing else', () => {
    expect(onlyAddsSlash(check('/pricing'), to('/pricing/'), BASE)).toBe(true);
    expect(onlyAddsSlash(check('/pricing'), to('/'), BASE)).toBe(false);
    expect(onlyAddsSlash(check('/pricing'), to('https://evil.test/pricing/'), BASE)).toBe(false);
    expect(onlyAddsSlash(check('/robots.txt'), to('/robots.txt/'), BASE)).toBe(false);
  });
});

describe('firstProfilePath', () => {
  it('takes an agent, not a listing, and only the path', () => {
    const loc = (path: string) => `<url><loc>https://agentbio.net${path}</loc></url>`;
    expect(firstProfilePath(loc('/jane/listing/1') + loc('/jane') + loc('/bob'))).toBe('/jane');
    expect(firstProfilePath('<urlset></urlset>')).toBeNull();
    expect(firstProfilePath('<loc>not a url</loc>')).toBeNull();
  });
});

describe('parseArguments', () => {
  it('derives the functions host, or takes the one given', () => {
    expect(parseArguments(['https://agentbio.net/'])).toEqual({
      site: 'https://agentbio.net',
      functions: 'https://functions.agentbio.net',
    });
    expect(parseArguments(['http://127.0.0.1:1', '--functions=http://127.0.0.1:2']).functions).toBe(
      'http://127.0.0.1:2'
    );
    expect(() => parseArguments([])).toThrow();
    expect(() => parseArguments(['file:///etc'])).toThrow();
  });
});

describe('a whole run', () => {
  let server: Server | undefined;
  afterEach(() => server?.close());

  /** A site that works, unless `broken` answers first. */
  async function site(broken: Record<string, [number, Record<string, string>, string]> = {}) {
    const methods = new Set<string>();
    server = createServer((req, res) => {
      methods.add(req.method ?? '');
      const path = req.url ?? '';
      const preview = /facebookexternalhit/.test(req.headers['user-agent'] ?? '');
      const asHtml = { 'content-type': 'text/html' };
      const answers: Record<string, [number, Record<string, string>, string]> = {
        '/': [200, asHtml, HOME],
        '/pricing': [308, { location: '/pricing/' }, ''],
        '/pricing/': [200, asHtml, page('/pricing')],
        '/blog': [308, { location: '/blog/' }, ''],
        '/blog/': [200, asHtml, page('/blog')],
        '/robots.txt': [200, { 'content-type': 'text/plain' }, 'Sitemap: x'],
        '/sitemap.xml': [
          200,
          { 'content-type': 'application/xml' },
          '<loc>https://x/pricing</loc>',
        ],
        '/sitemap-profiles.xml': [
          200,
          { 'content-type': 'application/xml' },
          '<urlset><loc>https://agentbio.net/jane</loc></urlset>',
        ],
        '/dashboard': [200, asHtml, HOME],
        '/jane': [
          200,
          asHtml,
          preview ? page('/jane') : `${HOME}<link rel="manifest" href="/jane/manifest.json" />`,
        ],
        '/health': [200, { 'content-type': 'application/json' }, '{"status":"ok"}'],
        ...broken,
      };
      const [status, headers, body] = answers[path] ?? [404, asHtml, ''];
      res.writeHead(status, headers);
      res.end(body);
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const lines: string[] = [];
    const failures = await smoke(base, base, {
      retryAfter: 0,
      log: (line: string) => lines.push(line),
    });
    return { failures, lines, methods };
  }

  it('finds nothing wrong with a working site, using GET alone', async () => {
    const { failures, lines, methods } = await site();
    expect(failures).toEqual([]);
    expect(lines).toHaveLength(10);
    expect(lines.join('\n')).not.toContain('jane');
    expect([...methods]).toEqual(['GET']);
  });

  it('reports one line per broken URL and names no agent', async () => {
    const home: [number, Record<string, string>, string] = [308, { location: '/' }, ''];
    const { failures } = await site({
      '/jane': home,
      '/pricing': home,
      '/robots.txt': home,
      '/health': [502, {}, ''],
    });
    expect(failures).toEqual([
      'the pricing page: redirects (308) to the homepage',
      'robots.txt: redirects (308) to the homepage',
      "an agent's page, for a visitor: redirects (308) to the homepage",
      "an agent's page, for a link preview: redirects (308) to the homepage",
      'the functions health check: answered 502, not 200',
    ]);
  });

  it('says the agent page was not checked when the sitemap gave none', async () => {
    const { failures } = await site({ '/sitemap-profiles.xml': [503, {}, ''] });
    expect(failures).toHaveLength(2);
    expect(failures[1]).toMatch(/^an agent's page: not checked/);
  });
});
