# Deploying the improvement-loop branch

One runbook for getting production up to date. Lane notes in `progress.txt`
give each step's reason; this file gives the order. Update it whenever a round
adds a migration, an edge-function change or a setting.

**Production is further behind than the list at the bottom of this file.** On
2026-12-21 it was missing tables, columns and functions from migrations older
than that list too (for example `teams`, `notifications`, `email_suppressions`,
`stripe_processed_events`, `leads.email_hash`). Running the list as it stands
would stop part way through. So start with Part 1, every time.

## Part 1: find out exactly what production is missing

Nothing in this part changes production.

1. **Open a terminal on the server** that runs Supabase (SSH, or Coolify's
   terminal).
2. **Find the database container:**

   ```bash
   docker ps --format '{{.Names}}' | grep supabase-db
   ```

   Use the name it prints wherever `<db>` appears below.
3. **Take a full backup.** This one holds everybody's data. Keep it private,
   copy it off the server, and do not send it to anyone or put it in the
   repository.

   ```bash
   docker exec <db> pg_dump -U postgres -h localhost -Fc postgres > agentbio-backup.dump
   ls -lh agentbio-backup.dump
   docker exec -i <db> pg_restore --list < agentbio-backup.dump | head
   ```

   The file must not be empty, and the last command must print a list. If
   `pg_dump` stops with "permission denied", use `-U supabase_admin`. If it asks
   for a password, it is `POSTGRES_PASSWORD` in the Supabase stack's settings.
4. **Take the shape of the database.** This one holds table and rule
   definitions only, no rows:

   ```bash
   docker exec <db> pg_dump -U postgres -h localhost --schema-only --schema=public postgres > prod-schema.sql
   ```

   Do not commit it: a function's code can contain an address or a key.
5. **Hand over `prod-schema.sql`.** Give it to Claude Code (or whoever works on
   the repository) and ask for the drift report. They run, on their own
   computer, with a throwaway Postgres of the same version or newer:

   ```bash
   docker run --rm -d --name drift-pg -p 127.0.0.1:5433:5432 -e POSTGRES_PASSWORD=scratch postgres:17
   node scripts/schema-drift.mjs --rehearse --dump prod-schema.sql \
     --server postgresql://postgres:scratch@localhost:5433/postgres
   docker stop drift-pg
   ```

   It needs `psql` and `pg_dump` (the PostgreSQL client tools, version 17 for
   this image). It refuses any server that is not on the same computer, so it
   cannot touch production.
6. **Read `schema-drift-report.md`**, top to bottom:

   | Section | What to do |
   | --- | --- |
   | Missing, and the app uses it | These features are broken today. They come first. |
   | Who can read or change what | "Allows more" lets people see or change what they should not. Fix in the same session. |
   | Missing, with no direct mention | Still needed. Comes with the migration named beside it. |
   | Present, but not the same | Usually an older version; the migration named beside it replaces it. |
   | Only in production | **Leave it.** Ask before removing anything. |
   | Could not be checked | Look at these by hand. |
   | Migration by migration | Which files were applied, partly applied, or never. |
   | Rehearsal | Which files run cleanly on production's own structure, and which stop. |
   | Not covered by this dump | Storage buckets, storage rules and the sign-up trigger. Check them in the Supabase dashboard. |

## Part 2: catch production up

Do not run any migration on production until the rehearsal is clean.

1. **Get one catch-up plan written from the report:** the ordered list of
   migrations to run, plus a script for anything that failed in the rehearsal.
   The first file (`20260806000005_squashed_baseline.sql`) can never be run on a
   database that already has tables, so whatever is missing from it always needs
   a script.
2. **Rehearse the plan on a copy of production with its data.** Restore
   `agentbio-backup.dump` into a second, private database on the server, and run
   the plan there. Empty tables accept things real rows do not, so the
   rehearsal in Part 1 is not enough on its own. Delete the copy afterwards.
   In particular, these files change or remove data:
   - `20260901000001` drops the readable email and phone columns on leads. It
     refuses to run while a lead has no encrypted copy; the note at its top says
     how to make them (`backfill-lead-pii`).
   - `20261108000452` moves lead notes into the timeline and drops the old column.
   - `20261108000456` blanks agent URLs it cannot repair.
3. **Take a fresh backup** (Part 1, step 3), in a quiet hour.
4. **Run the plan on production**, then steps 2 and 3 of "Order" below in the
   same sitting. Stop at the first error and do not skip past it: hand the error
   over instead.
