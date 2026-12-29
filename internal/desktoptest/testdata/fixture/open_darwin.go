// Package fixture creates a disposable, randomly named window for opt-in tests.
package fixture

import (
	"bufio"
	"crypto/rand"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func Open(t *testing.T, source string) (string, int32) {
	t.Helper()
	if os.Getenv("WORK_DESKTOP_TEST_FIXTURE") != "1" {
		t.Skip("requires opt-in dedicated macOS fixture")
	}
	appName := "WorkDesktopFixture" + rand.Text()
	bin := filepath.Join(t.TempDir(), appName+".app", "Contents", "MacOS", appName)
	if err := os.MkdirAll(filepath.Dir(bin), 0700); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.CommandContext(t.Context(), "xcrun", "swiftc", source, "-o", bin).CombinedOutput(); err != nil {
		t.Fatalf("build %s: %v", out, err)
	}
	info := "<plist version=\"1.0\"><dict><key>CFBundleName</key><string>" + appName + "</string><key>CFBundleExecutable</key><string>" + appName + "</string><key>CFBundleIdentifier</key><string>test.workbench." + appName + "</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>"
	if err := os.WriteFile(filepath.Join(filepath.Dir(bin), "..", "Info.plist"), []byte(info), 0600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), bin)
	cmd.Stderr = os.Stderr
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	ready := make(chan bool, 1)
	go func() { line, err := bufio.NewReader(pipe).ReadString('\n'); ready <- err == nil && line == "ready\n" }()
	select {
	case ok := <-ready:
		if !ok {
			t.Fatal("fixture exited before opening the window")
		}
	case <-time.After(6 * time.Second):
		t.Fatal("fixture window did not open")
	}

	return appName, int32(cmd.Process.Pid)
}
