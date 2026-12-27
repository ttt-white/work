package backend_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	localdictation "ttjl/work/internal/dictation"

	"ttjl/work/internal/backend"
)

type fakeDictationSession struct {
	mu       sync.Mutex
	finished int
	closed   int
}

func (s *fakeDictationSession) Finish() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.finished++
	return nil
}

func (s *fakeDictationSession) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed++
	return nil
}

func TestDictationServiceQueuesAndConsumesEvents(t *testing.T) {
	service := &backend.AppService{DictationSessions: make(map[string]*backend.DictationSessionState)}
	state := &backend.DictationSessionState{Events: make(chan backend.DictationEvent, 2)}
	service.DictationSessions["stream"] = state
	backend.EnqueueDictationEvent(service, "stream", state, backend.DictationEvent{Kind: "ready"})
	backend.EnqueueDictationEvent(service, "stream", state, backend.DictationEvent{Kind: "partial", Text: "draft"})
	backend.EnqueueDictationEvent(service, "stream", state, backend.DictationEvent{Kind: "final", Text: "final transcript"})
	backend.EnqueueDictationEvent(service, "stream", state, backend.DictationEvent{Kind: "stopped"})

	var last backend.DictationEvent
	for i := 0; i < 2; i++ {
		event, err := service.NextDictationEvent(context.Background(), "stream")
		if err != nil {
			t.Fatal(err)
		}
		last = event
	}
	if last.Kind != "stopped" {
		t.Fatalf("terminal event was not retained after queue pressure: %+v", last)
	}
	if _, err := service.NextDictationEvent(context.Background(), "stream"); err == nil {
		t.Fatal("stopped session remained in registry")
	}
}

func TestDictationServiceSessionLifecycleAndWindowCleanup(t *testing.T) {
	service := &backend.AppService{DictationSessions: make(map[string]*backend.DictationSessionState)}
	first := &fakeDictationSession{}
	second := &fakeDictationSession{}
	service.DictationSessions["first"] = &backend.DictationSessionState{Session: first, WindowID: 11}
	service.DictationSessions["second"] = &backend.DictationSessionState{Session: second}
	ctx := context.Background()
	if err := service.FinishDictation(ctx, "first"); err == nil {
		t.Fatal("finished another window's dictation")
	}
	if err := service.CancelDictation(ctx, "first"); err == nil {
		t.Fatal("cancelled another window's dictation")
	}
	if _, err := service.NextDictationEvent(ctx, "first"); err == nil {
		t.Fatal("read another window's transcript")
	}
	if err := service.FinishDictation(ctx, "second"); err != nil {
		t.Fatal(err)
	}
	backend.CancelWindowDictation(service, 11)
	if first.closed != 1 || first.finished != 0 || second.finished != 1 {
		t.Fatalf("first session lifecycle: %+v", first)
	}
	if second.closed != 0 {
		t.Fatalf("closed another window's session: %+v", second)
	}
	if err := service.CancelDictation(ctx, "second"); err != nil {
		t.Fatal(err)
	}
	if second.closed != 1 {
		t.Fatalf("cancel did not close second session: %+v", second)
	}
	if err := service.CancelDictation(ctx, "second"); err == nil {
		t.Fatal("cancelled a session twice")
	}
}

func TestDictationCancellationReleasesReaderAndCapture(t *testing.T) {
	for _, mode := range []string{"cancel", "page", "quit"} {
		t.Run(mode, func(t *testing.T) {
			capture := &fakeDictationSession{}
			state := &backend.DictationSessionState{Session: capture, Events: make(chan backend.DictationEvent, 1)}
			service := &backend.AppService{DictationSessions: map[string]*backend.DictationSessionState{"id": state}}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			done := make(chan error, 1)
			go func() { _, err := service.NextDictationEvent(ctx, "id"); done <- err }()
			deadline := time.Now().Add(time.Second)
			for {
				service.DictationMu.Lock()
				reading := state.Reading
				service.DictationMu.Unlock()
				if reading {
					break
				}
				if time.Now().After(deadline) {
					t.Fatal("poll not started")
				}
				time.Sleep(time.Millisecond)
			}
			if _, err := service.NextDictationEvent(ctx, "id"); err == nil {
				t.Fatal("concurrent reader accepted")
			}
			switch mode {
			case "cancel":
				if err := service.CancelDictation(ctx, "id"); err != nil {
					t.Fatal(err)
				}
			case "page":
				cancel()
			case "quit":
				if err := backend.StopAllDictation(service); err != nil {
					t.Fatal(err)
				}
			}
			select {
			case err := <-done:
				if err == nil {
					t.Fatal("expected poll cancellation")
				}
			case <-time.After(time.Second):
				t.Fatal("reader leaked")
			}
			backend.EnqueueDictationEvent(service, "id", state, backend.DictationEvent{Kind: "final", Text: "late"})
			if capture.closed != 1 || len(service.DictationSessions) != 0 {
				t.Fatal("capture not released exactly once")
			}
		})
	}
}

func TestDictationNaturalFinalSurvivesConcurrentFinish(t *testing.T) {
	capture := &fakeDictationSession{}
	state := &backend.DictationSessionState{Session: capture, Events: make(chan backend.DictationEvent, 2)}
	service := &backend.AppService{DictationSessions: map[string]*backend.DictationSessionState{"id": state}}
	backend.EnqueueDictationEvent(service, "id", state, backend.DictationEvent{Kind: "final", Text: "hello"})
	backend.EnqueueDictationEvent(service, "id", state, backend.DictationEvent{Kind: "stopped"})
	ctx := context.Background()
	if err := service.FinishDictation(ctx, "id"); err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"final", "stopped"} {
		event, err := service.NextDictationEvent(ctx, "id")
		if err != nil || event.Kind != kind {
			t.Fatalf("got %+v, %v", event, err)
		}
	}
	if capture.finished != 0 || capture.closed != 1 {
		t.Fatalf("unexpected lifecycle: %+v", capture)
	}
}

func TestDictationServiceRejectsUnsupportedLocaleBeforeCapture(t *testing.T) {
	service := &backend.AppService{}
	if capability := service.DictationCapability("invalid_!!!"); capability.Supported {
		t.Fatal("invalid locale reported on-device support")
	}
	_, err := service.StartDictation(context.Background(), "invalid_!!!")
	if err == nil {
		t.Fatal("started dictation with an unsupported locale")
	}
	if !errors.Is(err, localdictation.ErrUnsupportedLanguage) {
		if errors.Is(err, errors.ErrUnsupported) {
			t.Skip("native dictation is unavailable on this platform")
		}
		t.Fatalf("unexpected unsupported-locale error: %v", err)
	}
}