5. **Repeat Part 1, steps 4 to 6.** You are done when the first four sections
   are gone from the report.
6. **Look for agents whose username is now reserved** (US-710). Their page cannot
   be reached. The query changes nothing:

   ```sql
   SELECT id, username, is_published
     FROM public.profiles
    WHERE public.is_reserved_username(username);
   ```

   Email each one, and let them choose (owner decision, 2026-12-22): "Your
   AgentBio address, agentbio.net/NAME, is the same as a page on our site, so
   visitors cannot open yours. Please choose a new username under Profile, then
   update the link in your social profiles. Reply if you want help."

## Part 3: switch on the hourly job

The "Scheduled Maintenance" workflow has never once succeeded, because its two
secrets were never set. Its first real run will send morning emails, email
agents about leads nobody answered, and **permanently erase accounts whose
deletion came due months ago**. Do these in order:

1. **Catch up the schema** (Part 2), and rebuild the functions app (step 2 of
   "Order" below). The dry run needs the new functions code; an older functions
   app refuses it and does nothing.
2. **Set two repository secrets** in GitHub, under Settings, Secrets and
   variables, Actions, tab "Secrets":
   - `SUPABASE_FUNCTIONS_URL`: the address of the functions app, with no slash
     at the end.
   - `SUPABASE_SERVICE_ROLE_KEY`: the same value the functions app has under
     that name in Coolify.

   Saving them does not start anything. Until step 5, the hourly run only does a
   dry run, and stays red on purpose.
3. **Do a dry run.** GitHub, Actions, "Scheduled Maintenance", "Run workflow".
   Leave "Dry run" ticked. It changes, sends and deletes nothing, and names
   nobody.
4. **Read the result** on the run's page:
   - `account_deletions`: how many accounts would be erased, and how many still
     have a paid subscription that would be cancelled first. If the number
     surprises you, stop and look at those requests before going on. Erasing
     cannot be undone.
   - `digests`: how many morning emails would go out now, and over the day.
   - `overdue_leads`: how many agents would be emailed about leads from the
     last seven days.
   - `data_exports`: how many people asked for their data and are waiting. The
     job sends three an hour.
   - `activation_nudges`: how many setup emails new agents would get. Nothing is
     sent while `ACTIVATION_NUDGES_ENABLED` is unset.
   - `workflow_steps`: how many follow-up steps are due and how many client
     emails that could be. Zero until agents switch a workflow on.
   - `free_tool_emails`: how many follow-up emails people who used a free tool
     are due. Sent only while `COMPANY_POSTAL_ADDRESS` is set, at most one a day
     each, and never to someone whose first email was more than 3 days ago.
   - `files_to_remove` and `files_of_erased_accounts`: how many stored files would
     be deleted. The first live run also deletes the files of accounts that were
     erased before this existed. Read both before going on.
   - Anything marked CHECK could not be worked out, usually because a table or
     column is still missing. Go back to Part 1.
   - The dry run reads; it does not prove the writes will work. That is what
     catching up the schema first is for.
5. **Let it run.** In the same settings page, tab "Variables", add
   `SCHEDULED_MAINTENANCE_LIVE` with the value `true`. The next hourly run (17
   minutes past) is real. To pause it later, delete the variable. To run it once
   by hand instead, use "Run workflow" with "Dry run" unticked.
6. **Check the first real run.** It should be green. A warning that some tasks
   failed is explained in its log, and those tasks are tried again an hour later.

## Before you start

1. **Check two production tables.** Make sure `user_mfa_settings` and
   `user_sessions` have no columns that this repo's migrations do not create.
   Migration `20261107000413` re-grants a column list, so an extra column
   would become unreadable.
2. **Check the functions app settings** on functions.agentbio.net (Coolify):
   - `PII_ENCRYPTION_KEY` (or `ENCRYPTION_KEY`) is set. Lead intake and the
     free-tool emails need it.
   - `SUPABASE_ANON_KEY` is set. The two-step sign-in check asks the database as
     the agent.
   - `SUPABASE_URL` is the public API origin. Data-export links are built
     from it.
   - The email provider settings are set (`RESEND_API_KEY`).
   - `SUPABASE_SERVICE_ROLE_KEY` is set and non-empty. A missing or empty key
     now refuses every service-role caller (schedulers, notify-lead).
   - Storage allows files of at least 500 MB, for data exports.
   - On the Cloudflare Pages project, `VITE_APP_URL` (if set) is
     `https://agentbio.net`. Pages Functions now read it for canonical URLs.
   - `COMPANY_POSTAL_ADDRESS` is set (a street address or registered PO box).
     The free-tool drip emails must carry it (CAN-SPAM).
   - Optional: `DIGEST_CATCHUP_HOURS` (default 6).
