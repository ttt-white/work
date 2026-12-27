package backend

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
)

// A terminal has no trustworthy structured approval event. Let the person in
// the watching window operate the actual prompt one key at a time. Keep the
// screen in the renderer and never turn its text into a permission decision.
type terminalInteraction struct {
	id             string
	origin, offset uint64
	observed, sent bool
}

var errStaleTerminalPrompt = errors.New("终端画面已变化，请核对当前提示后重新选择")

func (o *orchestrationStore) canDeliver(t *automationTerminal) bool {
	if o.stopped || o.terminals[t.session.ID] != t || t.capability == "" || t.session.workerCapability != t.capability {
		return false
	}
	for id, live := range o.live {
		if live.cancelled {
			continue
		}
		for i, a := range live.workers {
			if a.id != t.job.RunID || a.cancelled || a.abandoned || a.reported || a.capability != t.capability {
				continue
			}
			w := o.runs[id].Workers[i]
			return w.DispatchID == a.id && w.TerminalID == t.session.ID && !w.TakenOver && w.CompletedAt == 0 && w.Status == "running" && (w.Owned && !w.Attached || w.Attached && w.Inject)
		}
	}
	return false
}

func (o *orchestrationStore) interactiveTerminal(ctx context.Context, dispatchID string) (*automationTerminal, *OrchestrationRun, int, error) {
	t := o.claimedTerminal(ctx, dispatchID)
	if t == nil || !t.job.Interactive || !t.interaction.observed || t.detached || t.result == nil || exitedPTY(t) || o.stopped {
		return nil, nil, -1, errWorkerGone
	}
	for id, live := range o.live {
		if live.cancelled {
			continue
		}
		for i, a := range live.workers {
			if a.id != dispatchID || a.cancelled || a.abandoned || a.reported {
				continue
			}
			r := o.runs[id]
			w := r.Workers[i]
			if w.DispatchID == dispatchID && w.TerminalID == t.session.ID && w.Owned && !w.TakenOver && !w.Attached && w.CompletedAt == 0 && (w.Status == "running" || w.Status == "interacting") {
				return t, r, i, nil
			}
		}
	}
	return nil, nil, -1, errWorkerGone
}

// ObserveOrchestrationTerminal binds the rendered byte count to the start of
// this subscription, including the initial scrollback. Dropped chunks, slow
// rendering and any redraw invalidate a key until the view catches up.
func (s *AppService) ObserveOrchestrationTerminal(ctx context.Context, dispatchID, deliveryID string, rendered int64, waiting bool) (string, error) {
	o := &s.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	t, r, i, err := o.interactiveTerminal(ctx, dispatchID)
	if err != nil {
		return "", err
	}
	if deliveryID == "" || t.job.DeliveryID != deliveryID || ctx.Err() != nil {
		return "", errStaleTerminalPrompt
	}
	p := t.session
	p.Mu.Lock()
	offset, closed := p.outputOffset, p.Closed
	p.Mu.Unlock()
	hold := &t.interaction
	if closed || rendered < 0 || offset < hold.origin || uint64(rendered) != offset-hold.origin {
		return "", errStaleTerminalPrompt
	}
	if waiting && hold.offset == offset && hold.id != "" {
		if hold.sent {
			return "", errStaleTerminalPrompt
		}
		return hold.id, nil
	}
	status := "running"
	if waiting {
		status = "interacting"
	}
	if r.Workers[i].Status != status {
		next := r.snapshot()
		next.Workers[i].Status = status
		if err := o.save(&next); err != nil {
			return "", err
		}
		*r = next
	}
	hold.offset, hold.id, hold.sent = offset, "", false
	if waiting {
		hold.id = rand.Text()
	}
	return hold.id, nil
}

// SendOrchestrationKey has no CLI, agent, or text-message equivalent. The ID
// applies to one rendered frame in one dispatch, and is spent before writing.
func (s *AppService) SendOrchestrationKey(ctx context.Context, dispatchID, id, key string) error {
	var input string
	switch key {
	case "ArrowUp":
		input = "\x1b[A"
	case "ArrowDown":
		input = "\x1b[B"
	case "Enter":
		input = "\r"
	case "Escape":
		input = "\x1b"
	case "1", "2", "3", "4", "5", "6", "7", "8", "9", "y", "n":
		input = key
	default:
		return errors.New("仅可操作当前终端提示中的选项")
	}
	o := &s.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	t, r, i, err := o.interactiveTerminal(ctx, dispatchID)
	if err != nil {
		return err
	}
	h := &t.interaction
	if id == "" || h.id != id || h.sent || r.Workers[i].Status != "interacting" || ctx.Err() != nil {
		return errStaleTerminalPrompt
	}
	// A read-only job cannot be upgraded by a terminal dialogue. A startup
	// trust prompt may be handled before the saved task is submitted.
	spec := r.Config.Tasks[i]
	if t.submitted && !spec.NativeApproval && spec.Agent != "antigravity" && key != "Escape" {
		return errors.New("此终端未开启原生审批，请取消提示或接管终端")
	}
	if o.workspaceBusy(r, i) && key != "Escape" {
		return errors.New("当前工作区正在使用，请稍后再试")
	}
	p := t.session
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if p.Closed || p.outputOffset != h.offset || exitedPTY(t) {
		return errStaleTerminalPrompt
	}
	h.sent = true
	_, err = io.WriteString(p.ptmx, input)
	return err
}
