import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { isServiceRoleRequest } from '../_shared/service-auth.ts';
import { getCorsHeaders } from '../_shared/cors.ts';
import { sendEmail } from '../_shared/email.ts';
import { successResponse, errorResponse, handleUnexpectedError } from '../_shared/response.ts';
import { getFunctionsUrl, getSiteUrl } from '../_shared/env.ts';
import { postalAddress, unsubscribeSecret } from '../_shared/marketing-unsubscribe.ts';
import { digestSchedule, runDigests, summarizeDigestReport } from './digests.ts';
import { supabaseDigestStore } from './digest-store.ts';
import { chaseOverdueLeads, summarizeOverdueReport } from './overdue.ts';
import { supabaseOverdueStore } from './overdue-store.ts';
import { nudgeReadiness, sendNudges, summarizeNudgeReport } from './nudges.ts';
import { supabaseNudgeStore } from './nudge-store.ts';
import { dripReadiness, sendDrips, summarizeDripReport } from './drips.ts';
import { supabaseDripStore } from './drip-store.ts';
import { runDueWorkflowSteps, summarizeWorkflowReport } from './workflows.ts';
import { supabaseWorkflowStore } from './workflow-store.ts';
import { clientEmailDeps, sendClientEmail } from '../_shared/client-email.ts';
import { CLEANUP_FUNCTIONS, parseMaintenanceRequest, type TaskResult } from './request.ts';
import { dryRunReads, readOnlyFetch, runDryRun } from './dry-run.ts';
import {
  erasureNeedsRetry,
  processDueDeletions,
  summarizeErasureReport,
  supabaseDeletionStore,
} from '../_shared/account-deletion.ts';
import { supabaseAccountFileStore } from '../_shared/account-files.ts';
import { createSubscriptionApi } from '../_shared/stripe-subscriptions.ts';
import { decryptSecret } from '../_shared/encryption.ts';
import {
  hashContactBacklog,
  summarizeContactHashReport,
  supabaseContactHashStore,
} from '../_shared/contact-lookup-hashes.ts';
import {
  processExportQueue,
  purgeExpiredExports,
  summarizeExportQueueReport,
  supabaseExportQueueStore,
} from '../_shared/gdpr-export-queue.ts';

/**
 * Scheduled maintenance.
 *
 * US-103: the repo had no scheduler of any kind — no pg_cron, no workflow
 * `schedule:`, no wrangler.toml. Everything meant to run on a clock therefore
 * never ran: the SLA on unanswered leads was a useState in a React component
 * evaluated only while that page was open, process-account-deletions had no
 * caller, and the five cleanup_* SQL functions were never executed, so
 * rate_limit_entries and the security tables grew without bound.
 *
 * This is the one thing a clock calls. It is driven by
 * .github/workflows/scheduled-maintenance.yml on an hourly cron, because the
 * self-hosted Supabase this deploys to has no pg_cron and a GitHub schedule
 * needs no new infrastructure.
 *
 * Service-role only. Every task is independent: one failing must not stop the
 * others, so each is caught and reported in the response rather than thrown.
 *
 * US-698: `{"dry_run": true}` (or GET ?dry_run=true) reports what a run would
 * do and does none of it. It branches off before any client that can write
 * exists; see dry-run.ts.
 */

async function run(task: string, fn: () => Promise<string>): Promise<TaskResult> {
  try {
    return { task, ok: true, detail: await fn() };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`[scheduled-maintenance] ${task} failed: ${detail}`);
    return { task, ok: false, detail };
  }
}