3. **Optional check before migration `20261108000456`.** It blanks agent URLs
   it cannot repair. The file starts with a count query to run first if you
   want to see how many rows it touches.

## Order

Do steps 1 to 3 back to back, in a quiet hour. The database, the functions
app and the frontend depend on each other in both directions:

- The dashboard in production today reads `leads.notes` and `leads.email_hash`
  (its `LEAD_COLUMNS`). Migrations `20261108000452` and `20261108000559` take
  those away, so the live Leads page errors from step 1 until step 3 is done.
- The new functions need the new columns, so step 2 cannot go first.

1. **Apply the migrations your catch-up plan names** (Part 2), in its order,
   then run `NOTIFY pgrst, 'reload schema';`.
   - It has to come before step 2. The new submit-lead writes
     `leads.phone_hash` and `leads.visitor_id`. If the new code runs before
     those columns exist, every lead insert fails.
   - Until step 2 finishes, a running workflow's old "Add Note" step fails,
     because `20261108000452` drops `leads.notes`. That is the smaller risk,
     which is why this order is used.
2. **Rebuild the functions.agentbio.net Coolify app.** It serves every
   directory under `supabase/functions/`, so new functions (`email-unsubscribe`,
   `resend-webhook`, `import-contacts`, `client-consent`, `send-listing`,
   `appointment-email`, `sweep-listing-photos`) come up
   with it, and `execute-workflow` goes.
3. **Deploy Cloudflare Pages.** The new routes (`/:username/listing/:id`,
   `/:username/manifest.json`, `/sitemap-profiles.xml`) and the `_headers`
   changes ship with this step.
4. **Set up the Resend webhook.** Point it at `<functions-url>/resend-webhook`
   for the events `email.bounced` and `email.complained`. Set its signing
   secret as `RESEND_WEBHOOK_SECRET` on the functions app.
5. **Smoke test storage** (migration `20261108000592`):
   - a public avatar or listing photo URL still loads while signed out;
   - an agent can replace their avatar;
   - with the anon key, `storage.from('listing-photos').list('')` returns `[]`.
6. **Check the pages.dev alias.** `curl -sI https://agentbio.pages.dev/` shows
   `x-robots-tag: noindex`; `curl -sI https://agentbio.net/` shows none.
7. **Stripe setting.** Check "after all retries fail" in the Stripe dashboard.
   If it cancels the subscription, access ends then; if it leaves it unpaid,
   the past-due grace (now counted from the last paid period) ends access.
8. **Headshot check.** Upload a new headshot in Settings. Storage should then
   hold `avatar-<ts>-full.jpg` and `avatar-<ts>-256.webp`, and the public
   profile should request the 256px one.
9. **Search consoles.** Submit `/sitemap-profiles.xml` to Google Search
   Console and Bing if you have not already.

## Newest migrations (filename order)

None of these had reached production when they were written. They are **not the
whole list**: older ones are missing too. Which files to run comes from the
drift report (Part 1), not from here.

