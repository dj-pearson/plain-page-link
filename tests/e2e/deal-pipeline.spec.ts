/**
 * US-704: an agent starts a deal with one of their clients on a phone, moves it
 * a stage, and sees it put back when a move is not saved. Then the same deals
 * as columns on a wide screen.
 *
 * Supabase is intercepted, so this needs no backend. The mock keeps the rows it
 * is sent, and writes stage history as the database trigger does. Screenshots
 * go to the test's output directory.
 */
import { test, expect, type Page } from '@playwright/test';
import { mockOwnProfile } from '../support/profilePage';

const USER = { id: '00000000-0000-4000-8000-000000000704', email: 'e2e-deals@example.com' };
type Row = Record<string, unknown> & { id: string };

const CONTACTS: Row[] = [
  { id: 'c-1', first_name: 'Dana', last_name: 'Lee', relationship: 'active_buyer', city: 'Austin' },
  { id: 'c-2', first_name: 'Sam', last_name: 'Poe', relationship: 'active_seller', city: null },
].map((c) => ({ ...c, household: [], tags: [], interests: [] }));

const deal = (over: Partial<Row>): Row => ({
  id: crypto.randomUUID(),
  user_id: USER.id,
  contact_id: 'c-1',
  lead_id: null,
  listing_id: null,
  side: 'buy',
  stage: 'consultation',
  status: 'open',
  property_address: null,
  expected_price: null,
  commission_type: null,
  commission_value: null,
  expected_close_date: null,
  notes: null,
  stage_changed_at: new Date(0).toISOString(),
  ...over,
});

async function setUp(page: Page, deals: Row[]) {
  const state = {
    deals,
    history: [] as Row[],
    failUpdates: false,
    inserted: [] as Row[],
    tasks: [] as Row[],
  };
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
  await page.route('**/rest/v1/**', (route) => route.fulfill(json([])));
  await page.route('**/auth/v1/**', (route) => route.fulfill(json(user)));
  await page.route('**/functions/v1/**', (route) => route.fulfill(json({ success: true })));
  await mockOwnProfile(page, () => ({
    id: USER.id,
    username: 'e2edeals',
    full_name: 'E2E Deals',
    is_published: true,
    onboarding_completed_at: new Date(0).toISOString(),
  }));
  await page.route('**/rest/v1/contacts?**', (route) => route.fulfill(json(CONTACTS)));
  await page.route('**/rest/v1/lead_activities?**', (route) => {
    const { searchParams } = new URL(route.request().url());
    const id = searchParams.get('id')?.replace('eq.', '');
    if (route.request().method() === 'DELETE') {
      state.tasks = state.tasks.filter((t) => t.id !== id);
      return route.fulfill({ status: 204, body: '' });
    }
    const open = searchParams.get('task_completed_at') === 'is.null';
    return route.fulfill(json(state.tasks.filter((t) => !open || !t.task_completed_at)));
  });
  await page.route('**/rest/v1/rpc/add_deal_task', (route) => {
    const sent = route.request().postDataJSON() as Record<string, string>;
    const task = {
      id: crypto.randomUUID(),
      deal_id: sent.p_deal_id,
      deal_task: null,
      title: sent.p_title,
      task_due_date: sent.p_due_at,
      task_completed_at: null,
    };
    state.tasks.push(task);
    return route.fulfill(json(task.id));
  });
  await page.route('**/rest/v1/rpc/complete_deal_task', (route) => {
    const { p_task_id } = route.request().postDataJSON() as { p_task_id: string };
    const task = state.tasks.find((t) => t.id === p_task_id);
    if (task) task.task_completed_at = new Date().toISOString();
    return route.fulfill(json(!!task));
  });
  await page.route('**/rest/v1/deal_stage_history?**', (route) =>
    route.fulfill(json([...state.history].reverse()))
  );

  const record = (d: Row, from: unknown) =>
    state.history.push({
      id: crypto.randomUUID(),
      deal_id: d.id,
      from_stage: from,
      to_stage: d.stage,
      from_status: from ? 'open' : null,
      to_status: 'open',
      changed_at: new Date().toISOString(),
    });
  await page.route('**/rest/v1/deals**', (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      const sent = request.postDataJSON() as Row;
      state.inserted.push(sent);
      const row = deal(sent);
      state.deals.push(row);
      record(row, null);
      return route.fulfill({ status: 201, body: '' });
    }
    if (request.method() === 'PATCH') {
      if (state.failUpdates) return route.fulfill(json({ message: 'unavailable' }, 503));
      const id = new URL(request.url()).searchParams.get('id')?.replace('eq.', '');
      const row = state.deals.find((d) => d.id === id)!;
      const from = row.stage;
      Object.assign(row, request.postDataJSON());
      if (row.stage !== from) record(row, from);
      return route.fulfill(json([{ id }]));
    }
    const status = new URL(request.url()).searchParams.get('status') ?? 'eq.open';
    return route.fulfill(
      json(
        state.deals
          .filter((d) => status.includes(d.status as string))
          .map((d) => ({ ...d, contacts: CONTACTS.find((c) => c.id === d.contact_id) }))
      )
    );
  });
  return state;
}

