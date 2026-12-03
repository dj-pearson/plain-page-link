export const MIN_SECRET_BITS: number;
export const KNOWN_PLACEHOLDER_SECRETS: readonly string[];
export function estimateSecretBits(secret: string | null | undefined): number;
export function isStrongSecret(secret: string | null | undefined, minBits?: number): boolean;
export function weakSecretWarning(name: string, secret: string | null | undefined): string | null;
