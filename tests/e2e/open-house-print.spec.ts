/**
 * US-720: the flyer and the sign come out as one clean page each, the page's QR
 * code downloads as an image, an open house starts from its listing, and the
 * public card says when the next one is.
 *
 * Supabase is intercepted, so this needs no backend. Screenshots and the PDFs
 * go to the test's output directory.
 */
import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { mockOwnProfile } from '../support/profilePage';

const USER = { id: '00000000-0000-4000-8000-000000000720', email: 'e2e-print@example.com' };
const LISTING = {
  id: '00000000-0000-4000-8000-0000000000a1',
  user_id: USER.id,
  address: '1842 Barton Hills Drive',
  city: 'Austin',
  state: 'TX',
  zip_code: '78704',
  price: '$1,250,000',
  status: 'active',
  bedrooms: 4,
  bathrooms: 3.5,
  square_feet: 2860,
  photos: ['https://images.example.com/house.svg'],
  image: null,
  is_featured: false,
  sort_order: 0,
  created_at: new Date(0).toISOString(),
};
const PROFILE = {
  id: USER.id,
  username: 'e2eprint',
  full_name: 'Maria Delgado-Whitfield',
  title: 'REALTOR',
  brokerage_name: 'Barton Creek Realty Group',
  license_number: '0712345',
  license_state: 'TX',
  phone: '(512) 555-0142',
  is_published: true,
  onboarding_completed_at: new Date(0).toISOString(),
};
const OPEN_HOUSE = {
  id: '00000000-0000-4000-8000-0000000000b1',
  user_id: USER.id,
  listing_id: LISTING.id,
  starts_at: '2099-11-14T19:00:00Z',
  ends_at: '2099-11-14T21:00:00Z',
  status: 'scheduled',
  is_public: true,
  public_notes: 'Park on Barton Hills or in the drive. Shoes off, please.',
  private_notes: 'LOCKBOX 4471',
};
const HOUSE = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="1600" height="1000" fill="#b7cbd6"/><rect y="720" width="1600" height="280" fill="#7d8f63"/><rect x="450" y="380" width="700" height="380" fill="#e9e1d2"/><path d="M400 400 800 160l400 240z" fill="#5c4a42"/><rect x="740" y="560" width="120" height="200" fill="#5c2f28"/></svg>`;

async function setUp(page: Page) {
  const user = {
    id: USER.id,
    aud: 'authenticated',
    role: 'authenticated',
    email: USER.email,
    app_metadata: { provider: 'email' },
    user_metadata: {},
    created_at: new Date(0).toISOString(),
  };
  await page.addInitScript(
    (session) => {
      window.localStorage.setItem(
        `sb-${window.location.hostname.split('.')[0]}-auth-token`,
        JSON.stringify(session)
      );
      window.localStorage.setItem(
        'cookie_consent_v1',
        JSON.stringify({
          version: 1,
          timestamp: new Date(0).toISOString(),
          necessary: true,
          analytics: false,
          preferences: false,
        })
      );
    },
    {
      access_token: 'fake-access-token',
      refresh_token: 'fake-refresh-token',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user,
    }
  );
  const json = (body: unknown) => ({
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
  await page.route('https://images.example.com/**', (route) =>
    route.fulfill({ contentType: 'image/svg+xml', body: HOUSE })
  );
  await page.route('**/rest/v1/**', (route) => route.fulfill(json([])));
  await page.route('**/auth/v1/**', (route) => route.fulfill(json(user)));
  await page.route('**/functions/v1/**', (route) => {
    const body = route.request().postData() ?? '';
    return route.fulfill(
      json(body.includes('decrypt_profile') ? { phone: PROFILE.phone } : { success: true })
    );
  });
  await mockOwnProfile(page, () => PROFILE);
  await page.route('**/rest/v1/profiles?**timezone**', (route) =>
    route.fulfill(json({ timezone: 'America/Chicago' }))
  );
  await page.route('**/rest/v1/listings?**', (route) => route.fulfill(json([LISTING])));
  await page.route('**/rest/v1/open_houses?**', (route) =>
    route.fulfill(json([{ ...OPEN_HOUSE, listings: LISTING }]))
  );
  const open = [{ ...OPEN_HOUSE, private_notes: undefined, time_zone: 'America/Chicago' }];
  await page.route('**/rest/v1/rpc/get_public_profile_page**', async (route) => {
    await route.fulfill(
      json({
        profile: PROFILE,
        listings: [LISTING],
        testimonials: [],
        links: [],
        settings: null,
        responseHours: null,
        customPage: null,
        showsBranding: true,
        customCss: null,
        openHouses: open,
      })
    );
  });
}

/** Every part of the sheet holds its own content: nothing cut off, nothing run into. */
async function expectNothingCutOff(page: Page) {
  const cut = await page
    .getByRole('article')
    .evaluate((el) =>
      [el, ...el.querySelectorAll('div')].some((d) => d.scrollHeight > d.clientHeight + 1)
    );
  expect(cut, 'nothing on the sheet may be cut off').toBe(false);
}

async function shot(page: Page, path: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth
  );
  expect(overflow, 'nothing may push the page sideways').toBeLessThanOrEqual(0);
  await page.screenshot({ path, animations: 'disabled' });
}

for (const width of [390, 1280]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, timezoneId: 'America/Chicago' });

    test('prints a flyer and a sign, one page each', async ({ page }, testInfo) => {
      await setUp(page);
      await page.goto('/dashboard/open-houses');
      await page.getByRole('button', { name: 'Show QR' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await shot(page, testInfo.outputPath('1-sign-in-qr.png'));
      await page.getByRole('link', { name: 'Print a sign with this code' }).click();

      const sheet = page.getByRole('article');
      for (const kind of ['sign', 'flyer'] as const) {
        const tab = kind === 'sign' ? 'Sign' : 'Flyer';
        await page
          .getByRole('group', { name: 'What to print' })
          .getByRole('button', { name: tab })
          .click();
        await expect(sheet.getByText('Maria Delgado-Whitfield')).toBeVisible();
        await expect(sheet.getByText('License #0712345 (TX)')).toBeVisible();
        await expect(sheet.getByText(/1:00–3:00 PM/)).toBeVisible();
        await expect(page.getByText('LOCKBOX')).toHaveCount(0);
        // Nothing on the sheet is cut off at its edge.
        await expectNothingCutOff(page);
        await page.waitForLoadState('networkidle');
        await shot(page, testInfo.outputPath(`2-${kind}.png`));

        // The sheet fills the paper: at print it starts at the corner and is as
        // wide as the page. Anything wider makes the browser shrink all of it.
        await page.setViewportSize({ width: 816, height: 1056 });
        await page.emulateMedia({ media: 'print' });
        expect(await sheet.boundingBox()).toMatchObject({ x: 0, y: 0, width: 816 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(816);
        await page.emulateMedia({ media: null });
        await page.setViewportSize({ width, height: 900 });

        const pdf = await page.pdf({
          path: testInfo.outputPath(`${kind}.pdf`),
          preferCSSPageSize: true,
          printBackground: true,
        });
        expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g)).toHaveLength(1);
      }
    });

    test('downloads the QR code for the page', async ({ page }, testInfo) => {
      await setUp(page);
      await page.goto('/dashboard/listings');
      await page.getByRole('button', { name: 'QR code for your page' }).click();
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Download image' }).click();
      const saved = await download;
      expect(saved.suggestedFilename()).toBe('e2eprint-qr-code.png');
      const path = testInfo.outputPath('page-qr.png');
      await saved.saveAs(path);
      const png = readFileSync(path);
      expect(png.subarray(1, 4).toString()).toBe('PNG');
      expect(png.readUInt32BE(16)).toBeGreaterThanOrEqual(1200);
      await shot(page, testInfo.outputPath('3-page-qr.png'));
    });

    test('schedules from the listing, and says so on the public card', async ({
      page,
    }, testInfo) => {
      await setUp(page);
      await page.goto('/dashboard/listings');
      const schedule = page.getByRole('button', {
        name: `Schedule open house at ${LISTING.address}`,
      });
      await schedule.scrollIntoViewIfNeeded();
      await shot(page, testInfo.outputPath('4-listings.png'));
      await schedule.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('combobox', { name: 'Listing' })).toContainText(
        LISTING.address
      );
      await shot(page, testInfo.outputPath('5-schedule.png'));

      await page.goto(`/${PROFILE.username}`);
      const badge = page.getByText(/Open house Sat, Nov 14, 2099 · 1:00–3:00 PM/);
      await badge.first().scrollIntoViewIfNeeded();
      await expect(badge.first()).toBeVisible();
      await shot(page, testInfo.outputPath('6-public-card.png'));
    });
  });
}

test('fits the longest details on both sheets', async ({ page }, testInfo) => {
  await setUp(page);
  await mockOwnProfile(page, () => ({
    ...PROFILE,
    title: 'Associate Broker, Certified Luxury Home Marketing Specialist',
    brokerage_name: 'Christopherson, Delacroix and Montgomery Real Estate Partners LLC',
    avatar_url: 'https://images.example.com/face.svg',
    brokerage_logo: 'https://images.example.com/logo.svg',
  }));
  const listings = {
    ...LISTING,
    address: '12845 Northwest Old Fredericksburg Crossing Boulevard, Building 14, Unit 2204',
  };
  await page.route('**/rest/v1/open_houses?**', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify([
        {
          ...OPEN_HOUSE,
          starts_at: '2099-09-23T16:30:00Z',
          ends_at: '2099-09-23T19:30:00Z',
          public_notes: OPEN_HOUSE.public_notes.repeat(12),
          listings,
        },
      ]),
    })
  );
  for (const kind of ['flyer', 'sign']) {
    await page.goto(`/dashboard/open-houses/${OPEN_HOUSE.id}/print?sheet=${kind}`);
    await expect(page.getByRole('article').getByText('Equal Housing Opportunity')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.getByRole('article').screenshot({ path: testInfo.outputPath(`long-${kind}.png`) });
    await expectNothingCutOff(page);
  }
});
