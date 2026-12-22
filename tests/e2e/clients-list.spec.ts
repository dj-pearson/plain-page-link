/**
 * US-713 and US-681, in a real browser: an agent with 2,500 clients finds the
 * last of them by search and by scrolling, and merges two records of one
 * person on a phone. Supabase is intercepted, and answers like the real one: at
 * most 1,000 rows to a request, with the total in content-range when asked.
 */
import { readFileSync } from 'node:fs';
import { test, expect, type Page, type Route } from '@playwright/test';

const USER = { id: '00000000-0000-4000-8000-000000000713', email: 'e2e-clients@example.com' };
const TOTAL = 2500;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const clients = Array.from({ length: TOTAL }, (_, i) => ({
  id: id(i),
  user_id: USER.id,
  lead_id: null,
  first_name: 'Client',
  last_name: `Number${String(i).padStart(4, '0')}`,
  encrypted_email: 'cipher',
  encrypted_phone: null,
  relationship: i === 0 ? 'past_client' : 'sphere',
  preferred_contact: null,
  address: i === 0 ? null : '1200 South Congress Avenue Apartment 14',
  city: i === 0 ? 'Austin' : 'Round Rock',
  state: 'TX',
  zip_code: null,
  occupation: null,
  employer: null,
  referred_by: null,
  source: null,
  household: [],
  interests: [],
  tags: [],
  notes: null,
  touch_frequency_days: null,
  last_contacted_at: null,
  next_touch_at: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}));

const json = (body: unknown, headers: Record<string, string> = {}) => ({
  contentType: 'application/json',
  headers: {
    'access-control-allow-origin': '*',
    'access-control-expose-headers': 'content-range',
    ...headers,
  },
  body: JSON.stringify(body),
});

function contactsRoute(route: Route) {
  const request = route.request();
  const params = new URL(request.url()).searchParams;
  const one = params.get('id')?.replace('eq.', '');
  if (one) {
    return route.fulfill(json(clients.filter((c) => c.id === one)));
  }
  if (params.has('referred_by_contact_id')) return route.fulfill(json([]));
  const from = Number(params.get('offset') ?? 0);
  const rows = clients.slice(from, from + Math.min(1000, Number(params.get('limit') ?? 1000)));
  const total = /count=exact/.test(request.headers().prefer ?? '') ? String(TOTAL) : '*';
  return route.fulfill(
    json(rows, { 'content-range': `${from}-${from + rows.length - 1}/${total}` })
  );
}

