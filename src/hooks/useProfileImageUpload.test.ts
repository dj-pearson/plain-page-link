/**
 * US-374: the brokerage logo is uploaded through the same path as the avatar
 * (useProfileImageUpload), into the brokerage-logos bucket, with magic-number
 * validation (US-076). The shared path also stops deleting the previous image
 * before the new one is safely in place.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { createElement } from 'react';
import { renderHook, act } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createTestQueryClient } from '@/test/test-utils';

const { storageMock, fromBucket, profilesMock, useMock, validateMock, toastMock, renderIconsMock } =
  vi.hoisted(() => {
    const storageMock = {
      upload: vi.fn(),
      getPublicUrl: vi.fn(),
      list: vi.fn(),
      remove: vi.fn(),
    };
    const profilesMock = {
      update: vi.fn(),
      eq: vi.fn(),
      select: vi.fn(),
      single: vi.fn(),
    };
    return {
      // What the agent's own pages and share image hold (US-737).
      useMock: {
        pages: { data: [] as unknown[], error: null as unknown },
        ogImage: null as string | null,
      },
      storageMock,
      fromBucket: vi.fn(() => storageMock),
      profilesMock,
      validateMock: vi.fn(),
      toastMock: vi.fn(),
      renderIconsMock: vi.fn(),
    };
  });

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    storage: { from: fromBucket },
    from: (table: string) =>
      table === 'custom_pages'
        ? { select: () => ({ eq: async () => useMock.pages }) }
        : {
            ...profilesMock,
            select: () => ({
              eq: () => ({
                single: async () => ({ data: { og_image: useMock.ogImage }, error: null }),
              }),
            }),
          },
  },
}));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: <T>(select: (s: { user: { id: string } }) => T) => select({ user: { id: 'u1' } }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/lib/fileValidation', () => ({ validateUpload: validateMock }));
vi.mock('@/lib/renderAppIcons', () => ({ renderAppIcons: renderIconsMock }));
const { shrinkMock, variantMock, logoVariantMock } = vi.hoisted(() => ({
  shrinkMock: vi.fn(async (file: File) => file),
  // No companion unless a test says so: jsdom cannot encode WebP either.
  variantMock: vi.fn(async (_file: Blob, _side: number): Promise<Blob | null> => null),
  logoVariantMock: vi.fn(async (_file: Blob, _height: number): Promise<Blob | null> => null),
}));
vi.mock('@/lib/shrinkProfileImage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shrinkProfileImage')>()),
  shrinkProfileImage: shrinkMock,
  renderAvatarVariant: variantMock,
  renderLogoVariant: logoVariantMock,
}));

import { useBrokerageLogoUpload } from './useBrokerageLogoUpload';
import { useAvatarUpload } from './useAvatarUpload';

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(QueryClientProvider, { client: createTestQueryClient() }, children);

const logoFile = () => new File(['x'], 'logo.png', { type: 'image/png' });
const LOGO_URL = 'https://example.supabase.co/storage/v1/object/public/brokerage-logos/u1/logo.png';

describe('useBrokerageLogoUpload', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    fromBucket.mockClear();
    storageMock.upload.mockReset().mockResolvedValue({ error: null });
    storageMock.getPublicUrl.mockReset().mockReturnValue({ data: { publicUrl: LOGO_URL } });
    storageMock.list
      .mockReset()
      .mockResolvedValue({ data: [{ name: 'logo-1.png' }, { name: 'logo-1700000000000.png' }] });
    storageMock.remove.mockReset().mockResolvedValue({ error: null });
    profilesMock.update.mockReset().mockReturnValue(profilesMock);
    profilesMock.eq.mockReset().mockReturnValue(profilesMock);
    profilesMock.select.mockReset().mockReturnValue(profilesMock);
    profilesMock.single.mockReset().mockResolvedValue({ data: { id: 'u1' }, error: null });
    validateMock.mockReset().mockResolvedValue(null);
    toastMock.mockReset();
  });

  it('uploads to the brokerage-logos bucket under the uid and saves brokerage_logo', async () => {
    const { result } = renderHook(() => useBrokerageLogoUpload(), { wrapper });

    let url: string | null = null;
    await act(async () => {
      url = await result.current.uploadLogo(logoFile());
    });

    expect(url).toBe(LOGO_URL);
    expect(fromBucket).toHaveBeenCalledWith('brokerage-logos');
    expect(fromBucket).not.toHaveBeenCalledWith('avatars');
    expect(storageMock.upload).toHaveBeenCalledWith(
      'u1/logo-1700000000000.png',
      expect.any(File),
      expect.anything()
    );
    expect(profilesMock.update).toHaveBeenCalledWith({ brokerage_logo: LOGO_URL });
    // The bare .select() after an update is refused on profiles (US-235).
    expect(profilesMock.select).toHaveBeenCalledWith('id');
  });

  it('validates against the bucket limits: 2MB, no SVG, magic number checked', async () => {
    const { result } = renderHook(() => useBrokerageLogoUpload(), { wrapper });
    await act(async () => {
      await result.current.uploadLogo(logoFile());
    });

    const [, options] = validateMock.mock.calls[0];
    expect(options.maxBytes).toBe(2 * 1024 * 1024);
    expect(options.accept).not.toContain('image/svg+xml');
    // Shrunk to 400px and never flattened to JPEG (US-591).
    expect(shrinkMock).toHaveBeenCalledWith(expect.any(File), { maxSide: 400, opaque: false });
  });

  it('rejects a file that fails validation without touching storage or the profile', async () => {
    validateMock.mockResolvedValue("This file's contents don't match its type.");
    const { result } = renderHook(() => useBrokerageLogoUpload(), { wrapper });

    let url: string | null = 'unset';
    await act(async () => {
      url = await result.current.uploadLogo(logoFile());
    });

    expect(url).toBeNull();
    expect(storageMock.upload).not.toHaveBeenCalled();
    expect(profilesMock.update).not.toHaveBeenCalled();
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Invalid file', variant: 'destructive' })
    );
  });

  it('removes the replaced logo only after the profile points at the new one', async () => {
    const { result } = renderHook(() => useBrokerageLogoUpload(), { wrapper });
    await act(async () => {
      await result.current.uploadLogo(logoFile());
    });

    expect(storageMock.remove).toHaveBeenCalledWith(['u1/logo-1.png']);
    const updateOrder = profilesMock.single.mock.invocationCallOrder[0];
    const removeOrder = storageMock.remove.mock.invocationCallOrder[0];
    expect(removeOrder).toBeGreaterThan(updateOrder);
  });

  it('stores a small companion first, names the logo after it and keeps both (US-686)', async () => {
    const small = new Blob(['s'], { type: 'image/webp' });
    logoVariantMock.mockResolvedValueOnce(small);
    storageMock.list.mockResolvedValue({
      data: [
        { name: 'logo-1-full.webp' },
        { name: 'logo-1-64.webp' },
        { name: 'logo-1700000000000-full.png' },
        { name: 'logo-1700000000000-64.webp' },
      ],
    });
    const { result } = renderHook(() => useBrokerageLogoUpload(), { wrapper });
    await act(async () => {
      await result.current.uploadLogo(logoFile());
    });

    expect(fromBucket).not.toHaveBeenCalledWith('avatars');
    expect(storageMock.upload.mock.calls.map((c) => c[0])).toEqual([
      'u1/logo-1700000000000-64.webp',
      'u1/logo-1700000000000-full.png',
    ]);
    expect(storageMock.remove).toHaveBeenCalledWith(['u1/logo-1-full.webp', 'u1/logo-1-64.webp']);
  });

  it('keeps the current logo when the upload fails', async () => {
    storageMock.upload.mockResolvedValue({ error: { message: 'quota exceeded' } });
    const { result } = renderHook(() => useBrokerageLogoUpload(), { wrapper });

    let url: string | null = 'unset';
    await act(async () => {
      url = await result.current.uploadLogo(logoFile());
    });

    expect(url).toBeNull();
    expect(storageMock.remove).not.toHaveBeenCalled();
    expect(profilesMock.update).not.toHaveBeenCalled();
  });

  it('keeps the current logo when the profile update fails', async () => {
    profilesMock.single.mockResolvedValue({ data: null, error: { message: 'denied' } });
    const { result } = renderHook(() => useBrokerageLogoUpload(), { wrapper });

    let url: string | null = 'unset';
    await act(async () => {
      url = await result.current.uploadLogo(logoFile());
    });

    expect(url).toBeNull();
    expect(storageMock.remove).not.toHaveBeenCalled();
  });
});

describe('useAvatarUpload on the shared path', () => {
  beforeEach(() => {
    fromBucket.mockClear();
    profilesMock.update.mockClear();
  });

  it('still writes avatar_url in the avatars bucket', async () => {
    const { result } = renderHook(() => useAvatarUpload(), { wrapper });
    await act(async () => {
      await result.current.uploadAvatar(new File(['x'], 'me.jpg', { type: 'image/jpeg' }));
    });

    expect(fromBucket).toHaveBeenCalledWith('avatars');
    expect(fromBucket).not.toHaveBeenCalledWith('brokerage-logos');
    expect(profilesMock.update).toHaveBeenCalledWith({ avatar_url: LOGO_URL });
  });
});

describe('useAvatarUpload home-screen icons (US-481)', () => {
  const AVATAR_URL =
    'https://example.supabase.co/storage/v1/object/public/avatars/u1/avatar-1700000000000.jpg';
  const icon192 = new Blob(['192'], { type: 'image/png' });
  const icon512 = new Blob(['512'], { type: 'image/png' });

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    fromBucket.mockClear();
    storageMock.upload.mockReset().mockResolvedValue({ error: null });
    storageMock.getPublicUrl.mockReset().mockReturnValue({ data: { publicUrl: AVATAR_URL } });
    storageMock.list.mockReset().mockResolvedValue({
      data: [
        { name: 'avatar-1.jpg' },
        { name: 'avatar-1-app-icon-192.png' },
        { name: 'avatar-1700000000000.jpg' },
        { name: 'avatar-1700000000000-app-icon-192.png' },
        { name: 'avatar-1700000000000-app-icon-512.png' },
      ],
    });
    storageMock.remove.mockReset().mockResolvedValue({ error: null });
    profilesMock.update.mockReset().mockReturnValue(profilesMock);
    profilesMock.eq.mockReset().mockReturnValue(profilesMock);
    profilesMock.select.mockReset().mockReturnValue(profilesMock);
    profilesMock.single.mockReset().mockResolvedValue({ data: { id: 'u1' }, error: null });
    validateMock.mockReset().mockResolvedValue(null);
    toastMock.mockReset();
    renderIconsMock.mockReset().mockResolvedValue(
      new Map([
        [192, icon192],
        [512, icon512],
      ])
    );
  });

  const uploadPhoto = async () => {
    const { result } = renderHook(() => useAvatarUpload(), { wrapper });
    let url: string | null = null;
    await act(async () => {
      url = await result.current.uploadAvatar(new File(['x'], 'me.jpg', { type: 'image/jpeg' }));
    });
    return url;
  };

  it('stores square PNG icons named after the photo, before the profile points at it', async () => {
    expect(await uploadPhoto()).toBe(AVATAR_URL);

    expect(storageMock.upload).toHaveBeenCalledWith(
      'u1/avatar-1700000000000-app-icon-192.png',
      icon192,
      expect.objectContaining({ contentType: 'image/png', upsert: true })
    );
    expect(storageMock.upload).toHaveBeenCalledWith(
      'u1/avatar-1700000000000-app-icon-512.png',
      icon512,
      expect.objectContaining({ contentType: 'image/png', upsert: true })
    );
    const lastIconUpload = Math.max(...storageMock.upload.mock.invocationCallOrder);
    expect(profilesMock.single.mock.invocationCallOrder[0]).toBeGreaterThan(lastIconUpload);
  });

  it("removes the old photo's icons but keeps the new ones", async () => {
    await uploadPhoto();
    expect(storageMock.remove).toHaveBeenCalledWith([
      'u1/avatar-1.jpg',
      'u1/avatar-1-app-icon-192.png',
    ]);
  });

  it('keeps the photo when the browser cannot draw the icons', async () => {
    renderIconsMock.mockRejectedValue(new Error('This browser cannot draw images'));
    expect(await uploadPhoto()).toBe(AVATAR_URL);

    expect(storageMock.upload).toHaveBeenCalledTimes(1);
    expect(profilesMock.update).toHaveBeenCalledWith({ avatar_url: AVATAR_URL });
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'Success' }));
  });

  it('keeps the photo when an icon upload fails', async () => {
    storageMock.upload
      .mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: { message: 'quota exceeded' } });
    expect(await uploadPhoto()).toBe(AVATAR_URL);
    expect(profilesMock.update).toHaveBeenCalledWith({ avatar_url: AVATAR_URL });
  });

  it('stores the downscaled photo, a year-cacheable object, and draws icons from the original (US-591)', async () => {
    const original = new File([new Uint8Array(50_000)], 'me.jpg', { type: 'image/jpeg' });
    const small = new File([new Uint8Array(4_000)], 'me.jpg', { type: 'image/jpeg' });
    shrinkMock.mockResolvedValueOnce(small);
    const { result } = renderHook(() => useAvatarUpload(), { wrapper });
    await act(async () => {
      await result.current.uploadAvatar(original);
    });

    expect(shrinkMock).toHaveBeenCalledWith(original, { maxSide: 800, opaque: true });
    expect(storageMock.upload).toHaveBeenCalledWith(
      'u1/avatar-1700000000000.jpg',
      small,
      expect.objectContaining({ cacheControl: '31536000', contentType: 'image/jpeg' })
    );
    expect(renderIconsMock).toHaveBeenCalledWith(original);
  });

  it('is not done for the brokerage logo', async () => {
    const { result } = renderHook(() => useBrokerageLogoUpload(), { wrapper });
    await act(async () => {
      await result.current.uploadLogo(new File(['x'], 'logo.png', { type: 'image/png' }));
    });
    expect(renderIconsMock).not.toHaveBeenCalled();
  });
});

describe('useAvatarUpload 256px companion (US-604)', () => {
  const FULL_URL =
    'https://example.supabase.co/storage/v1/object/public/avatars/u1/avatar-1700000000000-full.jpg';
  const variant = new Blob(['v'], { type: 'image/webp' });

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    fromBucket.mockClear();
    storageMock.upload.mockReset().mockResolvedValue({ error: null });
    storageMock.getPublicUrl.mockReset().mockReturnValue({ data: { publicUrl: FULL_URL } });
    storageMock.list.mockReset().mockResolvedValue({
      data: [
        { name: 'avatar-1-full.jpg' },
        { name: 'avatar-1-256.webp' },
        { name: 'avatar-1700000000000-full.jpg' },
        { name: 'avatar-1700000000000-256.webp' },
      ],
    });
    storageMock.remove.mockReset().mockResolvedValue({ error: null });
    profilesMock.update.mockReset().mockReturnValue(profilesMock);
    profilesMock.eq.mockReset().mockReturnValue(profilesMock);
    profilesMock.select.mockReset().mockReturnValue(profilesMock);
    profilesMock.single.mockReset().mockResolvedValue({ data: { id: 'u1' }, error: null });
    validateMock.mockReset().mockResolvedValue(null);
    renderIconsMock.mockReset().mockResolvedValue(new Map());
    variantMock.mockReset().mockResolvedValue(variant);
  });

  const uploadPhoto = async () => {
    const { result } = renderHook(() => useAvatarUpload(), { wrapper });
    await act(async () => {
      await result.current.uploadAvatar(new File(['x'], 'me.jpg', { type: 'image/jpeg' }));
    });
  };

  it('stores the companion first, then the photo under a -full name', async () => {
    await uploadPhoto();

    expect(variantMock).toHaveBeenCalledWith(expect.any(File), 256);
    expect(storageMock.upload.mock.calls[0]).toEqual([
      'u1/avatar-1700000000000-256.webp',
      variant,
      expect.objectContaining({ contentType: 'image/webp', cacheControl: '31536000' }),
    ]);
    expect(storageMock.upload.mock.calls[1][0]).toBe('u1/avatar-1700000000000-full.jpg');
    expect(profilesMock.update).toHaveBeenCalledWith({ avatar_url: FULL_URL });
  });

  it("keeps the new companion and removes the old photo's", async () => {
    await uploadPhoto();
    expect(storageMock.remove).toHaveBeenCalledWith([
      'u1/avatar-1-full.jpg',
      'u1/avatar-1-256.webp',
    ]);
  });

  it('names the photo without -full when the companion could not be made', async () => {
    variantMock.mockResolvedValue(null);
    await uploadPhoto();
    expect(storageMock.upload).toHaveBeenCalledTimes(1);
    expect(storageMock.upload.mock.calls[0][0]).toBe('u1/avatar-1700000000000.jpg');
  });

  it('names the photo without -full when the companion upload failed', async () => {
    storageMock.upload.mockResolvedValueOnce({ error: { message: 'quota exceeded' } });
    await uploadPhoto();
    expect(storageMock.upload.mock.calls[1][0]).toBe('u1/avatar-1700000000000.jpg');
    expect(profilesMock.update).toHaveBeenCalled();
  });

  it('is not made for the brokerage logo', async () => {
    const { result } = renderHook(() => useBrokerageLogoUpload(), { wrapper });
    await act(async () => {
      await result.current.uploadLogo(new File(['x'], 'logo.png', { type: 'image/png' }));
    });
    expect(variantMock).not.toHaveBeenCalled();
  });
});

describe('a replaced image that is still used elsewhere (US-737)', () => {
  const PUBLIC = 'https://example.supabase.co/storage/v1/object/public';

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    useMock.pages = { data: [], error: null };
    useMock.ogImage = null;
    storageMock.upload.mockReset().mockResolvedValue({ error: null });
    storageMock.getPublicUrl.mockReset().mockReturnValue({ data: { publicUrl: LOGO_URL } });
    storageMock.remove.mockReset().mockResolvedValue({ error: null });
    storageMock.list.mockReset().mockResolvedValue({
      data: [
        { name: 'avatar-1-full.jpg' },
        { name: 'avatar-1-256.webp' },
        { name: 'avatar-1-full-app-icon-192.png' },
        { name: 'avatar-12.jpg' },
        { name: 'avatar-1700000000000.jpg' },
      ],
    });
    profilesMock.single.mockReset().mockResolvedValue({ data: { id: 'u1' }, error: null });
    validateMock.mockReset().mockResolvedValue(null);
    renderIconsMock.mockReset().mockResolvedValue(new Map());
    variantMock.mockReset().mockResolvedValue(null);
    toastMock.mockReset();
  });
  afterEach(() => {
    useMock.pages = { data: [], error: null };
    useMock.ogImage = null;
  });

  const uploadPhoto = async () => {
    const { result } = renderHook(() => useAvatarUpload(), { wrapper });
    await act(async () => {
      await result.current.uploadAvatar(new File(['x'], 'me.jpg', { type: 'image/jpeg' }));
    });
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'Success' }));
  };

  it('keeps the headshot a page-builder block shows, with its companion and icons', async () => {
    const avatarUrl = `${PUBLIC}/avatars/u1/avatar-1-full.jpg`;
    useMock.pages = { data: [{ blocks: [{ config: { avatarUrl } }], seo: null }], error: null };
    await uploadPhoto();
    expect(storageMock.remove).toHaveBeenCalledWith(['u1/avatar-12.jpg']);
  });

  it('keeps the headshot used as the share image', async () => {
    useMock.ogImage = `${PUBLIC}/avatars/u1/avatar-12.jpg`;
    await uploadPhoto();
    expect(storageMock.remove).toHaveBeenCalledWith([
      'u1/avatar-1-full.jpg',
      'u1/avatar-1-256.webp',
      'u1/avatar-1-full-app-icon-192.png',
    ]);
  });

  it('keeps everything when the pages could not be read', async () => {
    useMock.pages = { data: [], error: new Error('down') };
    await uploadPhoto();
    expect(storageMock.remove).not.toHaveBeenCalled();
  });

  it('keeps a logo that is still used too', async () => {
    storageMock.list.mockResolvedValue({ data: [{ name: 'logo-1.png' }, { name: 'logo-2.png' }] });
    useMock.ogImage = `${PUBLIC}/brokerage-logos/u1/logo-1.png`;
    const { result } = renderHook(() => useBrokerageLogoUpload(), { wrapper });
    await act(async () => {
      await result.current.uploadLogo(logoFile());
    });
    expect(storageMock.remove).toHaveBeenCalledWith(['u1/logo-2.png']);
  });
});
