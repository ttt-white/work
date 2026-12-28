//go:build darwin && !ios

package backend

import (
	"bytes"
	"context"
	"net"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

// Exercise the AppleScript quoting, socket, zsh, and cleanup paths without
// requesting admin access or changing the machine's power settings.
func TestAwakeLidHelper(t *testing.T) {
	for _, tt := range []struct {
		name, initial, actions, writes string
		fail                           bool
	}{
		{"active and idle", "0", "0101", "1010", false},
		{"already disabled", "1", "101", "", false},
		{"missing default", "unset", "1", "10", false},
		{"invalid setting", "invalid", "1", "", true},
		{"setting ignored", "ignore", "1", "10", true},
		{"disconnect", "0", "1", "10", false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			dir, err := os.MkdirTemp("/tmp", "work-test-")
			if err != nil {
				t.Fatal(err)
			}
			defer os.RemoveAll(dir)
			addr := &net.UnixAddr{Name: dir + "/socket", Net: "unix"}
			listener, err := net.ListenUnix("unix", addr)
			if err != nil {
				t.Fatal(err)
			}
			defer listener.Close()
			ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
			defer cancel()
			prefix, _, ok := strings.Cut(authorizeLid, " with administrator privileges")
			if !ok {
				t.Fatal("unexpected authorization script")
			}
			runner := strings.Replace(prefix, "/var/run/com.ttjl.work.lid.lock", dir+"/lock", 1) + "\nend run"
			fake := "value=" + tt.initial + "\n" + `
logfile=$1.log
fake_pmset() {
  if [[ $1 == -g ]]; then
    print 'Currently in use:'
    case $value in
      unset) ;;
      ignore) print 'SleepDisabled 0' ;;
      *) print "SleepDisabled $value" ;;
    esac
  else
    [[ $1 == -a && $2 == disablesleep ]] || exit 2
    print -rn -- "$3" >> "$logfile"
    if [[ $value != ignore ]]; then value=$3; fi
  fi
}
` + strings.ReplaceAll(lidScript, "/usr/bin/pmset", "fake_pmset")
			cmd := exec.CommandContext(ctx, "/usr/bin/osascript", "-e", runner, fake, addr.Name)
			var stderr bytes.Buffer
			cmd.Stderr = &stderr
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			done := make(chan struct{})
			var exit error
			go func() { exit = cmd.Wait(); close(done); listener.Close() }()
			conn, err := listener.AcceptUnix()
			if err != nil {
				<-done
				t.Fatalf("%v: %s", err, stderr.String())
			}
			defer conn.Close()
			if isLidHelper(conn) != (os.Geteuid() == 0) {
				t.Fatal("incorrect peer check")
			}
			changes := make(chan bool, len(tt.actions))
			for _, action := range tt.actions {
				changes <- action == '1'
			}
			worker, stop := context.WithCancel(ctx)
			defer stop()
			var reported string
			err = controlLid(worker, conn, changes, func(active bool) {
				if active {
					reported += "1"
				} else {
					reported += "0"
				}
				if len(changes) == 0 {
					if tt.name == "disconnect" {
						conn.Close()
					}
					stop()
				}
			}, done)
			conn.Close()
			<-done
			if tt.fail {
				if err == nil || reported != "" {
					t.Fatalf("unverified changes reported: %q, %v", reported, err)
				}
			} else if (err != nil && tt.name != "disconnect") || reported != tt.actions || exit != nil {
				t.Fatalf("reported %q, control=%v, helper=%v: %s", reported, err, exit, stderr.String())
			}
			writes, _ := os.ReadFile(addr.Name + ".log")
			if string(writes) != tt.writes {
				t.Fatalf("writes %q, want %q", writes, tt.writes)
			}
		})
	}
}
