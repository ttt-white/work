package hostcontrol

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestHostWindowsPipeAndSingleInstance(t *testing.T) {
	name, _, err := pipeName()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(name, `\\.\pipe\work-host-`) {
		t.Fatal("not a local pipe", name)
	}
	// Do not interact with a real host on a developer's Windows account.
	probe, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
	_, err = Call(probe, Command{Operation: "status"})
	cancel()
	if err == nil {
		t.Skip("an installed host is running for this user")
	}
	ln, err := Listen()
	if err != nil {
		t.Fatal(err)
	}
	duplicate, err := Listen()
	if err == nil {
		duplicate.Close()
		ln.Close()
		t.Fatal("second host acquired pipe")
	}
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	done := make(chan error, 1)
	go func() {
		done <- Serve(ctx, ln, func(_ context.Context, c Command) (Result, error) { return Result{Running: true, Version: "test"}, nil })
	}()
	result, err := Call(t.Context(), Command{Operation: "status"})
	if err != nil || result.Version != "test" {
		t.Fatal(result, err)
	}
	if _, err = Call(t.Context(), Command{Operation: "stop"}); err != nil {
		t.Fatal("stop acknowledgement", err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("IPC did not stop")
	}
}
