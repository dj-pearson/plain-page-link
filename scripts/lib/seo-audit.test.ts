/**
 * Proof that the US-150 gate has teeth.
 *
 * The interesting case is not that today's output passes — it does, and
 * scripts/prerender.mts would have refused to write it otherwise. It is that
 * the output the site actually shipped for a year FAILS. `preUS147Output()`
 * below reproduces that shape: every URL answering with index.html's single
 * hardcoded title, index.html's single description, no canonical, and an empty
 * <div id="root">. If a future change to this module lets that through, the
 * gate has stopped being worth running.
 */
import { describe, expect, it } from 'vitest';
import {
  auditPages,
  auditStructuredData,
  auditStructuredDataUrls,
  countH1,
  readCanonical,
  readDescription,
  readTitle,
} from './seo-audit.mjs';

const ORIGIN = 'https://agentbio.net';

const SHELL_TITLE =
  'Real Estate Agent Bio Page Builder | Turn Instagram Followers into Leads – AgentBio';
const SHELL_DESCRIPTION =
  'Purpose-built link-in-bio for real estate agents. Showcase properties, capture leads, and book appointments from Instagram.';

/** What every URL on agentbio.net returned before US-147. */
function preUS147Output() {
  const shell = `<!DOCTYPE html>
<html lang="en"><head>
<title>${SHELL_TITLE}</title>
<meta name="description" content="${SHELL_DESCRIPTION}" />
</head><body><div id="root"></div><script src="/assets/index.js"></script></body></html>`;
  return [
    { route: '/', html: shell },
    { route: '/pricing', html: shell },
    { route: '/vs/linktree', html: shell },
    { route: '/for/miami-real-estate-agents', html: shell },
  ];
}

/** A page as the prerender writes it now. */
function goodPage(
  route: string,
  title: string,
  description: string,
  body = `<h1>${title}</h1>${'x'.repeat(900)}`
) {
  return {
    route,
    html: `<!DOCTYPE html>
<html lang="en"><head>
<title>${title}</title>
<meta data-rh="true" name="description" content="${description}" />
<link data-rh="true" rel="canonical" href="${ORIGIN}${route === '/' ? '/' : route}" />
<meta data-rh="true" property="og:image" content="${ORIGIN}/Cover.png" />
<meta data-rh="true" property="og:image:width" content="1536" />
<meta data-rh="true" property="og:image:height" content="1024" />
</head><body><div id="root">${body}</div><script src="/assets/index.js"></script></body></html>`,
  };
}

