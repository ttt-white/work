package backend

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
)

// All windows share one sleep assertion. Settings change on the main thread,
// including acquisition and release, so overlapping turns cannot race it.
type AwakeStatus struct {
	Mode         string `json:"mode"`
	Screen       bool   `json:"screen"`
	Active       bool   `json:"active"`
	LidSupported bool   `json:"lidSupported"`
	LidEnabled   bool   `json:"lidEnabled"`
	LidActive    bool   `json:"lidActive"`
	LidPending   bool   `json:"lidPending"`
	LidError     string `json:"lidError"`
	Revision     int    `json:"revision"`
}

var AwakeChanged = mygo.NewEvent[AwakeStatus]("awake-changed")

type awakeController struct {
	Path       string
	Mode       string
	Screen     bool
	Agents     int
	revision   int
	release    func()
	heldScreen bool
	stopped    bool
	runLid     func(context.Context, <-chan bool, func(bool)) error
	lid        *lidSession
	lidError   string
	Acquire    func(string, bool) func()
}

func validAwakeMode(mode string) bool { return mode == "off" || mode == "on" || mode == "auto" }
func NewAwakeController(projectsFile string) *awakeController {
	a := &awakeController{Mode: "off", Acquire: mygo.Power.KeepAwake}
	if projectsFile != "" {
		a.Path = filepath.Join(filepath.Dir(projectsFile), "awake.json")
		var saved AwakeStatus
		if raw, err := os.ReadFile(a.Path); err == nil && json.Unmarshal(raw, &saved) == nil && validAwakeMode(saved.Mode) {
			a.Mode = saved.Mode
			a.Screen = saved.Screen
		}
	}
	return a
}
func (a *awakeController) Status() AwakeStatus {
	status := AwakeStatus{Mode: a.Mode, Screen: a.Screen, Active: a.release != nil, Revision: a.revision,
		LidSupported: a.runLid != nil, LidError: a.lidError}
	if lid := a.lid; lid != nil {
		status.LidEnabled = !lid.closing
		status.LidActive = lid.active
		status.LidPending = lid.pending || lid.closing
	}
	return status
}
func (a *awakeController) Stop() { a.stopped = true; a.Reconcile() }
func (a *awakeController) Reconcile() {
	hold := !a.stopped && (a.Mode == "on" || (a.Mode == "auto" && a.Agents > 0))
	if hold && (a.release == nil || a.heldScreen != a.Screen) {
		// Acquire the replacement before lifting the old assertion.
		old := a.release
		a.release = a.Acquire(appName+" · 防止电脑休眠", a.Screen)
		a.heldScreen = a.Screen
		if old != nil {
			old()
		}
	} else if !hold && a.release != nil {
		a.release()
		a.release = nil
	}
	if a.stopped || a.Mode == "off" {
		a.closeLidSession()
	} else if a.lid != nil {
		a.lid.request(hold)
	}
}
func (a *awakeController) Update(mode string, screen bool) error {
	if !validAwakeMode(mode) {
		return errors.New("防休眠模式无效")
	}
	if a.Path != "" {
		data, _ := json.Marshal(struct {
			Mode   string `json:"mode"`
			Screen bool   `json:"screen"`
		}{mode, screen})
		if err := writeAppSettings(a.Path, data); err != nil {
			return errors.New("无法保存防休眠设置")
		}
	}
	a.Mode, a.Screen = mode, screen
	a.Reconcile()
	a.broadcast()
	return nil
}
func (a *awakeController) broadcast() {
	a.revision++
	_ = AwakeChanged.Broadcast(a.Status())
}
func (s *AppService) GetAwakeStatus() AwakeStatus {
	status := AwakeStatus{Mode: "off"}
	mygo.RunOnMain(func() {
		if s.awake != nil {
			status = s.awake.Status()
		}
	})
	return status
}
func (s *AppService) SetAwakeMode(mode string, screen bool) (AwakeStatus, error) {
	var status AwakeStatus
	var err error
	mygo.RunOnMain(func() {
		if s.awake == nil || s.awake.stopped {
			err = errors.New("防休眠服务不可用")
			return
		}
		err = s.awake.Update(mode, screen)
		status = s.awake.Status()
	})
	return status, err
}
func (s *AppService) agentRunning(delta int) {
	if s.awake == nil {
		return
	}
	mygo.RunOnMain(func() {
		a := s.awake
		if a.stopped {
			return
		}
		prev := a.Status()
		a.Agents = max(0, a.Agents+delta)
		a.Reconcile()
		if a.Status() != prev {
			a.broadcast()
		}
	})
}

type TurnProcessKey struct{}
type ActiveTurn struct {
	desktopChat                 *remoteTurn
	approval                    *pendingApproval // protected by desktopActivity.mu
	ID, tabID, workspace, agent string
	windowID                    int
	Since                       int64
	cancel                      context.CancelFunc
	Interrupted                 atomic.Bool
	pid                         atomic.Int64
	job                         atomic.Pointer[processJob]
}
type desktopActivity struct {
	mu    sync.Mutex
	turns map[string]*ActiveTurn
	next  uint64
}

func TrackTurn(s *AppService, ctx context.Context, req TurnRequest, cancel context.CancelFunc) (context.Context, func()) {
	a := &s.activity
	a.mu.Lock()
	if a.turns == nil {
		a.turns = make(map[string]*ActiveTurn)
	}
	a.next++
	t := &ActiveTurn{ID: fmt.Sprintf("turn-%d", a.next), tabID: req.TabID, workspace: req.Path, agent: req.Agent, windowID: workspaceWindowID(ctx), Since: time.Now().UnixMilli(), cancel: cancel}
	t.desktopChat, _ = ctx.Value(desktopChatKey{}).(*remoteTurn)
	a.turns[t.ID] = t
	a.mu.Unlock()
	s.agentRunning(1)
	if !isExecutionTurn(ctx) {
		s.pluginAgentChanged(t, "working")
	}
	return context.WithValue(ctx, TurnProcessKey{}, t), func() {
		a.mu.Lock()
		delete(a.turns, t.ID)
		a.mu.Unlock()
		s.agentRunning(-1)
		if !isExecutionTurn(ctx) {
			s.pluginAgentChanged(t, "done")
		}
	}
}
