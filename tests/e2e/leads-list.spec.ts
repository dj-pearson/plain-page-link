/**
 * The Leads page in a real browser, signed in as a member of a team who holds
 * one lead of their own and one the team's owner assigned to them.
 *
 * Supabase is intercepted, so this needs no backend. The mock keeps the rows
 * and applies the filters it is sent the way PostgREST does, so a query scoped
 * to the wrong person changes nothing here either.
 */
import { test, expect, type Page } from '@playwright/test';
import { mockOwnProfile } from '../support/profilePage';

const ME = { id: '00000000-0000-4000-8000-000000000599', email: 'e2e-leads@example.com' };
const OWNER_ID = '00000000-0000-4000-8000-000000000001';
type Row = Record<string, unknown> & { id: string };

const lead = (over: Partial<Row>): Row => ({
  id: crypto.randomUUID(),
  user_id: ME.id,
  assigned_to: null,
  lead_type: 'buyer',
  name: 'Lead',
  message: 'Is this still available? We could come by on Saturday afternoon.',
  status: 'new',
  source: 'contact_form',
  form_data: null,
  created_at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
  updated_at: null,
  first_responded_at: null,
  contacted_at: null,
  closed_at: null,
  listing_id: null,
  property_address: '1200 West Riverside Drive, Building 4, Austin',
  is_sample: false,
  visitor_id: null,
  ...over,
});