describe('seo-audit', () => {
  describe('the output that shipped before US-147', () => {
    const problems = auditPages(preUS147Output(), { origin: ORIGIN });
    const forRoute = (route: string) =>
      problems.filter((p) => p.route === route).map((p) => p.problem);

    it('is rejected', () => {
      expect(problems.length).toBeGreaterThan(0);
    });

    it('flags every non-home page for carrying the homepage title', () => {
      for (const route of ['/pricing', '/vs/linktree', '/for/miami-real-estate-agents']) {
        expect(forRoute(route).some((p) => p.includes('homepage title'))).toBe(true);
      }
    });

    it('flags the shared description', () => {
      expect(forRoute('/pricing').some((p) => p.includes('shares its description'))).toBe(true);
    });

    it('flags the missing canonical on every page', () => {
      for (const route of ['/', '/pricing', '/vs/linktree']) {
        expect(forRoute(route).some((p) => p.includes('canonical'))).toBe(true);
      }
    });

    it('flags the empty body on every page', () => {
      for (const route of ['/', '/pricing', '/vs/linktree']) {
        expect(forRoute(route).some((p) => p.includes('essentially empty'))).toBe(true);
      }
    });
  });

  describe('output as the prerender writes it now', () => {
    it('passes', () => {
      const pages = [
        goodPage('/', SHELL_TITLE, SHELL_DESCRIPTION),
        goodPage('/pricing', 'Pricing - AgentBio Professional Plans', 'Plans and pricing.'),
        goodPage('/vs/linktree', 'AgentBio vs Linktree', 'How the two compare.'),
      ];
      expect(auditPages(pages, { origin: ORIGIN })).toEqual([]);
    });
  });

  describe('individual defects', () => {
    it('catches a canonical pointing at the homepage', () => {
      const page = goodPage('/pricing', 'Pricing', 'Plans.');
      page.html = page.html.replace(`${ORIGIN}/pricing`, `${ORIGIN}/`);
      const problems = auditPages([goodPage('/', 'Home', 'Home page.'), page], { origin: ORIGIN });
      expect(problems.some((p) => p.problem.includes('points at the homepage'))).toBe(true);
    });

    it('catches a canonical left pointing at the preview server', () => {
      const page = goodPage('/pricing', 'Pricing', 'Plans.');
      page.html = page.html.replace(`${ORIGIN}/pricing`, 'http://127.0.0.1:4319/pricing');
      const problems = auditPages([page], { origin: ORIGIN });
      expect(problems.some((p) => p.problem.includes('local preview server'))).toBe(true);
    });

    it('catches two pages sharing a title even when neither is the homepage', () => {
      const problems = auditPages(
        [goodPage('/a', 'Same Title', 'One.'), goodPage('/b', 'Same Title', 'Two.')],
        { origin: ORIGIN }
      );
      expect(problems.some((p) => p.problem.includes('shares its <title>'))).toBe(true);
    });

    it('catches the duplicate description tag that a naive snapshot produces', () => {
      const page = goodPage('/pricing', 'Pricing', 'Plans.');
      page.html = page.html.replace(
        '</head>',
        `<meta name="description" content="${SHELL_DESCRIPTION}" /></head>`
      );
      const problems = auditPages([page], { origin: ORIGIN });
      expect(problems.some((p) => p.problem.includes('2 description tags'))).toBe(true);
    });

    it('catches the 404 page shipped under a real route', () => {
      const page = goodPage('/features', 'Not Found', 'Missing.');
      page.html = page.html.replace('<div id="root">', '<div id="root"><h1>404</h1>');
      const problems = auditPages([page], { origin: ORIGIN });
      expect(problems.some((p) => p.problem.includes('404'))).toBe(true);
    });

    it('catches an article that renders two <h1> elements (US-262)', () => {
      const page = goodPage('/blog/a', 'A post', 'About a post.');
      page.html = page.html.replace('</h1>', '</h1><div class="prose"><h1>A post</h1></div>');
      const problems = auditPages([page], { origin: ORIGIN });
      expect(problems.map((p) => p.problem)).toContain('has 2 <h1> elements, expected exactly one');
    });

    it('catches a page with no <h1> at all', () => {
      const page = goodPage('/pricing', 'Pricing', 'Plans.', 'x'.repeat(900));
      const problems = auditPages([page], { origin: ORIGIN });
      expect(problems.map((p) => p.problem)).toContain('has no <h1>');
    });

    it('lets a noindexed page go without an <h1>, but never carry two', () => {
      const robots = '<meta name="robots" content="noindex, follow" /></head>';
      const none = goodPage('/auth/mfa', 'MFA', 'Enter your code.', 'x'.repeat(900));
      none.html = none.html.replace('</head>', robots);
      expect(auditPages([none], { origin: ORIGIN })).toEqual([]);

      const two = goodPage('/auth/x', 'X', 'X page.', `<h1>a</h1><h1>b</h1>${'x'.repeat(900)}`);
      two.html = two.html.replace('</head>', robots);
      expect(auditPages([two], { origin: ORIGIN }).map((p) => p.problem)).toContain(
        'has 2 <h1> elements, expected exactly one'
      );
    });

    it('counts only body h1 elements, not head text or longer tag names', () => {
      expect(
        countH1('<head><script>"<h1>"</script></head><body><h1 class="a">x</h1><h10></h10></body>')
      ).toBe(1);
    });

    it('does not demand a canonical from a noindexed page', () => {
      const page = goodPage('/auth/login', 'Log in', 'Sign in to AgentBio.');
      page.html = page.html
        .replace(/<link data-rh="true" rel="canonical"[^>]*>/, '')
        .replace('</head>', '<meta name="robots" content="noindex, follow" /></head>');
      expect(auditPages([page], { origin: ORIGIN })).toEqual([]);
    });
  });

  describe('readers', () => {
    it('reads tags regardless of attribute order', () => {
      const html =
        '<head><title>T</title><meta content="D" name="description" />' +
        '<link href="https://x/y" rel="canonical" /></head>';
      expect(readTitle(html)).toBe('T');
      expect(readDescription(html).value).toBe('D');
      expect(readCanonical(html).value).toBe('https://x/y');
    });
  });
});