async function setUp(page: Page, merges: unknown[]) {
  const session = {
    access_token: 'fake-access-token',
    refresh_token: 'fake-refresh-token',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: {
      id: USER.id,
      aud: 'authenticated',
      role: 'authenticated',
      email: USER.email,
      app_metadata: { provider: 'email' },
      user_metadata: {},
      created_at: new Date(0).toISOString(),
    },
  };
  await page.addInitScript((s) => {
    window.localStorage.setItem(
      `sb-${window.location.hostname.split('.')[0]}-auth-token`,
      JSON.stringify(s)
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
  }, session);

  await page.route('**/rest/v1/**', (route) => route.fulfill(json([])));
  await page.route('**/rest/v1/contacts?**', contactsRoute);
  await page.route('**/rest/v1/rpc/get_own_profile**', (route) =>
    route.fulfill(
      json({
        id: USER.id,
        username: 'e2eclients',
        full_name: 'E2E Clients',
        is_published: true,
        onboarding_completed_at: new Date(0).toISOString(),
      })
    )
  );
  await page.route('**/rest/v1/rpc/get_plan_usage**', (route) =>
    route.fulfill(
      json({
        plan_name: 'professional',
        features: {},
        limits: { contacts: TOTAL },
        usage: { contacts: TOTAL },
      })
    )
  );
  await page.route('**/rest/v1/rpc/merge_contacts**', (route) => {
    merges.push(route.request().postDataJSON());
    return route.fulfill(json({ opted_out: false }));
  });
  await page.route('**/auth/v1/**', (route) => route.fulfill(json(session.user)));
  await page.route('**/functions/v1/**', (route) =>
    route.fulfill(json({ success: true, data: {} }))
  );
  await page.route('**/functions/v1/pii-crypto', (route) => {
    const body = route.request().postDataJSON() as { op: string; contactIds?: string[] };
    const data =
      body.op === 'decrypt_contacts'
        ? {
            contacts: (body.contactIds ?? []).map((c) => ({
              id: c,
              email: `client${Number(c.slice(-12))}.with.a.long.address@example-brokerage.com`,
              phone: null,
            })),
          }
        : body.op === 'match_contacts_for_details'
          ? {
              matches: [
                {
                  id: id(2499),
                  first_name: 'Client',
                  last_name: 'Number2499',
                  lead_id: null,
                  matched_on: 'email',
                },
              ],
              complete: true,
            }
          : { hashed: 0, failed: 0, complete: true };
    return route.fulfill(json({ success: true, data }));
  });
}

test('finds the last of 2,500 clients, and scrolls past the first 1,000', async ({ page }) => {
  await setUp(page, []);
  await page.goto('/dashboard/clients');
  await expect(page.getByText('2,500 clients')).toBeVisible();

  await page.getByLabel('Search').fill('number2499');
  await expect(page.getByText('Showing 1 of 2,500')).toBeVisible();
  await expect(page.getByRole('button', { name: /Client Number2499/ })).toBeVisible();

  await page.getByLabel('Search').fill('');
  await expect(page.getByText('2,500 clients')).toBeVisible();
  // Scroll the way a wheel does, past the 1,000 rows one response can hold.
  const rows = await page.evaluate(async () => {
    const list = () => document.querySelector('ul[aria-label="Clients"]');
    const start = performance.now();
    while ((list()?.children.length ?? 0) <= 1000 && performance.now() - start < 40_000) {
      list()?.lastElementChild?.scrollIntoView();
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return [...(list()?.children ?? [])].map((row) => row.querySelector('span')?.textContent);
  });
  expect(rows.length).toBeGreaterThan(1000);
  expect(rows).toEqual(clients.slice(0, rows.length).map((c) => `${c.first_name} ${c.last_name}`));
});

test('finds a client by phone number, and exports the list, on a phone (US-722)', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setUp(page, []);
  await page.goto('/dashboard/clients');
  await expect(page.getByText('2,500 clients')).toBeVisible();

  await page.getByLabel('Search').fill('555-01');
  await expect(page.getByText(/type the whole phone number/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('1-part.png'), animations: 'disabled' });
  await page.getByLabel('Search').fill('(512) 555-0142');
  await expect(page.getByRole('button', { name: /Client Number2499/ })).toBeVisible();
  await expect(page.getByText('Showing 1 of 2,500')).toBeVisible();

  await page.getByLabel('Search').fill('');
  await expect(page.getByText('2,500 clients')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export' }).click();
  const file = await (await download).path();
  const lines = readFileSync(file, 'utf8').trim().split('\r\n');
  expect(lines).toHaveLength(TOTAL + 1);
  expect(lines[TOTAL]).toContain('client2499.with.a.long.address@example-brokerage.com');
});

test('merges two records of one person on a phone', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const merges: unknown[] = [];
  await setUp(page, merges);
  await page.goto(`/dashboard/clients?client=${id(0)}`);

  const step = async (name: string) => {
    const overflow = await page.evaluate(() =>
      [...document.querySelectorAll('[role="dialog"]')].map((d) => d.scrollWidth - d.clientWidth)
    );
    expect(Math.max(...overflow), `${name}: dialog overflow`).toBeLessThanOrEqual(0);
    await page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: 'disabled' });
  };

  await page.getByRole('button', { name: 'Merge' }).click();
  const dialog = page.getByRole('dialog', { name: /Merge another record/ });
  await expect(dialog.getByText('Same email or phone number')).toBeVisible();
  await step('1-choose');

  await dialog.getByRole('button', { name: 'Client Number2499' }).first().click();
  await dialog.getByLabel(/client2499\.with/).check();
  await step('2-compare');
  await dialog.getByRole('button', { name: 'Merge and delete the other' }).scrollIntoViewIfNeeded();
  await step('3-confirm');

  await dialog.getByRole('button', { name: 'Merge and delete the other' }).click();
  await expect(dialog).toBeHidden();
  expect(merges).toEqual([{ p_keep_id: id(0), p_remove_id: id(2499), p_take: ['email'] }]);
});

// US-716: a dialog switches off everything outside it and closes when that is
// tapped, so the Undo of a toast shown over it needs both let through.
test('logs an email to a client from their record, and undoes it there', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setUp(page, []);
  const writes: string[] = [];
  await page.route('**/rest/v1/contact_interactions?**', (route) => {
    const method = route.request().method();
    if (method === 'GET') return route.fulfill(json([]));
    writes.push(method);
    return route.fulfill(json({ id: id(1), occurred_at: '2026-06-01T10:00:00+00:00' }));
  });
  await page.goto(`/dashboard/clients?client=${id(0)}`);
  const dialog = page.getByRole('dialog', { name: 'Client Number0000' });
  await dialog.getByRole('link', { name: 'Email', exact: true }).click();
  await expect(page.getByText('Email logged for Client Number0000')).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText("Removed from Client Number0000's activity")).toBeVisible();
  await expect(dialog).toBeVisible();
  expect(writes).toEqual(['POST', 'DELETE']);
});
