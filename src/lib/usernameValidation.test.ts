/**
 * US-498: validateUsername without zod.
 *
 * usernameValidation.ts was the only module on the Settings route that
 * imported zod, so the route downloaded form-vendor (23.4 KB gzip) to check a
 * username. The rules are now plain checks. These tests hold them to the zod
 * schema they replaced, message for message, and keep zod out of the module.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { allPrerenderRoutes } from '@/config/prerender-routes';
import { RESERVED_SEGMENT_NAMES } from '../../functions/_lib/social-meta';
import { usernameSchema } from '@/utils/validation';
import {
  RESERVED_USERNAMES,
  containsProfanity,
  isReservedUsername,
  usernameError,
  validateUsername,
} from './usernameValidation';

// The schema exactly as it was before US-498.
const oldSchema = z
  .string()
  .min(3, 'Username must be at least 3 characters')
  .max(30, 'Username must be less than 30 characters')
  .regex(/^[a-zA-Z0-9_-]+$/, 'Username can only contain letters, numbers, hyphens, and underscores')
  .refine((username) => !containsProfanity(username), 'Username contains inappropriate language')
  .refine((username) => !isReservedUsername(username), 'This username is reserved');

const oldValidate = (username: string): { valid: boolean; error?: string } => {
  const result = oldSchema.safeParse(username);
  return result.success ? { valid: true } : { valid: false, error: result.error.issues[0].message };
};

const CASES = [
  '',
  'a',
  'ab',
  'abc',
  'jane-doe',
  'jane_doe_99',
  'JaneDoe',
  'a'.repeat(30),
  'a'.repeat(31),
  'a b',
  'ab cdefghijklmnopqrstuvwxyz0123456789',
  'é',
  'jané',
  'admin',
  'Admin',
  'settings',
  'listing',
  'unsubscribe',
  'open-house',
  'classic', // contains "ass": the substring check is deliberate and kept
  'hello',
  'hell',
  '!!',
  'x!',
  '   ',
  'jane.doe',
  'shit!',
  'ad',
];

describe('validateUsername', () => {
  it.each(CASES)('matches the old zod schema for %j', (input) => {
    expect(validateUsername(input)).toEqual(oldValidate(input));
  });

  it('accepts an ordinary username', () => {
    expect(validateUsername('jane-doe')).toEqual({ valid: true });
    expect(usernameError('jane-doe')).toBeNull();
  });

  it('reports the first rule broken, in the order the schema checked them', () => {
    // Too short and not matching the pattern: length is reported.
    expect(validateUsername('!')).toEqual({
      valid: false,
      error: 'Username must be at least 3 characters',
    });
    // Bad characters and profane: the pattern is reported.
    expect(validateUsername('shit!')).toEqual({
      valid: false,
      error: 'Username can only contain letters, numbers, hyphens, and underscores',
    });
    expect(validateUsername('admin')).toEqual({
      valid: false,
      error: 'This username is reserved',
    });
  });

  it('does not throw on a non-string reaching it from untyped code', () => {
    expect(validateUsername(undefined as unknown as string)).toEqual({
      valid: false,
      error: 'Invalid username',
    });
  });
});

describe('usernameValidation.ts imports', () => {
  it('does not import zod, so the Settings route does not download form-vendor', () => {
    const source = readFileSync(resolve(__dirname, 'usernameValidation.ts'), 'utf8');
    expect(source).not.toMatch(/from\s+['"]zod['"]/);
    expect(source).not.toMatch(/from\s+['"]react-hook-form['"]/);
    expect(source).not.toMatch(/from\s+['"]@hookform\//);
  });
});

/**
 * US-710: a page wins over an agent at the same address, so an agent must not be
 * able to take a page's address. The list is read from what the site serves.
 */
describe('usernames that are pages on the site', () => {
  const root = resolve(__dirname, '../..');
  const read = (...parts: string[]) => readFileSync(resolve(root, ...parts), 'utf8');
  const firstSegment = (path: string) => path.replace(/^\//, '').split('/')[0];

  const appPaths = [...read('src/App.tsx').matchAll(/\bpath=\s*["'](\/[^"']*)["']/g)].map(
    (m) => m[1]
  );
  const redirectPaths = read('public/_redirects')
    .split('\n')
    .filter((line) => line.startsWith('/'))
    .map((line) => line.split(/\s+/)[0]);
  // Pages serves offline.html at /offline, so an .html file takes its bare name.
  const publicNames = readdirSync(resolve(root, 'public')).map((name) =>
    name.replace(/\.html$/, '')
  );

  const taken = [
    ...new Set(
      [
        ...allPrerenderRoutes().map((route) => route.path),
        ...appPaths,
        ...redirectPaths,
        ...publicNames,
        ...RESERVED_SEGMENT_NAMES.map((name) => name.replace(/\.html$/, '')),
      ]
        .map(firstSegment)
        // Only what the other rules would let an agent type.
        .filter((segment) => segment.length >= 3 && /^[a-z0-9_-]+$/i.test(segment))
    ),
  ];

  it('finds the pages at all', () => {
    expect(taken).toEqual(
      expect.arrayContaining(['press', 'cookies', 'team', 'offline', '404', 'icons'])
    );
  });

  it('refuses every one of them', () => {
    expect(
      taken.filter((segment) => validateUsername(segment).valid),
      'a page an agent could take as a username: add it to RESERVED_USERNAMES and to is_reserved_username() in a new migration'
    ).toEqual([]);
  });

  it('refuses them on the signup form too', () => {
    expect(usernameSchema.safeParse('press').success).toBe(false);
    expect(usernameSchema.safeParse('Privacy-Choices').success).toBe(false);
    expect(usernameSchema.safeParse('jane-doe').success).toBe(true);
  });

  it('matches the list the database enforces', () => {
    const dir = resolve(root, 'supabase/migrations');
    const bodies = readdirSync(dir)
      .filter((file) => file.endsWith('.sql'))
      .sort()
      .map((file) => readFileSync(resolve(dir, file), 'utf8'))
      .flatMap((sql) => [
        ...sql.matchAll(
          /CREATE OR REPLACE FUNCTION public\.is_reserved_username\b[\s\S]*?ARRAY\[([\s\S]*?)\]/g
        ),
      ])
      .map((match) => match[1]);
    const latest = [...(bodies.at(-1) ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(latest.sort()).toEqual([...RESERVED_USERNAMES].sort());
  });
});