/**
 * Proof that the US-167/US-168 breadcrumb rules have teeth.
 *
 * Each fixture is a trail the site actually shipped, read out of dist on
 * 2026-09-10. The interesting one is `siblingParent`: it has no duplicate URL,
 * no relative URL, and ends at its own canonical, so every cheaper check passes
 * it. What it claims is that /tools/instagram-bio-analyzer is the parent of
 * /tools/real-estate-agent-bio-generator, which is the tool next to it.
 */
describe('BreadcrumbList', () => {
  const page = (canonical: string, list: unknown, extra: unknown[] = []) => {
    const blocks = [list, ...extra]
      .map((b) => `<script type="application/ld+json">${JSON.stringify(b)}</script>`)
      .join('');
    return (
      `<!DOCTYPE html><html><head><title>t</title><meta name="description" content="d"/>` +
      `<link rel="canonical" href="${canonical}"/>` +
      // Real pages all carry one; without it the og:image rule fires and makes
      // these breadcrumb assertions about something else (US-174).
      `<meta property="og:image" content="https://agentbio.net/Cover.png"/>` +
      `${blocks}</head><body><div id="root">${'x'.repeat(900)}</div></body></html>`
    );
  };

  const trail = (rungs: [string, string][]) => ({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: rungs.map(([name, item], index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name,
      item,
    })),
  });

  const problemsFor = (canonical: string, list: unknown, extra: unknown[] = []) =>
    auditStructuredData('/x', page(canonical, list, extra)).map((p) => p.problem);

  it('rejects the relative item URLs /features/lead-capture shipped', () => {
    const problems = problemsFor(
      'https://agentbio.net/features/lead-capture',
      trail([
        ['Home', 'https://agentbio.net'],
        ['Features', '/features/property-listings'],
        ['Lead Capture', '/features/lead-capture'],
      ])
    );
    expect(problems.filter((p) => p.includes('relative item URL'))).toHaveLength(2);
  });

  it('rejects the two rungs /tools/instagram-bio-analyzer gave the same URL', () => {
    const problems = problemsFor(
      'https://agentbio.net/tools/instagram-bio-analyzer',
      trail([
        ['Home', 'https://agentbio.net/'],
        ['Free Tools', 'https://agentbio.net/tools/instagram-bio-analyzer'],
        ['Instagram Bio Analyzer', 'https://agentbio.net/tools/instagram-bio-analyzer'],
      ])
    );
    expect(problems.some((p) => p.includes('share the URL'))).toBe(true);
  });

  it('rejects a rung that points at a sibling rather than an ancestor', () => {
    const siblingParent = trail([
      ['Home', 'https://agentbio.net/'],
      ['Free Tools', 'https://agentbio.net/tools/instagram-bio-analyzer'],
      ['Agent Bio Generator', 'https://agentbio.net/tools/real-estate-agent-bio-generator'],
    ]);
    const problems = problemsFor(
      'https://agentbio.net/tools/real-estate-agent-bio-generator',
      siblingParent
    );
    // Every cheaper rule passes it; only the ancestor rule catches it.
    expect(problems.some((p) => p.includes('relative'))).toBe(false);
    expect(problems.some((p) => p.includes('share the URL'))).toBe(false);
    expect(problems.some((p) => p.includes('is not an ancestor of'))).toBe(true);
  });

  it('accepts the corrected trail', () => {
    expect(
      problemsFor(
        'https://agentbio.net/tools/real-estate-agent-bio-generator',
        trail([
          ['Home', 'https://agentbio.net/'],
          ['Free Tools', 'https://agentbio.net/tools'],
          ['Agent Bio Generator', 'https://agentbio.net/tools/real-estate-agent-bio-generator'],
        ])
      )
    ).toEqual([]);
  });

  it('allows the declared non-path parent the city pages use', () => {
    expect(
      problemsFor(
        'https://agentbio.net/for/miami-real-estate-agents',
        trail([
          ['Home', 'https://agentbio.net/'],
          ['For Real Estate Agents', 'https://agentbio.net/for-real-estate-agents'],
          ['Miami Real Estate Agents', 'https://agentbio.net/for/miami-real-estate-agents'],
        ])
      )
    ).toEqual([]);
  });

  it('rejects a trail that ends somewhere other than the page', () => {
    const problems = problemsFor(
      'https://agentbio.net/pricing',
      trail([
        ['Home', 'https://agentbio.net/'],
        ['Blog', 'https://agentbio.net/blog'],
      ])
    );
    expect(problems.some((p) => p.includes("but the page's canonical is"))).toBe(true);
  });

  it('rejects the two BreadcrumbList blocks every city page shipped', () => {
    const one = trail([
      ['Home', 'https://agentbio.net/'],
      ['Pricing', 'https://agentbio.net/pricing'],
    ]);
    const problems = problemsFor('https://agentbio.net/pricing', one, [one]);
    expect(problems).toContain('2 BreadcrumbList blocks on one page; there can only be one trail');
  });

  it('finds a BreadcrumbList nested in an @graph', () => {
    const graph = {
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'WebPage', name: 'x' },
        trail([
          ['Home', 'https://agentbio.net/'],
          ['Free Tools', '/tools'],
          ['Agent Bio', 'https://agentbio.net/tools/real-estate-agent-bio-generator'],
        ]),
      ],
    };
    expect(
      problemsFor('https://agentbio.net/tools/real-estate-agent-bio-generator', graph).some((p) =>
        p.includes('relative item URL')
      )
    ).toBe(true);
  });
});

