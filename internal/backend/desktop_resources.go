package backend

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// Metrics are absent until a process is observed. Unknown is distinct from zero.
type ResourceMetrics struct {
	CPU    float64 `json:"cpu"`
	Memory int64   `json:"memory"`
}

func (m *ResourceMetrics) add(v ResourceMetrics) { m.CPU += v.CPU; m.Memory += v.Memory }

type ResourceProcess struct {
	PID     int             `json:"pid"`
	Name    string          `json:"name"`
	Metrics ResourceMetrics `json:"metrics"`
}
type ResourceSession struct {
	ID          string           `json:"id"`
	StartedAt   int64            `json:"startedAt"`
	Kind        string           `json:"kind"`
	Workspace   string           `json:"workspace"`
	TabID       string           `json:"tabId"`
	Agent       string           `json:"agent"`
	PID         int              `json:"pid"`
	Process     string           `json:"process"`
	Directory   string           `json:"directory"`
	Attached    bool             `json:"attached"`
	OtherWindow bool             `json:"otherWindow"`
	Work        string           `json:"work"`
	Metrics     *ResourceMetrics `json:"metrics"`
}
type ResourceSnapshot struct {
	Sessions   []ResourceSession `json:"sessions"`
	App        []ResourceProcess `json:"app"`
	Capacity   int64             `json:"capacity"`
	ObservedAt int64             `json:"observedAt"`
	Warning    string            `json:"warning"`
}

type ResourceTarget struct {
	ID         string `json:"id"`
	StartedAt  int64  `json:"startedAt"`
	OrphanOnly bool   `json:"orphanOnly"`
}

type ObservedProcess struct {
	Parent int
	name   string
	Usage  ResourceMetrics
}

// Attribute each descendant to its nearest managed root exactly once. Do not
// include siblings, the sampling helper or any unrelated system processes.
func (r *ResourceSnapshot) Attribute(table map[int]ObservedProcess, appPID int) {
	roots := map[int]*ResourceSession{}
	for i := range r.Sessions {
		row := &r.Sessions[i]
		if row.PID > 1 {
			roots[row.PID] = row
		}
	}
	children := map[int][]int{}
	for pid, proc := range table {
		children[proc.Parent] = append(children[proc.Parent], pid)
	}
	seen := map[int]bool{}
	var visit func(int, *ResourceSession)
	visit = func(pid int, owner *ResourceSession) {
		if seen[pid] {
			return
		}
		seen[pid] = true
		proc, ok := table[pid]
		if !ok {
			return
		}
		if root := roots[pid]; root != nil {
			owner = root
			if owner.Process == "" {
				owner.Process = proc.name
			}
		}
		if owner == nil {
			name := proc.name
			if pid == appPID {
				name = "主进程"
			}
			r.App = append(r.App, ResourceProcess{PID: pid, Name: name, Metrics: proc.Usage})
		} else {
			if owner.Metrics == nil {
				owner.Metrics = &ResourceMetrics{}
			}
			owner.Metrics.add(proc.Usage)
		}
		for _, child := range children[pid] {
			visit(child, owner)
		}
	}
	visit(appPID, nil)
	for pid, owner := range roots {
		visit(pid, owner)
	}
	slices.SortFunc(r.App, func(a, b ResourceProcess) int { return a.PID - b.PID })
}

func (s *AppService) managedTerminals() []*PTYSession {
	var sessions []*PTYSession
	if s.Terminals != nil {
		s.Terminals.Mu.Lock()
		for _, sess := range s.Terminals.Sessions {
			sessions = append(sessions, sess)
		}
		s.Terminals.Mu.Unlock()
	}
	return sessions
}

