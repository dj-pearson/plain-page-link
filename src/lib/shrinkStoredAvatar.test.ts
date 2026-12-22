/**
 * US-603: headshots stored before US-591 are the full-size originals. The
 * agent's own browser replaces them, and must never leave the profile
 * pointing at a photo that is not there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  log: [] as string[],
  upload: vi.fn(),
  remove: vi.fn(),
  moved: vi.fn(),
  pages: { data: [] as unknown[], error: null as unknown },
  profile: { data: { og_image: null as string | null }, error: null as unknown },
  shrink: vi.fn(),
  variant: vi.fn(),
  icons: vi.fn(),
  updateFilters: [] as Array<[string, unknown]>,
}));

const BASE = 'https://db.test';
const DIR = `${BASE}/storage/v1/object/public/avatars/`;

vi.mock('@/integrations/supabase/client', () => ({
  supabaseConfig: { url: 'https://db.test' },
  supabase: {
    storage: {
      from: () => ({
        upload: h.upload,
        remove: h.remove,
        getPublicUrl: (path: string) => ({
          data: { publicUrl: `https://db.test/storage/v1/object/public/avatars/${path}` },
        }),
      }),
    },
    from: (table: string) =>
      table === 'custom_pages'
        ? { select: () => ({ eq: async () => h.pages }) }
        : {
            select: () => ({ eq: () => ({ single: async () => h.profile }) }),
            update: (row: unknown) => {
              const chain = {
                eq: (column: string, value: unknown) => {
                  h.updateFilters.push([column, value]);
                  return chain;
                },
                select: () => chain,
                maybeSingle: () => h.moved(row),
              };
              return chain;
            },
          },
  },
}));
vi.mock('@/lib/shrinkProfileImage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shrinkProfileImage')>()),
  shrinkProfileImage: h.shrink,
}));
vi.mock('@/lib/storeAvatarVariant', () => ({ storeAvatarVariant: h.variant }));
vi.mock('@/lib/storeAvatarAppIcons', () => ({ storeAvatarAppIcons: h.icons }));

import { resetShrinkMemo, shrinkStoredAvatar } from './shrinkStoredAvatar';

const OLD = `${DIR}u1/avatar-1.jpg`;
const NEW = `${DIR}u1/avatar-1700000000000-full.jpg`;
const OLD_FILES = [
  'u1/avatar-1.jpg',
  'u1/avatar-1-app-icon-192.png',
  'u1/avatar-1-app-icon-512.png',
];
const COPY = [
  'u1/avatar-1700000000000-256.webp',
  'u1/avatar-1700000000000-full.jpg',
  'u1/i192.png',
  'u1/i512.png',
];

describe('shrinkStoredAvatar (US-603)', () => {
  let size: string | null;
  const fetchMock = vi.fn();

  beforeEach(() => {
    resetShrinkMemo();
    localStorage.clear();
    vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    size = '4000000';
    h.log.length = 0;
    h.updateFilters.length = 0;
    h.pages = { data: [], error: null };
    h.profile = { data: { og_image: null }, error: null };
    const step = <T>(name: string, value: T) =>
      vi.fn(async () => {
        h.log.push(name);
        return value;
      });
    h.upload.mockReset().mockImplementation(step('photo', { error: null }));
    h.remove.mockReset().mockImplementation(step('remove', { error: null }));
    h.moved.mockReset().mockImplementation(step('profile', { data: { id: 'u1' }, error: null }));
    h.variant.mockReset().mockImplementation(step('companion', 'avatar-1700000000000-256.webp'));
    h.icons.mockReset().mockImplementation(step('icons', ['i192.png', 'i512.png']));
    h.shrink
      .mockReset()
      .mockResolvedValue(new File([new Uint8Array(90)], 'avatar-1.jpg', { type: 'image/jpeg' }));
    fetchMock.mockReset().mockImplementation(async (_url: string, init: RequestInit) => ({
      ok: true,
      headers: new Headers(init.method === 'HEAD' && size ? { 'Content-Length': size } : {}),
      blob: async () => new Blob([new Uint8Array(4000)], { type: 'image/jpeg' }),
    }));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('stores the copy, its companion and icons, then moves the profile, then removes the old', async () => {
    expect(await shrinkStoredAvatar('u1', OLD)).toBe(NEW);

    expect(h.log).toEqual(['companion', 'photo', 'icons', 'profile', 'remove']);
    expect(h.moved).toHaveBeenCalledWith({ avatar_url: NEW });
    expect(h.updateFilters).toEqual([
      ['id', 'u1'],
      ['avatar_url', OLD],
    ]);
    expect(h.icons).toHaveBeenCalledWith(
      'avatars',
      'u1',
      'avatar-1700000000000-full.jpg',
      expect.anything()
    );
    expect(h.remove).toHaveBeenCalledTimes(1);
    expect(h.remove).toHaveBeenCalledWith(OLD_FILES);
  });

  it('leaves a small photo alone, and one whose size storage does not say', async () => {
    for (const answer of ['120000', null]) {
      resetShrinkMemo();
      size = answer;
      fetchMock.mockClear();
      expect(await shrinkStoredAvatar('u1', OLD)).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
    expect(h.upload).not.toHaveBeenCalled();
  });

  it.each([
    ['another agent', `${DIR}u2/avatar-1.jpg`],
    ['another bucket', OLD.replace('/avatars/', '/listing-photos/')],
    ['another host', OLD.replace('db.test', 'images.example.com')],
    ['the current uploader', `${DIR}u1/avatar-9-full.jpg`],
  ])('asks nothing about a photo from %s', async (_whose, url) => {
    expect(await shrinkStoredAvatar('u1', url)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['the photo upload', () => h.upload.mockResolvedValue({ error: new Error('quota') })],
    ['an icon', () => h.icons.mockResolvedValue(['i192.png'])],
  ])('keeps the old photo and the profile when %s fails', async (_what, fail) => {
    fail();
    expect(await shrinkStoredAvatar('u1', OLD)).toBeNull();
    expect(h.moved).not.toHaveBeenCalled();
    for (const [paths] of h.remove.mock.calls as [string[]][]) {
      for (const path of paths) expect(OLD_FILES).not.toContain(path);
    }
  });

  it('drops the copy when the agent changed the photo meanwhile', async () => {
    h.moved.mockResolvedValue({ data: null, error: null });
    expect(await shrinkStoredAvatar('u1', OLD)).toBeNull();
    expect(h.remove).toHaveBeenCalledTimes(1);
    expect(h.remove).toHaveBeenCalledWith(COPY);
  });

  it('removes neither when it cannot tell whether the profile moved', async () => {
    h.moved.mockResolvedValue({ data: null, error: new Error('timeout') });
    expect(await shrinkStoredAvatar('u1', OLD)).toBeNull();
    expect(h.remove).not.toHaveBeenCalled();

    resetShrinkMemo();
    h.moved.mockRejectedValue(new Error('dropped'));
    expect(await shrinkStoredAvatar('u1', OLD)).toBeNull();
    expect(h.remove).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a page builder block',
      () => {
        h.pages = { data: [{ blocks: [{ config: { avatarUrl: OLD } }] }], error: null };
      },
    ],
    [
      'the share image',
      () => {
        h.profile = { data: { og_image: OLD }, error: null };
      },
    ],
    [
      'something it could not check',
      () => {
        h.pages = { data: [], error: new Error('down') };
      },
    ],
  ])('keeps the old photo when it is used by %s', async (_what, arrange) => {
    arrange();
    expect(await shrinkStoredAvatar('u1', OLD)).toBe(NEW);
    expect(h.remove).not.toHaveBeenCalled();
  });

  it('downloads a photo it cannot make smaller only once', async () => {
    h.shrink.mockImplementation(async (file: File) => file);
    expect(await shrinkStoredAvatar('u1', OLD)).toBeNull();
    resetShrinkMemo();
    fetchMock.mockClear();
    expect(await shrinkStoredAvatar('u1', OLD)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.upload).not.toHaveBeenCalled();
  });
});