/**
 * Proof that the US-174 image rules have teeth.
 *
 * All 58 pages declared og:image:width 1200 and og:image:height 630 beside a
 * Cover.png that is 1536x1024, and ArticleSEO asserted the same pair for
 * whatever featured_image_url an article carried — inside BlogPosting JSON-LD,
 * where Google reads it to decide large-image rich-result eligibility. Nothing
 * compared the markup to the file, because one is HTML and the other is a PNG.
 */
describe('image dimensions', () => {
  const page = (headExtra: string, blocks: unknown[] = []) =>
    `<!DOCTYPE html><html><head><title>t</title><meta name="description" content="d"/>` +
    `<link rel="canonical" href="https://agentbio.net/x"/>${headExtra}` +
    blocks.map((b) => `<script type="application/ld+json">${JSON.stringify(b)}</script>`).join('') +
    `</head><body><div id="root">${'x'.repeat(900)}</div></body></html>`;

  const ogTags = (url: string, width?: number, height?: number) =>
    `<meta property="og:image" content="${url}"/>` +
    (width === undefined ? '' : `<meta property="og:image:width" content="${width}"/>`) +
    (height === undefined ? '' : `<meta property="og:image:height" content="${height}"/>`);

  const problemsFor = (html: string) => auditStructuredData('/x', html).map((p) => p.problem);

  it('rejects the 1200x630 every page declared for a 1536x1024 file', () => {
    const problems = problemsFor(page(ogTags('https://agentbio.net/Cover.png', 1200, 630)));
    expect(problems).toContain('og:image is 1536x1024 but the tags declare 1200x630');
  });

  it('accepts the real size', () => {
    expect(problemsFor(page(ogTags('https://agentbio.net/Cover.png', 1536, 1024)))).toEqual([]);
  });

  it('accepts an image with no dimensions declared at all', () => {
    expect(problemsFor(page(ogTags('https://cdn.example.com/hero.jpg')))).toEqual([]);
  });

  it('rejects dimensions declared for an image whose size is not known', () => {
    const problems = problemsFor(page(ogTags('https://cdn.example.com/hero.jpg', 1200, 630)));
    expect(problems.some((p) => p.includes('whose size is not known here'))).toBe(true);
  });

  it('notices a page with no og:image', () => {
    expect(problemsFor(page(''))).toContain(
      'no og:image — social platforms fall back to whatever they scrape'
    );
  });

  it('rejects the BlogPosting ImageObject asserting a size for an article upload', () => {
    const problems = problemsFor(
      page(ogTags('https://agentbio.net/Cover.png', 1536, 1024), [
        {
          '@context': 'https://schema.org',
          '@type': 'BlogPosting',
          headline: 'x',
          image: {
            '@type': 'ImageObject',
            url: 'https://cdn.example.com/article-hero.jpg',
            width: 1200,
            height: 630,
          },
        },
      ])
    );
    expect(problems.some((p) => p.includes('whose size is not known here'))).toBe(true);
  });

  it('accepts an ImageObject that only states the url', () => {
    expect(
      problemsFor(
        page(ogTags('https://agentbio.net/Cover.png', 1536, 1024), [
          {
            '@context': 'https://schema.org',
            '@type': 'BlogPosting',
            headline: 'x',
            image: { '@type': 'ImageObject', url: 'https://cdn.example.com/article-hero.jpg' },
          },
        ])
      )
    ).toEqual([]);
  });

  it('rejects one dimension without the other', () => {
    const problems = problemsFor(
      page(ogTags('https://agentbio.net/Cover.png', 1536, 1024), [
        {
          '@context': 'https://schema.org',
          '@type': 'BlogPosting',
          headline: 'x',
          image: { '@type': 'ImageObject', url: 'https://agentbio.net/Cover.png', width: 1536 },
        },
      ])
    );
    expect(problems).toContain('BlogPosting declares one image dimension without the other');
  });
});