async function shot(page: Page, path: string) {
  const overflow = await page.evaluate(() => {
    const d = document.querySelector('[role="dialog"]');
    return Math.max(
      document.documentElement.scrollWidth - window.innerWidth,
      d ? d.scrollWidth - d.clientWidth : 0
    );
  });
  expect(overflow, 'nothing may push the page or the dialog sideways').toBeLessThanOrEqual(0);
  await page.screenshot({ path, animations: 'disabled', fullPage: true });
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('starts a deal, moves it, and puts it back when a move is not saved', async ({
    page,
  }, testInfo) => {
    const state = await setUp(page, []);
    await page.goto('/dashboard/pipeline');
    const first = page.getByRole('button', { name: 'Start your first deal' });
    await expect(first).toBeVisible();
    await shot(page, testInfo.outputPath('1-empty.png'));

    await first.tap();
    const dialog = page.getByRole('dialog', { name: 'Start a deal' });
    await dialog.getByLabel('Client', { exact: true }).fill('dan');
    await dialog.getByRole('button', { name: /Dana Lee/ }).tap();
    await dialog.getByLabel('Expected price ($)').fill('$450,000');
    await dialog.getByLabel('Commission').tap();
    await page.getByRole('option', { name: 'Percent of the price' }).tap();
    await dialog.getByLabel('Percent (%)').fill('2.5');
    await expect(dialog.getByText('$11,250 at the expected price')).toBeVisible();
    await shot(page, testInfo.outputPath('2-form.png'));
    await dialog.getByRole('button', { name: 'Start the deal' }).tap();

    await expect(dialog).toBeHidden();
    expect(state.inserted).toHaveLength(1);
    expect(state.inserted[0]).toMatchObject({
      contact_id: 'c-1',
      side: 'buy',
      stage: 'consultation',
      expected_price: 450000,
      commission_type: 'percent',
      commission_value: 2.5,
    });

    const picker = page.getByRole('combobox', { name: 'Stage for Dana Lee' });
    expect((await picker.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await picker.tap();
    await page.getByRole('option', { name: 'Touring homes' }).tap();
    const touring = page.getByRole('region', { name: /Touring homes/ });
    await expect(touring.getByText('Dana Lee')).toBeVisible();
    await expect(picker).toBeFocused();
    expect(state.deals[0].stage).toBe('touring');
    await shot(page, testInfo.outputPath('3-moved.png'));

    state.failUpdates = true;
    await picker.tap();
    await page.getByRole('option', { name: 'Making offers' }).tap();
    await expect(
      page.getByText('Dana Lee was not moved and is back in Touring homes.')
    ).toBeVisible();
    await expect(touring.getByText('Dana Lee')).toBeVisible();

    await page.getByRole('button', { name: 'Open deal with Dana Lee' }).tap();
    const detail = page.getByRole('dialog', { name: 'Dana Lee' });
    await expect(detail.getByText('Moved to Touring homes')).toBeVisible();
    await expect(detail.getByText('Started in Getting started')).toBeVisible();
    await shot(page, testInfo.outputPath('4-detail.png'));
  });
});

test.describe('where the deals stand (US-718)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('from the dashboard to a quiet deal, and a task on it', async ({ page }, testInfo) => {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    await setUp(page, [
      deal({ side: 'sell', stage: 'on_market', contact_id: 'c-2' }),
      deal({
        stage: 'under_contract',
        expected_close_date: today,
        stage_changed_at: now.toISOString(),
      }),
      deal({ status: 'won', final_price: 512000, actual_close_date: today }),
    ]);
    await page.goto('/dashboard');
    await expect(page.getByRole('link', { name: '$512,000 in sales' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Dana Lee Under contract/ })).toBeVisible();
    const quiet = page.getByRole('link', { name: /Sam Poe On the market/ });
    await quiet.scrollIntoViewIfNeeded();
    await shot(page, testInfo.outputPath('1-overview.png'));

    await page.getByRole('link', { name: '$512,000 in sales' }).tap();
    await expect(page.getByText(/^Bought .* for \$512,000$/)).toBeVisible();
    await page.goBack();

    await quiet.tap();
    const dialog = page.getByRole('dialog', { name: 'Sam Poe' });
    await dialog.getByLabel('New task').fill('Order the appraisal');
    await dialog.getByRole('button', { name: 'Add task' }).tap();
    await expect(dialog.getByText('Order the appraisal')).toBeVisible();
    await shot(page, testInfo.outputPath('2-task.png'));
    await dialog.getByRole('button', { name: 'Close', exact: true }).tap();
    await expect(page.getByText(/Next: Order the appraisal, due/)).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Sellers (1)' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await shot(page, testInfo.outputPath('3-card.png'));

    await page.getByRole('button', { name: 'Open deal with Sam Poe' }).tap();
    await dialog.getByRole('button', { name: 'Mark "Order the appraisal" done' }).tap();
    await expect(dialog.getByText(/^Done /)).toBeVisible();
    await dialog.getByRole('button', { name: 'Remove "Order the appraisal"' }).tap();
    await expect(dialog.getByText('Order the appraisal')).toBeHidden();
  });
});

