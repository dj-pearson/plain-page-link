#!/usr/bin/env bash
# US-698: a throwaway CA and a localhost leaf for the PQ-only probe endpoint.
# Written to the directory given (default: current). Nothing here is secret:
# the keys exist for the length of one CI job.
set -euo pipefail
out="${1:-.}"
mkdir -p "$out"
cd "$out"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 1 \
  -keyout ca.key -out ca.pem -subj /CN=pq-probe-ca \
  -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign 2>/dev/null
openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
  -keyout key.pem -out leaf.csr -subj /CN=localhost 2>/dev/null
printf 'basicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost\n' > leaf.ext
openssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 1 \
  -extfile leaf.ext -out cert.pem 2>/dev/null
rm -f leaf.csr leaf.ext ca.srl
echo "CA: $out/ca.pem  leaf: $out/cert.pem  key: $out/key.pem"
