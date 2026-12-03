# Rotating the PII keyring

**Applies to:** AgentBio's edge functions (`functions.agentbio.net`).
**Story:** US-697. **Background:** `docs/security/POST_QUANTUM_PLAN.md`, `docs/security/CRYPTOGRAPHY.md`.

This runbook covers replacing the active key in `PII_KEYRING` and retiring
the old one. A rotation needs no tool beyond the scheduled-maintenance tasks
listed in step 3.

## Where the secrets live

This document never holds a key value. Keys live in two places:

| Secret | Stored in | Set on |
| --- | --- | --- |
| `PII_KEYRING` entries (`kid:base64key`) | The production password manager or vault. Name each item after its kid, e.g. "AgentBio PII keyring k2026a". | The edge-functions app's environment (Coolify, `functions.agentbio.net`). See `docs/deploy/DEPLOYMENT.md` §2.3. |
| `PII_ACTIVE_KID` | Not a secret (a kid name). | Same app. |
| `PII_ENCRYPTION_KEY` (legacy) | The same vault. | Same app. Do **not** unset it before 2028-12-03 (see "Legacy key" below). |

Generate a key only on a trusted machine (`openssl rand -base64 32`). Store
it in the vault first, then set it on the app. Never put it in chat, a
ticket, a commit, a log or this repository.

## What one kid protects

Each kid has one subkey per purpose, derived with HKDF-SHA-512
(`_shared/keyring.ts`, `PURPOSES`):

| Purpose | Used for | Can it be re-wrapped? |
| --- | --- | --- |
| `pii-aead` | `enc:v2:<kid>:…` values: lead/contact email and phone, TOTP seeds, OAuth tokens, the SSO client secret | **Yes**: the re-wrap job moves them to the active kid. |
| `lookup` | `h2:<kid>:…` fingerprints on leads, contacts and `email_suppressions` | **Yes**: `lookup_rehash` and `suppression_rehash` move them, except opt-outs whose address is in no capture. |
| `unsubscribe` | `u2.<kid>.…` tokens in unsubscribe links already in people's inboxes | **No**: the link is in the email. |
| `mfa-backup-codes` | `b2.<kid>.…` MFA backup codes held by users | **No**: the user holds the code. |
| `oauth-state` | Short-lived OAuth `state` values | Not needed: they expire in minutes. |

## The rotation

### 1. Add the new kid

1. Generate the key and store it in the vault under its kid (e.g. `k2027a`).
2. On the edge-functions app, append it to `PII_KEYRING`:
   `PII_KEYRING=k2026a:<old key>,k2027a:<new key>`.
   Leave `PII_ACTIVE_KID` unchanged for now.
3. Redeploy. The boot log should print
   `PII keyring: 2 key(s) [k2026a, k2027a], active k2026a`.

Adding a kid first means every instance can already read values written
under it before any instance starts writing them.

### 2. Switch the active kid

1. Set `PII_ACTIVE_KID=k2027a`.
2. Redeploy, and check that the boot log prints `active k2027a`.

From here on, new values, fingerprints, links and backup codes are written
under the new kid. Everything already stored still opens, because the old
kid is still in the ring.

### 3. Let the jobs move the stored data

These `scheduled-maintenance` tasks run on their own and work through a
bounded batch per run:

- **`pii_rewrap`**: moves every `enc:v1` value, and every `enc:v2` value
  under a kid other than the active one, to `enc:v2:<active kid>`. It uses a
  compare-and-swap, so an edit made meanwhile wins and is picked up on the
  next run. The batch size is `PII_REWRAP_MAX_ROWS` (default 1000).
- **`lookup_rehash`**: moves lead and contact fingerprints.
- **`suppression_rehash`**: moves email opt-outs.
- **`profile_phone_unseal`** (US-706): turns any `profiles.phone` ciphertext
  back into plaintext, under whichever kid it was written. `pii_rewrap` does
  not touch that column.

To watch progress, run this in the SQL editor. The status functions are
admin-only, and the editor has no signed-in user, so take the service role
for the transaction:

