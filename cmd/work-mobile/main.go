// Command work-mobile is a restricted, loopback-only browser WSS gateway.
package main

import (
	"flag"
	"log"
	"net"
	"net/http"
	"net/netip"
	"time"

	"golang.org/x/net/netutil"
	"ttjl/work/internal/remote"
)

func main() {
	addr := flag.String("listen", "127.0.0.1:8788", "loopback HTTP listen address behind HTTPS reverse proxy")
	origin := flag.String("origin", "", "exact public HTTPS origin, without a trailing slash")
	upstream := flag.String("relay", "wss://127.0.0.1:443", "loopback WSS relay")
	pin := flag.String("pin", "", "SHA-256 fingerprint of relay certificate in lowercase hex")
	slots := flag.Int("connections", 20, "maximum concurrent WebSockets")
	speed := flag.Int("bytes-per-second", 1250000, "aggregate rate limit")
	flag.Parse()
	listen, err := netip.ParseAddrPort(*addr)
	if err != nil || !listen.Addr().IsLoopback() {
		log.Fatal("listen must be a loopback address")
	}
	gateway, err := remote.NewMobileGateway(*origin, remote.Route{Relay: *upstream, Pin: *pin}, *slots, *speed)
	if err != nil {
		log.Fatal(err)
	}
	listener, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatal(err)
	}
	server := http.Server{Handler: gateway, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 8192}
	log.Fatal(server.Serve(netutil.LimitListener(listener, *slots+8)))
}
