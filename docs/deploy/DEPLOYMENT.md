# AgentBio Deployment Runbook

Authoritative operations guide for deploying, verifying, and recovering the
AgentBio platform. Supersedes the scattered `*_DEPLOYMENT.md` notes in the repo
root.

- **Frontend**: React + Vite SPA → **Cloudflare Pages**
- **Backend**: **Supabase** (PostgreSQL, Auth, Storage, Edge Functions)
- **Default branch**: `main` (production); feature branches → PR → `main`

---

## 1. Prerequisites

| Tool | Version | Purpose |
| --- | --- | --- |
| Node.js | 20.x | Build the frontend (`npm ci`, `npm run build`) |
| npm | 10.x | Package manager (lockfile committed) |
| Supabase CLI | latest | Deploy edge functions + run migrations |
| Cloudflare access | — | Pages project for the frontend |
| Stripe account | — | Billing (live + test keys) |
| Resend account | — | Transactional email |

Access required: Cloudflare Pages project, Supabase project (owner/admin),
Stripe dashboard, Resend dashboard, GitHub repo write.

---

## 2. Environment configuration

Copy `.env.example` → `.env.local` for local dev. The full, annotated list of
variables lives in **`.env.example`** — treat it as the source of truth. Summary:

### Frontend (`VITE_*`, set in Cloudflare Pages → Settings → Environment variables)

