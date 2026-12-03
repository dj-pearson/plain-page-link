# Cryptographic bill of materials (CBOM) — AgentBio

Last reviewed: 2026-12-03 (US-692). Plan: `POST_QUANTUM_PLAN.md`.
Guard: `src/test/cryptoPolicy.test.ts` fails on any new RSA / ECC / SHA-1 /
MD5 / non-GCM-256 AES / PBKDF2 use that is not allowlisted here.

**Quantum status key**
- **Shor**: a cryptographically relevant quantum computer breaks it outright.
  NIST IR 8547 deprecates these in 2030 and disallows them in 2035.
- **Grover**: security roughly halves. Fine at 256-bit keys; marginal below 128.
- **Safe**: not materially affected at the parameters used.

## 1. Data at rest (we own)

| What | Primitive | Where | Status | Target |
| --- | --- | --- | --- | --- |
| Lead / contact email & phone (`leads.encrypted_email`, `encrypted_phone`; `contacts.*`), MFA `totp_secret` | AES-256-GCM, 96-bit IV; key = PBKDF2-SHA256(100k, 16-byte salt) of `PII_ENCRYPTION_KEY`; envelope `enc:v1:` | `supabase/functions/_shared/encryption.ts` (callers: pii-crypto, submit-lead, notify-lead, gdpr-export, scheduled-maintenance, backfill-lead-pii, setup/verify/disable-mfa, regenerate-backup-codes) | Grover (AES-256 is fine). **Gaps:** the master secret only has to be 16 characters, so the real key strength can be well under 256 bits. No key id, so it cannot be rotated. No AAD, so ciphertext moved to another row still decrypts. | `enc:v2`: HKDF-SHA-512 keyring subkey, kid, AAD = table:column:row (US-693/694/695), then PBKDF2 retired (US-697) |
| Browser mirror of enc:v1 | same | `src/lib/encryption.ts` | No production importer (US-066). Kept for an envelope test | Remove with US-697 |
| **OAuth refresh/access tokens for search-console integrations** | **none — plaintext** | `gsc_oauth_credentials`, `bing_webmaster_oauth_credentials`, `yandex_webmaster_oauth_credentials` (written by gsc-oauth, *-oauth-callback) and the GA4 equivalent | Not encrypted at rest. Not a quantum issue, but they are long-lived credentials | Encrypt as `enc:v2` (US-703) |
| Lead / contact `email_hash`, `phone_hash` | HMAC-SHA256, key material `lead-*-lookup:v1:` + `PII_ENCRYPTION_KEY` | `supabase/functions/_shared/spam-guard.ts` | Safe (MAC). **Gap:** keyed from the encryption secret, which blocks rotating it | HMAC-SHA-384 under a dedicated lookup subkey (US-696) |
| Marketing unsubscribe tokens | HMAC-SHA256 keyed from `PII_ENCRYPTION_KEY` | `supabase/functions/_shared/marketing-unsubscribe.ts` | Safe (MAC); same key-reuse gap | Dedicated subkey, v1 accepted for 24 months (US-696) |
| API keys, team invite tokens, lead-enrichment tokens, MFA backup codes | SHA-256 of 256-bit random values | `_shared/api-auth.ts`, `teams/invites.ts`, `_shared/lead-enrichment.ts`, `setup-mfa`, `verify-mfa`, `regenerate-backup-codes` | Safe (preimage of a 256-bit random value; about 128-bit work against Grover) | Keep |
| Login session token hash | SHA-256 of 32 random bytes | `src/hooks/useLoginSecurity.ts:146` | Safe | Keep |
| Random values | `crypto.getRandomValues`, Postgres `gen_random_bytes(32)` | many | Safe | Keep |
| Passwords | bcrypt (Supabase GoTrue) | vendor | Safe (not a quantum target) | Keep |
| Database backups / exports | **undocumented** | Coolify / Contabo | Unknown. Prime harvest-now-decrypt-later target | AES-256 or ML-KEM-768+X25519 hybrid recipients (US-701) |

## 2. Authentication and signatures

