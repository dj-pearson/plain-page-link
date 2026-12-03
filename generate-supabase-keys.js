#!/usr/bin/env node
/* global process, console, Buffer */

/**
 * Supabase JWT Generator
 * Generates valid anon and service_role JWT tokens for self-hosted Supabase
 *
 * US-700: the tokens are HS256 (HMAC-SHA256). That is deliberate: a MAC is not
 * broken by Shor's algorithm, while Supabase's asymmetric ES256/RS256 signing
 * keys are. It is only as strong as JWT_SECRET, so a supplied secret must carry
 * at least 256 bits (32 random bytes); a weaker one is refused. With no
 * argument a new 32-byte secret is generated.
 *
 *   node generate-supabase-keys.js                  # new secret
 *   node generate-supabase-keys.js "$JWT_SECRET"    # keys for an existing secret
 *   node generate-supabase-keys.js "$JWT_SECRET" --allow-weak-secret
 *     # only to re-issue keys for a deployment you cannot rotate yet
 */

import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { realpathSync } from 'fs';
import { MIN_SECRET_BITS, estimateSecretBits } from './scripts/lib/secret-strength.mjs';

// Helper function to base64url encode
function base64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
}

// Generate JWT
export function generateJWT(payload, secret) {
  const header = {
    alg: 'HS256',
    typ: 'JWT',
  };

  const encodedHeader = base64url(JSON.stringify(header));
  const encodedPayload = base64url(JSON.stringify(payload));

  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest();

  const encodedSignature = base64url(signature);

  return `${encodedHeader}.${encodedPayload}.${encodedSignature}`;
}

// Main function
function generateSupabaseKeys(jwtSecret) {
  if (!jwtSecret) {
    console.error('❌ Error: JWT_SECRET is required');
    console.log('Usage: node generate-supabase-keys.js YOUR_JWT_SECRET');
    process.exit(1);
  }

  const currentTime = Math.floor(Date.now() / 1000);
  const expiryTime = currentTime + 100 * 365 * 24 * 60 * 60; // 100 years

  // Generate ANON key
  const anonPayload = {
    iss: 'supabase',
    iat: currentTime,
    exp: expiryTime,
    role: 'anon',
  };

  // Generate SERVICE_ROLE key
  const servicePayload = {
    iss: 'supabase',
    iat: currentTime,
    exp: expiryTime,
    role: 'service_role',
  };

  const anonKey = generateJWT(anonPayload, jwtSecret);
  const serviceRoleKey = generateJWT(servicePayload, jwtSecret);

  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  Supabase JWT Keys Generated Successfully! ✅');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  console.log('🔑 JWT_SECRET (keep this secret!):');
  console.log(`   ${jwtSecret}\n`);

  console.log('🌐 SUPABASE_ANON_KEY (public - use in frontend):');
  console.log(`   ${anonKey}\n`);

  console.log('🔒 SUPABASE_SERVICE_ROLE_KEY (secret - server only!):');
  console.log(`   ${serviceRoleKey}\n`);

  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('\n📋 Add to your .env file:\n');
  console.log(`SUPABASE_ANON_KEY=${anonKey}`);
  console.log(`SUPABASE_SERVICE_ROLE_KEY=${serviceRoleKey}`);
  console.log(`JWT_SECRET=${jwtSecret}`);
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  console.log('⚠️  Important Notes:');
  console.log('   1. NEVER expose SERVICE_ROLE_KEY in frontend code');
  console.log('   2. Store JWT_SECRET securely (used to verify tokens)');
  console.log('   3. ANON_KEY is safe for client-side use');
  console.log('   4. Update these in Coolify environment variables');
  console.log('   5. Restart services after updating\n');
}

/**
 * Command line -> { secret, generated } or { error }. A supplied secret under
 * MIN_SECRET_BITS is refused unless --allow-weak-secret is given.
 */
export function resolveJwtSecret(
  argv,
  randomSecret = () => crypto.randomBytes(32).toString('base64')
) {
  const allowWeak = argv.includes('--allow-weak-secret');
  const positional = argv.filter((a) => !a.startsWith('--'));
  const unknown = argv.filter((a) => a.startsWith('--') && a !== '--allow-weak-secret');
  if (unknown.length) return { error: `Unknown option ${unknown[0]}` };
  if (positional.length === 0) return { secret: randomSecret(), generated: true, weak: false };
  const secret = positional[0];
  const bits = estimateSecretBits(secret);
  if (bits >= MIN_SECRET_BITS) return { secret, generated: false, weak: false };
  const message =
    `JWT_SECRET is too weak: about ${bits} bits, needs ${MIN_SECRET_BITS} (32 random bytes). ` +
    'Every Supabase token is an HS256 MAC under this secret, so it must resist brute force, ' +
    'today and against a quantum (Grover) search. Generate one with `openssl rand -base64 32`, ' +
    'or run this script with no argument.';
  if (!allowWeak) return { error: message };
  return { secret, generated: false, weak: true, warning: message };
}

function main() {
  const r = resolveJwtSecret(process.argv.slice(2));
  if (r.error) {
    console.error(`❌ ${r.error}`);
    console.error('Usage: node generate-supabase-keys.js [JWT_SECRET] [--allow-weak-secret]');
    process.exit(1);
  }
  if (r.weak) {
    console.error(
      `\n⚠️  --allow-weak-secret: ${r.warning}\n   Rotate to a strong secret as soon as you can.\n`
    );
  }
  if (r.generated) {
    console.log('\n⚠️  No JWT_SECRET provided. Generated a new one.\n');
    console.log('If you have existing keys, use your existing JWT_SECRET:');
    console.log('node generate-supabase-keys.js YOUR_EXISTING_JWT_SECRET\n');
  }
  generateSupabaseKeys(r.secret);
}

function isEntryPoint() {
  try {
    return (
      Boolean(process.argv[1]) && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])
    );
  } catch {
    // `node generate-supabase-keys` (no extension): Node resolved this file,
    // but argv[1] names a path that does not exist.
    return fileURLToPath(import.meta.url).endsWith(`/${process.argv[1]?.split(/[\\/]/).pop()}.js`);
  }
}

if (isEntryPoint()) {
  main();
}
