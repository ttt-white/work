package backend

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

// WorkspacePort describes a local development listener, never a URL supplied by a renderer.
type WorkspacePort struct {
	Workspace  string `json:"workspace"`
	Repository string `json:"repository"`
	WorktreeID string `json:"worktreeId"`
	Process    string `json:"process"`
	PID        int    `json:"pid"`
	Port       int    `json:"port"`
	Identity   string `json:"identity"`
	Address    string `json:"address"`
	CanStop    bool   `json:"canStop"`
}

type localListener struct {
	pid                                     int
	process, cwd, identity, address, family string
	terminalPID                             int
}

type workspaceLocation struct{ root, workspace, repository, worktreeID string }

func (s *AppService) workspaceLocations() []workspaceLocation {
	if s.Projects == nil {
		return nil
	}
	p := s.Projects
	p.Mu.Lock()
	paths := slices.Clone(p.Paths)
	var locations []workspaceLocation
	for _, repo := range paths {
		for _, tree := range p.listedWorktrees[repo] {
			locations = append(locations, tree)
		}
	}
	p.Mu.Unlock()
	for _, path := range paths {
		if root, err := CanonicalPath(path); err == nil {
			locations = append(locations, workspaceLocation{root: root, workspace: path})
		}
	}
	// A nested project owns its own services. Prefer the registered spelling when
	// a checkout is also listed by the parent repository.
	slices.SortStableFunc(locations, func(a, b workspaceLocation) int {
		if len(a.root) != len(b.root) {
			return len(b.root) - len(a.root)
		}
		return strings.Compare(a.repository, b.repository)
	})
	return locations
}

func portLocation(locations []workspaceLocation, cwd string) workspaceLocation {
	if !filepath.IsAbs(cwd) {
		return workspaceLocation{}
	}
	for _, location := range locations {
		if rel, err := filepath.Rel(location.root, cwd); err == nil && filepath.IsLocal(rel) {
			return location
		}
	}
	return workspaceLocation{}
}

func (s *AppService) WorkspacePorts(ctx context.Context) ([]WorkspacePort, error) {
	lookup, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	rows, err := s.portSamples.read(lookup)
	if err != nil {
		return nil, err
	}
	return s.describePorts(ctx, rows), nil
}

// Destructive operations and their postconditions must bypass cached samples.
func (s *AppService) freshPorts(ctx context.Context) ([]WorkspacePort, error) {
	lookup, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	rows, err := localListeners(lookup)
	if err != nil {
		return nil, err
	}
	return s.describePorts(ctx, rows), nil
}

func (s *AppService) describePorts(ctx context.Context, rows []localListener) []WorkspacePort {
	locations := s.workspaceLocations()
	terminals := map[int]string{}
	otherTerminals := map[int]bool{}
	window := workspaceWindowID(ctx)
	devURL, _ := url.Parse(os.Getenv("MYGO_DEV_URL"))
	var appPort int
	if devURL != nil {
		appPort, _ = strconv.Atoi(devURL.Port())
	}
	if s.Terminals != nil {
		s.Terminals.Mu.Lock()
		for _, sess := range s.Terminals.Sessions {
			if sess.Cmd != nil && sess.Cmd.Process != nil {
				if sess.WindowID != window {
					otherTerminals[sess.Cmd.Process.Pid] = true
					continue
				}
				terminals[sess.Cmd.Process.Pid] = sess.Workspace
			}
		}
		s.Terminals.Mu.Unlock()
	}
	out := []WorkspacePort{}
	for _, row := range s.attachPortOwners(ctx, rows, locations) {
		port, ok := ParseTerminalPort(row.address, row.family, "")
		if !ok || row.pid == os.Getpid() {
			continue
		}
		location := portLocation(locations, row.cwd)
		if location.workspace == "" && terminals[row.terminalPID] != "" {
			if root, err := CanonicalPath(terminals[row.terminalPID]); err == nil {
				location = portLocation(locations, root)
			}
		}
		canStop := ctx.Value(remoteOwnerKey{}) == nil && location.workspace != "" && row.pid > 1 && row.pid != os.Getppid() && row.identity != "" &&
			!otherTerminals[row.terminalPID] && port.Port != appPort && !protectedPortProcess(row.process) && safePortRoot(location.root)
		address := fmt.Sprintf("localhost:%d", port.Port)
		out = append(out, WorkspacePort{Workspace: location.workspace, Repository: location.repository, WorktreeID: location.worktreeID, Process: row.process, PID: row.pid, Port: port.Port, Identity: row.identity, Address: address, CanStop: canStop})
	}
	slices.SortFunc(out, func(a, b WorkspacePort) int {
		if a.Workspace != b.Workspace {
			return strings.Compare(a.Workspace, b.Workspace)
		}
		if a.Port != b.Port {
			return a.Port - b.Port
		}
		return a.PID - b.PID
	})
	// Dual-stack listeners commonly report both v4 and v6 for one server.
	return slices.Compact(out)
}

