# Edge Functions Server for Self-Hosted Supabase
#
# US-698: Deno 2.9.8, pinned by tag and digest. Its TLS stack offers the hybrid
# post-quantum key exchange X25519MLKEM768 (ML-KEM-768, FIPS 203); 1.42.0
# offered only classical groups. It lists it last and sends only an X25519 key
# share, so an outbound call is post-quantum only when the server insists on
# it (HelloRetryRequest); an OpenSSL 3.5 server that also accepts X25519 picks
# X25519. Leading with ML-KEM is US-709. Proven in CI by
# .github/workflows/pq-runtime.yml (scripts/pq-tls-probe/). The Deno version in
# verify-backend.yml must match this one (src/test/edgeRuntimePin.test.ts).
FROM denoland/deno:2.9.8@sha256:a0d88a7fcbd44f062cba2748e19df67d30290ad12aa203c7c1e0b12462c483f0

# Set working directory
WORKDIR /app

# Copy functions directory and config
# Note: Docker COPY uses the build context root
COPY supabase/functions ./functions
COPY supabase/config.toml ./config.toml
COPY edge-functions-server.ts ./server.ts
# US-199: the shim stands in for std@0.168.0/http/server.ts so a function's
# top-level serve() hands its handler to the router instead of trying to bind
# port 8000, which the router already holds.
COPY edge-functions-serve-shim.ts ./serve-shim.ts
COPY edge-functions-import-map.json ./import_map.json

# Cache dependencies by running deno cache
RUN deno cache --import-map=./import_map.json server.ts

# Expose port 8000 for the edge functions server
EXPOSE 8000

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD deno eval "fetch('http://localhost:8000/health').then(r => r.ok ? Deno.exit(0) : Deno.exit(1))"

# Run the server with necessary permissions
CMD ["deno", "run", "--allow-net", "--allow-env", "--allow-read", "--import-map=./import_map.json", "server.ts"]

