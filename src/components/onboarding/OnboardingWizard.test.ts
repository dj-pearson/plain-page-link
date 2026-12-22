/**
 * US-108: the wizard's template step was mandatory and changed nothing.
 *
 * Two of its four ids — 'luxury' and 'coastal' — are not themes; the real ids
 * are 'luxe' and 'ocean'. The id is stored verbatim in profiles.theme and
 * looked up with getCurrentTheme, so those two silently resolved to the
 * fallback. On top of that FullProfilePage skipped preset names entirely
 * ("It's just a theme name like default, skip applying"), so all four did.
 *
 * This is the check that would have caught it: an id that is not a real theme
 * fails here rather than on a stranger's public page.
 */
import { describe, it, expect } from 'vitest';
import {
  ONBOARDING_TEMPLATES,
  buildFirstListingInsert,
  firstListingState,
  initialOnboardingTimeZone,
  initialTemplate,
  type FirstListing,
} from './OnboardingWizard';
import { DEFAULT_THEMES, getCurrentTheme } from '@/lib/themes';

describe('ONBOARDING_TEMPLATES', () => {
  const themeIds = new Set(DEFAULT_THEMES.map((t) => t.id));

  it.each(ONBOARDING_TEMPLATES.map((t) => [t.id, t.name]))(
    'template %s (%s) is a real theme id',
    (id) => {
      expect(themeIds.has(id as string)).toBe(true);
    }
  );

  it('resolves each template to the theme the agent picked, not the fallback', () => {
    const fallback = getCurrentTheme('definitely-not-a-theme');
    for (const template of ONBOARDING_TEMPLATES) {
      const resolved = getCurrentTheme(template.id);
      expect(resolved.id).toBe(template.id);
      // 'modern' is itself a template, so only the others must differ from the
      // fallback — the point is that an unknown id and a real one are not the
      // same outcome.
      if (template.id !== fallback.id) {
        expect(resolved.id).not.toBe(fallback.id);
      }
    }
  });

  it('offers a distinct choice per card', () => {
    const ids = ONBOARDING_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('initialTemplate (US-161)', () => {
  it.each([
    ['a new account', { theme: 'street-sign', created_at: '2027-01-05T10:00:00Z' }, 'street-sign'],
    [
      'a new account before the migration',
      { theme: 'default', created_at: '2027-01-05T10:00:00Z' },
      'street-sign',
    ],
    [
      'an older account that never finished',
      { theme: 'default', created_at: '2026-11-01T10:00:00Z' },
      null,
    ],
    ['an older account with no theme', { theme: null, created_at: '2026-11-01T10:00:00Z' }, null],
    [
      'a new account that chose another theme',
      { theme: 'ocean', created_at: '2027-01-05T10:00:00Z' },
      null,
    ],
    ['no profile yet', null, null],
  ])('%s', (_who, profile, expected) => {
    expect(initialTemplate(profile)).toBe(expected);
  });
});

/**
 * US-238: the first listing's city came from splitting one free-text address
 * box on commas, and an empty price became '0'.
 */
describe('first listing', () => {
  const blank: FirstListing = {
    photo: null,
    photoPreview: null,
    address: '',
    city: '',
    state: '',
    zip: '',
    price: '',
    beds: '',
    baths: '',
    status: 'active',
  };

  it('treats an untouched step as empty and builds nothing', () => {
    expect(firstListingState(blank)).toBe('empty');
    expect(buildFirstListingInsert('u1', blank, null)).toBeNull();
  });

  it.each([
    ['no city', { address: '123 Main St', price: '$750,000' }],
    ['no address', { city: 'Austin', price: '$750,000' }],
    ['no price', { address: '123 Main St', city: 'Austin' }],
    ['a zero price', { address: '123 Main St', city: 'Austin', price: '0' }],
    ['only beds', { beds: '3' }],
  ])('never builds a listing with %s', (_label, fields) => {
    const listing = { ...blank, ...fields };
    expect(firstListingState(listing)).toBe('incomplete');
    expect(buildFirstListingInsert('u1', listing, null)).toBeNull();
  });

  it('maps the separate fields straight through', () => {
    const row = buildFirstListingInsert(
      'u1',
      {
        ...blank,
        address: ' 123 Main St ',
        city: 'Austin',
        state: 'TX',
        zip: '78701',
        price: '$750,000',
        beds: '3',
        baths: '2.5',
      },
      'https://cdn.test/p.png'
    );
    expect(row).toEqual({
      user_id: 'u1',
      address: '123 Main St',
      city: 'Austin',
      state: 'TX',
      zip_code: '78701',
      price: '$750,000',
      bedrooms: 3,
      bathrooms: 2.5,
      status: 'active',
      is_featured: true,
      photos: ['https://cdn.test/p.png'],
    });
  });
});

describe('initialOnboardingTimeZone (US-446)', () => {
  it('starts on the zone already saved', () => {
    expect(initialOnboardingTimeZone('Europe/London', 'America/Chicago')).toBe('Europe/London');
  });

  it("otherwise offers this device's zone", () => {
    expect(initialOnboardingTimeZone(null, 'America/Chicago')).toBe('America/Chicago');
    expect(initialOnboardingTimeZone('not/a_zone', 'America/Chicago')).toBe('America/Chicago');
  });

  it('chooses nothing when neither is known', () => {
    expect(initialOnboardingTimeZone(undefined, null)).toBe('');
  });
});
