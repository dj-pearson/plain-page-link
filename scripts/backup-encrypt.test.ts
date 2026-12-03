/**
 * US-701: scripts/backup-encrypt.sh. pg_dump, pg_restore and (for recipient
 * mode) age are stubbed, so the cipher policy and the dump/verify round trip
 * run without a database. The real gpg is used for passphrase mode. A restore
 * into a real Postgres runs in CI (verify-backend.yml, "Encrypted backup
 * round trip").
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = join(__dirname, 'backup-encrypt.sh');
const HAS_GPG = spawnSync('gpg', ['--version']).status === 0;
const HAS_BASH = spawnSync('bash', ['--version']).status === 0;

// A random-looking post-quantum recipient (bech32 alphabet, no b/i/o/1).
const PQ_RECIPIENT = `age1pq1${'qpzry9x8gf2tvdw0s3jn54khce6mua7l'.repeat(40)}`;
const X25519_RECIPIENT = 'age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p';
const DUMP = 'PGDMP fake custom-format dump with a row: dana@example.com\n';

let dir: string;

function stub(name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

function run(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync('bash', [SCRIPT, ...args], {
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: dir,
      BACKUP_DATABASE_URL: 'postgresql:///nowhere',
      BACKUP_PG_DUMP_BIN: stub('pg_dump', `printf '%b' ${JSON.stringify(DUMP)}`),
      // Reads only the start, like the real --list, then lists one table.
      BACKUP_PG_RESTORE_BIN: stub(
        'pg_restore',
        `head -c 5 | grep -q PGDMP || { echo 'pg_restore: error: not a dump' >&2; exit 1; }\necho '215; 1259 16390 TABLE public leads postgres'`
      ),
      ...env,
    },
    encoding: 'utf8',
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function file(name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

/** A fake age that reports `version` and records how it was called. */
function fakeAge(version: string): string {
  return stub(
    'age',
    `if [ "$1" = --version ]; then echo ${version}; exit 0; fi
echo "$@" > "${dir}/age-args"
if [ "$1" = --encrypt ]; then out="$5"; { printf 'age-encryption.org/v1\\n'; cat; } > "$out"; exit 0; fi
if [ "$1" = --decrypt ]; then tail -n +2 "$4"; exit 0; fi
exit 2`
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'backup-encrypt-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!HAS_BASH)('backup-encrypt.sh configuration (US-701)', () => {
  it('refuses to run with no cipher configured, or with both', () => {
    expect(run(['check']).status).not.toBe(0);
    const both = run(['check'], {
      BACKUP_AGE_RECIPIENTS_FILE: file('r', `${PQ_RECIPIENT}\n`),
      BACKUP_PASSPHRASE_FILE: file('p', 'x'.repeat(44)),
    });
    expect(both.status).not.toBe(0);
    expect(both.stderr).toContain('only one');
  });

  it('refuses a short passphrase', () => {
    const r = run(['check'], { BACKUP_PASSPHRASE_FILE: file('p', 'correct horse battery\n') });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('openssl rand -base64 32');
  });

  it.each([
    ['an X25519-only age recipient', X25519_RECIPIENT],
    ['an SSH ed25519 key', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample'],
    ['an SSH RSA key', 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQExample'],
  ])('refuses %s', (_label, recipient) => {
    const r = run(['check'], {
      BACKUP_AGE_RECIPIENTS_FILE: file('r', `${PQ_RECIPIENT}\n${recipient}\n`),
      BACKUP_AGE_BIN: fakeAge('v1.3.1'),
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('not a post-quantum');
  });

  it('accepts post-quantum recipients only with age 1.3.0 or later', () => {
    const recipients = file('r', `# backups\n${PQ_RECIPIENT}\n`);
    expect(
      run(['check'], { BACKUP_AGE_RECIPIENTS_FILE: recipients, BACKUP_AGE_BIN: fakeAge('v1.3.0') })
        .status
    ).toBe(0);
    expect(
      run(['check'], { BACKUP_AGE_RECIPIENTS_FILE: recipients, BACKUP_AGE_BIN: fakeAge('1.4.2') })
        .status
    ).toBe(0);
    const old = run(['check'], {
      BACKUP_AGE_RECIPIENTS_FILE: recipients,
      BACKUP_AGE_BIN: fakeAge('v1.1.1'),
    });
    expect(old.status).not.toBe(0);
    expect(old.stderr).toContain('older than 1.3.0');
  });

  it('refuses a trailing comment, which age would read as part of the recipient', () => {
    const r = run(['check'], {
      BACKUP_AGE_RECIPIENTS_FILE: file(
        'r',
        `  # indented whole-line comment\n${PQ_RECIPIENT} # laptop\n`
      ),
      BACKUP_AGE_BIN: fakeAge('v1.3.0'),
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('not a post-quantum');
  });

  it('refuses a recipients file with no recipient', () => {
    const r = run(['check'], {
      BACKUP_AGE_RECIPIENTS_FILE: file('r', '# nothing here\n\n'),
      BACKUP_AGE_BIN: fakeAge('v1.3.0'),
    });
    expect(r.status).not.toBe(0);
  });

  it('never prints the passphrase', () => {
    const secret = 'S3cretValueThatMustNeverBeEchoed-0123456789';
    const r = run(['check'], { BACKUP_PASSPHRASE_FILE: file('p', `${secret}\n`) });
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).not.toContain(secret);
  });
});

describe.skipIf(!HAS_BASH)('backup-encrypt.sh recipient mode (US-701)', () => {
  it('pipes the dump into age with the recipients file, and verifies it back', () => {
    const env = {
      BACKUP_AGE_RECIPIENTS_FILE: file('r', `${PQ_RECIPIENT}\n`),
      BACKUP_AGE_IDENTITY_FILE: file('id', 'AGE-SECRET-KEY-PQ-1EXAMPLE\n'),
      BACKUP_AGE_BIN: fakeAge('v1.3.0'),
    };
    const out = join(dir, 'db.dump.age');
    expect(run(['dump', out], env).status).toBe(0);
    expect(readFileSync(join(dir, 'age-args'), 'utf8')).toContain('--recipients-file');
    expect(existsSync(`${out}.partial`)).toBe(false);
    const v = run(['verify', out], env);
    expect(v.status).toBe(0);
    expect(v.stderr).toContain('1 table entries listed');
  });
});

describe.skipIf(!HAS_BASH || !HAS_GPG)('backup-encrypt.sh passphrase mode (US-701)', () => {
  it('writes AES-256 ciphertext, never the plaintext, and verifies and decrypts it', () => {
    const env = { BACKUP_PASSPHRASE_FILE: file('p', 'k'.repeat(44)) };
    const out = join(dir, 'db.dump.gpg');
    const d = run(['dump', out], env);
    expect(d.status).toBe(0);
    const bytes = readFileSync(out);
    expect(bytes.includes(Buffer.from('dana@example.com'))).toBe(false);
    expect(existsSync(`${out}.sha384`)).toBe(true);

    const packets = spawnSync(
      'gpg',
      [
        '--batch',
        '--list-packets',
        '--pinentry-mode',
        'loopback',
        '--passphrase-file',
        env.BACKUP_PASSPHRASE_FILE,
        out,
      ],
      {
        env: { ...process.env, GNUPGHOME: mkdtempSync(join(dir, 'gh-')) },
        encoding: 'utf8',
      }
    );
    expect(packets.stdout).toMatch(/symkey enc packet: version \d+, cipher 9,.*hash 10/);

    expect(run(['verify', out], env).status).toBe(0);
    const plain = run(['decrypt', out], env);
    expect(plain.status).toBe(0);
    expect(plain.stdout).toBe(DUMP);
  });

  it('fails verify with the wrong passphrase, or when the file was altered', () => {
    const env = { BACKUP_PASSPHRASE_FILE: file('p', 'k'.repeat(44)) };
    const out = join(dir, 'db.dump.gpg');
    expect(run(['dump', out], env).status).toBe(0);

    expect(
      run(['verify', out], { BACKUP_PASSPHRASE_FILE: file('p2', 'w'.repeat(44)) }).status
    ).not.toBe(0);

    // The checksum catches it first; without the checksum, the cipher does.
    const bytes = readFileSync(out);
    bytes[bytes.length - 10] ^= 0xff;
    writeFileSync(out, bytes);
    const withSum = run(['verify', out], env);
    expect(withSum.status).not.toBe(0);
    expect(withSum.stderr).toContain('.sha384');
    rmSync(`${out}.sha384`);
    expect(run(['verify', out], env).status).not.toBe(0);
  });

  it('refuses to decrypt an OpenPGP file not sealed with AES-256', () => {
    const pass = file('p', 'k'.repeat(44));
    const weak = join(dir, 'weak.gpg');
    spawnSync(
      'gpg',
      [
        '--batch',
        '--pinentry-mode',
        'loopback',
        '--passphrase-file',
        pass,
        '--symmetric',
        '--cipher-algo',
        'AES128',
        '--output',
        weak,
      ],
      { input: DUMP, env: { ...process.env, GNUPGHOME: mkdtempSync(join(dir, 'gh-')) } }
    );
    const r = run(['decrypt', weak], { BACKUP_PASSPHRASE_FILE: pass });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('not an AES-256');
  });

  it('leaves no file behind when pg_dump fails', () => {
    const out = join(dir, 'db.dump.gpg');
    const r = run(['dump', out], {
      BACKUP_PASSPHRASE_FILE: file('p', 'k'.repeat(44)),
      BACKUP_PG_DUMP_BIN: stub(
        'pg_dump_fail',
        'echo "pg_dump: error: connection refused" >&2; exit 1'
      ),
    });
    expect(r.status).not.toBe(0);
    expect(existsSync(out)).toBe(false);
    expect(existsSync(`${out}.partial`)).toBe(false);
  });
});
