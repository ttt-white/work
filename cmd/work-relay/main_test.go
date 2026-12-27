package main

import (
	"crypto/tls"
	"crypto/x509"
	"os"
	"path/filepath"
	"testing"
)

func TestIPCertificate(t *testing.T) {
	dir := t.TempDir()
	cert, key := filepath.Join(dir, "leaf.pem"), filepath.Join(dir, "key.pem")
	if err := initCert("127.0.0.1", cert, key); err != nil {
		t.Fatal(err)
	}
	if err := initCert("127.0.0.1", cert, key); err == nil {
		t.Fatal("overwrote existing keypair")
	}
	pair, err := tls.LoadX509KeyPair(cert, key)
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	if err = leaf.VerifyHostname("127.0.0.1"); err != nil {
		t.Fatal(err)
	}
	next := filepath.Join(dir, "next.pem")
	if err = initCert("127.0.0.1", cert, next); err == nil {
		t.Fatal("overwrote existing certificate")
	}
	if _, err = os.Stat(next); !os.IsNotExist(err) {
		t.Fatal("left unrelated key on disk")
	}
}
