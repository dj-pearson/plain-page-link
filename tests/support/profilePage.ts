import type { Page } from '@playwright/test';

/** What get_public_profile_page serves for one published agent. */
interface PublicPageFixture {
  profile: { id: string; username: string } & Record<string, unknown>;
  listings?: Array<{ status: string } & Record<string, unknown>>;
  /** `null` is an agent with no user_settings row. */
  settings?: Record<string, unknown> | null;
  customPage?: Record<string, unknown> | null;
}

const VISIBLE_STATUSES = ['active', 'pending', 'under_contract', 'sold'];

/**
 * Answers the one request /:username makes (US-329). The specs used to mock
 * only the table reads it replaced, so the catch-all's `[]` reached the page
 * and every public-profile spec rendered "This page isn't available" (US-697).
 *
 * Mirrors the SQL where a spec could notice: NULL for an unknown username, the
 * status filter, and open houses only while listings are shown. Register it
 * after the /rest/v1 catch-all; Playwright prefers the later route.
 */
export async function mockPublicProfilePage(page: Page, fixture: PublicPageFixture) {
  const { profile, listings = [], settings = null, customPage = null } = fixture;

  await page.route('**/rest/v1/rpc/get_public_profile_page**', (route) => {
    const { _username } = route.request().postDataJSON() as { _username: string };
    const body =
      _username === profile.username
        ? {
            profile,
            listings: listings.filter((l) => VISIBLE_STATUSES.includes(l.status)),
            testimonials: [],
            links: [],
            settings,
            responseHours: null,
            customPage,
            showsBranding: true,
            customCss: null,
            openHouses: settings?.show_listings === false ? null : [],
          }
        : null;
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  });
}

/**
 * Answers get_own_profile(), which is how the signed-in agent's row is read
 * (US-235); `profiles` itself no longer serves private columns such as
 * onboarding_completed_at. Pass a function when the row changes mid-test.
 */
export async function mockOwnProfile(page: Page, row: () => Record<string, unknown>) {
  await page.route('**/rest/v1/rpc/get_own_profile**', (route) =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify(row()) })
  );
}
