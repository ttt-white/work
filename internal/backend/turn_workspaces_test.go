package backend

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestChatHandoffRequiresSameOwnerAndCheckout(t *testing.T) {
	ctx := t.Context()
	alpha, beta := t.TempDir(), t.TempDir()
	p := &ProjectStore{Current: alpha, Paths: []string{alpha, beta}, WindowPaths: map[int]string{-2: beta}}
	request := TurnRequest{Path: alpha, Branch: "main", TabID: "chat"}
	start := func() func(bool) {
		t.Helper()
		finish, err := p.beginTurn(ctx, request, nil)
		if err != nil {
			t.Fatal(err)
		}
		return finish
	}
	reject := func(ctx context.Context, req TurnRequest) {
		t.Helper()
		if _, err := p.beginTurn(ctx, req, nil); err == nil {
			t.Fatalf("unexpected background turn in window %d for %+v", workspaceWindowID(ctx), req)
		}
	}
	finish := start()
	p.Current = beta
	reject(ctx, request) // No concurrent send can consume an unfinished turn.
	finish(true)
	reject(context.WithValue(ctx, remoteWindowKey{}, -2), request)
	other := request
	other.TabID = "other"
	reject(ctx, other)
	other = request
	other.Branch = "dev"
	reject(ctx, other)
	p.Paths = []string{beta}
	reject(ctx, request)
	p.Paths = []string{alpha, beta}
	queued := start()
	reject(ctx, request)
	queued(false)
	reject(ctx, request)
	if len(p.Turns) != 0 || len(p.chatHandoffs) != 0 {
		t.Fatalf("failed turn kept state: %+v, %+v", p.Turns, p.chatHandoffs)
	}
}

func TestChatHandoffInvalidation(t *testing.T) {
	for _, reason := range []string{"expired", "replaced", "removed", "window closed", "window closed before reply", "superseded", "cancelled"} {
		t.Run(reason, func(t *testing.T) {
			alpha, beta := filepath.Join(t.TempDir(), "alpha"), t.TempDir()
			if err := os.Mkdir(alpha, 0700); err != nil {
				t.Fatal(err)
			}
			p := &ProjectStore{Current: alpha, Paths: []string{alpha, beta}}
			s := &AppService{Projects: p}
			req := TurnRequest{Path: alpha, TabID: "same-tab"}
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			finish, err := p.beginTurn(ctx, req, nil)
			if err != nil {
				t.Fatal(err)
			}
			switch reason {
			case "superseded":
				newer, err := p.beginTurn(ctx, req, nil)
				if err != nil {
					t.Fatal(err)
				}
				newer(false)
			case "cancelled":
				cancel()
			case "window closed before reply":
				ShutdownWindowSessions(s, 0)
			}
			p.Current = beta
			finish(true)
			switch reason {
			case "expired":
				p.chatHandoffs[chatOwner{0, req.TabID}].expires = time.Now().Add(-time.Minute)
			case "replaced":
				if err := os.Rename(alpha, alpha+".old"); err != nil {
					t.Fatal(err)
				}
				if err := os.Mkdir(alpha, 0700); err != nil {
					t.Fatal(err)
				}
			case "removed":
				if err := s.RemoveRecentProject(alpha); err != nil {
					t.Fatal(err)
				}
				p.Paths = append(p.Paths, alpha)
			case "window closed":
				ShutdownWindowSessions(s, 0)
			}
			if _, err := p.beginTurn(t.Context(), req, nil); err == nil || len(p.Turns) != 0 {
				t.Fatalf("invalidated chat resumed: %v, turns %v", err, p.Turns)
			}
		})
	}
}

func TestChatTurnProtectsOnlyOverlappingDirectories(t *testing.T) {
	root := t.TempDir()
	alpha, beta := filepath.Join(root, "project"), filepath.Join(root, "project-two")
	child := filepath.Join(alpha, "child")
	for _, dir := range []string{child, beta} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	p := &ProjectStore{Current: beta, Paths: []string{alpha, beta}, Turns: map[string]int{alpha: 1}}
	if p.hasTurnsAt(beta) || !p.hasTurnsAt(alpha) || !p.hasTurnsAt(child) || !p.hasTurnsAt(root) {
		t.Fatal("busy checkout must protect both nested directions and allow its sibling")
	}
	alias := filepath.Join(root, "alias")
	if err := os.Symlink(alpha, alias); err == nil && !p.hasTurnsAt(alias) {
		t.Fatal("alias bypassed the running checkout")
	}
	p.remotePath = alpha
	finish, err := p.beginTurn(t.Context(), TurnRequest{Path: beta, TabID: "beta"}, nil)
	if err != nil {
		t.Fatalf("remote operation locked an independent checkout: %v", err)
	}
	finish(true)
	p.Current = child
	if _, err := p.beginTurn(t.Context(), TurnRequest{Path: child, TabID: "child"}, nil); !errors.Is(err, ErrRemoteBusy) {
		t.Fatalf("started in a checkout during its remote operation: %v", err)
	}
}
