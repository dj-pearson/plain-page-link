#!/usr/bin/env bash
# US-701 (PQC 10): encrypted database backups.
#
# A database dump is the data an attacker most wants to copy now and decrypt
# later. This script never writes a plaintext dump to disk: pg_dump streams
# straight into one of two ciphers, and nothing else is accepted.
#
#   recipient mode  age >= 1.3.0, every recipient a post-quantum hybrid
#                   (ML-KEM-768 + X25519, "age1pq1…"). The key that decrypts
#                   stays offline; the server holds only the public recipient.
#   passphrase mode OpenPGP symmetric, AES-256, S2K SHA-512 (gpg). The
#                   passphrase must be a random value of at least 32 characters
#                   (openssl rand -base64 32), not a password.
#
# A plain X25519 age recipient ("age1…" without "pq"), an SSH key, or an
# RSA/OpenPGP public key is refused: each falls to a quantum computer.
#
# Usage:
#   backup-encrypt.sh check                 validate the configuration only
#   backup-encrypt.sh dump <out-file>       pg_dump, encrypted, to <out-file>
#   backup-encrypt.sh decrypt <file>        the custom-format dump, to stdout
#   backup-encrypt.sh verify <file>         decrypt and list it (pg_restore --list)
#
# Restore: run verify first. decrypt streams plaintext before the integrity
# check at the end of the file, so restore with pipefail and --exit-on-error:
#   set -o pipefail
#   backup-encrypt.sh decrypt <file> | pg_restore --exit-on-error --dbname=<target>
#
# Configuration (environment; values are never printed):
#   BACKUP_AGE_RECIPIENTS_FILE  recipients for recipient mode, one per line
#   BACKUP_AGE_IDENTITY_FILE    identity for decrypt/verify in recipient mode
#   BACKUP_PASSPHRASE_FILE      passphrase for passphrase mode
#   BACKUP_DATABASE_URL         database to dump (else DATABASE_URL). Keep the
#                               password out of it, in PGPASSFILE: a URL on the
#                               command line is visible in the process list.
#   BACKUP_AGE_BIN, BACKUP_GPG_BIN, BACKUP_PG_DUMP_BIN, BACKUP_PG_RESTORE_BIN
#                               binaries (default: age, gpg, pg_dump, pg_restore)
#
# Exactly one of BACKUP_AGE_RECIPIENTS_FILE and BACKUP_PASSPHRASE_FILE may be
# set for dump. Where the recipient, identity and passphrase are kept:
# docs/security/CRYPTOGRAPHY.md, "Database backups".

set -euo pipefail
umask 077

AGE_BIN="${BACKUP_AGE_BIN:-age}"
GPG_BIN="${BACKUP_GPG_BIN:-gpg}"
PG_DUMP_BIN="${BACKUP_PG_DUMP_BIN:-pg_dump}"
PG_RESTORE_BIN="${BACKUP_PG_RESTORE_BIN:-pg_restore}"
MIN_PASSPHRASE_CHARS=32
AGE_MAGIC='age-encryption.org/v1'

die() {
  echo "backup-encrypt: $*" >&2
  exit 1
}

# age >= 1.3.0 is the first release with post-quantum recipients built in.
age_supports_pq() {
  local v
  v="$("$AGE_BIN" --version 2>/dev/null | head -n1)" || return 1
  v="${v#v}"
  local major minor
  major="${v%%.*}"
  minor="${v#*.}"
  minor="${minor%%.*}"
  [[ "$major" =~ ^[0-9]+$ && "$minor" =~ ^[0-9]+$ ]] || return 1
  ((major > 1 || (major == 1 && minor >= 3)))
}

# Every non-comment line must be a post-quantum hybrid recipient.
check_recipients() {
  local file="$1" line n=0
  [[ -r "$file" ]] || die "BACKUP_AGE_RECIPIENTS_FILE is not readable"
  while IFS= read -r line || [[ -n "$line" ]]; do
    # age treats only whole lines starting with # as comments.
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    n=$((n + 1))
    if [[ ! "$line" =~ ^age1pq1[02-9ac-hj-np-z]+$ ]]; then
      die "recipient $n is not a post-quantum (age1pq1…) recipient; X25519-only, SSH and RSA recipients are refused"
    fi
  done <"$file"
  ((n > 0)) || die "BACKUP_AGE_RECIPIENTS_FILE holds no recipient"
  age_supports_pq || die "$AGE_BIN is older than 1.3.0 and cannot encrypt to post-quantum recipients"
}

check_passphrase() {
  local file="$1" chars
  [[ -r "$file" ]] || die "BACKUP_PASSPHRASE_FILE is not readable"
  chars="$(head -n1 "$file" | tr -d '\r\n' | wc -c)"
  ((chars >= MIN_PASSPHRASE_CHARS)) ||
    die "the passphrase is shorter than $MIN_PASSPHRASE_CHARS characters; generate one with: openssl rand -base64 32"
}

# Prints "age" or "gpg", or dies.
dump_mode() {
  local r="${BACKUP_AGE_RECIPIENTS_FILE:-}" p="${BACKUP_PASSPHRASE_FILE:-}"
  if [[ -n "$r" && -n "$p" ]]; then
    die "set only one of BACKUP_AGE_RECIPIENTS_FILE and BACKUP_PASSPHRASE_FILE"
  elif [[ -n "$r" ]]; then
    check_recipients "$r"
    echo age
  elif [[ -n "$p" ]]; then
    check_passphrase "$p"
    echo gpg
  else
    die "set BACKUP_AGE_RECIPIENTS_FILE (post-quantum age recipients) or BACKUP_PASSPHRASE_FILE (AES-256)"
  fi
}

