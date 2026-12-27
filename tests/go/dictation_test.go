package backend_test

import (
	"errors"
	"testing"

	"ttjl/work/internal/dictation"
)

func TestStartRejectsUnsupportedLocaleBeforePermissionPrompt(t *testing.T) {
	recognizer, err := dictation.NewDictation()
	if errors.Is(err, errors.ErrUnsupported) {
		t.Skip("no native dictation implementation on this platform")
	}
	if err != nil {
		t.Fatal(err)
	}
	if _, err := recognizer.Start(t.Context(), "invalid_!!!", func(dictation.Event) {}); !errors.Is(err, dictation.ErrUnsupportedLanguage) {
		t.Fatalf("unsupported locale did not fail before capture: %v", err)
	}
}

func TestOnDeviceRecognitionRejectsUnsupportedLocale(t *testing.T) {
	recognizer, err := dictation.NewDictation()
	if errors.Is(err, errors.ErrUnsupported) {
		t.Skip("no native dictation implementation on this platform")
	}
	if err != nil {
		t.Fatal(err)
	}
	if recognizer.SupportsOnDeviceRecognition("") {
		t.Fatal("empty language unexpectedly supports on-device recognition")
	}
	if recognizer.SupportsOnDeviceRecognition("invalid_!!!") {
		t.Fatal("invalid language unexpectedly supports on-device recognition")
	}
}
