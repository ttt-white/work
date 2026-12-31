package backend

import (
	"context"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"time"
)

// A checkout can also be open through a symlink or as a folder inside
// another project. Writes in either of those views can affect a live turn.
func overlappingWorkspaces(a, b string) bool {
	if a == b {
		return true
	}
	left, err := CanonicalPath(a)
	if err != nil {
		left = filepath.Clean(a)
	}
	right, err := CanonicalPath(b)
	if err != nil {
		right = filepath.Clean(b)
	}
	inside := func(root, path string) bool {
		rel, err := filepath.Rel(root, path)
		return err == nil && filepath.IsLocal(rel)
	}
	return inside(left, right) || inside(right, left)
}

// Caller holds p.Mu. A turn in a different checkout does not block this one.
func (p *ProjectStore) hasTurnsAt(path string) bool {
	for running := range p.Turns {
		if overlappingWorkspaces(running, path) {
			return true
		}
	}
	return false
}

type chatOwner struct {
	window int
	tab    string
}

type chatHandoff struct {
	path, branch, identity string
	directory              os.FileInfo
	expires                time.Time
}

// Caller holds p.Mu. Reopening a removed project starts a fresh registration.
func (p *ProjectStore) forgetProject(path string) {
	if sub := p.github[path]; sub != nil {
		sub.stop()
		delete(p.github, path)
		p.signalGitHub()
	}
	delete(p.knownBranch, path)
	delete(p.listedWorktrees, path)
	p.chatRewinds = slices.DeleteFunc(p.chatRewinds, func(c *chatCheckpoint) bool { return c.scope.Path == path })
	for c := range p.rewindActive {
		if c.scope.Path == path {
			p.rewindActive[c] = false
		}
	}
	maps.DeleteFunc(p.chatHandoffs, func(_ chatOwner, h *chatHandoff) bool { return h.path == path })
}

func (p *ProjectStore) closeChatWindow(window int) {
	p.Mu.Lock()
	defer p.Mu.Unlock()
	p.chatRewinds = slices.DeleteFunc(p.chatRewinds, func(c *chatCheckpoint) bool { return c.owner.window == window })
	for c := range p.rewindActive {
		if c.owner.window == window {
			p.rewindActive[c] = false
		}
	}
	maps.DeleteFunc(p.chatHandoffs, func(owner chatOwner, _ *chatHandoff) bool { return owner.window == window })
}

// A new chat must start in the selected project. The renderer may drain the
// next queued message after the user has switched away. Accept that handoff
// only for the same window, tab, registered directory and ref. Revalidate the
// actual Git branch after reserving the checkout, as for foreground turns.
func (p *ProjectStore) beginTurn(ctx context.Context, req TurnRequest, target *automationTarget) (func(bool), error) {
	p.Mu.Lock()
	defer p.Mu.Unlock()
	owner := chatOwner{workspaceWindowID(ctx), req.TabID}
	var handoff *chatHandoff
	if target != nil {
		if !target.valid(p, req.Path) {
			return nil, errAutomationTarget
		}
	} else {
		changed := errors.New("项目目录已变更或不可用，请重新选择项目")
		selected := p.activePath(ctx) == req.Path
		previous := p.chatHandoffs[owner]
		if !selected && (previous == nil || previous.path != req.Path || previous.branch != req.Branch ||
			!time.Now().Before(previous.expires) || !slices.Contains(p.Paths, req.Path)) {
			return nil, changed
		}
		dir, err := os.Stat(req.Path)
		if !filepath.IsAbs(req.Path) || err != nil || !dir.IsDir() {
			return nil, changed
		}
		if validAutomationID(req.TabID) {
			identity, err := automationDirectoryIdentity(req.Path)
			if !selected && (err != nil || previous.identity != identity || !os.SameFile(previous.directory, dir)) {
				return nil, changed
			}
			if err == nil {
				handoff = &chatHandoff{path: req.Path, branch: req.Branch, identity: identity, directory: dir}
			}
		}
	}
	if p.remotePath != "" && overlappingWorkspaces(p.remotePath, req.Path) {
		return nil, ErrRemoteBusy
	}
	if handoff != nil {
		if p.chatHandoffs == nil {
			p.chatHandoffs = make(map[chatOwner]*chatHandoff)
		}
		// A zero expiry reserves the slot until this exact request succeeds.
		// A newer request or a closing window can invalidate it immediately.
		p.chatHandoffs[owner] = handoff
	} else if target == nil {
		delete(p.chatHandoffs, owner)
	}
	if p.Turns == nil {
		p.Turns = make(map[string]int)
	}
	p.Turns[req.Path]++
	for c := range p.rewindActive {
		if overlappingWorkspaces(c.scope.Path, req.Path) {
			p.rewindActive[c] = false
		}
	}
	return func(success bool) {
		p.Mu.Lock()
		defer p.Mu.Unlock()
		p.Turns[req.Path]--
		if p.Turns[req.Path] == 0 {
			delete(p.Turns, req.Path)
		}
		if handoff == nil || p.chatHandoffs[owner] != handoff {
			return
		}
		if !success || ctx.Err() != nil {
			delete(p.chatHandoffs, owner)
			return
		}
		// Only bridge the short queue delay. Reclaim unused handoffs without
		// keeping a timer or a provider process alive for each completed tab.
		now := time.Now()
		handoff.expires = now.Add(5 * time.Minute)
		maps.DeleteFunc(p.chatHandoffs, func(_ chatOwner, h *chatHandoff) bool {
			return !h.expires.IsZero() && now.After(h.expires)
		})
	}, nil
}