test.describe('on a wide screen', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('shows every stage as a column and moves a deal by keyboard', async ({ page }, testInfo) => {
    await setUp(page, [
      deal({ expected_price: 450000, commission_type: 'percent', commission_value: 2.5 }),
      deal({
        contact_id: 'c-2',
        stage: 'under_contract',
        property_address: '1200 West Riverside Drive, Unit 14B, Austin',
        expected_price: 1250000,
        expected_close_date: '2099-03-14',
      }),
      deal({ side: 'sell', contact_id: 'c-2', stage: 'on_market' }),
    ]);
    await page.goto('/dashboard/pipeline');
    const columns = page.getByRole('region', { name: /deals?$/ });
    await expect(columns).toHaveCount(5);
    const tops = await columns.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
    expect(new Set(tops).size, 'the columns sit side by side').toBe(1);
    await shot(page, testInfo.outputPath('1-columns.png'));

    await page.getByRole('combobox', { name: 'Stage for Dana Lee' }).focus();
    await page.keyboard.press('Enter');
    // Keys sent before the list has the focus go to the closed picker.
    await expect(page.getByRole('option', { selected: true })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('option', { name: 'Touring homes' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('region', { name: /Touring homes/ }).getByText('Dana Lee')
    ).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Stage for Dana Lee' })).toBeFocused();

    await page.getByRole('tab', { name: 'Sellers (1)' }).click();
    await expect(page.getByRole('region', { name: /On the market/ })).toContainText('Sam Poe');
  });
});