func protectedPortProcess(name string) bool {
	switch strings.TrimSuffix(strings.ToLower(filepath.Base(name)), ".exe") {
	case "", ".", "work", "work dev", "electron", "codex", "orca", "launchd", "systemd", "sshd", "ssh", "mygo", "mygo-cli", "code helper":
		return true
	}
	return false
}
func safePortRoot(root string) bool {
	if root == "" || root == filepath.Dir(root) {
		return false
	}
	if home, err := os.UserHomeDir(); err == nil {
		if resolved, err := CanonicalPath(home); err == nil && sameRepositoryRoot(root, resolved) {
			return false
		}
	}
	return true
}

func CurrentPort(s *AppService, ctx context.Context, port WorkspacePort) (WorkspacePort, error) {
	rows, err := s.freshPorts(ctx)
	if err != nil {
		return WorkspacePort{}, err
	}
	for _, row := range rows {
		if port == row {
			return row, nil
		}
	}
	return WorkspacePort{}, errors.New("端口已关闭或进程已变化，请刷新后重试")
}
func (s *AppService) OpenWorkspacePort(ctx context.Context, port WorkspacePort) error {
	row, err := CurrentPort(s, ctx, port)
	if err != nil {
		return err
	}
	scheme := "http"
	if row.Port == 443 || row.Port == 8443 {
		scheme = "https"
	}
	return mygo.Shell.OpenExternal(scheme + "://" + row.Address)
}
func (s *AppService) StopWorkspacePort(ctx context.Context, port WorkspacePort) error {
	if !port.CanStop || port.PID <= 1 || port.Workspace == "" || port.Identity == "" {
		return errors.New("只能停止当前用户的工作区服务")
	}
	row, err := CurrentPort(s, ctx, port)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if row.WorktreeID != "" {
		tree, err := ReadWorktrees(s, ctx, row.Repository, row.WorktreeID)
		if err != nil || len(tree.Worktrees) != 1 || tree.Worktrees[0].Path != row.Workspace {
			return errors.New("工作树已变化，未停止进程")
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := stopLocalService(ctx, s, row); err != nil {
		return err
	}
	// Invalidate the inventory even if another window sampled while stopping.
	defer func() {
		s.portSamples.mu.Lock()
		s.portSamples.at = time.Time{}
		s.portSamples.mu.Unlock()
	}()
	return verifyPortStopped(ctx, row, s.freshPorts)
}

// Only retry observation. A delayed shutdown must never signal the process again.
func verifyPortStopped(ctx context.Context, row WorkspacePort, read func(context.Context) ([]WorkspacePort, error)) error {
	var lastErr error
	for _, pause := range []time.Duration{150 * time.Millisecond, 450 * time.Millisecond, 900 * time.Millisecond} {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(pause):
		}
		listeners, err := read(ctx)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		lastErr = err
		if err != nil {
			continue
		}
		if !slices.ContainsFunc(listeners, func(p WorkspacePort) bool {
			return p.PID == row.PID && p.Port == row.Port && p.Identity == row.Identity
		}) {
			return nil
		}
	}
	if lastErr != nil {
		return errors.New("已请求停止，但无法核实端口状态")
	}
	return errors.New("已请求停止，进程仍在监听该端口")
}
