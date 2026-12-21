/**
 * US-700: an agent with no clients brings their spreadsheet in, on a phone.
 *
 * The unit tests hold the parsing, the batches and the server's half; this
 * holds that the whole path is reachable and fits a 390px screen. Supabase and
 * the edge function are intercepted, so this needs no backend. Screenshots of
 * each step go to the test's output directory.
 */
import { test, expect, type Page } from '@playwright/test';

const USER = {
  id: '00000000-0000-4000-8000-000000000700',
  email: 'e2e-import@example.com',
};

const CSV = [
  'First Name,Last Name,Email,Mobile Phone,Date of Birth,Close Date,Groups,Address,Notes',
  'Dana,Lee,dana@example.com,(512) 555-0142,5/14/1980,8/20/2021,buyer;first home,"12 Oak St, Austin","Two kids, loves gardening"',
  'Sam,Poe,sam.poe.with.a.long.address@example-brokerage.com,512-555-0143,11/3,,sphere,,',
  'Ana,Ruiz,ana@example.com,,2/30/1980,,,,',
].join('\n');

interface SentBatch {
  relationship: string;
  rows: Record<string, unknown>[];
}

async function setUp(page: Page, sent: SentBatch[]) {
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

  const json = (body: unknown) => ({
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
  await page.route('**/rest/v1/**', (route) => route.fulfill(json([])));
  await page.route('**/rest/v1/rpc/get_own_profile**', (route) =>
    route.fulfill(
      json({
        id: USER.id,
        username: 'e2eimport',
        full_name: 'E2E Import',
        is_published: true,
        onboarding_completed_at: new Date(0).toISOString(),
      })
    )
  );
  await page.route('**/rest/v1/rpc/get_plan_usage**', (route) =>
    route.fulfill(
      json({ plan_name: 'free', features: {}, limits: { contacts: 50 }, usage: { contacts: 0 } })
    )
  );
  await page.route('**/auth/v1/**', (route) => route.fulfill(json(session.user)));
  await page.route('**/functions/v1/**', (route) =>
    route.fulfill(json({ success: true, data: {} }))
  );
  await page.route('**/functions/v1/import-contacts', (route) => {
    const body = route.request().postDataJSON() as SentBatch;
    sent.push(body);
    return route.fulfill(
      json({
        success: true,
        data: {
          status: 'done',
          results: body.rows.map((r) => ({ row: r.row, status: 'added' })),
        },
      })
    );
  });
}

test.use({ viewport: { width: 390, height: 844 } });

test('imports a spreadsheet of past clients on a phone', async ({ page }, testInfo) => {
  const sent: SentBatch[] = [];
  await setUp(page, sent);

  const dialog = page.getByRole('dialog');
  const step = async (name: string) => {
    // Nothing may push the page or the dialog sideways.
    const overflow = await page.evaluate(() => {
      const d = document.querySelector('[role="dialog"]');
      return {
        page: document.documentElement.scrollWidth - window.innerWidth,
        dialog: d ? d.scrollWidth - d.clientWidth : 0,
      };
    });
    expect(overflow.page, `${name}: page overflow`).toBeLessThanOrEqual(0);
    expect(overflow.dialog, `${name}: dialog overflow`).toBeLessThanOrEqual(0);
    await page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: 'disabled' });
  };

  await page.goto('/dashboard/clients');
  const lead = page.getByRole('button', { name: 'Import from a spreadsheet' });
  await expect(lead).toBeVisible();
  await step('1-empty');

  await lead.click();
  await expect(dialog.getByRole('button', { name: 'Choose a CSV file' })).toBeVisible();
  await step('2-upload');

  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download the template' }).click();
  expect((await download).suggestedFilename()).toBe('client-import-template.csv');

  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'past-clients.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(CSV),
  });
  await expect(dialog.getByLabel('Birthday')).toHaveValue('4');
  await expect(dialog.getByLabel('Closing date')).toHaveValue('5');
  await step('3-match');
  for (const box of await dialog.getByRole('combobox').all()) {
    expect((await box.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }

  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByText('2 people ready to import, 1 row with a problem')).toBeVisible();
  await expect(
    dialog.getByText(/Birthday May 14, 1980 · Home anniversary Aug 20, 2021/)
  ).toBeVisible();
  await step('4-review');

  await dialog.getByRole('button', { name: 'Import 2 people' }).click();
  await expect(dialog.getByText('2 people added')).toBeVisible();
  await step('5-done');

  expect(sent).toHaveLength(1);
  expect(sent[0].relationship).toBe('past_client');
  expect(sent[0].rows.map((r) => r.row)).toEqual([2, 3]);

  const rejects = page.waitForEvent('download');
  await dialog.getByRole('button', { name: /Download the 1 row not added/ }).click();
  expect((await rejects).suggestedFilename()).toBe('past-clients-not-added.csv');
});