| Variable | Required | Where to obtain |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | ✅ | Supabase → Project Settings → API |
| `VITE_SUPABASE_ANON_KEY` | ✅ | Supabase → Project Settings → API |
| `VITE_APP_URL` | ✅ | Your production URL (e.g. https://agentbio.net) |
| `VITE_FUNCTIONS_URL` | ⬜ | Supabase functions subdomain (self-hosted) |
| `VITE_STRIPE_PUBLISHABLE_KEY` | ⬜ | Stripe → Developers → API keys |

### Edge Function secrets (set via `supabase secrets set ...`)

| Secret | Required | Notes |
| --- | --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` | ✅ | Auto-available in Supabase functions |
| `STRIPE_SECRET_KEY` | ✅ (billing) | `sk_live_…` / `sk_test_…` |
| `STRIPE_WEBHOOK_SECRET` | ✅ (billing) | `whsec_…` from the webhook endpoint |
| `RESEND_API_KEY` | ✅ (email) | https://resend.com/api-keys |
| `FROM_EMAIL` | ⬜ | Verified sender (default noreply@agentbio.net) |
| `COMPANY_POSTAL_ADDRESS` | ✅ (marketing email) | CAN-SPAM postal address printed in every free-tool drip footer (US-447). Not a secret, but set on the same deployment. Unset = the footer has no address line |
| `PII_ENCRYPTION_KEY` | ✅ | At-rest encryption: lead and contact email/phone, MFA seeds, search-console/analytics OAuth tokens until `PII_KEYRING` is set (US-703; without either, connecting Google, Bing or Yandex fails) (and opening profile phones stored encrypted before US-706). See §2.1 |
| `PII_KEYRING` / `PII_ACTIVE_KID` | ⬜ (✅ once US-694 ships) | Post-quantum keyring (US-693): `kid:base64` entries of 32 random bytes each, plus the active kid. Keep `PII_ENCRYPTION_KEY` too until US-697. See §2.3 |
| `SITE_URL` | ⬜ | Base URL for links in emails |

> **Never** commit `.env.local` or any secret. `VITE_*` values are embedded in
> the client bundle — only put publishable/anon values there.

### 2.1 Migrating the PII key off the client bundle (US-066)

`VITE_PII_ENCRYPTION_KEY` is gone. It was a `VITE_` variable, so Vite inlined it
into the production bundle — the key protecting `leads.encrypted_email`,
`leads.encrypted_phone` and `profiles.phone` was downloadable by anyone who
loaded the site. The browser now calls the `pii-crypto` Edge Function, which
holds `PII_ENCRYPTION_KEY`.

**Existing ciphertext keeps working, but only if you carry the key across.** The
envelope format is unchanged, so set the function secret to the value
`VITE_PII_ENCRYPTION_KEY` currently holds in Cloudflare Pages:

```bash
supabase secrets set PII_ENCRYPTION_KEY="<the current VITE_PII_ENCRYPTION_KEY value>"
supabase functions deploy pii-crypto
```

Then remove `VITE_PII_ENCRYPTION_KEY` from Cloudflare Pages → Settings →
Environment variables and redeploy the frontend.

Rotating to a fresh key is a **separate** job: every stored `enc:v1:` value
would become undecryptable, so it needs a backfill that decrypts under the old
key and re-encrypts under the new one before the old key is retired.

### 2.2 Retiring the plaintext lead columns (US-086)

`leads.email` and `leads.phone` are gone. They were dual-written beside
`encrypted_email` / `encrypted_phone` on the same row under the same RLS
policies, so the ciphertext protected nothing an attacker could not already
read — and `submit-lead`, the path every public capture form uses, wrote no
ciphertext at all.

**`PII_ENCRYPTION_KEY` is now the only way to read a lead's contact details.**
That is the point of the change, and it is also the risk: there is no longer a
plaintext column to reconstruct from. Back the key up somewhere durable and
separate from the database before deploying this, and treat losing it as
losing every lead's email and phone number. Key rotation now requires
decrypting under the old key first — it can no longer be reconstructed from
plaintext.

The order matters, because the AES key lives only in the function secrets and
no SQL migration can encrypt:

```bash
# 1. Deploy the functions that read and write the encrypted columns.
supabase functions deploy backfill-lead-pii
supabase functions deploy submit-lead
supabase functions deploy gdpr-export

# 2. Encrypt any lead still holding plaintext. Idempotent — safe to re-run,
#    and it reports how many rows it touched. Requires an admin JWT.
curl -X POST "$SUPABASE_URL/functions/v1/backfill-lead-pii" \
  -H "Authorization: Bearer <admin access token>"

# 3. Only then apply the migration that drops the columns.
supabase db push
```

Step 3 is guarded: `20260901000001_leads_drop_plaintext_pii.sql` counts rows
that still hold plaintext with no ciphertext and raises an exception rather
than dropping anything if it finds any. Running it out of order fails loudly
and changes nothing, so a partial or skipped backfill cannot silently destroy
contact data — but run the steps in order anyway.

---

### 2.3 Setting up the PII keyring (US-693)

The keyring replaces the password-style `PII_ENCRYPTION_KEY` with random
256-bit keys that carry a key id. Each purpose (field encryption, lookup
hashes, unsubscribe tokens, ...) gets its own subkey through HKDF-SHA-512.
Plan: `docs/security/POST_QUANTUM_PLAN.md`.

1. Generate one key on a trusted machine: `openssl rand -base64 32`. Do not
   paste it into chat, a ticket, a commit or a note.
2. Store it first in the password manager or vault you use for production
   secrets, under a name such as "AgentBio PII keyring k2026a". Losing it
   means losing every value written under it.
3. On the edge-functions app (functions.agentbio.net, Coolify), set
   `PII_KEYRING=k2026a:<the key>` and `PII_ACTIVE_KID=k2026a`.
4. Leave `PII_ENCRYPTION_KEY` exactly as it is. Existing data is still under
   it until the re-encryption job (US-695) reports zero.
5. Redeploy and check the boot log. It should print
   `PII keyring: 1 key(s) [k2026a], active k2026a`. `PII keyring
   misconfigured: ...` names the entry and what is wrong, never the key (even
   when kid and key are swapped).

Once US-694 is deployed, server-side writes (public lead capture, MFA
enrolment) use the keyring whenever it is set.

- **A keyring that is set but invalid stops those writes:** submit-lead and
  setup-mfa return 500 rather than quietly writing data under the legacy key.
  Check the boot log after every change to it.
- **Leaving it unset keeps the legacy behaviour** (enc:v1) and logs one
  warning per worker.
- **Keep `PII_ENCRYPTION_KEY`** until US-705 and US-697 say otherwise. The
  dashboard's own saves and every older value still need it. Whatever else
  happens, **do not unset it before 2028-12-03**: v1 unsubscribe links already
  in inboxes are verified with it, and without it a click gets a 503 and the
  opt-out is lost. Remaining v1 email opt-outs also need it; while any are
  left, the drip emails refuse to send without it (US-717).
- **`PII_LOOKUP_V1_RETIRED=true`** (US-718): set it once
  `SELECT * FROM get_lookup_hash_status();` shows no `v1` for `leads.*` and
  `contacts.*` (or only rows whose ciphertext will not open). Lead and contact
  lookups then stop computing v1. Set too early, repeat enquiries and client
  matches on the remaining v1 rows are missed, and the `lookup_rehash`
  maintenance task reports an error saying so. Rotation later works like this:

1. Add a second `kid:key` entry.
2. Switch `PII_ACTIVE_KID` to it.
3. Re-wrap the data still under the old kid (US-697; the US-695 job moves
   enc:v1 only).
4. Remove the old entry only when **both** of these hold:
   - no data is encrypted under it (the migration status reads zero);
   - no MAC made with it still has to verify. Unsubscribe links signed under
     a kid stay valid for 24 months (US-696).

The ring holds up to 8 kids, which covers that overlap. Entries are separated by
commas; `+`, `/` and `=` from `openssl rand -base64 32` are expected.

### 2.4 Re-wrapping legacy PII as enc:v2 (US-695)

Once `PII_KEYRING` is set (§2.3), scheduled-maintenance's `pii_rewrap` task
moves every `enc:v1` value (leads, contacts, MFA TOTP secrets) to
`enc:v2`, at most `PII_REWRAP_MAX_ROWS` rows per hourly run
(default 1000). It needs no action beyond applying migration
`20261203000695_pii_rewrap.sql` and deploying the functions.

- **Progress:** the task's line in the scheduled-maintenance response ends
  with `enc:v1 left: N`. For the per-column breakdown, call the RPC
  `get_crypto_migration_status` as an admin, or in the SQL editor:
  `begin; set local request.jwt.claim.role = 'service_role'; select * from get_crypto_migration_status(); commit;`
- **Done** when every `v1` equals its `held` (normally 0). Expect the count to rise again while the
  dashboard's saves still write enc:v1 (until US-705 ships); the job keeps
  sweeping them.
- **`held`** values are byte-identical copies of another cell's ciphertext
  (for example a locked lead's email pasted into a contact before US-254).
  They are left as enc:v1 on purpose, because re-wrapping either side would
  let the copy open. US-697 settles them before `PII_ENCRYPTION_KEY` goes.
- **A failed row** (does not decrypt) is left untouched and named by id in
  the task's error; the task reports failed so the run returns 207.
- Re-wrapping does not bump `updated_at` and writes one audit event per batch
  (`pii_rewrap`), not one per row.

### 2.5 Agent phones back to plaintext (US-706)

`profiles.phone` is the agent's public business number and is stored as
plaintext (decision in `docs/security/CRYPTOGRAPHY.md`). scheduled-maintenance's
`profile_phone_unseal` task opens each phone still stored encrypted, for its
own row, and writes it back as plaintext, 500 per hourly run. No setting is
needed. It runs with or without `PII_KEYRING`, but it needs `PII_ENCRYPTION_KEY`
to open enc:v1 values.

- **Done** when the task says `no encrypted profile phones left`, or
  `get_crypto_migration_status()` shows `profiles.phone` with v1 and v2 equal
  to its held count.
- Until a row has moved, pages and auto-replies show **no number** for that
  agent (never the ciphertext).
- **Held** rows are copies of another cell's ciphertext; they stay encrypted
  and show no number. The agent fixes it by typing their number again.
- **A row that does not decrypt** is left alone and counted (`N did not
  decrypt`) in the task's line. The agent fixes it by typing their number
  again. Each run starts at a random row, so such rows never hold the rest up.

## 3. Deployment steps

### 3.1 Frontend (Cloudflare Pages)

Cloudflare Pages auto-builds on push to the connected branch.

- **Build command**: `npm run build`
- **Build output dir**: `dist`
- **Node version**: 20 (`.node-version` / `NODE_VERSION=20`)

Manual deploy:

```bash
npm ci
npm run build:check     # tsc --noEmit && vite build
# upload dist/ via Cloudflare Pages (CI does this automatically)
```

### 3.2 Database migrations (Supabase)

Migrations live in `supabase/migrations/` (timestamped SQL). Apply in order:

```bash
supabase link --project-ref <project-ref>
supabase db push          # applies pending migrations
```

- Migrations are forward-only; write them idempotently (`IF NOT EXISTS`, additive
  columns) so re-runs are safe.
- Review the diff on staging first (see §6).

#### One-time step for the squashed baseline (US-060)

`supabase/migrations/` was collapsed to a single baseline,
`20260806000005_squashed_baseline.sql`, on 2026-08-06. The 89 migrations it
replaces are preserved under `supabase/migrations/archive/`, which `db push`
does not read.

The baseline **must not be applied to the existing production database** — it
creates 134 tables that are already there. Before the next `db push` against a
project that predates it, mark it as applied:

```bash
supabase link --project-ref <project-ref>
supabase migration repair --status applied 20260806000005
supabase db push          # now a no-op for the baseline
```

A **new** environment needs no repair step: `db push` applies the baseline to
the empty database in one pass, which is the whole point of the change. Verify
with `npm run verify:schema` afterwards.

### 3.3 Edge functions (Supabase, Deno)

```bash
supabase functions deploy <name>     # one function
# or deploy all:
supabase functions deploy
```

Set secrets once (and after rotation):

```bash
supabase secrets set RESEND_API_KEY=re_xxx STRIPE_SECRET_KEY=sk_live_xxx \
  STRIPE_WEBHOOK_SECRET=whsec_xxx PII_ENCRYPTION_KEY="$(openssl rand -base64 48)"
```

Stripe webhook endpoint: point Stripe → Developers → Webhooks at
`<functions-url>/stripe-webhook` and copy its signing secret into
`STRIPE_WEBHOOK_SECRET`.

Resend webhook endpoint (US-448): in Resend → Webhooks add
`<functions-url>/resend-webhook` for the `email.bounced` and
`email.complained` events and copy its signing secret (`whsec_...`) into
`RESEND_WEBHOOK_SECRET`. Hard bounces and spam complaints then go into
`email_suppressions`, and the drips stop mailing those addresses.

---

## 4. Post-deploy verification checklist

After every production deploy, confirm:

- [ ] Site loads at the production URL; no console errors on first paint.
- [ ] CI is green for the deployed commit (typecheck, build, tests, security).
- [ ] Auth: log in, log out, and (if enabled) MFA challenge work.
- [ ] A public profile page renders (listings, links).
- [ ] Lead capture form submits and the agent receives a notification email.
- [ ] Stripe: open the subscription page; "Manage Billing" reaches the portal.
- [ ] Edge functions respond (check Supabase → Functions → Logs for errors).
- [ ] No new Sentry issues spiking (see MONITORING.md).
- [ ] Service worker updates cleanly (hard refresh shows new version).

---

## 5. Rollback procedures

### Frontend

- **Cloudflare Pages → Deployments → previous successful deployment → "Rollback"**
  (instant; serves the prior immutable build).
- Or revert the offending commit on `main` and let CI redeploy.

### Edge functions

- Redeploy the previous version from a known-good commit:
  `git checkout <good-sha> -- supabase/functions/<name> && supabase functions deploy <name>`.

### Database

- Migrations are forward-only. To undo, write a new **compensating** migration
  (e.g. drop the column/index just added) rather than editing history.
- For data corruption, restore from backup (see §6).

---

## 6. Staging vs production

| Aspect | Staging | Production |
| --- | --- | --- |
| Supabase project | separate staging project | production project |
| Stripe keys | `sk_test_…` / test mode | `sk_live_…` |
| Resend | sandbox/from test domain | verified production domain |
| Cloudflare | preview/branch deployment | production branch (`main`) |
| Data | disposable seed data | real customer data — handle with care |

Always validate migrations and edge-function changes on staging before
production. Never point staging at the production database.

---

## 7. Database backup & restore

- **Automated backups**: Supabase takes daily backups (Pro plan: PITR). Verify
  in Supabase → Database → Backups.
- **Backups are encrypted (US-701).** Never keep a plaintext dump. Use
  `scripts/backup-encrypt.sh`, configured as in
  `docs/security/CRYPTOGRAPHY.md` → "Database backups":
  ```bash
  scripts/backup-encrypt.sh check
  # .age in recipient mode, .gpg in passphrase mode
  scripts/backup-encrypt.sh dump backup_$(date +%Y%m%d).dump.age
  scripts/backup-encrypt.sh verify backup_$(date +%Y%m%d).dump.age
  ```
- **Restore**:
  - Point-in-time: Supabase → Database → Backups → Restore (choose timestamp).
  - From an encrypted dump, into a fresh database. Run `verify` first:
    `decrypt` streams plaintext before the file's integrity check at its end,
    so a failure must stop the restore.
    ```bash
    set -o pipefail
    scripts/backup-encrypt.sh verify <file>
    scripts/backup-encrypt.sh decrypt <file> | pg_restore --exit-on-error --dbname=<target>
    ```
    Then re-point `VITE_SUPABASE_URL`.
- Test the restore path on staging at least once per quarter.

---

## 8. Incident response

1. **Detect**: Sentry alert, Cloudflare/Supabase status, or user report.
2. **Assess severity**: is auth, billing, or data integrity affected?
3. **Communicate**: notify the on-call owner (see below); post status internally.
4. **Mitigate first**: roll back the frontend (§5) and/or the offending edge
   function — fastest path to a known-good state.
5. **Diagnose**:
   - Frontend errors → Sentry (see `MONITORING.md`) + Cloudflare Pages logs.
   - Backend errors → Supabase → Functions → Logs; Database → Logs.
   - Payments → Stripe → Developers → Events/Webhooks.
6. **Fix forward**: land a patch via PR → CI → deploy once root cause is clear.
7. **Postmortem**: record cause, timeline, and follow-ups.

**Contacts**: Primary on-call — platform owner (`support@agentbio.net`).
Escalation — repository admins listed in GitHub.

---

## 9. Related docs

- `MONITORING.md` — Sentry, alert thresholds, dashboards.
- `SECURITY.md` — security policy and reporting.
- `SECURITY_NOTES.md` — known/accepted dependency advisories.
- `.env.example` — full annotated environment variable reference.
