package backend

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"ttjl/work/internal/hostcontrol"
	"ttjl/work/internal/remote"
)

func TestHostPackageSignatureAndVersion(t *testing.T) {
	public, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	base := hostReleaseBase + "v1.2.3/"
	m := hostPackageManifest{Version: "1.2.3", Target: "windows-amd64", URL: base + "work-host-1.2.3-windows-amd64.zip", SHA256: strings.Repeat("a", 64), Size: 123, InstallerURL: base + "install-work-host-1.2.3.ps1", InstallerSHA256: strings.Repeat("b", 64)}
	m.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(key, []byte(m.statement())))
	if err := verifyHostPackage(m, "1.2.3", public); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*hostPackageManifest){func(m *hostPackageManifest) { m.Version = "1.2.4" }, func(m *hostPackageManifest) { m.SHA256 = strings.Repeat("c", 64) }, func(m *hostPackageManifest) { m.Size++ }, func(m *hostPackageManifest) { m.InstallerSHA256 = strings.Repeat("d", 64) }, func(m *hostPackageManifest) { m.URL = "https://other.invalid/package.zip" }, func(m *hostPackageManifest) { m.Target = "windows-arm64" }} {
		changed := m
		change(&changed)
		if verifyHostPackage(changed, "1.2.3", public) == nil {
			t.Fatal("accepted altered release")
		}
	}
	if verifyHostPackage(m, "1.2.4", public) == nil {
		t.Fatal("accepted another app version")
	}
}

type hostRoundTrip func(*http.Request) (*http.Response, error)

func (f hostRoundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestHostPackageUnavailable(t *testing.T) {
	requests := 0
	client := &http.Client{Transport: hostRoundTrip(func(r *http.Request) (*http.Response, error) {
		requests++
		if !strings.HasSuffix(r.URL.Path, "/v1.2.3/work-host-1.2.3-windows-amd64.json") {
			t.Fatal(r.URL)
		}
		return &http.Response{StatusCode: 404, Body: io.NopCloser(strings.NewReader("missing")), Header: http.Header{}}, nil
	})}
	if _, err := fetchHostPackage(context.Background(), "1.2.3", client); err == nil || !strings.Contains(err.Error(), "尚无可用") {
		t.Fatal(err)
	}
	for _, version := range []string{"dev", "1x2x3", "1.2-3", "1.2.3-rc1"} {
		if _, err := fetchHostPackage(context.Background(), version, client); err == nil {
			t.Fatal("unexpected release download", version)
		}
	}
	if requests != 1 {
		t.Fatal(requests)
	}
}
func TestHostSetupCommandContainsOnlyEncodedPublicConfiguration(t *testing.T) {
	setup := hostcontrol.Setup{Settings: remote.Settings{Name: "工作站 '; $(Write-Output injected)", Mode: "relay", Relay: "relay.example.com:443", Port: 48438}, Request: "public-request"}
	m := hostPackageManifest{Version: "1.2.3", InstallerURL: hostReleaseBase + "v1.2.3/install-work-host-1.2.3.ps1", SHA256: strings.Repeat("a", 64), InstallerSHA256: strings.Repeat("b", 64)}
	command := hostSetupCommand(m, setup)
	if strings.Contains(command, setup.Settings.Name) || strings.Contains(command, "-Token") {
		t.Fatal("raw configuration in shell")
	}
	prefix := "-Config '"
	at := strings.Index(command, prefix)
	if at < 0 {
		t.Fatal(command)
	}
	encoded := strings.SplitN(command[at+len(prefix):], "'", 2)[0]
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		t.Fatal(err)
	}
	var actual hostcontrol.Setup
	if json.Unmarshal(data, &actual) != nil || actual != setup {
		t.Fatalf("lost public config: %+v", actual)
	}
	if !strings.Contains(command, "Get-FileHash") || !strings.Contains(command, m.InstallerSHA256) {
		t.Fatal("installer is not verified")
	}
}
