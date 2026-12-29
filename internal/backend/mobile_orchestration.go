package backend

import (
	"context"
	"crypto/rand"
	"errors"
	"path/filepath"
	"sync"
)

type mobileGrants struct {
	mu         sync.Mutex
	grants     map[string]string
	chatGrants map[string]string
	receipts   map[string]mobileReceipt
}
type mobileOperation struct {
	Project, Run, Worker, Dispatch, Exchange, Action, Answer, Grant, ID string
	Revision                                                            int
}
type mobileReceipt struct {
	Op    mobileOperation
	Error string
}

func (s *AppService) mobileProject(w *remoteWorkspace, project string) bool {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	return project != "" && p.WindowPaths[w.id] == project && w.ctx.Err() == nil
}
func (s *AppService) mobileRuns(w *remoteWorkspace, peer, project, id, receipt string) (Frame, error) {
	if !s.mobileProject(w, project) {
		return nil, errAutomationTarget
	}
	result := Frame{}
	if id == "" {
		list, err := s.ListOrchestrations()
		if err != nil {
			return nil, err
		}
		rows := []OrchestrationSummary{}
		for _, r := range list {
			if r.ProjectPath == project {
				rows = append(rows, r)
			}
		}
		result["runs"] = rows
	} else {
		r, e := s.ReadOrchestration(id)
		if e != nil || r.Config.ProjectPath != project {
			return nil, errRunGone
		}
		workers := []Frame{}
		for i, v := range r.Workers {
			if i >= len(r.Config.Tasks) {
				continue
			}
			spec := r.Config.Tasks[i]
			path, _ := taskPaths(r.Config, spec)
			if path != project {
				continue
			}
			item := Frame{"id": v.ID, "index": i, "dispatch": v.DispatchID, "agent": spec.Agent, "status": v.Status, "output": workerText(v.Output, 12000), "error": v.Error, "dependencies": spec.DependsOn, "done": v.CompletedAt > 0}
			if i < len(r.Tasks) {
				item["held"] = r.Tasks[i].Held
			}
			if n := len(v.Exchanges); n > 0 && v.Exchanges[n-1].AnsweredAt == 0 && v.Status == "waiting" {
				item["pending"] = v.Exchanges[n-1]
			}
			if v.CompletedAt > 0 && validAutomationID(id) && validAutomationID(v.DispatchID) {
				var d AcceptanceDiff
				if readAcceptance(filepath.Join(s.orchestration.orchestrationFile("acceptance", id, v.DispatchID), "delivery.json"), &d) == nil {
					item["files"] = d.Files
				}
			}
			workers = append(workers, item)
		}
		result["workers"] = workers
		result["summary"] = r.Summary
		result["revision"] = r.Revision
	}
	g := &s.mobile
	g.mu.Lock()
	defer g.mu.Unlock()
	result["grant"] = g.grants[peer]
	if row, ok := g.receipts[peer+"/"+receipt]; ok && row.Op.Project == project && row.Op.Run == id && receipt != "" {
		result["received"] = true
		result["failure"] = row.Error
	}
	return result, nil
}

// Deliberately process-scoped. Re-pairing or restarting never restores control.
func (r *RemoteService) MobileControl(ctx context.Context, id string, mode string) (bool, error) {
	n, err := r.local(ctx)
	if err != nil {
		return false, err
	}
	g := &r.app.mobile
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, a := range n.Status().Authorized {
		if a.Device.ID == id && a.Expires == 0 {
			// Conversation approvals and orchestration actions are independent
			// delegations. Existing orchestration grants never expand in scope.
			switch mode {
			case "chat-read", "chat-enable", "chat-disable":
				if mode != "chat-read" {
					if mode == "chat-enable" {
						if g.chatGrants == nil {
							g.chatGrants = map[string]string{}
						}
						g.chatGrants[id] = rand.Text()
					} else {
						delete(g.chatGrants, id)
					}
					r.app.desktopChats.mu.Lock()
					r.app.desktopChats.signalTasksLocked()
					r.app.desktopChats.mu.Unlock()
				}
				return g.chatGrants[id] != "", nil
			}
			if mode == "enable" {
				if g.grants == nil {
					g.grants = map[string]string{}
				}
				g.grants[id] = rand.Text()
			} else if mode == "disable" {
				delete(g.grants, id)
			}
			return g.grants[id] != "", nil
		}
	}
	return false, errors.New("请先确认设备已配对")
}
func (s *AppService) mobileAction(w *remoteWorkspace, peer string, op mobileOperation) error {
	g := &s.mobile
	g.mu.Lock()
	defer g.mu.Unlock()
	if !s.mobileProject(w, op.Project) || op.Grant == "" || g.grants[peer] != op.Grant || len(op.ID) < 16 || len(op.ID) > 80 || len(op.Answer) > 16384 {
		return errors.New("设备未获授权或操作已失效")
	}
	key := peer + "/" + op.ID
	if prev, ok := g.receipts[key]; ok {
		if op != prev.Op {
			return errRunGone
		}
		if prev.Error != "" {
			return errors.New(prev.Error)
		}
		return nil
	}
	if len(g.receipts) >= 4096 {
		return errors.New("本次会话回执已满，请在主机处理")
	}
	err := s.applyMobile(op)
	receipt := mobileReceipt{Op: op}
	if err != nil {
		receipt.Error = err.Error()
	}
	if g.receipts == nil {
		g.receipts = map[string]mobileReceipt{}
	}
	g.receipts[key] = receipt
	return err
}
func (s *AppService) applyMobile(op mobileOperation) error {
	o := &s.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	r := o.runs[op.Run]
	if r == nil || r.Execution != nil || r.Legacy || r.CompletedAt != 0 || r.Config.ProjectPath != op.Project || r.Revision != op.Revision {
		return errRunGone
	}
	i := r.workerIndex(op.Worker)
	if i < 0 || i >= len(r.Config.Tasks) || r.Workers[i].DispatchID != op.Dispatch || r.Workers[i].CompletedAt != 0 {
		return errWorkerGone
	}
	if path, _ := taskPaths(r.Config, r.Config.Tasks[i]); path != op.Project {
		return errWorkerGone
	}
	switch op.Action {
	case "pause", "resume":
		return s.holdLocked(r, r.Workers[i].TaskID, op.Action == "pause")
	case "stop":
		return s.cancelRunLocked(r, op.Worker)
	case "allow", "deny", "reply":
		next := r.snapshot()
		post, err := o.prepareAnswer(&next, op.Worker, op.Exchange, op.Action, op.Answer, "user")
		if err != nil {
			return err
		}
		if err = o.save(&next); err != nil {
			return err
		}
		*r = next
		post()
		return nil
	}
	return errors.New("不支持此操作")
}
