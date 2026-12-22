# The SEO tooling, and what was removed (US-126)

The SEO suite markets agentbio.net itself. Agents never see it. By 2026-09 it was
32 tables and 37 edge functions that nothing called.

**Decision (owner, 2026-12-22):** delete the functions and admin screens that
nothing calls. Keep every table and its data. The suite stays in this
repository; it is not split out.

## What is left

| Where | Calls |
| --- | --- |
| `/admin?tab=seo` (`SEOManager`) | `seo-audit`, `check-keyword-positions`; alerts and competitors read their tables |
| `/admin?tab=analytics` | `google-analytics-*`, `bing-webmaster-*`, `yandex-webmaster-*`, `aggregate-search-analytics` |
| `/admin?tab=keywords`, `articles` | `import-keywords`, `generate-content-suggestions`, `generate-article` |
| `run-scheduled-audit` | `seo-audit`, `analyze-content`, `analyze-images`, `check-broken-links`, `check-core-web-vitals`, `check-security-headers`, `send-seo-notification` |

`/admin/seo` showed the same component as the tab. It now redirects to the tab.

`run-scheduled-audit` has no caller in this repository. It is kept because it
takes the service-role key and `docs/seo/SEO_DUPLICATION_GUIDE.md` tells an
operator to call it from a cron job, so one may exist that the repository cannot
show. If none does, delete it along with the four functions only it calls:
`analyze-images`, `check-broken-links`, `check-core-web-vitals`,
`check-security-headers`; then `analyze-content` and `send-seo-notification`.

## What was deleted

`analyze-blog-posts-seo`, `analyze-internal-links`, `analyze-semantic-keywords`,
`apply-seo-autofix`, `apply-seo-fixes`, `check-mobile-first`, `crawl-site`,
`detect-duplicate-content`, `detect-redirect-chains`, `generate-blog-content`,
`gsc-fetch-core-web-vitals`, `gsc-fetch-properties`, `gsc-oauth`,
`gsc-sync-data`, `manage-blog-titles`, `monitor-performance-budget`,
`optimize-page-content`, `schedule-seo-audit`, `validate-structured-data`.

How each was shown to have no caller, inside or outside the repository:

- No `invoke`, `fetch`, migration, workflow or script names it, and the places
  that build a function's name from a variable (`useSearchAnalytics.ts`,
  `generate-article`) can only produce other names.
- Each one called `requireAdmin` or `requireAuth`, which accept a signed-in
  person's session token and nothing else. A cron job with the service-role key,
  or Make.com with an API key, was always refused.
- `gsc-oauth` was not a sign-in redirect: it took a JSON POST with a session
  token, which a redirect from Google cannot send. The Search Console redirect
  address is a page of the site.

The Auto-Fix tab went too. It edited rules that only `apply-seo-autofix` read,
and "Approve" changed a row and fixed nothing. So did 19 tabs that said "This
feature is under development".

The tables these functions wrote (`seo_*`, `gsc_*`) are untouched. The code is in
git before the commit that added this file.

## The free tools' follow-up emails

`send-scheduled-bio-emails` and `send-scheduled-listing-emails` were meant for a
daily cron job that never existed. The hourly `scheduled-maintenance` job now
does their work (`drips.ts`), so they were deleted too: two doors to the same
emails, one without a claim or a cap, could have sent one twice.
