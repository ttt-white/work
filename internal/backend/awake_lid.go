package backend

import (
	"context"
	"errors"

	"github.com/egoist/mygo"
)

// A lid session lasts only until explicitly disabled, mode off or app exit.
// Never persist authorization or prompt on startup or on an agent's behalf.
type lidSession struct {
	cancel                           context.CancelFunc
	changes                          chan bool
	target, active, pending, closing bool
}

func (l *lidSession) request(hold bool) {
	if l.closing || l.target == hold {
		return
	}
	l.target, l.pending = hold, true
	// Only the main thread sends. Coalesce transitions while the user is
	// approving the session or the previous change is still in flight.
	select {
	case <-l.changes:
	default:
	}
	l.changes <- hold
}

func (a *awakeController) closeLidSession() {
	if l := a.lid; l != nil && !l.closing {
		l.closing = true
		l.cancel()
	}
}

func (a *awakeController) setLid(enabled bool) error {
	if !enabled {
		a.closeLidSession()
		return nil
	}
	if a.runLid == nil || a.Mode == "off" || a.stopped {
		return errors.New("请先在 Mac 笔记本上开启防休眠")
	}
	if a.lid != nil {
		if a.lid.closing {
			return errors.New("正在恢复休眠设置，请稍后重试")
		}
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	hold := a.release != nil
	l := &lidSession{cancel: cancel, changes: make(chan bool, 1), target: hold, pending: true}
	l.changes <- hold
	a.lid, a.lidError = l, ""
	go func() {
		defer cancel()
		err := a.runLid(ctx, l.changes, func(active bool) {
			mygo.RunOnMain(func() {
				l.active, l.pending = active, active != l.target
				a.broadcast()
			})
		})
		mygo.RunOnMain(func() {
			a.lid = nil
			if err != nil {
				a.lidError = err.Error()
			}
			a.broadcast()
		})
	}()
	return nil
}

func (s *AppService) SetAwakeLid(enabled bool) (AwakeStatus, error) {
	var status AwakeStatus
	var err error
	mygo.RunOnMain(func() {
		if s.awake == nil || s.awake.stopped {
			err = errors.New("防休眠服务不可用")
			return
		}
		if err = s.awake.setLid(enabled); err == nil {
			s.awake.broadcast()
		}
		status = s.awake.Status()
	})
	return status, err
}
