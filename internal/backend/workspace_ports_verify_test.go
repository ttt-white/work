package backend

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"
)

func TestVerifyPortStopped(t *testing.T) {
	row := WorkspacePort{PID: 123, Port: 9000, Identity: "original"}
	for _, tc := range []struct {
		name, samples, want string
	}{
		{"transient error then stopped", "ES", ""},
		{"late shutdown", "RES", ""},
		{"same PID and port reused", "N", ""},
		{"still listening", "ERR", "已请求停止，进程仍在监听该端口"},
		{"final read failed", "RRE", "已请求停止，但无法核实端口状态"},
		{"all reads failed", "EEE", "已请求停止，但无法核实端口状态"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				n := 0
				err := verifyPortStopped(t.Context(), row, func(context.Context) ([]WorkspacePort, error) {
					n++
					switch tc.samples[n-1] {
					case 'E':
						return nil, errors.New("sample unavailable")
					case 'R':
						return []WorkspacePort{row}, nil
					case 'N':
						next := row
						next.Identity = "replacement"
						return []WorkspacePort{next}, nil
					default:
						return nil, nil
					}
				})
				if n != len(tc.samples) || (err == nil) != (tc.want == "") || (err != nil && err.Error() != tc.want) {
					t.Fatalf("after %d reads: %v, want %d reads and %q", n, err, len(tc.samples), tc.want)
				}
			})
		})
	}
}

func TestVerifyPortStoppedCancellation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
		defer cancel()
		n := 0
		err := verifyPortStopped(ctx, WorkspacePort{}, func(context.Context) ([]WorkspacePort, error) {
			n++
			return nil, errors.New("sample unavailable")
		})
		if !errors.Is(err, context.DeadlineExceeded) || n != 1 {
			t.Fatalf("expected cancellation between reads, got %v after %d reads", err, n)
		}
	})
}
