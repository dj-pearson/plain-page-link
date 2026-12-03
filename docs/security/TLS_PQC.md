# Post-quantum TLS: every leg, its status, and how to close it

US-699. Part of the post-quantum programme (`POST_QUANTUM_PLAN.md`). The
inventory of everything else is in `CRYPTOGRAPHY.md`.

**Why transport first.** An attacker can record TLS traffic today and decrypt
it once a large quantum computer exists ("harvest now, decrypt later"). Lead
contact details, session tokens and webhook payloads cross these legs. The fix
is hybrid key exchange, **X25519MLKEM768**: ML-KEM-768 (FIPS 203) combined with
X25519, so the session stays safe as long as either one holds. It needs TLS
1.3 and both ends offering the group. Certificates and signatures (RSA/ECDSA)
are a separate, later problem (NIST IR 8547: deprecated 2030), not covered
here.

## How it is checked

`.github/workflows/pqc-tls-probe.yml` runs every Monday, on demand (Actions →
"PQ TLS probe (production)" → Run workflow), and on pull requests that touch
the probe (pull requests run only the two controls, not production). `scripts/pqc-tls-probe.mjs` connects to each host offering **only**
X25519MLKEM768 and requiring TLS 1.3, so a completed handshake proves the
host chose the hybrid group. A failing host fails the run and is named in the
log, the annotation and the run summary. Two local controls run first: a
PQ-only server must pass and a classical-only one (OpenSSL 3.0) must fail, so
a green run means something.

Run it yourself (Node 22.20+ or 24, which bundle OpenSSL 3.5):

```bash
node scripts/pqc-tls-probe.mjs                       # agentbio.net, www., api., functions.
node scripts/pqc-tls-probe.mjs db.example.com:443    # any host[:port]
```

Hosts: the script's defaults, or the repository variable `PQC_PROBE_HOSTS`
(Settings → Secrets and variables → Actions → Variables), or the dispatch
input. Do not run it from a cloud sandbox: its egress proxy terminates TLS, so
it measures the proxy.

## The legs

Status as of 2026-12-03. "Unverified" means nobody has measured it yet; the
first workflow run after merge settles the probed ones.

| # | Leg | Terminates at | Status | Owner action to close it |
| --- | --- | --- | --- | --- |
| 1 | Browser → `agentbio.net`, `www.agentbio.net` | Cloudflare edge | Cloudflare offers X25519MLKEM768 to every client that does (vendor-stated); probed weekly | None. If the probe fails, check the zone has not been moved off Cloudflare's proxy |
| 2 | Browser → `functions.agentbio.net` | **Traefik on Contabo** (Coolify), not Cloudflare (`docs/deploy/edge-functions.md`) | Unverified; probed weekly | Traefik is written in Go. Go 1.24+ offers X25519MLKEM768 by default, so **Traefik v3.4 or later** does too (built on Go ≥ 1.24). Check the version in Coolify → Servers → Proxy; update the proxy if older. Do **not** set `curvePreferences` in a Traefik TLS option, which replaces Go's default list and drops ML-KEM |
| 3 | Browser → `api.agentbio.net` (Supabase Kong) | Traefik on Contabo, or Cloudflare if proxied | Unverified; probed weekly | Same as 2. If the DNS record is proxied (orange cloud), it is leg 1 plus leg 4 |
| 4 | Cloudflare → origin | Origin's TLS (Traefik) | Unverified; cannot be probed from outside | Set the zone setting **`origin_post_quantum_encryption` to `preferred`** (Cloudflare API: `PUT /zones/{zone_id}/cache/origin_post_quantum_encryption` with `{"value":"preferred"}`, using an API token with Zone Settings edit). `supported` (the default) also works with Traefik, which asks for the ML-KEM share by HelloRetryRequest; `preferred` sends it first. Then leg 2's Traefik version applies. Keep the SSL mode **Full (strict)** |
| 5 | Edge functions → Supabase, Stripe, Resend, OpenAI, Google, IdPs | Deno 2.9.8 in the edge-functions image (US-698) | **Offered, not led with.** Deno offers the hybrid group but sends only an X25519 key share. A server that insists on PQ (HelloRetryRequest) gets it, and rustls then leads with ML-KEM to that name for the life of the process; one that accepts the X25519 share stays classical. Measured per vendor weekly (US-709, `pq-runtime.yml`) | US-715: record the first measurement; decide whether calls carrying PII to a classical vendor go through an egress proxy that leads with ML-KEM |
| 6 | Edge functions → Supabase (`SUPABASE_URL`) | Kong behind Traefik | As 5 on the client side, as 2/3 on the server side | Closes when 2/3 and US-709 close |
| 7 | App and CI → Postgres | Postgres's own TLS | **Classical**, by the server's limits | Now: connect with `sslmode=verify-full` (not `require`, which skips the certificate check). PQ is not reachable on PostgreSQL ≤ 17, the version in the self-hosted Supabase images: `ssl_ecdh_curve` takes a single EC curve. It needs **PostgreSQL 18+** built on **OpenSSL 3.5+** (check with `ldd $(which postgres) \| grep ssl` and `openssl version` on the host; `SHOW ssl_library` does not give the version) **and** `ssl_groups = 'X25519MLKEM768:X25519:prime256v1'`, because 18's default (`X25519:prime256v1`) leaves ML-KEM out. Closes with the next major Postgres upgrade (an owner action, recorded in `progress.txt`) |
| 8 | Backups and exports at rest | — | See US-701 | Not a TLS leg: encrypted backups are tracked there |

### Minimums on every server we run

- TLS 1.3 preferred, **TLS 1.2 minimum**; nothing older. (ML-KEM is TLS 1.3 only, so a 1.2 connection is always classical.)
- Go servers (Traefik): no `curvePreferences` override unless the list starts
  with `X25519MLKEM768`; Go's default already includes it. Never set
  `GODEBUG=tlsmlkem=0`.
- PostgreSQL 18+: `ssl_groups` **must** be set, starting with
  `X25519MLKEM768`; its default is classical.
- HSTS is already `max-age=31536000; includeSubDomains` (`public/_headers`).
  Adding `preload` is a separate decision: it is hard to undo.

## When the probe fails

1. Open the failed run. The step "Probe the public hosts" names each host,
   with the TLS error.
2. `handshake failure` / `no shared group`: the host speaks TLS 1.3 but not
   ML-KEM. For `functions.` and `api.`, update Traefik (leg 2). For
   `agentbio.net` / `www.`, check the Cloudflare proxy is on.
3. `protocol version`: the host is TLS 1.2 only. Fix the TLS options first.
4. `ENOTFOUND` / `ECONNREFUSED` / timeout: the host is down or renamed. Fix
   `PQC_PROBE_HOSTS` if the name changed.
5. Re-run the workflow (Run workflow) after the change.