serve(async (req) => {
  const corsHeaders = getCorsHeaders(req.headers.get('origin'));
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST' && req.method !== 'GET') {
    return errorResponse('Method not allowed', 'METHOD_NOT_ALLOWED', req, 405);
  }

  try {
    if (!isServiceRoleRequest(req)) {
      return errorResponse('Unauthorized', 'UNAUTHORIZED', req, 401);
    }

    // Anything unclear about what was asked for is refused, not run for real.
    const asked = parseMaintenanceRequest(req.method, new URL(req.url), await req.text());
    if ('error' in asked) return errorResponse(asked.error, asked.code, req, asked.status);

    const digestTimes = {
      hourUtc: Number.parseInt(Deno.env.get('DIGEST_HOUR_UTC') ?? '', 10),
      catchUpHours: Number.parseInt(Deno.env.get('DIGEST_CATCHUP_HOURS') ?? '', 10),
      force: asked.forceDigest,
    };
    const hashSecret = Deno.env.get('PII_ENCRYPTION_KEY') ?? Deno.env.get('ENCRYPTION_KEY');

    const nudgeSecret = unsubscribeSecret();
    const nudgeAddress = postalAddress();
    const nudges = nudgeReadiness({
      enabled: Deno.env.get('ACTIVATION_NUDGES_ENABLED'),
      address: nudgeAddress,
      secret: nudgeSecret,
      resendKey: Deno.env.get('RESEND_API_KEY'),
    });

    const drips = dripReadiness({
      address: nudgeAddress,
      secret: nudgeSecret,
      resendKey: Deno.env.get('RESEND_API_KEY'),
    });

    if (asked.dryRun) {
      const readOnly = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: readOnlyFetch() },
      });
      const report = await runDryRun(dryRunReads(readOnly), {
        now: new Date(),
        siteUrl: getSiteUrl(),
        digestTimes,
        stripeConfigured: !!Deno.env.get('STRIPE_SECRET_KEY'),
        hashKeyConfigured: !!hashSecret,
        nudges,
        drips,
        clientEmailConfigured: !!hashSecret && !!Deno.env.get('RESEND_API_KEY'),
      });
      return successResponse(report, req, report.failed ? 207 : 200);
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    const results: TaskResult[] = [];

    // ---------------------------------------------------------------------
    // 1. Chase leads that have gone unanswered past the agent's own SLA
    //    (overdue.ts: at most once per lead, missed runs made up within a week).
    // ---------------------------------------------------------------------
    results.push(
      await run('overdue_leads', async () => {
        const report = await chaseOverdueLeads(supabaseOverdueStore(supabase), {
          now: new Date(),
          siteUrl: getSiteUrl(),
        });
        const summary = summarizeOverdueReport(report);
        // Unclaimed leads are retried next run; the task is reported failed so
        // the 207 shows that some agent was not chased.
        if (report.errors.length > 0) {
          throw new Error(`${summary}: ${report.errors.join('; ').slice(0, 500)}`);
        }
        return summary;
      })
    );

    // ---------------------------------------------------------------------
    // 2. Account deletions. process-account-deletions had no caller at all,
    //    so a requested deletion sat in the queue indefinitely — a GDPR
    //    commitment nothing honoured. US-103 then called it over HTTP through
    //    the Supabase edge runtime, which serves no functions (500 on every
    //    name), so it still never ran. US-250: processed here directly, and
    //    each account's live Stripe subscription is cancelled first. US-732:
    //    the files of accounts already erased are removed after.
    // ---------------------------------------------------------------------
    results.push(
      await run('account_deletions', async () => {
        const stripeKey = Deno.env.get('STRIPE_SECRET_KEY');
        const report = await processDueDeletions({
          store: supabaseDeletionStore(supabase),
          files: supabaseAccountFileStore(supabase),
          stripe: stripeKey ? createSubscriptionApi(stripeKey) : null,
        });
        const summary = summarizeErasureReport(report);
        // Both are retried next run, but the task is reported failed so the
        // 207 says someone's card is still being charged, or an erased
        // agent's files are still public.
        if (erasureNeedsRetry(report)) {
          throw new Error(`${summary}: ${report.errors.join('; ').slice(0, 500)}`);
        }
        return summary;
      })
    );

    // ---------------------------------------------------------------------
    // 2b. Queued data exports (US-397). gdpr-export's POST queued a request
    //     that nothing processed. Each is built into the private gdpr-exports
    //     bucket and the subject emailed a link that expires; expired files
    //     are deleted.
    // ---------------------------------------------------------------------
    results.push(
      await run('data_exports', async () => {
        const store = supabaseExportQueueStore(supabase, {
          decrypt: (value) => decryptSecret(value),
          sendEmail: (email) => sendEmail(email),
        });
        const report = await processExportQueue(store, { now: new Date(), siteUrl: getSiteUrl() });
        const purged = await purgeExpiredExports(store, new Date()).catch((error) => {
          report.errors.push(`purging expired exports: ${error instanceof Error ? error.message : String(error)}`);
          return 0;
        });
        const summary = summarizeExportQueueReport(report, purged);
        // Retried requests run again next hour; reported failed so the 207
        // says some subject is still waiting for their data.
        if (report.errors.length > 0) {
          throw new Error(`${summary}: ${report.errors.join('; ').slice(0, 500)}`);
        }
        return summary;
      })
    );

    // ---------------------------------------------------------------------
    // 2c. Contact lookup fingerprints (US-640). The duplicate-client check
    //     compares contacts.email_hash/phone_hash, which only code holding
    //     PII_ENCRYPTION_KEY can compute. New and edited contacts are hashed
    //     by pii-crypto when the dashboard saves them; this works through
    //     every contact that is still unhashed (existing ones, saves whose
    //     follow-up call failed), a bounded number per run.
    // ---------------------------------------------------------------------
    results.push(
      await run('contact_lookup_hashes', async () => {
        if (!hashSecret) return 'skipped: PII_ENCRYPTION_KEY is not set';
        const report = await hashContactBacklog({
          hashSecret,
          decrypt: async (value) => {
            if (!value) return null;
            try {
              const plain = (await decryptSecret(value)) ?? null;
              // Unopenable (corrupt, rotated key): nothing to fingerprint.
              return plain && !plain.startsWith('enc:v1:') ? plain : null;
            } catch {
              return null;
            }
          },
          ...supabaseContactHashStore(supabase),
        });
        const summary = summarizeContactHashReport(report);
        // Unsaved rows stay unhashed and are retried next run; reported
        // failed so the 207 shows it.
        if (report.failed > 0) {
          throw new Error(`${summary}: ${report.errors.slice(0, 10).join('; ').slice(0, 500)}`);
        }
        return summary;
      })
    );

    // ---------------------------------------------------------------------
    // 3. The cleanup_* functions, none of which had ever been executed.
    //    cleanup_rate_limits in particular was also pointed at the wrong table
    //    until US-098, so rate_limit_entries only ever grew.
    // ---------------------------------------------------------------------
    for (const fn of CLEANUP_FUNCTIONS) {
      results.push(
        await run(fn, async () => {
          const { error } = await supabase.rpc(fn);
          if (error) throw new Error(error.message);
          return 'ok';
        })
      );
    }

    // ---------------------------------------------------------------------
    // 4. The morning email (US-230): new leads, follow-ups due today and
    //    clients' upcoming dates, once a day from DIGEST_HOUR_UTC. Runs up to
    //    DIGEST_CATCHUP_HOURS later make up a missed run (US-331); digest_log
    //    keeps it to one per agent per day. POST {"force_digest": true} runs
    //    it now (still once per agent per day). US-433: an agent with a time
    //    zone gets it at 7am (_shared/digest-hour.ts) on their own clock instead, so some
    //    agent's edition is due in most hours and every run pages through
    //    the profiles. US-518: an agent may choose that hour (5 to 10) in
    //    notification_preferences.digest_hour.
    // ---------------------------------------------------------------------
    results.push(
      await run('digests', async () => {
        const now = new Date();
        const { hourUtc, catchUpHours, force } = digestTimes;
        const schedule = digestSchedule(now, { hour: hourUtc, catchUpHours, force });
        // Editions an earlier clean pass completed today are skipped without
        // reading their agents' leads (digest_runs, US-354); a forced run
        // always does a full pass.
        const report = await runDigests(supabaseDigestStore(supabase), {
          schedule,
          scheduleFor: (timeZone, hour) =>
            digestSchedule(now, { hour, catchUpHours, force, timeZone }),
          siteUrl: getSiteUrl(),
          useRunMarker: !force,
        });
        const summary = summarizeDigestReport(report);
        // Agents still owed today's edition are retried by the next run in
        // the window, but the task is reported failed so the 207 says so.
        if (report.errors.length > 0) {
          throw new Error(`${summary}: ${report.errors.slice(0, 10).join('; ').slice(0, 500)}`);
        }
        return summary;
      })
    );

    // ---------------------------------------------------------------------
    // 5. Setup emails (US-702): at most two to an agent who signed up in the
    //    last 14 days and stopped, naming their next step. Off unless
    //    ACTIVATION_NUDGES_ENABLED is 'true'. See nudges.ts.
    // ---------------------------------------------------------------------
    results.push(
      await run('activation_nudges', async () => {
        if (!nudges.ready) {
          if (nudges.switchedOff) return `skipped: ${nudges.reason}`;
          throw new Error(`switched on, but nothing can be sent: ${nudges.reason}`);
        }
        const store = supabaseNudgeStore(supabase, {
          siteUrl: getSiteUrl(),
          functionsUrl: getFunctionsUrl(),
          secret: nudgeSecret!,
          address: nudgeAddress!,
        });
        const report = await sendNudges(store, { now: new Date() });
        const summary = summarizeNudgeReport(report);
        if (report.errors.length > 0) {
          throw new Error(`${summary}: ${report.errors.slice(0, 10).join('; ').slice(0, 500)}`);
        }
        return summary;
      })
    );

    // ---------------------------------------------------------------------
    // 6. Follow-up workflows (US-705): the steps that have come due. Without
    //    the two keys no email could go, and each step would use up its tries
    //    finding that out, so nothing is claimed. See workflows.ts.
    // ---------------------------------------------------------------------
    results.push(
      await run('workflow_steps', async () => {
        const missing = [!hashSecret && 'PII_ENCRYPTION_KEY', !Deno.env.get('RESEND_API_KEY') && 'RESEND_API_KEY'].filter(Boolean);
        if (missing.length > 0) throw new Error(`no step was run: ${missing.join(' and ')} not set`);
        const deps = clientEmailDeps(supabase, 'scheduled-maintenance');
        const report = await runDueWorkflowSteps(
          supabaseWorkflowStore(supabase, (input) => sendClientEmail(deps, input)),
          { now: () => new Date(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }
        );
        const summary = summarizeWorkflowReport(report);
        if (report.errors.length > 0) {
          throw new Error(`${summary}: ${report.errors.slice(0, 10).join('; ').slice(0, 500)}`);
        }
        return summary;
      })
    );

    // ---------------------------------------------------------------------
    // 7. The free tools' follow-up emails (US-126), once a postal address is
    //    set. A series starts within 3 days of using the tool or never, and
    //    sends one email a day. See drips.ts.
    // ---------------------------------------------------------------------
    results.push(
      await run('free_tool_emails', async () => {
        if (!drips.ready) {
          if (drips.switchedOff) return `skipped: ${drips.reason}`;
          throw new Error(`nothing can be sent: ${drips.reason}`);
        }
        const store = supabaseDripStore(supabase, {
          siteUrl: getSiteUrl(),
          functionsUrl: getFunctionsUrl(),
          secret: nudgeSecret!,
          address: nudgeAddress!,
        });
        const report = await sendDrips(store, { now: new Date() });
        const summary = summarizeDripReport(report);
        if (report.errors.length > 0) {
          throw new Error(`${summary}: ${report.errors.slice(0, 10).join('; ').slice(0, 500)}`);
        }
        return summary;
      })
    );

    const failed = results.filter((r) => !r.ok);
    console.log(
      `[scheduled-maintenance] ${results.length - failed.length}/${results.length} tasks ok`
    );

    // 207: some tasks may have failed while others succeeded, and the caller
    // should be able to tell without parsing prose.
    return successResponse({ results, failed: failed.length }, req, failed.length ? 207 : 200);
  } catch (error) {
    return handleUnexpectedError(error, req);
  }
});
