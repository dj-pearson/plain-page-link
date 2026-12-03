/**
 * US-709: run inside the edge-functions image, behind vendor-groups.mjs.
 * Makes one request per host with the runtime's own fetch (the one every edge
 * function uses), so the ClientHello the vendor sees is the production one.
 * The proxy reads the handshake; this only has to cause it.
 *
 *   deno run --allow-net --allow-env fetch-hosts.ts api.stripe.com api.resend.com
 *
 * The status does not matter (a 401 or 404 still completed TLS). Exits 1 only
 * if no host could be reached at all.
 */
const hosts = Deno.args;
let reached = 0;
for (const host of hosts) {
  try {
    const res = await fetch(`https://${host}/`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
    });
    await res.body?.cancel();
    reached += 1;
    console.log(`${host}: HTTP ${res.status}`);
  } catch (error) {
    console.log(`${host}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
if (hosts.length > 0 && reached === 0) Deno.exit(1);
