package backend

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"time"

	localdictation "ttjl/work/internal/dictation"
)

type DictationCapability struct {
	Supported bool   `json:"supported"`
	Reason    string `json:"reason"`
}

type DictationEvent struct {
	Kind    string `json:"kind"`
	Text    string `json:"text"`
	Message string `json:"message"`
}

type DictationSessionState struct {
	Session     SessionCloser
	WindowID    int
	stopped     bool
	Events      chan DictationEvent
	cancelStart context.CancelFunc
	idle        *time.Timer
	Reading     bool
}

type SessionCloser interface {
	Finish() error
	Close() error
}

func (s *AppService) dictationBackend() (localdictation.Dictation, error) {
	backend, err := localdictation.NewDictation()
	if err != nil {
		return nil, err
	}
	return backend, nil
}

func (s *AppService) DictationCapability(language string) DictationCapability {
	backend, err := s.dictationBackend()
	if err != nil {
		return DictationCapability{Supported: false, Reason: "本机语音识别在此平台不可用。"}
	}
	if !backend.SupportsOnDeviceRecognition(language) {
		return DictationCapability{Supported: false, Reason: "此语言或系统版本不支持本机语音识别。"}
	}
	return DictationCapability{Supported: true}
}

func (s *AppService) StartDictation(ctx context.Context, language string) (string, error) {
	backend, err := s.dictationBackend()
	if err != nil {
		return "", errors.New("本机语音识别在此平台不可用")
	}
	id := rand.Text()
	startCtx, cancelStart := context.WithCancel(ctx)
	defer cancelStart()
	state := &DictationSessionState{WindowID: workspaceWindowID(ctx), Events: make(chan DictationEvent, 64), cancelStart: cancelStart}
	s.DictationMu.Lock()
	// Each NewDictation creates a different native object. Reserve the microphone
	// across windows before asking for permission, including during startup.
	for _, active := range s.DictationSessions {
		if !active.stopped {
			s.DictationMu.Unlock()
			return "", localdictation.ErrAlreadyActive
		}
	}
	if s.DictationSessions == nil {
		s.DictationSessions = make(map[string]*DictationSessionState)
	}
	s.DictationSessions[id] = state
	s.DictationMu.Unlock()

	session, err := backend.Start(startCtx, language, func(event localdictation.Event) {
		EnqueueDictationEvent(s, id, state, DictationEvent{Kind: string(event.Kind), Text: event.Text, Message: event.Message})
	})
	if err != nil {
		s.DictationMu.Lock()
		delete(s.DictationSessions, id)
		s.DictationMu.Unlock()
		return "", err
	}

	s.DictationMu.Lock()
	current := s.DictationSessions[id]
	if current != state || ctx.Err() != nil {
		delete(s.DictationSessions, id)
		s.DictationMu.Unlock()
		_ = session.Close()
		return "", errors.New("听写窗口已关闭")
	}
	state.cancelStart = nil
	state.Session = session
	s.armDictationIdleTimeout(id, state)
	s.DictationMu.Unlock()
	return id, nil
}

func EnqueueDictationEvent(s *AppService, id string, state *DictationSessionState, event DictationEvent) {
	s.DictationMu.Lock()
	defer s.DictationMu.Unlock()
	if s.DictationSessions[id] != state {
		return
	}
	if event.Kind == string(localdictation.Stopped) {
		state.stopped = true
	}
	select {
	case state.Events <- event:
		return
	default:
	}

	// Partial updates are expendable; preserve lifecycle events when the queue is busy.
	if event.Kind == string(localdictation.Partial) {
		return
	}
	queued := make([]DictationEvent, 0, cap(state.Events))
	removedPartial := false
drain:
	for {
		select {
		case queuedEvent := <-state.Events:
			if !removedPartial && queuedEvent.Kind == string(localdictation.Partial) {
				removedPartial = true
				continue
			}
			queued = append(queued, queuedEvent)
		default:
			break drain
		}
	}
	if !removedPartial && len(queued) == cap(state.Events) {
		queued = queued[1:]
	}
	for _, queuedEvent := range queued {
		state.Events <- queuedEvent
	}
	state.Events <- event
}

