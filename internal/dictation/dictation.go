// Package dictation provides on-device speech dictation through native platform APIs.
package dictation

import (
	"context"
	"io"

	"github.com/egoist/mygo/native"
)

var (
	ErrUnsupportedLanguage = native.NewError("unsupported_language")
	ErrOnDeviceUnavailable = native.NewError("on_device_unavailable")
	ErrPermissionDenied    = native.NewError("permission_denied")
	ErrAlreadyActive       = native.NewError("already_active")
)

type EventKind string

const (
	Ready   EventKind = "ready"
	Partial EventKind = "partial"
	Final   EventKind = "final"
	Error   EventKind = "error"
	Stopped EventKind = "stopped"
)

type Event struct {
	Kind    EventKind
	Text    string
	Message string
}

// Session controls one on-device dictation capture.
type Session interface {
	io.Closer
	// Finish stops audio capture and lets the local recognizer emit its final transcript.
	Finish() error
}

// Dictation starts an on-device recognizer for one language.
//
//mygo:native
type Dictation interface {
	// SupportsOnDeviceRecognition reports whether the language can be recognized locally.
	SupportsOnDeviceRecognition(language string) bool
	// Start requests microphone and speech permission only when the user starts dictation,
	// and returns after local audio capture has started.
	Start(ctx context.Context, language string, onEvent func(Event)) (Session, error)
}
