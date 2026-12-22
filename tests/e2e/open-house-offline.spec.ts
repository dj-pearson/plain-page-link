/**
 * US-719: a visitor who signs in where there is no signal is not lost.
 *
 * Supabase and the edge functions are intercepted. While `signal` is false
 * every one of those requests fails the way a dropped connection does.
 */
import { test, expect, type Page } from '@playwright/test';
import { seedCookieConsent } from '../support/consent';

const ID = '22222222-2222-2222-2222-222222222222';
const AGENT = '11111111-1111-1111-1111-111111111111';

const openHouse = () => ({
  id: ID,
  user_id: AGENT,
  listing_id: '33333333-3333-3333-3333-333333333333',
  starts_at: new Date(Date.now() - 3_600_000).toISOString(),
  ends_at: new Date(Date.now() + 3_600_000).toISOString(),
  time_zone: 'America/Chicago',
  public_notes: null,
  address: '12 Elm St',
  city: 'Springfield',
  state: 'IL',
  zip_code: '62701',
  price: '450000',
  beds: 3,
  baths: 2,
  sqft: 1850,
  image: null,
  photos: [],
  agent_username: 'janedoe',
  agent_full_name: 'Jane Doe',
  agent_avatar_url: null,
  agent_title: null,
  agent_brokerage_name: 'Acme Realty',
});

async function openKiosk(page: Page) {
  const net = { signal: true, received: [] as Array<Record<string, unknown>> };
  await seedCookieConsent(page);
  await page.route('**/rest/v1/**', (route) => {
    if (!net.signal) return route.abort('internetdisconnected');
    const isOpenHouse = route.request().url().includes('get_public_open_house');
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(isOpenHouse ? [openHouse()] : []),
    });
  });
  await page.route('**/functions/v1/submit-lead', (route) => {
    if (!net.signal) return route.abort('internetdisconnected');
    net.received.push(route.request().postDataJSON());
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { lead_id: 'lead' } }),
    });
  });
  await page.goto(`/open-house/${ID}`);
  await expect(page.getByLabel(/^Name/)).toBeVisible();
  return net;
}

async function signIn(page: Page, name: string, email: string) {
  await page.getByLabel(/^Name/).fill(name);
  await page.getByLabel(/^Email \(/).fill(email);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByText(`Thanks for visiting, ${name.split(' ')[0]}!`)).toBeVisible();
  await page.getByRole('button', { name: 'Next visitor' }).click();
}

const heldOnDevice = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<unknown[]>((resolve, reject) => {
        const open = indexedDB.open('agentbio-open-house');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result
            .transaction('held-sign-ins')
            .objectStore('held-sign-ins')
            .getAll();
          all.onsuccess = () => {
            open.result.close();
            resolve(all.result);
          };
        };
      })
  );

test.use({ viewport: { width: 768, height: 1024 } });

test('sign-ins made offline are kept, survive a reload, and are sent once', async ({
  page,
  context,
}) => {
  const net = await openKiosk(page);
  net.signal = false;

  await signIn(page, 'Dana Rivers', 'dana@example.com');
  await signIn(page, 'Sam Roe', 'sam@example.com');

  const note = page.getByTestId('held-sign-ins');
  await expect(note).toHaveText(/^2 sign-ins are waiting/);
  expect(await heldOnDevice(page)).toHaveLength(2);
  // The next visitor sees a number and nobody's details.
  await expect(page.locator('body')).not.toContainText(/Dana|Sam|example\.com/);
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toMatch(
    /Dana|Sam|example\.com/
  );

  // The tablet is reloaded at the door; the open house is still there.
  await page.reload();
  await expect(page.getByRole('heading', { name: '12 Elm St' })).toBeVisible();
  await expect(note).toHaveText(/^2 sign-ins are waiting/);

  await context.setOffline(true);
  net.signal = true;
  expect(net.received).toHaveLength(0);
  await context.setOffline(false);

  await expect(note).toHaveCount(0);
  expect(net.received.map((r) => r.email)).toEqual(['dana@example.com', 'sam@example.com']);
  expect(net.received.every((r) => Number(r.held_ms) > 0)).toBe(true);
  expect(new Set(net.received.map((r) => r.submission_id)).size).toBe(2);
  expect(await heldOnDevice(page)).toEqual([]);

  await page.reload();
  await expect(page.getByRole('heading', { name: '12 Elm St' })).toBeVisible();
  await signIn(page, 'Lee Park', 'lee@example.com');
  expect(net.received).toHaveLength(3);
});

test('a sign-in the server refuses is not kept', async ({ page }) => {
  await openKiosk(page);
  await page.route('**/functions/v1/submit-lead', (route) =>
    route.fulfill({ status: 429, contentType: 'application/json', body: '{"error":"slow down"}' })
  );
  await page.getByLabel(/^Name/).fill('Dana Rivers');
  await page.getByLabel(/^Email \(/).fill('dana@example.com');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Please wait a moment');
  await expect(page.getByTestId('held-sign-ins')).toHaveCount(0);
});