| What | Primitive | Where | Status | Target |
| --- | --- | --- | --- | --- |
| Supabase JWTs (anon, service_role, sessions) | HS256 (HMAC-SHA256), shared `JWT_SECRET` | self-hosted GoTrue; `generate-supabase-keys.js` | Safe if the secret is at least 256 bits | Enforce 32-byte minimum. **Do not** move to asymmetric ES256/RS256 signing keys until ML-DSA (FIPS 204) JOSE support exists (US-700) |
| OAuth state + PKCE verifier | HMAC-SHA256 under `OAUTH_STATE_SECRET` (or a labelled derivation of the service-role key), S256 challenge | `supabase/functions/oauth-proxy/oauth.ts` | Safe (MAC) | Require 32 random bytes (US-700) |
| TOTP | HMAC-SHA1, 6 digits, 30 s (RFC 6238) | `supabase/functions/setup-mfa/index.ts`, `supabase/functions/verify-mfa/index.ts`, `supabase/functions/disable-mfa/index.ts`, `supabase/functions/regenerate-backup-codes/index.ts` | Safe as a MAC; SHA-1 kept for authenticator compatibility (**allowlisted**) | Consolidate into `_shared/totp.ts`; accepted risk (US-702) |
| Google Indexing API service-account grant | RS256 (RSASSA-PKCS1-v1_5, SHA-256) | `supabase/functions/google-indexing/index.ts` | **Shor**. Vendor-mandated (**allowlisted**) | Vendor register; switch when Google offers a PQ grant (US-702) |
| Inbound Stripe webhooks | HMAC-SHA256 (Stripe SDK, SubtleCrypto provider) | `supabase/functions/stripe-webhook/index.ts` | Safe (MAC), vendor-defined | Keep |
| Inbound Resend webhooks | HMAC-SHA256 (Svix scheme) | `supabase/functions/_shared/resend-webhook.ts` | Safe (MAC), vendor-defined | Keep |
| SSO | OIDC only; SAML refused (US-233). IdP ID tokens are typically RS256 | `supabase/functions/sso-*`, `_shared/sso.ts` | **Shor** at the IdP, vendor-owned | Vendor register (US-702) |

## 3. Data in transit

All key exchange is classical (ECDHE) unless both ends offer the hybrid group
X25519MLKEM768 (ML-KEM-768, FIPS 203, combined with X25519).

| Leg | Terminates at | Status (2026-12-03) | Target |
| --- | --- | --- | --- |
| Browser → agentbio.net / www | Cloudflare | Cloudflare offers hybrid PQ by default to browsers that support it | CI probe confirms weekly (US-699) |
| Browser → api.agentbio.net, functions.agentbio.net | Cloudflare or Coolify/Traefik (to confirm) | **Unverified.** The cloud sandbox's egress proxy terminates TLS, so a probe from there is meaningless | CI probe + origin runbook (US-699) |
| Cloudflare → origin | Traefik on Contabo | Unverified | Cloudflare PQ-to-origin; Traefik on Go ≥ 1.24 (US-699) |
| Edge functions → Supabase, Postgres, Stripe, Resend, OpenAI, Google | Deno runtime | **Classical.** `Dockerfile` pins `denoland/deno:1.42.0` (April 2024), from before hybrid ML-KEM | Current Deno 2.x with X25519MLKEM768 (US-698) |
| App → Postgres | Postgres TLS | Unverified | `sslmode=verify-full`; OpenSSL ≥ 3.5 on the database host (US-699) |
| HSTS | `public/_headers` | `max-age=31536000; includeSubDomains` | Consider `preload` (US-699) |

## 4. Vendor register (summary; full register in US-702)

| Vendor | Our quantum-vulnerable surface | Ask / watch |
| --- | --- | --- |
| Cloudflare | Edge TLS, origin TLS | PQ-to-origin enabled on the zone |
| Supabase (self-hosted) | GoTrue JWT algorithm options; Kong/Traefik TLS | Stay on HS256; watch for ML-DSA JWT support |
| Google | RS256 service-account grant; OIDC ID tokens | PQ signature roadmap |
| Stripe, Resend | TLS only (webhooks are HMAC) | Both already offer X25519MLKEM768 |
| OIDC identity providers (Okta, Azure AD, Google) | RS256 ID tokens | PQ signature roadmap |

## 5. Review

Quarterly, and whenever NIST, NSA or CISA publish new guidance: re-run the
inventory grep, update this file's date, and check NIST IR 8547 dates, ML-DSA
JOSE status, and the Deno, Traefik and OpenSSL versions in use.
