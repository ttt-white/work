// Command work-relay forwards opaque TLS records between paired Work devices.
package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"flag"
	"fmt"
	"log"
	"math/big"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"golang.org/x/net/netutil"
	"ttjl/work/internal/remote"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
func run() error {
	addr := flag.String("listen", "127.0.0.1:8787", "HTTP or HTTPS listen address")
	cert := flag.String("cert", "", "TLS certificate PEM file")
	key := flag.String("key", "", "TLS private key PEM file")
	ip := flag.String("init-ip", "", "generate a private TLS certificate for this IP and exit")
	maxConn := flag.Int("connections", 64, "maximum number of WebSocket connections")
	speed := flag.Int("bytes-per-second", 1250000, "aggregate relay bytes per second")
	flag.Parse()
	if *ip != "" {
		return initCert(*ip, *cert, *key)
	}
	if (*cert == "") != (*key == "") {
		return errors.New("provide both -cert and -key")
	}
	token := os.Getenv("WORK_RELAY_TOKEN")
	if path := os.Getenv("WORK_RELAY_TOKEN_FILE"); path != "" {
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		token = strings.TrimSpace(string(data))
	}
	r, err := remote.NewRelay(token, *maxConn, *speed)
	if err != nil {
		return err
	}
	defer r.Close()
	listener, err := net.Listen("tcp", *addr)
	if err != nil {
		return err
	}
	defer listener.Close()
	srv := http.Server{Handler: r, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 45 * time.Second, MaxHeaderBytes: 8192, TLSConfig: &tls.Config{MinVersion: tls.VersionTLS13}}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() { <-ctx.Done(); _ = srv.Close() }()
	limited := netutil.LimitListener(listener, *maxConn+16)
	log.Printf("Work Relay listening on %s (TLS=%t)", listener.Addr(), *cert != "")
	if *cert != "" {
		err = srv.ServeTLS(limited, *cert, *key)
	} else {
		err = srv.Serve(limited)
	}
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func initCert(address, cert, key string) error {
	ip := net.ParseIP(address)
	if ip == nil || key == "" || cert == "" {
		return errors.New("-init-ip requires an IP address, -cert and -key")
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return err
	}
	template := &x509.Certificate{SerialNumber: serial, Subject: pkix.Name{CommonName: "Work Relay"}, NotBefore: time.Now().Add(-5 * time.Minute), NotAfter: time.Now().AddDate(2, 0, 0), IPAddresses: []net.IP{ip}, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, err := x509.CreateCertificate(rand.Reader, template, template, pub, priv)
	if err != nil {
		return err
	}
	pk, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return err
	}
	write := func(path, kind string, b []byte) error {
		f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
		if err != nil {
			return err
		}
		err = pem.Encode(f, &pem.Block{Type: kind, Bytes: b})
		if e := f.Close(); err == nil {
			err = e
		}
		if err != nil {
			os.Remove(path)
		}
		return err
	}
	if err := write(key, "PRIVATE KEY", pk); err != nil {
		return err
	}
	if err := write(cert, "CERTIFICATE", der); err != nil {
		os.Remove(key)
		return err
	}
	sum := sha256.Sum256(der)
	fmt.Println("SHA-256", hex.EncodeToString(sum[:]))
	return nil
}
