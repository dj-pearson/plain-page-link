// US-698: a TLS 1.3 endpoint for checking which key exchange a client uses.
//
//	go run server.go -mode pq-only -cert cert.pem -key key.pem -addr 127.0.0.1:8443
//
// -mode pq-only  accepts ONLY the hybrid post-quantum group X25519MLKEM768
//                (ML-KEM-768, FIPS 203, with X25519). A client that does not
//                offer it fails the handshake, so a 200 proves it is offered.
// -mode dual     prefers X25519MLKEM768 but also accepts X25519, as most real
//                servers do. The group reported is what a typical dual-stack
//                server ends up using with this client, which depends on
//                whether the client sent an ML-KEM key share up front.
//
// Each response reports the negotiated group (ConnectionState.CurveID, Go
// 1.25+), and each ClientHello's offered groups are logged in the client's
// order. Used by .github/workflows/pq-runtime.yml against the edge-functions
// image.
package main

import (
	"crypto/tls"
	"flag"
	"fmt"
	"log"
	"net/http"
	"strings"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8443", "listen address")
	cert := flag.String("cert", "cert.pem", "certificate (PEM)")
	key := flag.String("key", "key.pem", "private key (PEM)")
	mode := flag.String("mode", "pq-only", "pq-only | dual")
	flag.Parse()

	var groups []tls.CurveID
	switch *mode {
	case "pq-only":
		groups = []tls.CurveID{tls.X25519MLKEM768}
	case "dual":
		groups = []tls.CurveID{tls.X25519MLKEM768, tls.X25519}
	default:
		log.Fatalf("unknown -mode %q", *mode)
	}

	base := &tls.Config{MinVersion: tls.VersionTLS13, CurvePreferences: groups}
	base.GetConfigForClient = func(hello *tls.ClientHelloInfo) (*tls.Config, error) {
		offered := make([]string, len(hello.SupportedCurves))
		for i, c := range hello.SupportedCurves {
			offered[i] = c.String()
		}
		log.Printf("ClientHello offers groups (client order): %s", strings.Join(offered, ", "))
		return nil, nil
	}

	srv := &http.Server{
		Addr:      *addr,
		TLSConfig: base,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			fmt.Fprintf(w, "group=%s mode=%s tls=%x\n", r.TLS.CurveID, *mode, r.TLS.Version)
		}),
		ErrorLog: log.Default(),
	}
	log.Printf("TLS endpoint on https://%s (mode %s)", *addr, *mode)
	log.Fatal(srv.ListenAndServeTLS(*cert, *key))
}