// Called under dictationMu. A page can disappear between Start and its first
// poll (or between polls). Never leave the microphone running without a reader.
func (s *AppService) armDictationIdleTimeout(id string, state *DictationSessionState) {
	var timer *time.Timer
	timer = time.AfterFunc(5*time.Second, func() {
		s.DictationMu.Lock()
		if s.DictationSessions[id] != state || state.idle != timer {
			s.DictationMu.Unlock()
			return
		}
		s.detachDictation(id, state)
		s.DictationMu.Unlock()
		if state.Session != nil {
			_ = state.Session.Close()
		}
	})
	state.idle = timer
}

// Remove before closing the queue: native callbacks can race with Close.
// The caller holds dictationMu; release it before invoking native Close.
func (s *AppService) detachDictation(id string, state *DictationSessionState) {
	delete(s.DictationSessions, id)
	if state.idle != nil {
		state.idle.Stop()
	}
	if state.cancelStart != nil {
		state.cancelStart()
	}
	if state.Events != nil {
		close(state.Events)
	}
}

func (s *AppService) NextDictationEvent(ctx context.Context, id string) (DictationEvent, error) {
	s.DictationMu.Lock()
	state := s.DictationSessions[id]
	if state == nil || state.WindowID != workspaceWindowID(ctx) || state.Reading {
		s.DictationMu.Unlock()
		return DictationEvent{}, errors.New("听写会话不可用")
	}
	state.Reading = true
	if state.idle != nil {
		state.idle.Stop()
		state.idle = nil
	}
	s.DictationMu.Unlock()
	var event DictationEvent
	select {
	case <-ctx.Done():
	case event = <-state.Events:
	}
	s.DictationMu.Lock()
	if s.DictationSessions[id] != state {
		s.DictationMu.Unlock()
		return DictationEvent{}, errors.New("听写会话已结束")
	}
	state.Reading = false
	if ctx.Err() != nil || event.Kind == string(localdictation.Stopped) {
		s.detachDictation(id, state)
		s.DictationMu.Unlock()
		if state.Session != nil {
			_ = state.Session.Close()
		}
		if err := ctx.Err(); err != nil {
			return DictationEvent{}, err
		}
	} else {
		s.armDictationIdleTimeout(id, state)
		s.DictationMu.Unlock()
	}
	return event, nil
}

func (s *AppService) FinishDictation(ctx context.Context, id string) error {
	s.DictationMu.Lock()
	state := s.DictationSessions[id]
	if state == nil || state.WindowID != workspaceWindowID(ctx) || state.Session == nil {
		s.DictationMu.Unlock()
		return errors.New("听写会话已结束或不存在")
	}
	stopped, session := state.stopped, state.Session
	s.DictationMu.Unlock()
	// A natural final may already be waiting for the next poll.
	if stopped {
		return nil
	}
	return session.Finish()
}

func (s *AppService) CancelDictation(ctx context.Context, id string) error {
	s.DictationMu.Lock()
	state := s.DictationSessions[id]
	if state == nil || state.WindowID != workspaceWindowID(ctx) {
		s.DictationMu.Unlock()
		return errors.New("听写会话已结束或不存在")
	}
	s.detachDictation(id, state)
	s.DictationMu.Unlock()
	if state.Session == nil {
		return nil
	}
	return state.Session.Close()
}

func CancelWindowDictation(s *AppService, windowID int) {
	if windowID == 0 {
		return
	}
	s.DictationMu.Lock()
	states := make([]SessionCloser, 0)
	for id, state := range s.DictationSessions {
		if state.WindowID != windowID {
			continue
		}
		s.detachDictation(id, state)
		if state.Session != nil {
			states = append(states, state.Session)
		}
	}
	s.DictationMu.Unlock()
	for _, session := range states {
		_ = session.Close()
	}
}

func StopAllDictation(s *AppService) error {
	s.DictationMu.Lock()
	var sessions []SessionCloser
	for id, state := range s.DictationSessions {
		s.detachDictation(id, state)
		if state.Session != nil {
			sessions = append(sessions, state.Session)
		}
	}
	s.DictationMu.Unlock()
	var firstErr error
	for _, session := range sessions {
		if err := session.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if firstErr != nil {
		return fmt.Errorf("关闭本机听写失败：%w", firstErr)
	}
	return nil
}
