package hostcontrol

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/remote"
)

func TestCancelledHostProbeDoesNotReportStopped(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := Call(ctx, Command{Operation: "status"}); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled probe returned %v", err)
	}
}

func TestHostLifecyclePreservesContextErrors(t *testing.T) {
	for _, op := range []string{"status", "stop"} {
		for _, expired := range []bool{false, true} {
			deadline := time.Now().Add(time.Minute)
			want := context.Canceled
			if expired {
				deadline, want = time.Now().Add(-time.Second), context.DeadlineExceeded
			}
			ctx, cancel := context.WithDeadline(t.Context(), deadline)
			cancel()
			var out bytes.Buffer
			err := runCLI(ctx, []string{op}, strings.NewReader(""), &out, &out)
			if !errors.Is(err, want) || out.Len() != 0 {
				t.Errorf("%s: expected %v without a status or confirmation, got %v %q", op, want, err, out.String())
			}
		}
	}
}

type setupStore struct{}

func (setupStore) Load() ([]byte, error) { return nil, nil }
func (setupStore) Save([]byte) error     { return nil }

func TestHostSetupConsumesOneDocument(t *testing.T) {
	n, err := remote.New(setupStore{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer n.Close()
	request, err := n.Request()
	if err != nil {
		t.Fatal(err)
	}
	setup := Setup{Settings: remote.Settings{Name: "测试主机", Mode: "lan", Port: 48438}, Request: request}
	b, err := json.Marshal(setup)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := decodeSetup(base64.StdEncoding.EncodeToString(b)); err != nil || got != setup {
		t.Fatal("could not import setup", err)
	}
	for _, suffix := range []string{"{}", "truncated"} {
		if _, err := decodeSetup(base64.StdEncoding.EncodeToString(append(b, suffix...))); err == nil {
			t.Errorf("accepted trailing %s", suffix)
		}
	}
}

func TestBoundedLineDoesNotReadNextPrompt(t *testing.T) {
	input := strings.NewReader("first\r\nsecond\n")
	a, err := readLine(input, 8)
	if err != nil || a != "first" {
		t.Fatal(a, err)
	}
	b, err := readLine(input, 8)
	if err != nil || b != "second" {
		t.Fatal(b, err)
	}
	if _, err = readLine(strings.NewReader(strings.Repeat("a", 515)), 514); err == nil {
		t.Fatal("unbounded secret")
	}
}
func TestSetupRejectsSecretAndMalformedInput(t *testing.T) {
	for _, value := range []string{"bad", strings.Repeat("x", 33<<10), base64.StdEncoding.EncodeToString([]byte("{}")), base64.StdEncoding.EncodeToString([]byte(`{"settings":{},"request":"request","token":"secret"}`))} {
		if _, err := decodeSetup(value); err == nil {
			t.Fatal("invalid setup accepted")
		}
	}
	var out bytes.Buffer
	if code := CLI(t.Context(), []string{"help"}, strings.NewReader(""), &out, &out); code != 0 || !strings.Contains(out.String(), "autostart") {
		t.Fatal(code, out.String())
	}
}
