# Continuous improvement loops — lanes and protocol

Started 2026-11-07. Goal: take AgentBio (web app + installable PWA, which is
what iOS and Android users run today — there is no native build in this repo)
to an enterprise-grade platform, by running many small, verified improvements
in parallel instead of one big rewrite.

## Lanes

Each lane is one agent per round. A lane only looks inside its own scope.

| Lane | Scope (where it looks) |
| --- | --- |
| `listings` | Listings: CRUD, photos, import, per-listing pages, open houses, listing display on the public profile (`src/pages/dashboard/Listings.tsx`, `src/components/listings/`, `useListings`, related functions/migrations) |
| `leads` | Leads and CRM: capture, submit-lead, lead detail, contacts/clients, routing, notifications, locked leads (`Leads.tsx`, `Clients.tsx`, `src/components/leads/`, `submit-lead`, `notify-lead`, `pii-crypto`) |
| `profile` | The agent's public page and page builder: `/:username`, themes, links, testimonials, conversion on that page |
| `uiux` | Dashboard UX across flows: onboarding, empty/loading/error states, consistency, accessibility, mobile layouts, the craft floor in CLAUDE.md |
| `performance` | Bundle weight, route weight, render cost, query cost, caching, Core Web Vitals |
| `security` | Auth, RLS, SECURITY DEFINER functions, edge-function input handling, secrets, PII, CSP |
| `enterprise` | Teams/brokerage seats, roles, SSO/MFA, audit logs, admin, billing correctness, data export, reliability of scheduled jobs |
| `marketing` | Landing, pricing, feature pages, signup funnel, activation and retention emails, referral |
| `seo` | Technical SEO and GEO (being cited by AI answer engines): prerender, sitemaps, structured data, metadata, llms.txt, content structure |
| `mobile` | PWA on iOS and Android: installability, manifest, service worker, offline, touch targets, safe areas, push, path to store builds |

## Owner decisions

- 2026-11-07: **No native iOS/Android apps yet.** Phones use the installed
  PWA. The `mobile` lane improves the PWA only; do not add Capacitor or any
  other native shell, and do not open stories for store builds.
- 2026-11-07: **Push notifications removed.** Do not add FCM/web push back.
- 2026-11-07: **Agents get a time zone setting.** Use it for reminder quiet
  hours and local-morning digests (unblocks US-318, US-343).
- 2026-11-07: **Lead statuses include `nurturing` and `closed`** in the one
  status vocabulary (unblocks US-278).
- 2026-11-08: **Agents can add custom CSS** to their public page. Keep it,
  scoped to the profile and sanitised (unblocks US-488).
- 2026-11-08: Self-hosted storage is expected to answer HEAD on public objects
  with 200 (home-screen icons rely on it).
- 2026-11-07: **Silent updates stay.** The service worker keeps calling
  skipWaiting, so a deploy takes over open tabs without a Refresh prompt.

- 2026-12-22, after seeing the mock-ups: the look is **A, Street Sign**
  (`docs/design/look-options/`). Agents on today's default theme keep it; only
  new agents start with the new look. PR #165 closed, its fix is in #166.
- 2026-12-22, last: darken the Email and Text buttons on existing pages (US-750),
  the one exception to leaving those pages unchanged; no dark mode for now; email
  any agent holding a reserved username and let them choose a new one.
- 2026-12-22, later: hide the API Keys page and keep the keys (US-749); an owner
  can close a team nobody else is on (US-748); no plan limit on deals; the owner
  will get a PO box or mailbox, so emails that need a postal address stay off and
  the privacy page keeps its blank until then.
- 2026-12-22, all in one sitting:
  - The "may email me" box on public forms and the kiosk is **hidden until a
    lawyer approves the words** (`src/config/email-consent.ts`).
  - Setup emails go only to agents who tick an **unticked box at signup**.
  - Two-step sign-in, once switched on, also covers `notifications` and
    `audit_logs`.
  - SEO suite: delete functions and screens nothing calls; **keep every table and
    its data**.
  - Free-tool emails 2 to 7 are scheduled by the hourly job, only once a postal
    address is set.
  - No appointment reminder; the morning email and the agent's calendar do it.
  - Feature flags: remove the panel, the hook and the table.
  - "How did you hear about me?" is optional, on step two.
  - No monthly payment on listings.
  - A second short email when a visitor adds details on step two.
  - A bounced or complaining agent address stops welcome and digest emails, not
    lead alerts.
  - One team per agent; joining a second is refused. Existing doubles are left.
  - The Make.com guide is corrected; no API-key access to article creation.
  - A private open house still opens by its link when signed out.
  - SSO stays parked.
  - Look: mock up three directions on real pages, the owner picks before anything
    changes. Social share images come after that.
  - Official HUD Equal Housing artwork replaces the drawing.
  - Closing a sell-side deal offers "Show the price publicly", ticked.
  - Old audit rows are not rewritten; the admin page notes they are less reliable.
  - Blog consolidation: draft the four guides for review, publish nothing.
  - Not now: agent-chosen quiet hours, remembering "Not now" across devices.

## One improvement per lane per round

1. Read `prd.json` for stories tagged with your `lane` that are not passing.
   An open slice of earlier work comes first.
2. Otherwise audit your scope and pick the single highest-value improvement
   that fits one session. Cite file:line evidence.
3. If the real fix is bigger than one session, do the first slice only and
   return the remaining slices; they become open stories for the next round.
4. Implement with tests. Run `npx tsc --noEmit`, the full `npx vitest run`
   and `npx eslint` on changed files (no new warnings). A migration also runs
   `verify:schema` against a scratch local Postgres (see `progress.txt`,
   round 19); migrations must follow the RLS / SECURITY DEFINER
   rules in CLAUDE.md.
5. Do **not** edit `prd.json` or `progress.txt` — the integrator writes them,
   so parallel lanes never conflict on them.
6. An independent reviewer reads the diff before it is integrated.

## Integration

The integrator merges lanes one at a time onto the loop branch, re-runs
`tsc` and the full unit suite after each, records the story in `prd.json`
(with `lane`) and `progress.txt`, and lists owner actions (migrations to
apply, functions to redeploy, secrets to set).

## Deploying

`docs/improvement-loops/DEPLOY.md` is the single runbook: pre-checks,
order, and the list of migrations not yet in production. The integrator
updates it every round.

## Status

Round 21 opened by the owner on 2026-12-21, from the platform deep dive: stories
US-692 to US-709. It runs in waves rather than one story per lane, because the
stories depend on each other (`wave` and `dependsOn` in `prd.json`):

1. Production repairs, plus the client import (US-692 to US-700)
2. Activation, client email, deals (US-701 to US-704)
3. Sequences, closing, buyer matching (US-705 to US-708)
4. Sending a listing to matching buyers (US-709)

Production is behind the repo: see US-695 before applying any migration.

Round 22 opened by the owner on 2026-12-22: work through every story still
open. Anything that needs the owner's decision or production waits and is asked
as a question at the end. Merging to `main` deploys the site and the functions
by itself, and the database does not follow, so code in this round must keep
working on the older database.

## Running another round

Ask Claude in this repo: "run another improvement loop round". Each round
reads this file and the open lane stories in `prd.json`.