/**
 * Proof that the US-179 rule has teeth.
 *
 * ContactPoint.url named /contact on seven pages and the WebSite SearchAction
 * named /search?q= on the homepage. Neither has ever been a route in App.tsx.
 * Both are well-formed URLs on the right origin, so nothing about their shape
 * gives them away — only comparing them to the set of pages the build renders
 * does.
 */
describe('structured data URLs', () => {
  const ORIGIN_URL = 'https://agentbio.net';
  const page = (route: string, blocks: unknown[]) => ({
    route,
    html:
      `<!DOCTYPE html><html><head><title>t</title>` +
      blocks
        .map((b) => `<script type="application/ld+json">${JSON.stringify(b)}</script>`)
        .join('') +
      `</head><body><div id="root">x</div></body></html>`,
  });

  const routes = new Set(['/', '/pricing', '/blog', '/tools']);
  const check = (blocks: unknown[], route = '/') =>
    auditStructuredDataUrls([page(route, blocks)], routes, { origin: ORIGIN_URL }).map(
      (p) => p.problem
    );

  it('catches the ContactPoint url that named a page nobody built', () => {
    const problems = check([
      {
        '@context': 'https://schema.org',
        '@type': 'Organization',
        contactPoint: {
          '@type': 'ContactPoint',
          email: 'support@agentbio.net',
          url: `${ORIGIN_URL}/contact`,
        },
      },
    ]);
    expect(problems).toContain('structured data url points at /contact, which is not a page');
  });

  it('catches the SearchAction endpoint, placeholder and all', () => {
    const problems = check([
      {
        '@context': 'https://schema.org',
        '@type': 'WebSite',
        potentialAction: {
          '@type': 'SearchAction',
          target: {
            '@type': 'EntryPoint',
            urlTemplate: `${ORIGIN_URL}/search?q={search_term_string}`,
          },
        },
      },
    ]);
    expect(problems).toContain(
      'structured data urlTemplate points at /search, which is not a page'
    );
  });

  // US-697: a profile is served by functions/[username].ts, not prerendered.
  describe('an article author with a published profile', () => {
    const profile = `${ORIGIN_URL}/jane-agent`;
    const article = (author: object, body: string) => {
      const p = page('/blog/a', [{ '@type': 'Article', author }]);
      return auditStructuredDataUrls([{ ...p, html: p.html + body }], routes, {
        origin: ORIGIN_URL,
      });
    };
    const byline = `<a href="${profile}" itemProp="url" rel="author">Jane Agent</a>`;

    it('is accepted when the page links the same profile as its byline', () => {
      expect(article({ '@type': 'Person', url: profile }, byline)).toEqual([]);
    });

    it('is refused without that byline link, or when it points elsewhere', () => {
      expect(article({ '@type': 'Person', url: profile }, '')).toHaveLength(1);
      expect(
        article({ '@type': 'Person', url: `${ORIGIN_URL}/someone-else` }, byline)
      ).toHaveLength(1);
      expect(
        article({ '@type': 'Person', url: profile }, `<a href="${profile}">Jane</a>`)
      ).toHaveLength(1);
    });

    it('covers a Person profile only, not other types or deeper paths', () => {
      expect(article({ '@type': 'Organization', url: profile }, byline)).toHaveLength(1);
      const deep = `${profile}/about`;
      expect(
        article({ '@type': 'Person', url: deep }, `<a rel="author" href="${deep}">Jane</a>`)
      ).toHaveLength(1);
    });
  });

  it('accepts a search endpoint that is a real page', () => {
    expect(
      check([
        {
          '@context': 'https://schema.org',
          '@type': 'WebSite',
          potentialAction: {
            '@type': 'SearchAction',
            target: {
              '@type': 'EntryPoint',
              urlTemplate: `${ORIGIN_URL}/blog?search={search_term_string}`,
            },
          },
        },
      ])
    ).toEqual([]);
  });

  it('ignores fragments, so #organization and #website node ids pass', () => {
    expect(
      check([
        {
          '@context': 'https://schema.org',
          '@type': 'WebPage',
          '@id': `${ORIGIN_URL}/pricing#webpage`,
          isPartOf: { '@id': `${ORIGIN_URL}/#website` },
        },
      ])
    ).toEqual([]);
  });

  it('does not try to verify somebody else’s site', () => {
    expect(
      check([
        {
          '@context': 'https://schema.org',
          '@type': 'Organization',
          sameAs: ['https://x.com/AgentBioApp'],
          url: 'https://partner.example.com/anything',
        },
      ])
    ).toEqual([]);
  });

  it('does not treat an asset as a missing page', () => {
    expect(
      check([
        {
          '@context': 'https://schema.org',
          '@type': 'Organization',
          logo: { '@type': 'ImageObject', url: `${ORIGIN_URL}/logo.png` },
          url: `${ORIGIN_URL}/sitemap.xml`,
        },
      ])
    ).toEqual([]);
  });

  it('reports a dangling URL once per page, not once per mention', () => {
    const problems = check([
      { '@context': 'https://schema.org', '@type': 'Thing', url: `${ORIGIN_URL}/contact` },
      { '@context': 'https://schema.org', '@type': 'Thing', url: `${ORIGIN_URL}/contact` },
    ]);
    expect(problems).toHaveLength(1);
  });
});