// DesktopResources can return just the inventory for the lightweight status
// counter. System sampling and process-directory lookups run only in the panel.
func (s *AppService) DesktopResources(ctx context.Context, detailed bool) (ResourceSnapshot, error) {
	window := workspaceWindowID(ctx)
	r := ResourceSnapshot{Sessions: []ResourceSession{}, App: []ResourceProcess{}, ObservedAt: time.Now().UnixMilli()}
	a := &s.activity
	a.mu.Lock()
	for _, t := range a.turns {
		r.Sessions = append(r.Sessions, ResourceSession{Kind: "chat", ID: t.ID, StartedAt: t.Since, TabID: t.tabID, Workspace: t.workspace, Agent: t.agent, PID: int(t.pid.Load()), Attached: true, OtherWindow: t.windowID != window, Work: "running", Directory: t.workspace})
	}
	a.mu.Unlock()
	foreground := map[string]int{}
	terminals := s.managedTerminals()
	for _, sess := range terminals {
		sess.Mu.Lock()
		closed, attached := sess.Closed, len(sess.listeners) > 0
		sess.Mu.Unlock()
		if closed || sess.Cmd == nil || sess.Cmd.Process == nil {
			continue
		}
		pid := sess.Cmd.Process.Pid
		row := ResourceSession{Kind: "pty", ID: sess.ID, StartedAt: sess.StartedAt, Workspace: sess.Workspace, Agent: sess.Agent, PID: pid, Process: filepath.Base(sess.Cmd.Path), Attached: attached, OtherWindow: sess.WindowID != window, Work: "unknown"}
		if detailed {
			fg := foregroundPID(sess)
			foreground[row.ID] = fg
			if fg > 1 && fg != pid || sess.custom {
				row.Work = "running"
			} else if fg == pid && row.Agent == "" {
				row.Work = "idle"
			}
		}
		r.Sessions = append(r.Sessions, row)
	}
	slices.SortFunc(r.Sessions, func(a, b ResourceSession) int { return strings.Compare(a.ID, b.ID) })
	if !detailed {
		return r, nil
	}
	lookup, cancel := context.WithTimeout(ctx, 2200*time.Millisecond)
	defer cancel()
	r.Capacity = physicalMemory()
	table, err := s.desktopProcesses(lookup, terminals...)
	if err != nil {
		r.Warning = "部分进程资源暂不可用，请稍后刷新或检查权限"
	}
	r.Attribute(table, os.Getpid())
	var pids []int
	for i := range r.Sessions {
		row := &r.Sessions[i]
		if row.Kind != "pty" {
			continue
		}
		if proc, ok := table[foreground[row.ID]]; ok {
			row.Process = proc.name
		}
		if !row.OtherWindow {
			pids = append(pids, row.PID)
			if fg := foreground[row.ID]; fg > 1 && fg != row.PID {
				pids = append(pids, fg)
			}
		}
	}
	dirs := processDirectories(lookup, pids, terminals...)
	for i := range r.Sessions {
		row := &r.Sessions[i]
		if row.Kind != "pty" {
			continue
		}
		row.Directory = dirs[foreground[row.ID]]
		if row.Directory == "" {
			row.Directory = dirs[row.PID]
		}
	}
	return r, ctx.Err()
}

// Resolve the complete confirmed selection under the inventory locks. An ID
// from a stale snapshot must never terminate a replacement or another window.
func (s *AppService) EndResourceSessions(ctx context.Context, targets []ResourceTarget) error {
	if len(targets) == 0 {
		return errors.New("没有可结束的会话")
	}
	mgr := s.ensureTerminals()
	window := workspaceWindowID(ctx)
	a := &s.activity
	var ends []*PTYSession
	var cancel []*ActiveTurn
	err := func() error {
		mgr.Mu.Lock()
		defer mgr.Mu.Unlock()
		a.mu.Lock()
		defer a.mu.Unlock()
		seen := map[string]bool{}
		for _, target := range targets {
			if seen[target.ID] {
				return errors.New("请勿重复选择会话")
			}
			seen[target.ID] = true
			if sess := mgr.Sessions[target.ID]; sess != nil && sess.WindowID == window && sess.StartedAt == target.StartedAt {
				sess.Mu.Lock()
				attached, closed := len(sess.listeners) > 0, sess.Closed
				sess.Mu.Unlock()
				if closed || (target.OrphanOnly && (attached || sess.Agent != "" || time.Now().UnixMilli()-sess.StartedAt < 3000)) {
					return errors.New("终端已重新连接、仍由智能体使用或状态已改变，请刷新")
				}
				ends = append(ends, sess)
				continue
			}
			if t := a.turns[target.ID]; t != nil && !target.OrphanOnly && t.windowID == window && t.Since == target.StartedAt {
				cancel = append(cancel, t)
				continue
			}
			return errors.New("会话已结束、已更新或属于其他窗口，请刷新后重试")
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		for _, sess := range ends {
			delete(mgr.Sessions, sess.ID)
		}
		return nil
	}()
	if err != nil {
		return err
	}
	for _, turn := range cancel {
		turn.Interrupted.Store(true)
		turn.cancel()
	}
	closeTerminalSessions(ends)
	return nil
}

// Each shell gets its own grace period for forwarding SIGHUP to jobs. A
// window with several terminals should only have to wait for the slowest.
func closeTerminalSessions(sessions []*PTYSession) {
	var closing sync.WaitGroup
	for _, sess := range sessions {
		closing.Go(sess.closePTY)
	}
	closing.Wait()
}

func ShutdownWindowSessions(s *AppService, window int) {
	if s.Projects != nil {
		s.Projects.closeChatWindow(window)
	}
	s.previews.closeWindow(window)
	s.notebooks.closeWindow(window)
	a := &s.activity
	a.mu.Lock()
	for _, t := range a.turns {
		if t.windowID == window {
			t.cancel()
		}
	}
	a.mu.Unlock()
	if s.Terminals == nil {
		return
	}
	var ends []*PTYSession
	s.Terminals.Mu.Lock()
	for id, sess := range s.Terminals.Sessions {
		if sess.WindowID == window {
			delete(s.Terminals.Sessions, id)
			ends = append(ends, sess)
		}
	}
	s.Terminals.Mu.Unlock()
	closeTerminalSessions(ends)
}
