package hostcontrol

import (
	"bytes"
	"encoding/base64"
	"strings"
	"testing"
)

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