/**
 * Proof that the US-180 author rule has teeth.
 *
 * Every article shipped author: { '@type': 'Person', name: 'Real Estate
 * Expert' } — a role presented as a named human, with a url pointing at the
 * site root rather than at any author page. Google reads Article.author to
 * decide who stands behind a piece.
 */
describe('article authorship', () => {
  const page = (author: unknown) =>
    `<!DOCTYPE html><html><head><title>t</title><meta name="description" content="d"/>` +
    `<link rel="canonical" href="https://agentbio.net/blog/x"/>` +
    `<meta property="og:image" content="https://agentbio.net/Cover.png"/>` +
    `<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      headline: 'x',
      author,
    })}</script>` +
    `</head><body><div id="root">${'x'.repeat(900)}</div></body></html>`;

  const problemsFor = (author: unknown) =>
    auditStructuredData('/blog/x', page(author)).map((p) => p.problem);

  it('rejects the placeholder that shipped on every article', () => {
    expect(problemsFor({ '@type': 'Person', name: 'Real Estate Expert' })).toContain(
      'BlogPosting names its author "Real Estate Expert", which is a role rather than a person'
    );
  });

  it('rejects the other placeholders in the same family', () => {
    for (const name of ['Admin', 'The Team', 'Editorial Team', 'Anonymous', 'Guest Author']) {
      expect(problemsFor({ '@type': 'Person', name }), `${name} should be rejected`).not.toEqual(
        []
      );
    }
  });

  it('accepts an Organization author, which is what a company byline is', () => {
    expect(
      problemsFor({ '@type': 'Organization', name: 'AgentBio', url: 'https://agentbio.net' })
    ).toEqual([]);
  });

  it('accepts a person who is a person', () => {
    expect(problemsFor({ '@type': 'Person', name: 'Dana Okafor' })).toEqual([]);
  });

  it('rejects a Person with no name at all', () => {
    expect(problemsFor({ '@type': 'Person', url: 'https://agentbio.net' })).toContain(
      'BlogPosting has a Person author with no name'
    );
  });

  it('does not object to an Organization named for a role', () => {
    // "AgentBio Editorial Team" as an Organization is a real thing a company
    // can be; the rule is about a Person who is not one.
    expect(problemsFor({ '@type': 'Organization', name: 'Editorial Team' })).toEqual([]);
  });
});

