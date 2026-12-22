/**
 * The declared size of the social image must be the size of the file
 * (US-174).
 *
 * Four components had hardcoded 1200x630 next to an image that was 1536x1024.
 * Nothing compared them, because one is markup and the other is a PNG, and no
 * test in the repo had ever opened the PNG. This one does: the width and height
 * live in the IHDR chunk at a fixed offset, so reading them needs no image
 * library.
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LOCATIONS } from '../data/locations';
import {
  DEFAULT_SOCIAL_IMAGE,
  ORGANIZATION_LOGO,
  SOCIAL_IMAGE_PAGES,
  isOwnSocialImage,
  socialImageFor,
} from './og-image';
import { STATIC_ROUTES } from './prerender-routes';
import record from './social-images.json';

const PUBLIC = join(process.cwd(), 'public');

/** Width and height from a PNG's IHDR chunk. */
function pngSize(file: string): { width: number; height: number } {
  const buffer = readFileSync(file);
  // Compared as hex rather than with Buffer.equals(): newer @types/node types
  // that parameter as Uint8Array<ArrayBuffer>, which a Buffer no longer
  // satisfies, and tsc --noEmit is part of `npm run build:check`.
  const signature = '89504e470d0a1a0a';
  expect(buffer.subarray(0, 8).toString('hex'), `${file} is not a PNG`).toBe(signature);
  expect(buffer.subarray(12, 16).toString('ascii'), 'first chunk should be IHDR').toBe('IHDR');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

describe('the default social image', () => {
  const file = join(PUBLIC, DEFAULT_SOCIAL_IMAGE.path.replace(/^\//, ''));

  it('exists where the config says it does', () => {
    expect(() => statSync(file)).not.toThrow();
  });

  it('is the size the config declares', () => {
    const actual = pngSize(file);
    expect(
      actual,
      'og:image:width and og:image:height are read by every unfurl to reserve ' +
        'layout before the image loads. Update DEFAULT_SOCIAL_IMAGE to match the ' +
        'file, or replace the file to match it.'
    ).toEqual({ width: DEFAULT_SOCIAL_IMAGE.width, height: DEFAULT_SOCIAL_IMAGE.height });
  });

  it('is large enough for a large-image card on every platform', () => {
    // X, Facebook and LinkedIn all fall back to a small square card below
    // roughly 300px; Google's large-image rich result wants 1200 or more.
    expect(DEFAULT_SOCIAL_IMAGE.width).toBeGreaterThanOrEqual(1200);
    expect(DEFAULT_SOCIAL_IMAGE.height).toBeGreaterThanOrEqual(630);
  });

  it('has alt text that describes the image rather than repeating the page title', () => {
    expect(DEFAULT_SOCIAL_IMAGE.alt.length).toBeGreaterThan(40);
    expect(DEFAULT_SOCIAL_IMAGE.alt).not.toMatch(/\|/); // a title, not a description
  });
});

/** US-175: every marketing page has its own, and each file is what is declared. */
describe('the picture for each page', () => {
  const pages = [...SOCIAL_IMAGE_PAGES, ...LOCATIONS.map((l) => `/for/${l.slug}`)];

  it('covers every prerendered page but the 404 and sign-in', () => {
    const expected = STATIC_ROUTES.filter((r) => r.kind !== 'auth' && r.path !== '/404');
    expect(['/', ...SOCIAL_IMAGE_PAGES].sort()).toEqual(
      [...expected.map((r) => r.path), '/blog'].sort()
    );
  });

  it('is recorded, with the title drawn on it, for exactly those pages', () => {
    expect(record.map((r) => r.path).sort()).toEqual(['/', ...pages].sort());
    for (const entry of record) {
      expect(socialImageFor(entry.path).path, entry.path).toBe(entry.image);
      expect(entry.title, entry.path).not.toMatch(/\.\.\.|\||^$/);
    }
  });

  it.each(['/', ...pages])('%s: the file is the size its tags declare, and small', (page) => {
    const image = socialImageFor(page);
    const file = join(PUBLIC, image.path);
    expect(pngSize(file)).toEqual({ width: image.width, height: image.height });
    expect(statSync(file).size).toBeLessThan(60_000);
    expect(isOwnSocialImage(image.path)).toBe(true);
  });

  it('gives any other page the default, an agent’s page included', () => {
    for (const page of ['/jane-doe', '/auth/login', '/blog/some-article', '/for/', null])
      expect(socialImageFor(page)).toBe(DEFAULT_SOCIAL_IMAGE);
  });

  it('describes the picture by the words on it', () => {
    expect(socialImageFor('https://agentbio.net/pricing/', 'Pricing - AgentBio Plans').alt).toBe(
      'A green sign that says: Pricing. AgentBio, agentbio.net'
    );
  });
});

describe('isOwnSocialImage', () => {
  it('recognises the default against any origin', () => {
    expect(isOwnSocialImage('https://agentbio.net/Cover.png')).toBe(true);
    expect(isOwnSocialImage('https://preview.pages.dev/Cover.png')).toBe(true);
    expect(isOwnSocialImage('/Cover.png')).toBe(true);
  });

  it('does not claim to know the size of somebody else’s image', () => {
    expect(isOwnSocialImage('https://cdn.example.com/article-hero.jpg')).toBe(false);
    expect(isOwnSocialImage('https://agentbio.net/uploads/Cover.png')).toBe(false);
    expect(isOwnSocialImage(null)).toBe(false);
    expect(isOwnSocialImage(undefined)).toBe(false);
    expect(isOwnSocialImage('')).toBe(false);
  });
});

describe('the organisation logo', () => {
  const file = join(PUBLIC, ORGANIZATION_LOGO.path.replace(/^\//, ''));

  it('exists where the config says it does', () => {
    expect(() => statSync(file)).not.toThrow();
  });

  it('is the size the config declares', () => {
    expect(
      pngSize(file),
      'Organization.logo is what Google reads for a knowledge panel, and it ' +
        'fetches the file. It was declared 512x512 for a 946x436 image (US-178).'
    ).toEqual({ width: ORGANIZATION_LOGO.width, height: ORGANIZATION_LOGO.height });
  });

  it("meets Google's minimum for an organisation logo", () => {
    // Google asks for at least 112x112 and a readable aspect ratio.
    expect(Math.min(ORGANIZATION_LOGO.width, ORGANIZATION_LOGO.height)).toBeGreaterThanOrEqual(112);
  });
});
