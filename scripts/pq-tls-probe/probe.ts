/**
 * US-698: run inside the edge-functions image. Connects to the PQ-only
 * endpoint (server.go) with the runtime's own fetch, which is what every edge
 * function uses for Supabase, Stripe, Resend, OpenAI and Google. Exits 0 only
 * if the handshake succeeded, i.e. this Deno offered X25519MLKEM768.
 *
 *   deno run --allow-net --cert ca.pem probe.ts https://localhost:8443
 *
 * The test CA is passed with --cert (works on every Deno since 1.x), so the
 * fetch is the plain global one the functions use.
 */
const [url = 'https://localhost:8443'] = Deno.args;
try {
  const res = await fetch(url);
  const body = (await res.text()).trim();
  console.log(`deno ${Deno.version.deno}: ${res.status} ${body}`);
  if (!res.ok || !body.includes('group=X25519MLKEM768')) Deno.exit(1);
} catch (error) {
  console.error(
    `deno ${Deno.version.deno}: handshake with a PQ-only endpoint failed, so this runtime does not offer X25519MLKEM768: ${
      error instanceof Error ? error.message : String(error)
    }`
  );
  Deno.exit(1);
}
