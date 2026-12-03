/**
 * US-698: the edge-functions runtime stays on a Deno that negotiates the
 * hybrid post-quantum key exchange X25519MLKEM768 on outbound TLS.
 *
 * Deno 1.42.0 (the image until US-698) offers only classical groups; 2.9.8 was
 * shown to offer X25519MLKEM768 (lowest preference, X25519 key share first;
 * see US-709) against a PQ-only endpoint
 * (scripts/pq-tls-probe, .github/workflows/pq-runtime.yml). This keeps the
 * Dockerfile pinned exactly (tag and digest) to that version or later, and
 * keeps CI's type check and smoke test on the same Deno the image runs.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

/** The oldest Deno proven to offer X25519MLKEM768 by the probe. */
const MIN_PQ_DENO: [number, number, number] = [2, 9, 8];

function atLeast(v: number[], min: number[]): boolean {
  for (let i = 0; i < 3; i++) {
    if (v[i] !== min[i]) return v[i] > min[i];
  }
  return true;
}

describe('edge-functions runtime pin (US-698)', () => {
  const from = read('Dockerfile')
    .split('\n')
    .filter((l) => /^FROM\s/i.test(l));

  it('has exactly one base image, pinned by exact version and digest', () => {
    expect(from).toHaveLength(1);
    expect(from[0]).toMatch(/^FROM denoland\/deno:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
  });

  const version = (from[0]?.match(/deno:(\d+)\.(\d+)\.(\d+)@/) ?? []).slice(1).map(Number);

  it(`is at least Deno ${MIN_PQ_DENO.join('.')}, which negotiates X25519MLKEM768`, () => {
    expect(version).toHaveLength(3);
    expect(atLeast(version, MIN_PQ_DENO)).toBe(true);
  });

  it('CI type-checks and smoke-tests on the same Deno as the image', () => {
    const pins = [
      ...read('.github/workflows/verify-backend.yml').matchAll(/deno-version:\s*v?([^\s#]+)/g),
    ].map((m) => m[1]);
    expect(pins.length).toBeGreaterThanOrEqual(2);
    for (const pin of pins) expect(pin).toBe(version.join('.'));
  });

  it('the PQ probe workflow builds the root Dockerfile and keeps its negative control', () => {
    const wf = read('.github/workflows/pq-runtime.yml');
    expect(wf).toContain('docker build -t agentbio-edge-functions:probe .');
    expect(wf).toContain("grep -q 'group=X25519MLKEM768'");
    expect(wf).toContain('denoland/deno:1.42.0@sha256:');
    expect(wf).toContain('no key exchanges supported by both client and server');
    // The PQ-only mode allows nothing but the hybrid group.
    expect(read('scripts/pq-tls-probe/server.go')).toMatch(
      /groups = \[\]tls\.CurveID\{tls\.X25519MLKEM768\}\n/
    );
  });
});
