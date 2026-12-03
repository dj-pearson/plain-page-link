# Cryptographic bill of materials (CBOM) — AgentBio

Last reviewed: 2026-12-03 (US-692). Plan: `POST_QUANTUM_PLAN.md`.

Guard: `src/test/cryptoPolicy.test.ts`, with its rules and allowlist in
`src/test/cryptoPolicy.ts`. It scans `src`, `functions`, `supabase/functions`,
`supabase/migrations`, `scripts`, `public` and root-level files. It fails on
any RSA / ECC / SHA-1 / MD5 / non-256-bit or unauthenticated AES / PBKDF2 use
beyond the exact allowlisted count. Its limit: it matches algorithm names
written as literals, so a name built at runtime (`'SHA-' + n`, a value read
from env or a row) is invisible to it and has to be caught in review.

**Quantum status key**
- **Shor**: a cryptographically relevant quantum computer breaks it outright.
  NIST IR 8547 deprecates these in 2030 and disallows them in 2035.
- **Grover**: security roughly halves. Fine at 256-bit keys.
- **Safe**: not materially affected at the parameters used.
- **Classical gap**: a weakness today, quantum or not.

**Owner**: *us* = our code and our choice; *vendor* = fixed by a third party.

## 1. Data at rest

| What | Primitive | Where (file:line) | Owner | Status | Target |
| --- | --- | --- | --- | --- | --- |
| Lead / contact `encrypted_email`, `encrypted_phone`; MFA `totp_secret` (and `profiles.phone` rows not yet unsealed, see below) | **enc:v2** (US-694): AES-256-GCM, 96-bit random IV, key = HKDF-SHA-512 keyring subkey (`pii-aead`, per kid), AAD = `agentbio/enc/v2\|kid\|table.column\|rowId`; envelope `enc:v2:<kid>:<base64url>`. **enc:v1** (legacy, still read): AES-256-GCM, key = PBKDF2-SHA256 (100k) of `PII_ENCRYPTION_KEY` / `ENCRYPTION_KEY` | `supabase/functions/_shared/envelope.ts` (v2), `supabase/functions/_shared/encryption.ts` (`encryptField`/`decryptField`; v1 at `:61-68`). v2 writers: submit-lead (pre-generated lead id), setup-mfa, backfill-lead-pii, and the pii-crypto `encrypt` op for dashboard saves (US-705: the browser sends `targets` and chooses the row id on insert; `pii-crypto/encryptOp.ts`). All server readers are field- and row-aware | us | v2: Grover only (256-bit key), key-separated, rotatable, and bound to its row, so a value copied elsewhere does not open. **Remaining v1 writers:** a values-only `encrypt` request from a browser bundle cached from before US-705 (removed in US-697), and any write made while `PII_KEYRING` is unset | Browser path to v2 done (US-705); v1 → v2 re-wrap runs hourly once the keyring is set (US-695: `_shared/pii-rewrap.ts`, progress in `get_crypto_migration_status()`; copies held); retire PBKDF2 (US-697). Re-wrap completed on: *(owner to record)* |
| Browser mirror of enc:v1 | same | `src/lib/encryption.ts:72-85` | us | No production importer (US-066). Kept for an envelope test | Remove with US-720 |
| Search-console / analytics OAuth access and refresh tokens (`gsc_`, `ga4_`, `bing_webmaster_`, `yandex_webmaster_oauth_credentials`) | **enc:v2** on every write (US-703 slice 1): `access_token`, `refresh_token` sealed per row (`<table>.<column>`, AAD bound to the row id); opened on every read | `supabase/functions/_shared/oauth-credentials.ts` (`sealOAuthTokens`, `openOAuthTokens`); writers gsc-oauth and the three *-oauth-callback functions (row id chosen before insert) and the *-sync refreshes; readers gsc-fetch-properties, gsc-fetch-core-web-vitals, gsc-sync-data, *-sync | us | New and refreshed tokens are ciphertext. Rows connected before US-703 are sealed in place by scheduled-maintenance `oauth_token_seal` (US-713, `_shared/oauth-token-seal.ts`, compare-and-swap `apply_oauth_token_seal`); enc:v1 moves to v2 in the US-695 re-wrap; `get_crypto_migration_status()` reports plaintext/v1/v2 per token column. anon/authenticated cannot SELECT the token columns (verify:schema). A token that will not open reads as "not connected" (reconnect), never reaches the provider as ciphertext | None once the plaintext count reads 0 |
| Enterprise SSO `oidc_client_secret` | AES-256-GCM `enc:v2` (row-bound AAD; `enc:v1` until `PII_KEYRING` is set, then re-wrapped) | `enterprise_sso_config`; set only through `supabase/functions/sso-config-secret` (admins; never echoed); the browser holds no privilege on the column and reads `oidc_client_secret_set`; opened by `supabase/functions/sso-callback/index.ts` (`_shared/sso-secret.ts`), which fails the login with an admin-facing message if it will not open; legacy plaintext sealed by the `oauth_token_seal` maintenance task | us | Done (US-714) | — |
| Retired lead ciphertext digests (`lead_retired_ciphertexts`) | SHA-256 of each enc:v1 value a lead held before its re-wrap | `supabase/migrations/20261203000695_pii_rewrap.sql` | us | Safe (digest of ciphertext, used only for equality with US-254's lock check) | Keep until v1 decryption is removed (US-697) |
| `profiles.phone` (agent's business number) | **none — plaintext, by decision (US-706, 2026-12-03)** | written by `src/hooks/useProfile.ts` and `useAuthStore.updateProfile` (onboarding); unsealed from enc:v1/v2 by scheduled-maintenance `profile_phone_unseal` (`supabase/functions/_shared/profile-phone-unseal.ts`) | us | **Public data.** The agent publishes it: the profile page, listing pages, the page's JSON-LD and lead auto-replies show it, and `anon` holds SELECT on the column. Encrypting it protected nothing and put `enc:v1:…` on pages and in emails. Readers never show ciphertext while rows move (`src/lib/publicPhone.ts`; `agentPhone` in `_shared/agent-contact.ts`; `decryptProfilePhone` in `_shared/gdpr-export.ts`). Copies of another cell's ciphertext are held, not published | If a private agent number is ever needed (e.g. SMS to the agent), it gets its own encrypted column; do not re-encrypt this one |
| Lead / contact `email_hash`, `phone_hash`; `email_suppressions.email_hash` | Written as h2 once `PII_KEYRING` is set: `h2:<kid>:<hex>`, HMAC-SHA-384 under the keyring's `lookup` subkey over `agentbio/lookup/v2\|<field>\|<normalised>`. v1 (HMAC-SHA256, key `lead-email-lookup:v1:` / `lead-phone-lookup:v1:` + `PII_ENCRYPTION_KEY`) is written only while no keyring is set | `supabase/functions/_shared/lookup-hash.ts`; callers `submit-lead`, `pii-crypto`, `scheduled-maintenance`, `marketing-unsubscribe.ts` `isSuppressed`, `email-unsubscribe`, `resend-webhook` | us | Safe (MAC). Every lookup matches v1 and h2 under every kid (leads/contacts: h2 only once `PII_LOOKUP_V1_RETIRED=true`), so the transition and a kid change lose no match (US-711). scheduled-maintenance `lookup_rehash` (US-712, `_shared/lookup-rehash.ts`) moves stored leads/contacts fingerprints to h2 under the active kid; `SELECT * FROM get_lookup_hash_status();` shows what is left. `suppression_rehash` (US-717, `_shared/suppression-rehash.ts`, `collapse_email_suppressions`) re-derives `email_suppressions` rows from the capture tables and collapses each address to one h2 row under the active kid. The `email_suppressions.email_hash` v1 count in `get_lookup_hash_status()` is what still keeps `PII_ENCRYPTION_KEY` alive (opt-outs for addresses in no capture, e.g. Resend bounces); while it is above 0, `isSuppressed` refuses to answer without that key, so the drips send nothing rather than send unchecked. With `PII_LOOKUP_V1_RETIRED=true` (set by the owner once leads.*/contacts.* show only h2) leads and contacts lookups compute and match h2 only (`leadContactLookupKeysFromEnv`, US-718). The drip senders, `resend-webhook` and `email-unsubscribe` (for v2 links) run with `PII_KEYRING` alone; `PII_ENCRYPTION_KEY` must stay set until 2028-12-03 regardless: v1 unsubscribe links already in inboxes are verified with it (without it they get a 503 and the opt-out is lost), and the remaining v1 opt-outs need it | Retire `PII_ENCRYPTION_KEY` (US-697) |
| Marketing unsubscribe tokens | **v2** (US-696): `u2.<kid>.<hex>`, HMAC-SHA-384 under the keyring's `unsubscribe` subkey over `agentbio/unsubscribe/v2\|list\|capture`; verified under the kid it names (any kid still in `PII_KEYRING`). **v1** (legacy): HMAC-SHA256, key `marketing-unsubscribe:v1:` + `PII_ENCRYPTION_KEY` | `supabase/functions/_shared/marketing-unsubscribe.ts` (`signUnsubscribeV2`, `verifyUnsubscribe`) | us | New emails carry v2 once `PII_KEYRING` is set (v1 before). v1 links already sent verify until `V1_TOKENS_ACCEPTED_UNTIL` = 2028-12-03 | Drop v1 after 2028-12-03. Keep a retired kid in the ring as long as its links should work |
| API keys | SHA-256 of 256-bit random values | `supabase/functions/api-keys/index.ts:22`, `supabase/functions/_shared/api-auth.ts:44` | us | Safe | Keep |
| Team invite tokens | SHA-256 of a random token | `supabase/functions/teams/invites.ts:15` | us | Safe | Keep |
| Lead-enrichment tokens | SHA-256 of 32 random bytes | `supabase/functions/_shared/lead-enrichment.ts:17,22` | us | Safe | Keep |
| MFA backup codes (legacy MFA only) | **v2** (US-704): 16 characters from a 32-symbol set (80 bits); stored `b2.<kid>.<base64url>` = HMAC-SHA-384 under the keyring's `mfa-backup-codes` subkey over `agentbio/mfa-backup/v2\|user id\|code`, verified with `crypto.subtle.verify` under the kid it names. Without `PII_KEYRING`: unsalted SHA-256 of the 80-bit code. **Legacy** entries (8 characters, unsalted SHA-256) still verify | `supabase/functions/_shared/mfa-backup-codes.ts`, used by setup-mfa, verify-mfa, disable-mfa, regenerate-backup-codes | us | A leaked table needs the keyring key to guess a v2 code at all, and 2^80 work without it. Old 40-bit codes remain until the user regenerates or moves to native MFA (US-085), which drops the legacy row; the app's screens only take 6-digit TOTP, so backup codes are reachable only through these functions, which are rate-limited and lock out | Retire with the legacy MFA functions once no legacy enrolment is left |
| Login session token hash | SHA-256 of 32 random bytes | `src/hooks/useLoginSecurity.ts:146` | us | Safe | Keep |
| Random values | `crypto.getRandomValues`, Postgres `gen_random_bytes(32)` | many; `supabase/migrations/20260806000005_squashed_baseline.sql:1120` | us | Safe | Keep |
| Passwords | bcrypt | Supabase GoTrue | vendor | Safe (not a quantum target) | Keep |
| Database backups | `scripts/backup-encrypt.sh` (US-701): pg_dump streamed into either age ≥ 1.3 post-quantum recipients (ML-KEM-768 + X25519, `age1pq1…`) or OpenPGP symmetric AES-256 with S2K SHA-512; never a plaintext file on disk. X25519-only, SSH and RSA recipients are refused | `scripts/backup-encrypt.sh`; round trip in CI (`verify-backend.yml`) | us | Safe once the Coolify backup job uses it (owner action). Until then: **unknown** | See "Database backups" below |
| GDPR data exports | Private `gdpr-exports` bucket; the subject gets a signed link (bearer credential) valid for 7 days, after which the file is purged | `supabase/functions/_shared/gdpr-export-queue.ts` (`EXPORT_LINK_TTL_SECONDS`) | us | The file is plaintext in storage for up to 7 days; the link is served over the TLS in section 3. A storage-volume backup taken meanwhile holds it, so storage backups need the same cipher | Encrypt storage-volume backups the same way (owner action, US-701) |

## 2. Authentication and signatures

| What | Primitive | Where (file:line) | Owner | Status | Target |
| --- | --- | --- | --- | --- | --- |
| Supabase JWTs (anon, service_role, sessions) | HS256 (HMAC-SHA256), shared `JWT_SECRET` | `generate-supabase-keys.js` (alg; 32-byte default secret); verified by GoTrue/Kong; strength rule `supabase/functions/_shared/secret-strength.ts` (Node copy `scripts/lib/secret-strength.mjs`) | us (choice) / vendor (implementation) | **Safe: symmetric, by decision (US-700, 2026-12-03).** A MAC is untouched by Shor; a 256-bit secret keeps ~128-bit strength against Grover. The key generator refuses a supplied secret under 256 estimated bits (and the docs' published placeholder) unless `--allow-weak-secret`; the edge-functions server logs a SECURITY WARNING at boot when its `JWT_SECRET` is weaker | **Decision: do not switch to Supabase's asymmetric ES256/RS256 signing keys** — Shor breaks both — until GoTrue supports ML-DSA (FIPS 204) JOSE/COSE signing. Review quarterly (next: 2027-03) |
| OAuth state + PKCE verifier | HMAC-SHA256; S256 challenge | `supabase/functions/oauth-proxy/oauth.ts` (`signState`, `derivePkceVerifier`, `resolveStateSecret`, `pkceChallenge`) | us | Safe (MAC). `OAUTH_STATE_SECRET` is used only when it carries 256 bits (32 random bytes; US-700, was 32 characters); otherwise the fallback derived from the service-role key under the `oauth-state-v1:` label, with a warning in the log | Keep the derived fallback for deployments without the secret; the keyring's `oauth-state` subkey can replace both later |
| TOTP | HMAC-SHA1, 6 digits, 30 s, ±1 step (RFC 6238); 160-bit secret stored `enc:v2` | `supabase/functions/_shared/totp.ts` (the one copy since US-702), used by setup-mfa, verify-mfa, disable-mfa, regenerate-backup-codes; RFC 6238/4226 vectors in `totp.test.ts` | us (RFC-constrained) | **Safe as a MAC; accepted risk (US-702, 2026-12-03).** HMAC is not Shor-exposed; Grover leaves the 160-bit key at ~80 bits against a code good for ~90 s, and verification is rate-limited and locks out. SHA-1 kept because authenticator apps assume it (**allowlisted**) | Keep. Revisit only if authenticator apps widely support SHA-256 TOTP, or when moving users to native Supabase MFA (US-085) |
| Google Indexing API service-account grant | RS256 (RSASSA-PKCS1-v1_5, SHA-256) | `supabase/functions/google-indexing/index.ts:36,82,89` | vendor | **Shor** (**allowlisted**) | Vendor register; switch when Google offers a PQ grant (US-702) |
| Inbound Stripe webhooks | HMAC-SHA256 via Stripe SDK, SubtleCrypto provider | `supabase/functions/stripe-webhook/index.ts:37,57` | vendor | Safe (MAC) | Keep |
| Inbound Resend webhooks | HMAC-SHA256 (Svix scheme) | `supabase/functions/_shared/resend-webhook.ts:65-66` | vendor | Safe (MAC) | Keep |
| SSO (OIDC; SAML refused, US-233) | IdP ID tokens are typically RS256. We **decode without verifying** (`decodeJwtPayload`) and trust the TLS back-channel to the token endpoint | `supabase/functions/sso-callback/index.ts` | vendor (IdP) | Exposure is the TLS leg to the IdP, not RS256 | Covered by the TLS work (US-698/699); vendor register (US-702) |

## 3. Data in transit

All key exchange is classical (ECDHE) unless both ends offer the hybrid group
X25519MLKEM768 (ML-KEM-768, FIPS 203, combined with X25519).

| Leg | Terminates at | Owner | Status (2026-12-03) | Target |
| --- | --- | --- | --- | --- |
| Browser → agentbio.net / www | Cloudflare | vendor | Cloudflare offers hybrid PQ by default to browsers that support it | Probed weekly by `.github/workflows/pqc-tls-probe.yml` (`scripts/pqc-tls-probe.mjs`, US-699) |
| Browser → api.agentbio.net, functions.agentbio.net | Traefik on Contabo (`functions.` is not behind Cloudflare) | us | **Unverified until the first probe run.** The cloud sandbox's egress proxy terminates TLS, so it is probed from GitHub Actions | Weekly probe (US-699); Traefik ≥ v3.4 / Go ≥ 1.24, steps in `docs/security/TLS_PQC.md` |
| Cloudflare → origin | Traefik on Contabo | us | Unverified (not probeable from outside) | Zone setting `origin_post_quantum_encryption` = `preferred`; Traefik ≥ v3.4 (`TLS_PQC.md` leg 4) |
| Edge functions → Supabase, Postgres, Stripe, Resend, OpenAI, Google, IdPs | Deno runtime | us | **PQ offered, not led with** (US-698): the `Dockerfile` pins `denoland/deno:2.9.8` by digest. It offers X25519MLKEM768 but lists it last and sends only an X25519 key share (1.42.0 did not offer it at all). Measured 2026-12-03: a server that insists on PQ (Go, via HelloRetryRequest) gets X25519MLKEM768; an OpenSSL 3.5 server accepting both gets **X25519**. Per vendor: measured weekly from the first run after merge (US-709) by `.github/workflows/pq-runtime.yml` (step "the group each vendor negotiates", table in the run summary and the `vendor-groups` artifact) through `scripts/pq-tls-probe/vendor-groups.mjs`, a CONNECT proxy that reads the plaintext hellos without terminating TLS. A vendor that answers with a HelloRetryRequest gets ML-KEM, and rustls then leads with ML-KEM to that name for the life of the process (every function runs in the one `edge-functions-server.ts` process, so until the container restarts); a vendor that accepts the X25519 share stays classical. First results: see "Measured vendor key exchange" below. Pin guarded by `src/test/edgeRuntimePin.test.ts` | Record the first run and decide on the egress option (US-715) |
| App → Postgres | Postgres TLS | us | **Classical.** PostgreSQL ≤ 17 (the Supabase images) can only use one EC curve; no version offers ML-KEM by default | `sslmode=verify-full` now; PQ needs PostgreSQL 18+ on OpenSSL 3.5+ with `ssl_groups` set explicitly (`TLS_PQC.md` leg 7) |
| HSTS | `public/_headers:18` | us | `max-age=31536000; includeSubDomains` | Consider `preload` (US-699) |

## 4. Vendor register

US-702. Cryptography we depend on but do not control. "Published" is what
the vendor says; "Measured" is what our own probes saw. Nothing here is
counted as safe until it is measured. Review dates are the quarterly review
below.

| Vendor | Hosts we use | Our quantum-vulnerable surface | PQ status | What to ask / watch | Reviewed |
| --- | --- | --- | --- | --- | --- |
| Cloudflare | agentbio.net, www (edge); api.cloudflare.com (deploy hook) | Browser TLS at the edge; edge→origin TLS | Published: hybrid X25519MLKEM768 to supporting browsers and, opt-in, to origins. Measured: weekly by `pqc-tls-probe.yml` (US-699) | Keep `origin_post_quantum_encryption` = `preferred` (`TLS_PQC.md` leg 4) | 2026-12-03 |
| Supabase (self-hosted, our own Contabo host) | api.agentbio.net | GoTrue JWTs (HS256, a MAC: safe); Kong/Traefik TLS; Postgres TLS (classical, `TLS_PQC.md` leg 7) | Ours to configure: Traefik ≥ v3.4 / Go ≥ 1.24 for hybrid TLS; PostgreSQL 18 + OpenSSL 3.5 for PQ Postgres TLS | Watch GoTrue for ML-DSA JWT support; stay on HS256 meanwhile (US-700) | 2026-12-03 |
| Stripe | api.stripe.com; inbound webhooks | TLS to the API; webhooks are HMAC-SHA256 (safe) | Measured: pending the first `pq-runtime.yml` run (US-715) | Ask for their PQ TLS roadmap if the measurement shows X25519 | 2026-12-03 |
| Resend | api.resend.com; inbound webhooks (Svix HMAC) | TLS to the API (lead and subscriber email content) | Measured: pending (US-715) | As Stripe | 2026-12-03 |
| OpenAI, Anthropic, Lovable | api.openai.com, api.anthropic.com, ai.gateway.lovable.dev, lovable.app | TLS carrying listing and profile text to the model | Measured: pending (US-715) | Avoid sending lead PII to them; ask for PQ TLS roadmap | 2026-12-03 |
| Google | oauth2/accounts/www/indexing/analyticsdata/analyticsadmin/chromeuxreport.googleapis.com | **RS256 service-account grant we sign** (`google-indexing/index.ts`, allowlisted); RS256 ID tokens; OAuth tokens over TLS | Published: hybrid ML-KEM on Google front ends. No PQ alternative to the RS256 JWT grant yet. Measured: pending (US-715) | Switch the grant when Google offers an ML-DSA or symmetric alternative; until then the private key lives only in the edge app's environment | 2026-12-03 |
| Microsoft (Bing Webmaster, Entra ID SSO) | ssl.bing.com, api.bing.microsoft.com, login.microsoftonline.com | OAuth tokens over TLS; RS256 ID tokens (decoded, not verified; the TLS leg is the exposure) | Measured: pending (US-715) | PQ TLS roadmap for Entra ID token endpoints | 2026-12-03 |
| Apple (Sign in with Apple) | appleid.apple.com | OAuth token exchange over TLS (the client secret is an ES256 JWT Apple requires, generated offline and set in the environment; it expires within 6 months); Apple-signed ID tokens | Measured: pending (US-715) | PQ roadmap for Sign in with Apple; the ES256 client secret is Apple-mandated (Shor-exposed, vendor-owned) | 2026-12-03 |
| Yandex | oauth.yandex.ru, api.webmaster.yandex.net | OAuth tokens over TLS | Measured: pending (US-715) | Low priority: SEO data only | 2026-12-03 |
| Zapier, Make | hooks.zapier.com, hook.{us1,eu1,eu2}.make.com | **Lead PII sent to agents' webhooks** over TLS | Measured: pending (US-715) | Highest-value outbound leg after Resend: decide with US-715 whether PII calls need an ML-KEM egress | 2026-12-03 |
| Slack | hooks.slack.com | SEO alerts over TLS (no PII) | Measured: pending (US-715) | Low priority | 2026-12-03 |
| Enterprise customers' IdPs (Okta, Entra ID, Google) | chosen by the customer (`DYNAMIC_DESTINATIONS`) | Token-endpoint TLS; RS256 ID tokens | Not measurable centrally | Ask in the enterprise security questionnaire | 2026-12-03 |

The host list is `VENDOR_HOSTS` in `scripts/pq-tls-probe/vendor-groups.mjs`;
a test fails when a function starts calling a host not on it, so add a row
here in the same change.

## 5. Review

Quarterly (first week of March, June, September and December), and whenever
NIST, NSA or CISA publish new guidance. Record each review in the log below
and update "Last reviewed" at the top.

Checklist:

- [ ] **NIST IR 8547**: are 2030 (deprecated) and 2035 (disallowed) still the
      dates for RSA/ECC? Any new date for SHA-1 or 112-bit security?
- [ ] **FIPS 203/204/205, CNSA 2.0**: any new parameter guidance (ML-KEM-1024
      for NSS, ML-DSA levels)?
- [ ] **ML-DSA in JOSE/JWT** (IETF COSE/JOSE drafts): is there an RFC, and does
      GoTrue support it? Until then, stay on HS256 (US-700).
- [ ] **Runtime versions**: Deno in the `Dockerfile` (pinned by digest), Traefik
      and its Go version on Contabo, OpenSSL on the host, PostgreSQL. Does each
      offer and lead with X25519MLKEM768? (`TLS_PQC.md`, US-698/US-715)
- [ ] **Probes**: the last `pqc-tls-probe.yml` and `pq-runtime.yml` runs are
      green; copy new measurements into "Measured vendor key exchange".
- [ ] **Vendor register**: re-check each row's PQ status and update its
      review date. Add rows for any new host in `VENDOR_HOSTS`.
- [ ] **Allowlist**: every entry in `src/test/cryptoPolicy.ts` is still needed;
      remove the ones whose use is gone.
- [ ] **Keys**: `get_crypto_migration_status()` (v1 / plaintext / held = 0?),
      `get_crypto_kid_status()` and `get_lookup_hash_status()`; any kid due
      for retirement (`KEY_ROTATION.md`)?
- [ ] **Backups**: the latest backup was made by `scripts/backup-encrypt.sh`
      and a `verify` of it passes (US-701).
- [ ] **Open stories**: walk the open `pqc` stories in `prd.json`.

Review log:

| Date | By | Outcome |
| --- | --- | --- |
| 2026-12-03 | US-692…US-721 programme | Inventory built; register and checklist created (US-702). Next review: 2027-03. |

## Measured vendor key exchange

US-709. The group each host the edge functions call negotiates with the
production image (Deno 2.9.8, its own `fetch`). The host list is
`VENDOR_HOSTS` in `scripts/pq-tls-probe/vendor-groups.mjs`; a test fails when
a function starts calling a host that is not on it. The handshake reader
`scripts/pq-tls-probe/tls-hello.mjs` names classical groups only to report
them (**allowlisted**, `shor-vulnerable` x2).

Not measurable centrally (`DYNAMIC_DESTINATIONS`): an enterprise customer's IdP
token endpoint (sso-callback) and a generic alert webhook an agent configures
(send-seo-notification). Their key exchange is whatever that server picks.

**Not yet measured.** This sandbox cannot: its egress proxy terminates TLS.
The first run of `pq-runtime.yml` after merge writes the table to its run
summary; copy it here with its date (US-715).

Rotating the keyring (add a kid, switch `PII_ACTIVE_KID`, let `pii_rewrap` move `enc:v2` values off the old kid, drop it): `docs/security/KEY_ROTATION.md` (US-697). `get_crypto_kid_status()` shows what each kid still holds.

## Database backups

US-701. `scripts/backup-encrypt.sh dump <file>` streams `pg_dump --format=custom`
straight into the cipher; `verify <file>` decrypts the whole file (so the
integrity check runs) and lists it; `decrypt <file> | pg_restore …` restores.
CI dumps the migrated schema, verifies it, restores it into an empty database
and compares the table count on every push.

Choose one mode:

| Mode | Cipher | The server holds | Kept offline, in the vault |
| --- | --- | --- | --- |
| Recipient (preferred) | age ≥ 1.3.0 to `age1pq1…` recipients: ML-KEM-768 + X25519 hybrid, ChaCha20-Poly1305 payload | `BACKUP_AGE_RECIPIENTS_FILE`, a public recipient only: the server cannot read its own backups | The identity (`AGE-SECRET-KEY-PQ-1…`), item "AgentBio backup identity <year>". Needed only to restore |
| Passphrase | OpenPGP symmetric, AES-256, S2K SHA-512 (65M iterations), integrity-protected | `BACKUP_PASSPHRASE_FILE`: at least 32 random characters (`openssl rand -base64 32`) | The same passphrase, item "AgentBio backup passphrase <year>". Losing it loses every backup |

The values never appear in this repository, a log or a ticket. A backup made
before the switch, or under an X25519-only age key, is a harvest-now-decrypt-later
target: re-encrypt it with this script or delete it.

Before switching Coolify to recipient mode, generate the key with a real age
≥ 1.3.0 (`age-keygen -pq`) and run `check`, `dump` and `verify` once against
staging: CI tests that mode against a stub, because the runner's age predates
post-quantum recipients.

Out of scope of the script: the Supabase storage volume (avatars, listing
photos, `gdpr-exports`). Back it up with a tool whose at-rest cipher is
symmetric AES-256 or ChaCha20 (restic, or `tar | age -R` with the same
post-quantum recipients).
