/**
 * US-725: an agent books an appointment from the dashboard on a phone, changes
 * it, marks it done and finds it on the client; and the same on a wide screen.
 *
 * Supabase is intercepted, so this needs no backend. Screenshots go to the
 * test's output directory.
 */
import { test, expect, type Page } from '@playwright/test';
import { mockOwnProfile } from '../support/profilePage';

const USER = { id: '00000000-0000-4000-8000-000000000725', email: 'e2e-appts@example.com' };
type Row = Record<string, unknown> & { id: string };

const CONTACT: Row = {
  id: 'c-1',
  user_id: USER.id,
  first_name: 'Dana',
  last_name: 'Lee-Montgomery',
  relationship: 'active_buyer',
  city: 'Austin',
  household: [],
  tags: [],
  interests: [],
  lead_id: null,
};
const LEAD: Row = {
  id: 'l-1',
  user_id: USER.id,
  name: 'Sam Poe',
  lead_type: 'buyer',
  status: 'new',
  listing_id: null,
  property_address: '9 Oak Ave, Austin',
  created_at: new Date(0).toISOString(),
};

async function setUp(page: Page, tableExists = true) {
  const state = { appointments: [] as Row[], asked: [] as Record<string, unknown>[] };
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
  const json = (body: unknown, status = 200) => ({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
  const wantsOne = (accept: string | undefined) => !!accept?.includes('vnd.pgrst.object');

  await page.route('**/rest/v1/**', (route) => route.fulfill(json([])));
  await page.route('**/auth/v1/**', (route) => route.fulfill(json(user)));
  await page.route('**/functions/v1/**', (route) => route.fulfill(json({ success: true })));
  await page.route('**/appointment-email**', (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    const body = route.request().postDataJSON() as Row;
    state.asked.push(body);
    return route.fulfill(
      json({
        success: true,
        ...(body.action === 'send'
          ? { status: 'sent', duplicate: false }
          : body.lead_id
            ? {
                status: 'refused',
                reason: 'recipient_no_email',
                message: 'This client has no email address we can use.',
              }
            : { status: 'allowed' }),
      })
    );
  });
  await mockOwnProfile(page, () => ({
    id: USER.id,
    username: 'e2eappts',
    full_name: 'E2E Appointments',
    is_published: true,
    timezone: 'America/Chicago',
    onboarding_completed_at: new Date(0).toISOString(),
  }));
  await page.route('**/rest/v1/contacts?**', (route) =>
    route.fulfill(json(wantsOne(route.request().headers().accept) ? CONTACT : [CONTACT]))
  );
  await page.route('**/rest/v1/leads?**', (route) =>
    route.fulfill(json(wantsOne(route.request().headers().accept) ? LEAD : [LEAD]))
  );
  await page.route('**/rest/v1/appointments**', (route) => {
    if (!tableExists) {
      return route.fulfill(json({ code: 'PGRST205', message: 'Could not find the table' }, 404));
    }
    const request = route.request();
    const params = new URL(request.url()).searchParams;
    if (request.method() === 'POST') {
      const row = { status: 'scheduled', sequence: 0, ...(request.postDataJSON() as Row) };
      row.id = crypto.randomUUID();
      state.appointments.push(row);
      return route.fulfill(json({ id: row.id }, 201));
    }
    if (request.method() === 'PATCH') {
      const id = params.get('id')?.replace('eq.', '');
      Object.assign(state.appointments.find((a) => a.id === id)!, request.postDataJSON());
      return route.fulfill(json([{ id }]));
    }
    const only = params.get('contact_id')?.replace('eq.', '');
    const lead = params.get('lead_id')?.replace('eq.', '');
    return route.fulfill(
      json(
        state.appointments
          .filter((a) => (!only || a.contact_id === only) && (!lead || a.lead_id === lead))
          .map((a) => ({
            ...a,
            contacts: a.contact_id ? CONTACT : null,
            leads: a.lead_id ? LEAD : null,
          }))
      )
    );
  });
  return state;
}

async function shot(page: Page, path: string) {
  const overflow = await page.evaluate(() => {
    // The one on top: a form opens over the lead or client it was opened from.
    const d = [...document.querySelectorAll('[role="dialog"]')].pop();
    return Math.max(
      document.documentElement.scrollWidth - window.innerWidth,
      d ? d.scrollWidth - d.clientWidth : 0
    );
  });
  expect(overflow, 'nothing may push the page or the dialog sideways').toBeLessThanOrEqual(0);
  await page.screenshot({ path, animations: 'disabled', fullPage: true });
}

const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());

for (const [name, viewport] of [
  ['on a phone', { width: 390, height: 844 }],
  ['on a wide screen', { width: 1280, height: 800 }],
] as const) {
  test.describe(name, () => {
    test.use({ viewport });

    test('books one, changes it, marks it done and finds it on the client', async ({
      page,
    }, testInfo) => {
      const state = await setUp(page);
      await page.goto('/dashboard');
      await expect(page.getByText('Nothing booked today.')).toBeVisible();
      await page.getByRole('button', { name: 'Add appointment' }).click();

      const dialog = page.getByRole('dialog', { name: 'Add an appointment' });
      await dialog.getByLabel('Who with?').fill('dan');
      await dialog.getByRole('button', { name: /Dana Lee-Montgomery/ }).click();
      await dialog.getByLabel('Date').fill(today());
      await dialog.getByLabel('Starts').fill('09:00');
      await expect(dialog.getByLabel('Ends')).toHaveValue('10:00');
      await dialog.getByLabel('Where').fill('1200 West Riverside Drive, Unit 14B, Austin');
      await dialog.getByLabel('Private notes').fill('Lockbox 4417');
      await shot(page, testInfo.outputPath('1-form.png'));
      await dialog.getByRole('button', { name: 'Add appointment' }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByText('Showing with Dana Lee-Montgomery')).toBeVisible();
      await expect(page.getByText('9:00–10:00 AM')).toBeVisible();
      await shot(page, testInfo.outputPath('2-today.png'));

      await page.getByRole('button', { name: /^Change or cancel: Showing/ }).click();
      const change = page.getByRole('dialog', { name: 'Change appointment' });
      await change.getByLabel('Starts').fill('10:15');
      await expect(
        change.getByRole('checkbox', { name: 'Email Dana Lee-Montgomery the details' })
      ).not.toBeChecked();
      await shot(page, testInfo.outputPath('3-change.png'));
      await change.getByRole('button', { name: 'Save changes' }).click();
      await expect(page.getByText('10:15–11:15 AM')).toBeVisible();

      await page.getByRole('button', { name: /^Mark done: Showing/ }).click();
      await expect(page.getByRole('button', { name: /^Put back on the list/ })).toBeVisible();
      expect(state.appointments[0].status).toBe('completed');

      await page.goto('/dashboard/clients?client=c-1');
      const client = page.getByRole('dialog', { name: 'Dana Lee-Montgomery' });
      await expect(client.getByRole('region', { name: 'Appointments' })).toContainText('Done');
      await client.getByRole('button', { name: 'Add appointment' }).scrollIntoViewIfNeeded();
      await shot(page, testInfo.outputPath('4-client.png'));
    });

    test('emails the client only when ticked, for a new one and a cancelled one', async ({
      page,
    }, testInfo) => {
      const state = await setUp(page);
      const sends = () => state.asked.filter((b) => b.action === 'send');
      await page.goto('/dashboard/clients?client=c-1');
      const client = page.getByRole('dialog', { name: 'Dana Lee-Montgomery' });
      await client.getByRole('button', { name: 'Add appointment' }).click();
      const form = page.getByRole('dialog', { name: 'Add an appointment' });
      const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
      await form.getByLabel('Date').fill(day);
      await form.getByRole('checkbox', { name: /^Email Dana/ }).check();
      await shot(page, testInfo.outputPath('6-ticked.png'));
      await form.getByRole('button', { name: 'Add appointment' }).click();
      await expect(page.getByText(/Appointment added\. Dana .* was emailed\./)).toBeVisible();
      expect(sends()).toEqual([{ action: 'send', appointment_id: state.appointments[0].id }]);

      const calendar = client.getByRole('button', { name: /^Add to calendar: Showing/ });
      await calendar.scrollIntoViewIfNeeded();
      await calendar.click();
      await expect(page.getByRole('menuitem', { name: 'Google Calendar' })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath('7-calendar.png') });
      await page.keyboard.press('Escape');

      await client.getByRole('button', { name: /^Change or cancel: Showing/ }).click();
      const change = page.getByRole('dialog', { name: 'Change appointment' });
      await change.getByRole('button', { name: 'Cancel appointment' }).click();
      await expect(change.getByRole('checkbox', { name: /^Tell Dana/ })).not.toBeChecked();
      await change.getByRole('checkbox').check();
      await change.getByRole('button', { name: 'Yes, cancel it' }).scrollIntoViewIfNeeded();
      await shot(page, testInfo.outputPath('8-cancel.png'));
      await change.getByRole('button', { name: 'Yes, cancel it' }).click();
      await expect.poll(() => sends().length).toBe(2);
      expect(state.appointments[0].status).toBe('cancelled');
    });

    test('adds one from a lead, with the address filled in', async ({ page }, testInfo) => {
      const state = await setUp(page);
      await page.goto('/dashboard/leads?lead=l-1');
      const lead = page.getByRole('dialog', { name: 'Sam Poe' });
      await lead.getByRole('button', { name: 'Add appointment' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add an appointment' });
      await expect(dialog.getByText('With Sam Poe.')).toBeVisible();
      await expect(dialog.getByLabel('Where')).toHaveValue('9 Oak Ave, Austin');
      await expect(dialog.getByText('This client has no email address we can use.')).toBeVisible();
      await expect(
        dialog.getByRole('checkbox', { name: 'Email Sam Poe the details' })
      ).toBeDisabled();
      await dialog.getByRole('checkbox').scrollIntoViewIfNeeded();
      await shot(page, testInfo.outputPath('5-lead-form.png'));
      await dialog.getByRole('button', { name: 'Add appointment' }).click();
      await expect(lead.getByRole('region', { name: 'Appointments' })).toContainText('Showing');
      expect(state.appointments[0]).toMatchObject({ lead_id: 'l-1', contact_id: null });
      // The block itself, not the dialog: at 1280 the lead's follow-up form is
      // already a little wider than the dialog, with or without appointments.
      const block = lead.getByRole('region', { name: 'Appointments' });
      expect(await block.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
      await block.screenshot({ path: testInfo.outputPath('5-lead.png') });
    });
  });
}

test('on a database without appointments the dashboard is as it was', async ({ page }) => {
  await setUp(page, false);
  const asked = page.waitForResponse('**/rest/v1/appointments**');
  await page.goto('/dashboard');
  await asked;
  await expect(page.getByRole('heading', { name: /Quick actions/i })).toBeVisible();
  await expect(page.getByText(/appointments/i)).toHaveCount(0);
});
