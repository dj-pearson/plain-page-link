import { describe, expect, it } from 'vitest';
import {
  buildCompletionSteps,
  nextCompletionStep,
  profileTabFromSearch,
  type CompletionProfile,
} from './profileCompletion';

const done: CompletionProfile = {
  avatar_url: 'https://cdn.example.com/a.jpg',
  bio: 'x'.repeat(60),
  phone: '555-0100',
  email_display: null,
  theme: 'modern',
  brokerage_logo: 'https://cdn.example.com/logo.png',
  service_cities: ['Austin'],
  service_zip_codes: [],
  is_published: true,
};
const counts = { listings: 1, testimonials: 1, links: 1, clients: 1, linkCopied: true };

const step = (profile: CompletionProfile, id: string) =>
  buildCompletionSteps(profile, counts).find((s) => s.id === id);

describe('buildCompletionSteps', () => {
  it('is all complete for a finished, published profile', () => {
    expect(buildCompletionSteps(done, counts).every((s) => s.completed)).toBe(true);
  });

  it('counts the publish state; only true is live', () => {
    expect(step({ ...done, is_published: false }, 'publish')?.completed).toBe(false);
    expect(step({ ...done, is_published: null }, 'publish')?.completed).toBe(false);
    expect(step(done, 'publish')?.link).toBe('/dashboard/settings#publish');
  });

  it('counts the brokerage logo, ignoring blanks', () => {
    expect(step({ ...done, brokerage_logo: null }, 'brokerage-logo')?.completed).toBe(false);
    expect(step({ ...done, brokerage_logo: '  ' }, 'brokerage-logo')?.completed).toBe(false);
    expect(step(done, 'brokerage-logo')?.link).toBe('/dashboard/profile?tab=professional');
  });

  it('counts service areas from cities or ZIP codes', () => {
    const none = { ...done, service_cities: [], service_zip_codes: null };
    expect(step(none, 'service-areas')?.completed).toBe(false);
    expect(step({ ...none, service_zip_codes: ['78701'] }, 'service-areas')?.completed).toBe(true);
    expect(step({ ...none, service_cities: ['Austin'] }, 'service-areas')?.completed).toBe(true);
  });

  it('has a step for the page link and one for past clients, ticked by each (US-723)', () => {
    const of = (over: Partial<typeof counts>) =>
      buildCompletionSteps(done, { ...counts, ...over })
        .filter((s) => !s.completed)
        .map((s) => [s.id, s.link]);
    expect(of({ linkCopied: false })).toEqual([['share-link', '/dashboard/settings#page-link']]);
    expect(of({ clients: 0 })).toEqual([['clients', '/dashboard/clients']]);
  });

  it('leaves out a step it cannot tell about, rather than call it undone', () => {
    const ids = buildCompletionSteps(done, { ...counts, clients: null, linkCopied: null }).map(
      (s) => s.id
    );
    expect(ids).toHaveLength(10);
    expect(ids).not.toContain('share-link');
    expect(ids).not.toContain('clients');
  });

  it('an unpublished but otherwise finished page is not 100%', () => {
    const steps = buildCompletionSteps({ ...done, is_published: false }, counts);
    expect(steps.filter((s) => s.completed).length).toBe(steps.length - 1);
  });
});

describe('nextCompletionStep', () => {
  it('suggests photo, bio and contact before publishing', () => {
    const fresh: CompletionProfile = { ...done, avatar_url: null, is_published: false };
    expect(nextCompletionStep(buildCompletionSteps(fresh, counts))?.id).toBe('avatar');
  });

  it('suggests publishing ahead of medium and low steps', () => {
    const steps = buildCompletionSteps(
      { ...done, is_published: false, brokerage_logo: null },
      { listings: 0, testimonials: 0, links: 0, clients: 0, linkCopied: false }
    );
    expect(nextCompletionStep(steps)?.id).toBe('publish');
  });
});

describe('profileTabFromSearch', () => {
  it('reads a known tab and falls back to basic', () => {
    expect(profileTabFromSearch('?tab=service')).toBe('service');
    expect(profileTabFromSearch('?tab=nope')).toBe('basic');
    expect(profileTabFromSearch('')).toBe('basic');
  });
});
