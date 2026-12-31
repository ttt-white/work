package backend

import (
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestInstallSelectionAndShell(t *testing.T) {
	for _, tc := range []struct{ agent, method, platform string }{
		{"claude", "script-windows", "darwin"}, {"claude", "brew", "windows"},
		{"zcode", "npm", runtime.GOOS}, {"claude", "npm; echo bad", runtime.GOOS},
	} {
		if _, err := installMethodFor(tc.agent, tc.method, tc.platform); err == nil {
			t.Fatal(tc)
		}
	}
	bin, args := installShellCommand("curl.exe fixture | Out-String | Invoke-Expression", "windows")
	if bin != "powershell.exe" || !strings.Contains(strings.Join(args, " "), "$ErrorActionPreference") {
		t.Fatal(bin, args)
	}
	bin, args = installShellCommand("false | true", "darwin")
	if bin != "/bin/bash" || !strings.Contains(strings.Join(args, " "), "pipefail") {
		t.Fatal(bin, args)
	}
	s := &AppService{}
	remote := context.WithValue(context.Background(), remoteOwnerKey{}, &remoteWorkspace{})
	if _, err := s.InstallAgentCLI(remote, "claude", "npm"); err == nil {
		t.Fatal("remote installation accepted")
	}
}

func installFixture(t *testing.T, command string) (*AppService, string) {
	t.Helper()
	return installAgentFixture(t, "zcode", "1.2.3", command)
}

func installAgentFixture(t *testing.T, agent, version, command string) (*AppService, string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fake installer; Windows shell selection tested separately")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("PATH", filepath.Join(home, ".local", "bin"))
	fixture := filepath.Join(home, "version-fixture")
	if err := os.WriteFile(fixture, []byte("#!/bin/sh\necho "+version+"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(home, ".local", "bin"), 0700); err != nil {
		t.Fatal(err)
	}
	command = strings.ReplaceAll(command, "@COPY@", "/bin/cp "+ShellSingleQuote(fixture)+" "+ShellSingleQuote(filepath.Join(home, ".local", "bin", agent)))
	previous := agentInstallations[agent]
	agentInstallations[agent] = agentInstallation{Methods: []agentInstallMethod{{ID: "fixture", Command: command, Platforms: []string{runtime.GOOS}}}}
	t.Cleanup(func() { agentInstallations[agent] = previous })
	s := &AppService{} // No selected project: installation must work from Settings.
	t.Cleanup(func() {
		if s.cliInstall.session != nil {
			s.cliInstall.session.closePTY()
			<-s.cliInstall.session.processExited
		}
	})
	return s, home
}

func TestDshInstallationDetectsUnifiedLauncher(t *testing.T) {
	s, _ := installAgentFixture(t, "dsh", "0.4.0-rc.2", "@COPY@")
	status, err := s.InstallAgentCLI(t.Context(), "dsh", "fixture")
	if err != nil {
		t.Fatal(err)
	}
	status = waitInstallation(t, s, status.ID)
	if status.Phase != "succeeded" || status.CLI == nil || status.CLI.Version != "0.4.0-rc.2" || filepath.Base(status.CLI.Path) != "dsh" {
		t.Fatalf("the npm package provides dsh, without dsh-tui or dst: %+v", status)
	}
}

func waitInstallation(t *testing.T, s *AppService, id string) AgentCLIInstallation {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		status, err := s.GetAgentCLIInstallation(context.Background(), id)
		if err != nil {
			t.Fatal(err)
		}
		switch status.Phase {
		case "succeeded", "failed", "cancelled":
			return status
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("installer did not finish")
	return AgentCLIInstallation{}
}

func TestCLIInstallationProgressLockAndRetainedLogs(t *testing.T) {
	s, _ := installFixture(t, "printf 'fixture downloading\\n'; read -r response; @COPY@")
	ctx := context.Background()
	status, err := s.InstallAgentCLI(ctx, "zcode", "fixture")
	if err != nil || status.Phase != "installing" || status.ID == "" {
		t.Fatal(status, err)
	}
	if _, err := s.InstallAgentCLI(ctx, "zcode", "fixture"); err == nil {
		t.Fatal("a second installer ran concurrently")
	}
	if _, err := s.UpdateAgentCLI(ctx, "zcode", "1", ""); err == nil || !strings.Contains(err.Error(), "正在") {
		t.Fatal("update was not locked", err)
	}
	other := context.WithValue(ctx, remoteWindowKey{}, -3)
	if _, err := s.GetAgentCLIInstallation(other, status.ID); err == nil {
		t.Fatal("another window read installation logs")
	}
	if err := s.CancelAgentCLIInstallation(other, status.ID); err == nil {
		t.Fatal("another window cancelled installation")
	}
	if err := s.TerminalWrite(ctx, status.ID, "yes\n"); err != nil {
		t.Fatal(err)
	}
	status = waitInstallation(t, s, status.ID)
	if status.Phase != "succeeded" || status.CLI == nil || status.CLI.Version != "1.2.3" {
		t.Fatal(status)
	}
	_, initial, _, closed := s.cliInstall.session.Subscribe()
	decoded, _ := base64.StdEncoding.DecodeString(initial)
	if !closed || !strings.Contains(string(decoded), "fixture downloading") {
		t.Fatalf("completed logs lost: %s", decoded)
	}
	if !s.cliUpdate.TryLock() {
		t.Fatal("installation did not unlock")
	}
	s.cliUpdate.Unlock()
}

func TestCLIInstallationFailureCancellationAndRetry(t *testing.T) {
	for _, tc := range []struct{ name, command, phase string }{
		{"pipeline failure", "false | true", "failed"},
		{"no executable", "printf done", "failed"},
		{"cancellation", "read -r response", "cancelled"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, _ := installFixture(t, tc.command)
			ctx := context.Background()
			status, err := s.InstallAgentCLI(ctx, "zcode", "fixture")
			if err != nil {
				t.Fatal(err)
			}
			firstID := status.ID
			if tc.phase == "cancelled" {
				if err := s.CancelAgentCLIInstallation(ctx, status.ID); err != nil {
					t.Fatal(err)
				}
			}
			status = waitInstallation(t, s, status.ID)
			if status.Phase != tc.phase {
				t.Fatal(status)
			}
			setup := agentInstallations["zcode"]
			setup.Methods[0].Command = "exit 1"
			agentInstallations["zcode"] = setup
			status, err = s.InstallAgentCLI(ctx, "zcode", "fixture")
			if err != nil || status.ID == firstID {
				t.Fatal("retry failed", status, err)
			}
			if _, err := s.GetAgentCLIInstallation(ctx, firstID); err == nil {
				t.Fatal("old installation ID accepted")
			}
			waitInstallation(t, s, status.ID)
		})
	}
}