# A private GNUPGHOME, so the operator's keyring and agent cache play no part.
with_gnupghome() {
  local home status=0
  home="$(mktemp -d)"
  GNUPGHOME="$home" "$@" || status=$?
  rm -rf "$home"
  return "$status"
}

gpg_encrypt() {
  with_gnupghome "$GPG_BIN" --batch --quiet --no-symkey-cache --pinentry-mode loopback \
    --passphrase-file "$BACKUP_PASSPHRASE_FILE" \
    --symmetric --cipher-algo AES256 \
    --s2k-mode 3 --s2k-digest-algo SHA512 --s2k-count 65011712 \
    --compress-algo none --output - 2>/dev/null
}

gpg_decrypt() {
  local file="$1"
  [[ -n "${BACKUP_PASSPHRASE_FILE:-}" ]] || die "BACKUP_PASSPHRASE_FILE is needed to decrypt $file"
  # Refuse anything not sealed with AES-256 (OpenPGP cipher id 9).
  local packets
  # No passphrase: gpg prints the header packets, then stops at the data.
  packets="$(with_gnupghome "$GPG_BIN" --batch --list-packets --pinentry-mode loopback \
    --passphrase-fd 3 "$file" 3</dev/null 2>/dev/null || true)"
  grep -Eq 'symkey enc packet: version [0-9]+, cipher 9[,)]?' <<<"$packets" ||
    die "$file is not an AES-256 symmetric OpenPGP file"
  with_gnupghome "$GPG_BIN" --batch --quiet --no-symkey-cache --pinentry-mode loopback \
    --passphrase-file "$BACKUP_PASSPHRASE_FILE" --decrypt "$file" 2>/dev/null ||
    die "could not decrypt $file (wrong passphrase, or the file was altered)"
}

age_decrypt() {
  local file="$1"
  [[ -n "${BACKUP_AGE_IDENTITY_FILE:-}" ]] || die "BACKUP_AGE_IDENTITY_FILE is needed to decrypt $file"
  "$AGE_BIN" --decrypt --identity "$BACKUP_AGE_IDENTITY_FILE" "$file" ||
    die "could not decrypt $file"
}

decrypt_to_stdout() {
  local file="$1" head
  [[ -r "$file" ]] || die "cannot read $file"
  head="$(head -c ${#AGE_MAGIC} "$file")"
  if [[ "$head" == "$AGE_MAGIC" ]]; then
    age_decrypt "$file"
  else
    gpg_decrypt "$file"
  fi
}

cmd_dump() {
  local out="${1:-}"
  [[ -n "$out" ]] || die "usage: backup-encrypt.sh dump <out-file>"
  local url="${BACKUP_DATABASE_URL:-${DATABASE_URL:-}}"
  [[ -n "$url" ]] || die "set BACKUP_DATABASE_URL"
  local mode
  mode="$(dump_mode)"
  PARTIAL="$out.partial"
  local partial="$PARTIAL"
  rm -f -- "$partial"
  trap 'rm -f -- "$PARTIAL"' EXIT
  if [[ "$mode" == age ]]; then
    "$PG_DUMP_BIN" --format=custom --dbname="$url" |
      "$AGE_BIN" --encrypt --recipients-file "$BACKUP_AGE_RECIPIENTS_FILE" --output "$partial"
  else
    "$PG_DUMP_BIN" --format=custom --dbname="$url" | gpg_encrypt >"$partial"
  fi
  [[ -s "$partial" ]] || die "the encrypted dump is empty"
  mv "$partial" "$out"
  trap - EXIT
  (cd "$(dirname "$out")" && sha384sum "$(basename "$out")") >"$out.sha384"
  echo "backup-encrypt: wrote $out ($mode)" >&2
}

cmd_verify() {
  local file="${1:-}"
  [[ -n "$file" ]] || die "usage: backup-encrypt.sh verify <file>"
  if [[ -r "$file.sha384" ]]; then
    (cd "$(dirname "$file")" && sha384sum --check --status "$(basename "$file").sha384") ||
      die "$file does not match its .sha384"
  fi
  local listing entries
  listing="$(mktemp)"
  # pg_restore --list reads only the table of contents; drain the rest so the
  # whole file is decrypted and its integrity check (MDC / age MAC) runs.
  if ! decrypt_to_stdout "$file" | { "$PG_RESTORE_BIN" --list >"$listing" && cat >/dev/null; }; then
    rm -f "$listing"
    die "$file did not decrypt and list cleanly"
  fi
  entries="$(grep -c ' TABLE ' "$listing" || true)"
  rm -f "$listing"
  ((entries > 0)) || die "$file decrypted, but holds no table entry"
  echo "backup-encrypt: $file decrypts; $entries table entries listed" >&2
}

main() {
  local cmd="${1:-}"
  shift || true
  case "$cmd" in
  check)
    local mode
    mode="$(dump_mode)"
    echo "backup-encrypt: configuration OK ($mode)" >&2
    ;;
  dump) cmd_dump "$@" ;;
  decrypt) decrypt_to_stdout "${1:-}" ;;
  verify) cmd_verify "$@" ;;
  *) die "usage: backup-encrypt.sh check | dump <out> | decrypt <file> | verify <file>" ;;
  esac
}

main "$@"
