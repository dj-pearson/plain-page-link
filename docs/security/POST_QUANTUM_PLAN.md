# Post-quantum readiness plan — AgentBio

Opened 2026-12-03. Stories US-692 to US-702 in `prd.json`, lane `pqc`.

## Why now

On 2026-12-02 ONCD, NSA and CISA issued a joint statement, *Recent Advances in
Cryptographic and Cybersecurity Capabilities*. It says frontier AI developers
have disclosed discoveries that "impact the security of some cryptography
currently in use". It assesses that there is no immediate, widespread threat,
and it calls on industry to upgrade "expeditiously" under EO 14412 (post-quantum
readiness). The statement names no algorithms or dates, so this plan is
measured against the published standards:

| Standard | What it requires |
| --- | --- |
| NIST FIPS 203 / 204 / 205 | ML-KEM (key exchange), ML-DSA and SLH-DSA (signatures) |
| NIST IR 8547 | RSA, ECDSA, ECDH and other quantum-vulnerable public-key algorithms deprecated 2030, disallowed 2035 |
| CNSA 2.0 | AES-256, SHA-384/512, ML-KEM-1024, ML-DSA-87; hybrid during transition |

We aim to **exceed** these: hybrid PQ key exchange on every TLS leg we
control, 256-bit symmetric keys only, SHA-384 for new keyed hashes, and key
rotation that can be rehearsed.

## Where we stand (inventory, 2026-12-03)

Data at rest is symmetric, so quantum computers do not break it outright. The
real exposures are elsewhere:

1. **Key hygiene, not the cipher.** PII is AES-256-GCM. But the key is
   PBKDF2-derived from a password-style secret (minimum 16 characters), and the
   same secret also keys the lookup HMACs and the unsubscribe tokens. It has no
   key id and no row binding (AAD), so it cannot be rotated.
2. **Transport (harvest now, decrypt later).** The edge-functions image is Deno
   1.42.0 (April 2024), whose TLS predates hybrid ML-KEM, so every outbound
   call from functions uses classical key exchange only (US-698: Deno 2.9.8
   offers X25519MLKEM768 but leads with an X25519 key share, so a server that
   accepts both may still choose X25519; US-709). The origin legs
   (Coolify/Traefik, Postgres) are unverified. This sandbox cannot check them:
   its egress proxy terminates TLS, so the probe has to run in CI.
3. **Signatures.** Auth JWTs are HS256 (symmetric, which is fine). The one
   quantum-vulnerable signature we produce is Google's mandated RS256
   service-account grant. That belongs to the vendor; we track it.
4. **Backups and exports** are the data most worth harvesting, and their
   encryption is not documented.

## Sequence

| # | Story | Pri | Outcome |
| --- | --- | --- | --- |
| 1 | US-692 | 1 | CBOM + guard test that blocks new weak/quantum-vulnerable primitives |
| 2 | US-693 | 1 | Keyring: 256-bit keys, kid, HKDF-SHA-512 per-purpose subkeys |
| 3 | US-694 | 1 | `enc:v2`: AES-256-GCM, kid, AAD bound to table:column:row |
| 4 | US-695 | 1 | Re-encrypt all v1 data; admin-visible remaining counts |
| 5 | US-698 | 1 | Deno 2.x runtime negotiating X25519MLKEM768 outbound |
| 6 | US-696 | 2 | Lookup hashes + unsubscribe tokens on own subkeys, HMAC-SHA-384 |
| 7 | US-697 | 2 | Retire PII_ENCRYPTION_KEY; rotation runbook, rehearsed in a test |
| 8 | US-699 | 2 | Weekly CI probe for hybrid PQ TLS on every public host; origin runbook |
| 9 | US-700 | 2 | Enforce HS256 with 256-bit secret; do not adopt ES256/RS256 keys |
| 10 | US-701 | 3 | Backups/exports encrypted with AES-256 or ML-KEM hybrid recipients |
| 11 | US-702 | 3 | Vendor register, TOTP consolidation, quarterly review |

## Outbound key exchange: pending owner decision (US-709 / US-715)

Deno 2.9.8 offers X25519MLKEM768 but sends an X25519 key share first.
Measured (US-709, 2026-12-03, local controls with the real runtime):

- a server that wants ML-KEM answers with a HelloRetryRequest and gets
  **X25519MLKEM768**; rustls then remembers that per server name and leads
  with ML-KEM on later connections from the same process;
- a server that accepts the X25519 share (OpenSSL with default settings)
  stays **X25519**, with no retry and nothing remembered.

So the exposure is exactly the vendors in the second group. Which those are
comes from the first CI run (`pq-runtime.yml`, run summary). Then choose one:

1. **Wait for Deno** (recommended while the classical list is short or holds
   no PII vendor): `pq-runtime.yml` logs the client group order weekly; raise
   the pin when it starts with X25519MLKEM768.
2. **Egress proxy for PII calls**: a TLS-originating proxy (Go 1.24+ leads
   with ML-KEM by default) for the calls that carry lead or contact data to a
   classical vendor (Resend, Zapier and Make webhooks). Costs a service to run and a
   second TLS hop it must verify; only worth it if one of those is classical
   and has not moved within a quarter.

The largest PII leg, the functions' calls to Supabase (`api.agentbio.net`,
Kong behind Traefik), needs neither option: it is fixed on the server side,
where Traefik v3.4+ answers an X25519-only key share with a HelloRetryRequest
for ML-KEM (`TLS_PQC.md` legs 2 and 6). Check that production `SUPABASE_URL`
is that public host; if it is an internal `http://` address on the Coolify
network, that leg never leaves the host and carries no TLS at all.

Recorded decision: _pending (owner)_.

## Owner actions this programme will need

- Generate and set `PII_KEYRING` and `PII_ACTIVE_KID` on functions.agentbio.net
  (US-693). Keep `PII_ENCRYPTION_KEY` until US-697 says it can go.
- Redeploy edge functions after US-694 and US-698, then run the
  re-encryption job until it reports zero (US-695/696).
- Confirm Traefik/Go version and Cloudflare post-quantum-to-origin settings
  (US-699); switch backups to the encrypted pipeline (US-701).

## Out of scope / deliberately unchanged

- TOTP stays HMAC-SHA1 (RFC 6238; authenticator compatibility; HMAC is not
  Shor-exposed). Recorded as accepted risk in US-702.
- Supabase password hashing (bcrypt in GoTrue) is not quantum-relevant.
- Inbound Stripe and Resend webhook HMAC-SHA256 is vendor-defined and
  quantum-safe as a MAC.
