package backend

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"ttjl/work/internal/remote"
)

// Keep a delivery's byte stream separate from AI turns. Reconnection resumes
// the same subscription and never repeats a terminal paste or submit.
func (w *remoteWorkspace) readAutomationTerminal(ctx context.Context, app *AppService, id, delivery string, after uint64) (remoteBatch, error) {
	if len(id) > 128 || len(delivery) > 128 || delivery == "" {
		return remoteBatch{}, errAutomationRunGone
	}
	key := id + ":" + delivery
	w.mu.Lock()
	t := w.deliveries[key]
	if t == nil {
		if after != 0 || w.ctx.Err() != nil || len(w.deliveries) >= 32 {
			w.mu.Unlock()
			return remoteBatch{}, errAutomationRunGone
		}
		if w.deliveries == nil {
			w.deliveries = map[string]*remoteTurn{}
		}
		streamCtx, cancel := context.WithCancel(context.WithValue(w.ctx, remoteOwnerKey{}, w))
		t = &remoteTurn{cancel: cancel, changed: make(chan struct{})}
		w.deliveries[key] = t
		go func() {
			defer cancel()
			err := StreamAutomationTerminal(app, streamCtx, id, delivery, func(chunk string) error {
				return t.append(TurnUpdate{Delta: chunk})
			})
			t.finish(TurnResult{}, err, streamCtx.Err() != nil)
		}()
	}
	w.mu.Unlock()
	return t.read(ctx, after)
}

func (w *remoteWorkspace) stopAutomationTerminal(id, delivery string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	key := id + ":" + delivery
	if t := w.deliveries[key]; t != nil {
		t.cancel()
		delete(w.deliveries, key)
	}
}

func (w *remoteWorkspace) adoptTerminal(app *AppService, adopt func() (TerminalStartResult, error)) (TerminalStartResult, error) {
	w.launch.Lock()
	defer w.launch.Unlock()
	if !w.canStartTerminal() {
		return TerminalStartResult{}, errors.New("远程终端数量已达上限，请先关闭闲置终端")
	}
	result, err := adopt()
	if err != nil {
		return result, err
	}
	mgr := app.ensureTerminals()
	mgr.Mu.Lock()
	session := mgr.Sessions[result.ID]
	mgr.Mu.Unlock()
	if session != nil {
		w.addTerminal(session)
	}
	return result, nil
}

func (r *RemoteService) DiscussOrchestration(ctx context.Context, task string, discussion OrchestrationDiscussion, out *mygo.Channel[TurnUpdate]) (TurnResult, error) {
	n, id, err := r.target(ctx)
	if err != nil {
		return TurnResult{}, err
	}
	_, err = callRemote[any](ctx, n, id, "startDiscussion", task, discussion)
	if err != nil && !errors.Is(err, remote.ErrUnknown) {
		return TurnResult{}, err
	}
	return followTask(ctx, n, id, task, out.Send, nil)
}

func (r *RemoteService) WatchAutomationTerminal(ctx context.Context, run, delivery string, out *mygo.Channel[string]) error {
	n, id, err := r.target(ctx)
	if err != nil {
		return err
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		_, _ = callRemote[any](cleanup, n, id, "stopAutomationTerminal", run, delivery)
	}()
	var seq uint64
	for {
		batch, err := pollRemote[remoteBatch](ctx, n, id, "readAutomationTerminal", run, delivery, seq)
		if err != nil {
			return err
		}
		if batch.Gap {
			return errors.New("远程终端输出已超出缓存，请打开终端检查本次运行")
		}
		for _, update := range batch.Updates {
			if update.Delta != "" {
				if err := out.Send(update.Delta); err != nil {
					return err
				}
			}
		}
		if batch.Done {
			if strings.TrimSpace(batch.Failure) != "" {
				return errors.New(batch.Failure)
			}
			return nil
		}
		seq = batch.Next
	}
}