```
20261107000263_listing_view_stats.sql
20261107000308_unpublished_agent_content_private.sql
20261107000309_lead_overdue_once.sql
20261107000325_top_listings.sql
20261107000326_assignee_logs_lead_activity.sql
20261107000329_public_profile_page_one_round_trip.sql
20261107000330_notifications_owner_updates_read_at_only.sql
20261107000349_lead_timeline_system_rows_tamper_proof.sql
20261107000353_deletion_schedule_system_written.sql
20261107000354_digest_runs.sql
20261107000373_log_lead_meeting.sql
20261107000377_api_keys_system_written.sql
20261107000378_get_agent_contacts.sql
20261107000396_link_clicks_published_pages_only.sql
20261107000397_gdpr_exports_bucket.sql
20261107000413_mfa_and_session_rows_system_written.sql
20261107000428_lead_status_vocabulary.sql
20261107000433_profile_timezone.sql
20261108000434_email_suppressions.sql
20261108000452_lead_notes_into_timeline.sql
20261108000454_routing_rules_follow_roster.sql
20261108000456_agent_url_scheme_checks.sql
20261108000458_email_suppressions_bounces.sql
20261108000475_unassign_leads_on_member_departure.sql
20261108000495_won_statuses_count_as_conversions.sql
20261108000497_lead_assignee_must_be_teammate.sql
20261108000499_api_keys_revoked_is_inactive.sql
20261108000514_custom_css_on_public_page.sql
20261108000531_leads_visitor_id.sql
20261108000532_leads_phone_lookup_hash.sql
20261108000534_lead_stats_assignee_filter.sql
20261108000557_lead_stats_type_search_filter.sql
20261108000559_lead_lookup_hashes_not_browser_readable.sql
20261108000592_storage_media_not_listable.sql
20261108000610_contact_touch_follows_deleted_interactions.sql
20261108000615_past_due_grace_from_paid_period.sql
20261108000629_contact_lookup_hashes.sql
20261108000651_open_house_start_not_in_past.sql
20261108000669_open_house_agent_time_zone.sql
20261108000674_unpublished_page_builder_and_plan_private.sql
20261222000696_clear_placeholder_stripe_prices.sql
20261222000700_import_contacts.sql
20261222000701_activation_events.sql
20261222000702_activation_nudges.sql
20261222000703_client_email.sql
20261222000704_deals.sql
20261222000705_workflow_step_queue.sql
20261222000706_workflow_templates.sql
20261222000707_close_deal.sql
20261222000708_listing_buyer_matches.sql
20261222000709_listing_once_per_address.sql
20261223000541_lead_listing_view_counts.sql
20261223000546_lead_stats_include_assigned.sql
20261223000661_open_house_sign_in_ended.sql
20261223000710_reserved_usernames.sql
20261223000715_contact_leads.sql
20261223000716_enquiry_touches_client.sql
20261223000717_touch_defaults.sql
20261223000718_deal_tasks.sql
20261223000723_has_copied_link.sql
20261223000724_contact_referrals.sql
20261223000725_appointments.sql
20261223000727_appointment_email.sql
20261223000732_erased_account_files.sql
20261223000736_routing_reads_price_ranges.sql
20261223000738_merge_contacts.sql
20261223000743_unlink_client_enquiry.sql
20261224000124_drop_feature_flags.sql   # only after the new functions are live
20261224000161_new_agents_start_with_street_sign.sql
20261224000420_one_team_per_agent.sql
20261224000745_setup_tips_consent.sql
20261224000747_private_sale_price.sql
```

## What changes for users the moment it ships

- Follow-up workflows start working (US-705). `20261222000705` switches every
  existing workflow off once, because it was switched on while the app said its
  emails do not send. From then on, one an agent switches on emails real clients
  when the hourly job runs. See `docs/deploy/edge-functions.md`.
- Agents can email their own clients (US-703, US-709), once they have entered a
  postal address and the client has agreed. Have a lawyer read the words a client
  agrees to (`supabase/functions/_shared/email-consent.ts`) before this ships. A
  published version is never edited, so changing them later means a new version.
- Marking a seller's deal closed (US-707) shows its final price on the agent's
  public page, on the sold listing. The form says so first.
- Setup emails to new agents (US-702) stay off until `ACTIVATION_NUDGES_ENABLED`
  is `true` on the functions app. The privacy policy (section 3.3) promises tips
  only to people who opted in, so settle that first.
- Lead scores are recalibrated (US-739). Having contact details no longer makes a
  lead hot, so many leads now marked hot will drop. Agents may ask.
- Tapping a client's phone or email logs that the agent was in touch, with an
  undo (US-716).
- An agent can email a client the details of an appointment (US-727). It is off
  until they tick it, each time. What they type under "Where" is sent, so a door
  code belongs in the private notes. Send one to yourself first, to see how your
  mail app shows the calendar file.
- Two-step sign-in is asked for by exports and client details only once the
  migration in `supabase/migrations/pending/` is applied. Leave it there until
  then; it is not part of the list above.
- Free-tool drip emails that used to go to an empty address, while being
  logged as sent, will really send once a cron schedules them.
- Installed apps update without asking (silent updates are the owner's
  decision). iPhone home-screen icons added before the change keep their saved
  address until they are added again.