describe('structured-data dates (US-459)', () => {
  const page = (dates: Record<string, unknown>) =>
    `<!DOCTYPE html><html><head><title>t</title><meta name="description" content="d"/>` +
    `<link rel="canonical" href="https://agentbio.net/terms"/>` +
    `<meta property="og:image" content="https://agentbio.net/Cover.png"/>` +
    `<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: 'Terms',
      ...dates,
    })}</script>` +
    `</head><body><div id="root">${'x'.repeat(900)}</div></body></html>`;

  const problemsFor = (dates: Record<string, unknown>) =>
    auditStructuredData('/terms', page(dates)).map((p) => p.problem);

  it('rejects the locale-formatted render-time date four legal pages shipped', () => {
    expect(problemsFor({ datePublished: '2024-01-01', dateModified: '11/8/2026' })).toEqual([
      'WebPage dateModified "11/8/2026" is not an ISO 8601 date',
    ]);
  });

  it('rejects a display-formatted date in dateModified', () => {
    expect(problemsFor({ dateModified: 'May 17, 2026' })).toEqual([
      'WebPage dateModified "May 17, 2026" is not an ISO 8601 date',
    ]);
  });

  it('accepts a date, and a timestamp as PostgREST returns one', () => {
    expect(
      problemsFor({
        datePublished: '2026-07-23',
        dateModified: '2026-07-23T18:04:11.123456+00:00',
      })
    ).toEqual([]);
    expect(problemsFor({ dateModified: '2026-07-23T18:04:11Z' })).toEqual([]);
  });

  it('says nothing when a page states no date', () => {
    expect(problemsFor({})).toEqual([]);
  });
});

/**
 * Proof that the US-185 answer rule has teeth.
 *
 * The question check has existed since US-157 and passed all 59 pages. Five
 * accordions rendered their answer as {isOpen && <p>{answer}</p>}, so a closed
 * one had no answer text in the document — 25 answers asserted in FAQPage
 * JSON-LD and present on no page, while every question was visible.
 */
