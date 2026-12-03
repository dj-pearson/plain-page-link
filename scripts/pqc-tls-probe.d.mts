/** Types for the pure helpers scripts/pqc-tls-probe.test.ts imports (the script stays plain .mjs). */
import type { ConnectionOptions, TLSSocket } from 'node:tls';

export const HYBRID_GROUP: 'X25519MLKEM768';
export const DEFAULT_HOSTS: string[];
export interface Target {
  host: string;
  port: number;
}
export interface Classified {
  ok: boolean;
  group: string | null;
  protocol: string | null;
  reason: string | null;
}
export interface ProbeResult {
  target: Target;
  pq: Classified;
  classical: Classified;
}
export function opensslSupportsMlkem(version: string | undefined): boolean;
export function parseTarget(value: string): Target;
export function parseArgs(
  argv: string[],
  env?: Record<string, string | undefined>
): { targets: Target[]; ca: string | undefined; timeoutMs: number };
export function classify(input: {
  offered: string;
  protocol?: string | null;
  keyInfo?: { name?: string } | Record<string, never>;
  error?: string;
}): Classified;
export function handshake(
  target: Target,
  group: string,
  options?: {
    ca?: Buffer | string;
    timeoutMs?: number;
    connect?: (o: ConnectionOptions) => TLSSocket;
  }
): Promise<Classified>;
export function probeTarget(
  target: Target,
  options?: {
    ca?: Buffer | string;
    timeoutMs?: number;
    connect?: (o: ConnectionOptions) => TLSSocket;
  }
): Promise<ProbeResult>;
export function formatResult(result: ProbeResult): string;
export function githubError(result: ProbeResult): string;