/** One PostgREST condition; anything not modelled fails the test loudly. */
function matches(row: Row, column: string, condition: string): boolean {
  if (condition === 'is.null') return row[column] === null;
  const [, op, value] = /^(eq|in)\.(.*)$/.exec(condition) ?? [];
  if (op === 'eq') return String(row[column]) === value;
  if (op === 'in') {
    return value
      .slice(1, -1)
      .split(',')
      .map((v) => v.replace(/"/g, ''))
      .includes(String(row[column]));
  }
  throw new Error(`leads mock: unknown filter ${column}=${condition}`);
}

function filterRows(rows: Row[], url: URL): Row[] {
  const plain = [...url.searchParams].filter(
    ([key]) => !['select', 'order', 'limit', 'offset', 'columns', 'or'].includes(key)
  );
  const either = url.searchParams.get('or')?.slice(1, -1).split(',') ?? [];
  return rows.filter(
    (row) =>
      plain.every(([column, condition]) => matches(row, column, condition)) &&
      (either.length === 0 ||
        either.some((part) => {
          const dot = part.indexOf('.');
          return matches(row, part.slice(0, dot), part.slice(dot + 1));
        }))
  );
}

async function setUp(page: Page, leads: Row[]) {
  const state = { leads };
  const user = {
    id: ME.id,
    aud: 'authenticated',
    role: 'authenticated',
    email: ME.email,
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

  const json = (body: unknown, status = 200) => ({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
  await page.route('**/rest/v1/**', (route) => route.fulfill(json([])));
  await page.route('**/auth/v1/**', (route) => route.fulfill(json(user)));
  await page.route('**/functions/v1/**', (route) => route.fulfill(json({ success: true })));
  await page.route('**/functions/v1/pii-crypto**', (route) => {
    const { leadIds: ids = [] } = (route.request().postDataJSON() ?? {}) as {
      leadIds?: string[];
    };
    return route.fulfill(
      json({
        success: true,
        leads: ids.map((id) => ({
          id,
          email: 'a.very.long.address.for.a.phone@example.com',
          phone: '+1 512 555 0100',
        })),
      })
    );
  });
  await mockOwnProfile(page, () => ({
    id: ME.id,
    username: 'e2eleads',
    full_name: 'E2E Leads',
    is_published: true,
    onboarding_completed_at: new Date(0).toISOString(),
  }));
  await page.route('**/rest/v1/rpc/lead_stats**', (route) => {
    const byStatus: Record<string, number> = {};
    for (const l of state.leads) byStatus[String(l.status)] = (byStatus[String(l.status)] ?? 0) + 1;
    return route.fulfill(json({ total: state.leads.length, by_status: byStatus }));
  });
  await page.route('**/rest/v1/leads?**', (route) => {
    const request = route.request();
    const rows = filterRows(state.leads, new URL(request.url()));
    if (request.method() === 'PATCH') {
      for (const row of rows) Object.assign(row, request.postDataJSON());
      return route.fulfill(json(rows.map(({ id }) => ({ id }))));
    }
    return route.fulfill(json(rows));
  });
  return state;
}

const twoLeads = () => [
  lead({ id: 'mine', name: 'Olive Own' }),
  lead({ id: 'assigned', name: 'Theo Handed-Over', user_id: OWNER_ID, assigned_to: ME.id }),
];

// US-279: the toolbar used to push the whole page sideways on a phone.
test('the Leads page does not scroll sideways on a 375px phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await setUp(page, twoLeads());
  await page.goto('/dashboard/leads');
  await expect(page.getByRole('heading', { name: 'Theo Handed-Over' })).toBeVisible();

  const overflowing = () =>
    page.evaluate(() => {
      const width = document.documentElement.clientWidth;
      const toolbar = document.querySelector('[data-testid="leads-toolbar"]')!;
      const outside = [...toolbar.querySelectorAll('button, input')]
        .filter((el) => el.getBoundingClientRect().right > width + 0.5)
        .map((el) => el.getAttribute('aria-label') ?? el.textContent);
      // A main column that scrolls inside itself is the same thing to a thumb.
      const scrollers = [document.documentElement, ...document.querySelectorAll('main, main *')]
        .filter((el) => el.contains(toolbar) && el.scrollWidth > el.clientWidth + 1)
        .map((el) => `${el.tagName} ${el.scrollWidth}/${el.clientWidth}`);
      return { width, outside, scrollers };
    });
  expect(await overflowing()).toEqual({ width: 375, outside: [], scrollers: [] });

  // Selecting a lead adds the bulk bar, which has as many controls.
  await page.getByRole('button', { name: 'Select Olive Own' }).click();
  await expect(page.getByText('1 lead selected')).toBeVisible();
  expect(await overflowing()).toEqual({ width: 375, outside: [], scrollers: [] });
});

// US-599: the bulk update filtered on user_id alone, so for the lead assigned
// to this agent it changed nothing and still said it had.
test('a teammate’s bulk status change saves on the lead assigned to them', async ({ page }) => {
  const state = await setUp(page, twoLeads());
  await page.goto('/dashboard/leads');
  await page.getByRole('button', { name: 'Select Theo Handed-Over' }).click();
  await page.getByRole('combobox', { name: 'Update status of selected leads' }).click();
  await page.getByRole('option', { name: 'Contacted', exact: true }).click();

  await expect(page.getByText('1 lead set to Contacted.', { exact: true }).first()).toBeVisible();
  expect(state.leads.find((l) => l.id === 'assigned')).toMatchObject({
    status: 'contacted',
    user_id: OWNER_ID,
    assigned_to: ME.id,
  });
  // The lead that was not selected is left alone.
  expect(state.leads.find((l) => l.id === 'mine')).toMatchObject({ status: 'new' });

  // And it is what the page reads back.
  await page.reload();
  const pill = (name: string) =>
    page.getByRole('heading', { name }).locator('..').locator('[data-tone]');
  await expect(pill('Theo Handed-Over')).toHaveText('Contacted');
  await expect(pill('Olive Own')).toHaveText('New');
});

// US-743: the follow-up row was wider than the dialog, which then scrolled.
for (const width of [1280, 390]) {
  test(`a lead's details do not scroll sideways at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await setUp(page, twoLeads());
    await page.goto('/dashboard/leads?lead=mine');
    const dialog = page.getByRole('dialog', { name: 'Olive Own' });
    await expect(dialog.getByLabel('Add a follow-up')).toBeVisible();
    await dialog.getByRole('button', { name: 'Log a meeting' }).click();

    const sizes = await dialog.evaluate((el) => {
      const right = el.getBoundingClientRect().right;
      const outside = [...el.querySelectorAll('button, input, select, textarea, a')]
        .filter((control) => control.getBoundingClientRect().right > right + 0.5)
        .map((control) => control.getAttribute('aria-label') ?? control.textContent);
      return { extra: el.scrollWidth - el.clientWidth, outside };
    });
    expect(sizes).toEqual({ extra: 0, outside: [] });
  });
}
