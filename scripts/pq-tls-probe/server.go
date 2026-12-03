// US-698: a TLS 1.3 endpoint that accepts ONLY the hybrid post-quantum key
// exchange X25519MLKEM768 (ML-KEM-768, FIPS 203, combined with X25519).
//
// A client that does not offer that group fails the handshake, so a
// successful request proves the client negotiated it. Used by
// .github/workflows/pq-runtime.yml against the edge-functions image.
//
//	go run server.go -cert cert.pem -key key.pem -addr 127.0.0.1:8443
package main

import (
	"crypto/tls"
	"flag"
	"fmt"
	"log"
	"net/http"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8443", "listen address")
	cert := flag.String("cert", "cert.pem", "certificate (PEM)")
	key := flag.String("key", "key.pem", "private key (PEM)")
	flag.Parse()

	srv := &http.Server{
		Addr: *addr,
		TLSConfig: &tls.Config{
			MinVersion:       tls.VersionTLS13,
			CurvePreferences: []tls.CurveID{tls.X25519MLKEM768},
		},
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// Only reachable after a handshake that used X25519MLKEM768.
			fmt.Fprintf(w, "group=X25519MLKEM768 tls=%x\n", r.TLS.Version)
		}),
		ErrorLog: log.Default(),
	}
	log.Printf("PQ-only TLS endpoint on https://%s (groups: X25519MLKEM768)", *addr)
	log.Fatal(srv.ListenAndServeTLS(*cert, *key))
}