```sql
begin;
set local request.jwt.claim.role = 'service_role';
select * from get_crypto_kid_status();       -- enc:v2 values per field and kid
select * from get_lookup_hash_status();      -- fingerprints per field and form
select * from get_crypto_migration_status(); -- v1 / v2 / plaintext / held per field
commit;
```

Step 3 is done when the old kid no longer appears in either
`get_crypto_kid_status()` or `get_lookup_hash_status()`. If a row keeps
failing, the scheduled-maintenance log names the field and row id, never
the value.

**A value that fails under every kid.** An agent's browser can write
`leads.encrypted_*` and `contacts.encrypted_*`, so a row can hold a string
that looks like `enc:v2:<old kid>:…` but opens under no key. A value copied
from another row behaves the same way, because each value is bound to its
row. Such a row fails on every run and keeps the old kid listed in
`get_crypto_kid_status()`, so step 4 is never reached.

It cannot be read with any key, so clearing it loses nothing. Do this only
for the row ids the log names, and only once `pii_rewrap` has reported them
failing on at least two runs:

```sql
update leads set encrypted_email = null where id = '<row id from the log>';
-- or the column and table the log names
```

### 4. Drop the old kid

Remove the old entry from `PII_KEYRING` only when **all** of these hold:

- [ ] `get_crypto_kid_status()` lists no value under it.
- [ ] `get_lookup_hash_status()` lists no `h2:<old kid>` row. This matters
      for opt-outs: while one remains, the drip emails refuse to send (US-717).
- [ ] **24 months** have passed since it stopped signing unsubscribe links,
      i.e. since step 2. A v2 link verifies only under the kid it names, and a
      link in an old email must keep working.
- [ ] No MFA backup code issued under it (`b2.<old kid>.…`) may still be in
      use. Removing the kid, or unsetting `PII_KEYRING`, silently invalidates
      those codes. Either wait until every user who enrolled before step 2
      has regenerated their backup codes, or accept that they must.

An opt-out whose address is in no capture (a Resend bounce, say) cannot be
re-derived under the new kid, so it keeps the old kid in the second check
for good. Leave the kid in the ring; that costs nothing.

Until all four hold, the old kid stays in the ring. A kid that is in the
ring but not active costs nothing, and writes nothing.

**Keep this beside the kid list in the vault:** for each kid, the date it
stopped being active and the earliest date it may be removed (that date
plus 24 months).

Then:

1. Remove the entry from `PII_KEYRING`. Keep the old key in the vault,
   marked retired, until the backups taken while it was active have aged
   out.
2. Redeploy, and check the boot log.

## If a key is compromised

Do steps 1–3 at once. Raise `PII_REWRAP_MAX_ROWS` for a few runs, or run
`scheduled-maintenance` by hand, so the re-wrap finishes sooner.

Then drop the compromised kid as soon as `get_crypto_kid_status()` and
`get_lookup_hash_status()` show nothing under it, without waiting the 24
months. Accept the cost: old unsubscribe links signed under it stop working,
and those users must re-generate their MFA backup codes. Tell them to.

## Legacy key (`PII_ENCRYPTION_KEY`)

The legacy key is the password-style key from before the keyring. It still
has three uses:

- **Opening `enc:v1` values.** `get_crypto_migration_status()` shows `v1`
  and `held` per field.
- **Verifying v1 unsubscribe links**, until 2028-12-03.
- **Matching v1 email opt-outs** that `suppression_rehash` could not
  re-derive.

Do not unset it before 2028-12-03, and not while any of those counts is
above 0.

The later US-697 slices remove the code that writes with it: first the v1
encrypt path, then v1 decryption, behind an explicit `LEGACY_PII_KEY`.

## Rehearsal

`supabase/functions/_shared/pii-rewrap.test.ts`, "rotating the keyring
A -> B", runs steps 1–4 over sample rows from every re-wrapped field. It
checks that each value opens under the new kid alone, that a second run
does nothing, and that a value under a kid no longer in the ring is
reported rather than overwritten. The `verify:schema` check
"apply_pii_rewrap moves enc:v2 between kids" covers the database side.