describe('FAQPage answers', () => {
  const page = (bodyText: string, entries: { q: string; a: string }[]) =>
    `<!DOCTYPE html><html><head><title>t</title><meta name="description" content="d"/>` +
    `<link rel="canonical" href="https://agentbio.net/x"/>` +
    `<meta property="og:image" content="https://agentbio.net/Cover.png"/>` +
    `<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: entries.map((e) => ({
        '@type': 'Question',
        name: e.q,
        acceptedAnswer: { '@type': 'Answer', text: e.a },
      })),
    })}</script></head><body><div id="root">${bodyText}${'x'.repeat(900)}</div></body></html>`;

  const QUESTION = 'What is a real estate bio page?';
  const ANSWER =
    'A real estate bio page is a mobile-optimized landing page that shows an agent’s listings and captures enquiries.';

  it('catches the accordion that rendered only its question', () => {
    const problems = auditStructuredData(
      '/x',
      page(`<h3>${QUESTION}</h3>`, [{ q: QUESTION, a: ANSWER }])
    ).map((p) => p.problem);
    expect(problems.some((p) => p.startsWith('FAQPage answer is not on the page'))).toBe(true);
    // The question check, which has always passed, still passes here — which is
    // exactly why it missed this.
    expect(problems.some((p) => p.includes('question is not visible'))).toBe(false);
  });

  it('accepts an answer that is in the HTML but hidden', () => {
    // What `hidden` produces: present in the document, not painted. Google
    // allows an accordion; it requires the content to be there.
    const html = page(`<h3>${QUESTION}</h3><div hidden><p>${ANSWER}</p></div>`, [
      { q: QUESTION, a: ANSWER },
    ]);
    expect(auditStructuredData('/x', html)).toEqual([]);
  });

  it('ignores an answer too short to probe for', () => {
    expect(
      auditStructuredData('/x', page(`<h3>${QUESTION}</h3>`, [{ q: QUESTION, a: 'Yes.' }]))
    ).toEqual([]);
  });

  it('compares the text of an answer that carries markup', () => {
    const html = page(`<h3>${QUESTION}</h3><p>${ANSWER}</p>`, [
      { q: QUESTION, a: `<p><strong>${ANSWER}</strong></p>` },
    ]);
    expect(auditStructuredData('/x', html)).toEqual([]);
  });

  it('does not let the JSON-LD block itself count as the page', () => {
    // The block is stripped before the visible text is taken; without that,
    // every answer trivially "appears on the page" by matching its own markup.
    const problems = auditStructuredData('/x', page('', [{ q: QUESTION, a: ANSWER }])).map(
      (p) => p.problem
    );
    expect(problems.some((p) => p.startsWith('FAQPage answer is not on the page'))).toBe(true);
  });
});

/**
 * Proof that the US-356 rules have teeth: the BlogPosting publisher gave the
 * social banner as its logo, and PageSEO named the Organization
 * `https://agentbio.net#organization` while other components wrote
 * `https://agentbio.net/#organization`.
 */
describe('site entity identity', () => {
  const page = (blocks: unknown[]) =>
    `<!DOCTYPE html><html><head><title>t</title><meta name="description" content="d"/>` +
    `<link rel="canonical" href="https://agentbio.net/x"/>` +
    `<meta property="og:image" content="https://agentbio.net/Cover.png"/>` +
    blocks.map((b) => `<script type="application/ld+json">${JSON.stringify(b)}</script>`).join('') +
    `</head><body><div id="root">${'x'.repeat(900)}</div></body></html>`;
  const problemsFor = (blocks: unknown[]) =>
    auditStructuredData('/x', page(blocks)).map((p) => p.problem);

  it('rejects the social banner as a publisher logo', () => {
    const problems = problemsFor([
      {
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        headline: 'x',
        publisher: {
          '@type': 'Organization',
          name: 'AgentBio',
          logo: { '@type': 'ImageObject', url: 'https://agentbio.net/Cover.png' },
        },
      },
    ]);
    expect(problems.some((p) => p.includes('gives the social banner'))).toBe(true);
  });

  it('accepts the organisation logo', () => {
    expect(
      problemsFor([
        {
          '@context': 'https://schema.org',
          '@type': 'Organization',
          '@id': 'https://agentbio.net/#organization',
          logo: { '@type': 'ImageObject', url: 'https://agentbio.net/logo.png' },
        },
      ])
    ).toEqual([]);
  });

  it('rejects one node named by two @id spellings', () => {
    const problems = problemsFor([
      {
        '@context': 'https://schema.org',
        '@type': 'Organization',
        '@id': 'https://agentbio.net#organization',
      },
      {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        '@id': 'https://agentbio.net/x',
        publisher: { '@id': 'https://agentbio.net/#organization' },
      },
    ]);
    expect(problems.some((p) => p.includes('2 different @id spellings'))).toBe(true);
  });

  it('accepts a reference that matches its node exactly', () => {
    expect(
      problemsFor([
        {
          '@context': 'https://schema.org',
          '@type': 'Organization',
          '@id': 'https://agentbio.net/#organization',
        },
        {
          '@context': 'https://schema.org',
          '@type': 'WebPage',
          '@id': 'https://agentbio.net/x',
          publisher: { '@id': 'https://agentbio.net/#organization' },
        },
      ])
    ).toEqual([]);
  });
});
