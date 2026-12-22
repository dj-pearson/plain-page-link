/**
 * The feature pages have no hub, by decision (US-171; the reason is beside the
 * routes in prerender-routes.ts). What stands in for one is the footer, so a new
 * feature page that the footer leaves out would have no parent at all.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STATIC_ROUTES } from './prerender-routes';

const read = (path: string) => readFileSync(resolve(__dirname, '../..', path), 'utf8');

describe('the /features/* pages', () => {
  const pages = STATIC_ROUTES.filter((route) => route.kind === 'feature').map((r) => r.path);

  it('are all linked from the footer', () => {
    expect(pages.length).toBeGreaterThan(0);
    const footer = read('src/components/layout/PublicFooter.tsx');
    expect(pages.filter((path) => !footer.includes(`to="${path}"`))).toEqual([]);
  });

  it('have no hub: /features is a redirect home, not a page', () => {
    expect(STATIC_ROUTES.map((route) => route.path)).not.toContain('/features');
    expect(read('public/_redirects')).toMatch(/^\/features\s+\/\s+301$/m);
  });
});
