package backend

import (
	"cmp"
	"context"
	"errors"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	"ttjl/work/internal/orchestration"
)

// Only ExecutionService and the scheduler set this marker. It is never a field on
// an interactive turn or a model-generated plan. Ordinary provider histories
// should not become a second inbox for local Execution messages.
type executionTurnKey struct{}
type executionTurn struct {
	web bool
	// A private per-turn directory for a global, read-only conversation.
	chatRoot string
}

func isExecutionTurn(ctx context.Context) bool {
	_, ok := ctx.Value(executionTurnKey{}).(executionTurn)
	return ok
}

type ExecutionTaskRef struct {
	RunID      string `json:"runId"`
	TaskID     string `json:"taskId"`
	DispatchID string `json:"dispatchId"`
}
type ExecutionTaskBinding struct {
	Verification *VerificationRecord `json:"verification,omitempty"`
	ProfileID    string              `json:"profileId"`
	OriginSeq    int64               `json:"originSeq,omitempty"`
	RequiresWeb  bool                `json:"requiresWeb,omitempty"`
	Target       *ExecutionScope     `json:"target,omitempty"`
	Saving       bool                `json:"saving,omitempty"`
	Ref          ExecutionTaskRef    `json:"ref"`
	CreatedAt    int64               `json:"createdAt"`
	CompletedAt  int64               `json:"completedAt"`
	TopicID      string              `json:"topicId"`
	Goal         string              `json:"goal"`
	Scope        ExecutionScope      `json:"scope"`
	Scheduled    bool                `json:"scheduled"`
	Owner        bool                `json:"owner"`
	Unclaimed    bool                `json:"unclaimed"`
	Ready        bool                `json:"ready"`
	Held         bool                `json:"held"`
	Pauseable    bool                `json:"pauseable"`
	Status       string              `json:"status"`
	Index        int                 `json:"index"`
	Total        int                 `json:"total"`
	Name         string              `json:"name"`
	Agent        string              `json:"agent"`
	Model        string              `json:"model"`
	Prompt       string              `json:"prompt"`
	DependsOn    []int               `json:"dependsOn"`
	Permission   string              `json:"permission"`
	Error        string              `json:"error"`
	Revision     int                 `json:"revision"`
}
type ExecutionTool struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	State   string `json:"state"`
	Detail  string `json:"detail"`
	Path    string `json:"path"`
	Added   int    `json:"added"`
	Removed int    `json:"removed"`
	At      int64  `json:"at"`
	Web     bool   `json:"web"`
}
type ExecutionFile struct {
	ID      string `json:"id"`
	Path    string `json:"path"`
	Kind    string `json:"kind"`
	Added   int    `json:"added"`
	Removed int    `json:"removed"`
}

// Keep only paths and activity totals. The authoritative patch comes from
// the existing before/after Git acceptance snapshot, never from the model.
type executionFileSink struct {
	store *orchestrationStore
	ref   ExecutionTaskRef
	root  string
}

func (f executionFileSink) changePath(path string) string {
	return strings.TrimPrefix(strings.TrimPrefix(filepath.ToSlash(path), filepath.ToSlash(f.root)+"/"), "./")
}
func (f executionFileSink) recordChange(id, path, kind, patch string) {
	path = f.changePath(path)
	if path == "" {
		return
	}
	added, removed := toolPatchLines(patch)
	file := ExecutionFile{ID: workerText(id, 128), Path: workerText(path, 768), Kind: kind, Added: added, Removed: removed}
	o := f.store
	o.mu.Lock()
	defer o.mu.Unlock()
	r, i, e := o.executionTask(f.ref)
	if e != nil || o.stopped || r.Workers[i].CompletedAt != 0 {
		return
	}
	live := o.live[r.ID]
	if live == nil || live.workers[i] == nil || live.workers[i].cancelled || live.workers[i].abandoned {
		return
	}
	d := r.dispatch(f.ref.DispatchID)
	if d == nil {
		return
	}
	for j, prev := range d.ExecutionFiles {
		if prev.ID == file.ID && prev.Path == file.Path {
			if patch != "" && prev != file {
				d.ExecutionFiles[j] = file
				o.touchExecution(d.ID)
			}
			return
		}
	}
	if len(d.ExecutionFiles) >= maxTaskChanges {
		d.ExecutionToolsTruncated = true
		return
	}
	d.ExecutionFiles = append(d.ExecutionFiles, file)
	o.touchExecution(d.ID)
}

type ExecutionTaskContent struct {
	Files          []ExecutionFile  `json:"files"`
	Note           string           `json:"note"`
	ToolsTruncated bool             `json:"toolsTruncated"`
	Ref            ExecutionTaskRef `json:"ref"`
	Text           string           `json:"text"`
	Tools          []ExecutionTool  `json:"tools"`
	History        []string         `json:"history"`
	Exchanges      []WorkerExchange `json:"exchanges"`
	Instructions   []string         `json:"instructions"`
	Error          string           `json:"error"`
	Warning        string           `json:"warning"`
	Truncated      bool             `json:"truncated"`
}
type ExecutionTaskFeed struct {
	Cursor int64                  `json:"cursor"`
	Rows   []ExecutionTaskContent `json:"rows"`
}

func (o *orchestrationStore) executionBusy() int {
	busy := 0
	for id, l := range o.live {
		if r := o.runs[id]; r != nil && r.Execution.current() {
			busy += l.busyCount()
		}
	}
	return busy
}
func (s *AppService) releaseExecutionWindow(id int) {
	o := &s.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	for run, owner := range o.executionRetryWindows {
		if owner == id {
			delete(o.executionRetryWindows, run)
		}
	}
	for run, l := range o.live {
		if l.executionWindow != nil && *l.executionWindow == id {
			l.executionWindow = nil
			o.touchExecutionRun(o.runs[run])
			o.signal()
		}
	}
}
func (o *orchestrationStore) touchExecution(dispatch string) {
	if dispatch == "" {
		return
	}
	if o.executionVersions == nil {
		o.executionVersions = map[string]int64{}
	}
	o.executionCursor++
	o.executionVersions[dispatch] = o.executionCursor
}
func (o *orchestrationStore) touchExecutionRun(r *OrchestrationRun) {
	if r == nil || !r.Execution.current() {
		return
	}
	for _, worker := range r.Workers {
		o.touchExecution(worker.DispatchID)
	}
	o.signal()
}

// Offer just the available slots in confirmation order. An offer never
// consumes execution capacity: another window or a due schedule can use it
// while the renderer has no free cell. Check the same order on acknowledgement.
func (o *orchestrationStore) executionCandidates(window int) map[string]bool {
	slots := executionLimit - o.executionBusy()
	if slots <= 0 || o.stopped {
		return nil
	}
	var runs []*OrchestrationRun
	for id, live := range o.live {
		r := o.runs[id]
		if r != nil && r.Execution.current() && !r.Execution.Scheduled && r.CompletedAt == 0 && live.executionWindow != nil && *live.executionWindow == window && !live.cancelled && !o.dirty[id] {
			runs = append(runs, r)
		}
	}
	slices.SortFunc(runs, executionOrder)
	offered := make(map[string]bool, slots)
	// Include earlier offers in the directory check. A queued writer and a
	// reader of the same checkout must not race based on which pane paints first.
	checkouts := make(map[string]bool)
	for _, r := range runs {
		l := o.live[r.ID]
		left := r.Config.Concurrency - l.busyCount()
		for i, t := range r.Tasks {
			if left <= 0 {
				break
			}
			w := r.Workers[i]
			if t.Status != "ready" || t.Held || r.blocked(t.ID) || w.Status != "queued" || w.DispatchID == "" || w.CompletedAt != 0 || l.workers[i] != nil {
				continue
			}
			write := r.Config.Tasks[i].needsExclusiveAccess()
			if writer, used := checkouts[t.TargetIdentity]; used && (writer || write) {
				continue
			}
			if ok, failed := r.dependencies(i); !ok || failed || o.workspaceBusy(r, i) {
				continue
			}
			checkouts[t.TargetIdentity] = write
			offered[w.DispatchID] = true
			left--
			if len(offered) == slots {
				return offered
			}
		}
	}
	return offered
}
func executionOrder(a, c *OrchestrationRun) int {
	return cmp.Or(cmp.Compare(a.CreatedAt, c.CreatedAt), cmp.Compare(a.ID, c.ID))
}

// ListReadyTasks includes active runs and just-finished runs still attached
// to a pane. Only history is paginated, never the scheduler's ready queue.
func (b *ExecutionService) ListReadyTasks(ctx context.Context, tracked []string) ([]ExecutionTaskBinding, error) {
	if err := b.local(ctx); err != nil {
		return nil, err
	}
	window := workspaceWindowID(ctx)
	o := &b.app.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	if _, err := b.app.orchestrationLocked(); err != nil {
		return nil, err
	}
	return o.executionTasksLocked(window, "", tracked, nil, b.pluginKey).Tasks, nil
}

type ExecutionTaskPage struct {
	Tasks []ExecutionTaskBinding `json:"tasks"`
	More  bool                   `json:"more"`
}

const executionHistoryPageSize = 8

// The cursor is the last complete run on a page. A new scheduled occurrence
// cannot shift the boundary or split a dependency graph across two pages.
func (b *ExecutionService) ReadTaskHistory(ctx context.Context, topic, beforeRun string) (ExecutionTaskPage, error) {
	if err := b.local(ctx); err != nil {
		return ExecutionTaskPage{}, err
	}
	o := &b.app.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	if _, err := b.app.orchestrationLocked(); err != nil {
		return ExecutionTaskPage{}, err
	}
	before := o.runs[beforeRun]
	if beforeRun != "" && (before == nil || !before.Execution.ownedBy(b.pluginKey) || before.Execution.TopicID != topic) {
		return ExecutionTaskPage{}, errRunGone
	}
	return o.executionTasksLocked(workspaceWindowID(ctx), topic, nil, before, b.pluginKey), nil
}

func (o *orchestrationStore) executionTasksLocked(window int, topic string, tracked []string, before *OrchestrationRun, owner string) ExecutionTaskPage {
	runs := []*OrchestrationRun{}
	for _, r := range o.runs {
		if !r.Execution.ownedBy(owner) || topic != "" && r.Execution.TopicID != topic || before != nil && executionOrder(r, before) >= 0 || topic == "" && r.CompletedAt > 0 && !slices.Contains(tracked, r.ID) {
			continue
		}
		runs = append(runs, r)
	}
	slices.SortFunc(runs, executionOrder)
	more := false
	if topic != "" {
		slices.Reverse(runs)
		more = len(runs) > executionHistoryPageSize
		runs = runs[:min(len(runs), executionHistoryPageSize)]
	}
	offered := o.executionCandidates(window)
	out := []ExecutionTaskBinding{}
	for _, r := range runs {
		live := o.live[r.ID]
		for i, w := range r.Workers {
			task, spec := r.Tasks[i], r.Config.Tasks[i]
			permission := "read"
			if spec.AllowEdits {
				permission = "edit"
			} else if spec.NativeApproval {
				permission = "ask"
			}
			owner := live != nil && live.executionWindow != nil && *live.executionWindow == window
			pauseable := false
			if live != nil {
				a := live.workers[i]
				pauseable = a != nil && a.interrupt != nil && w.Status == "running" && !a.reported && !a.cancelled
			}
			status := w.Status
			if w.Status == "queued" && task.Status != "ready" {
				status = task.Status
			}
			completedAt := w.CompletedAt
			if spec.Verification != nil && w.Status == "completed" {
				done, failed := r.verificationState(i)
				if !done {
					status = "verifying"
					completedAt = 0
				} else if failed {
					status = "verification_failed"
				}
			}
			if r.Status == "cancelled" && r.CompletedAt > 0 && spec.Verification != nil && w.Status == "completed" {
				status = "cancelled"
				completedAt = r.CompletedAt
			}
			title := spec.Title
			if title == "" {
				title = spec.Agent
			}
			prompt := spec.Prompt
			var target *ExecutionScope
			profile := ""
			if i < len(r.Execution.Members) {
				profile = r.Execution.Members[i]
			}
			if checkout := r.Execution.taskScope(i); checkout != r.Execution.Scope {
				target = &checkout
			}
			out = append(out, ExecutionTaskBinding{
				Verification: cloneVerification(w.Verification),
				ProfileID:    profile,
				Ref:          ExecutionTaskRef{r.ID, task.ID, w.DispatchID},
				TopicID:      r.Execution.TopicID, Goal: workerText(r.Config.Goal, 280), Scope: r.Execution.Scope, Target: target,
				Scheduled: r.Execution.Scheduled, OriginSeq: r.Execution.OriginSeq, RequiresWeb: r.executionChecksWeb(i),
				CreatedAt: r.CreatedAt, CompletedAt: completedAt, Revision: r.Revision,
				Saving: o.dirty[r.ID], Owner: owner, Unclaimed: live != nil && live.executionWindow == nil && !r.Execution.Scheduled,
				Ready: offered[w.DispatchID], Held: task.Held, Pauseable: pauseable, Status: status,
				Index: i, Total: len(r.Workers), Name: title, Agent: spec.Agent, Model: spec.Model,
				Prompt: workerText(prompt, 2048), DependsOn: append([]int{}, spec.DependsOn...),
				Permission: permission, Error: cmp.Or(w.Error, r.Error),
			})
		}
	}
	return ExecutionTaskPage{Tasks: out, More: more}
}

// Check the owner before resolving task or dispatch IDs. All plugin-facing
// operations return errRunGone for both foreign runs and archived protocols.
func (o *orchestrationStore) ownedExecutionTask(ref ExecutionTaskRef, owner string) (*OrchestrationRun, int, error) {
	if r := o.runs[ref.RunID]; r == nil || !r.Execution.ownedBy(owner) {
		return nil, -1, errRunGone
	}
	return o.executionTask(ref)
}

func (o *orchestrationStore) executionTask(ref ExecutionTaskRef) (*OrchestrationRun, int, error) {
	r := o.runs[ref.RunID]
	if r == nil || !r.Execution.current() {
		return nil, -1, errRunGone
	}
	i := r.taskIndex(ref.TaskID)
	if i < 0 || r.Workers[i].DispatchID != ref.DispatchID {
		return nil, -1, errWorkerGone
	}
	return r, i, nil
}

// The normal worker preflight verifies its own checkout. When the user has
// selected another worktree, the originating conversation must still match too.
func (s *AppService) checkExecutionOrigin(ctx context.Context, source *ExecutionRunSource, i int) error {
	if source == nil || source.taskScope(i) == source.Scope {
		return nil
	}
	if _, _, err := s.resolveExecutionScope(ctx, source.Scope); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errExecutionScope
	}
	return nil
}

func (b *ExecutionService) ConfirmPaneReady(ctx context.Context, ref ExecutionTaskRef) (bool, error) {
	if err := b.local(ctx); err != nil {
		return false, err
	}
	// Native window checks may use the UI thread. Do them before taking the
	// scheduler lock so a concurrent close callback can release its ownership.
	if w := executionWindow(ctx); w != nil && (!w.IsVisible() || w.IsMinimized()) {
		return false, nil
	}
	o := &b.app.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	r, i, err := o.ownedExecutionTask(ref, b.pluginKey)
	if err != nil {
		return false, err
	}
	if ref.DispatchID == "" || r.Execution.Scheduled {
		return false, errWorkerGone
	}
	if r.Workers[i].StartedAt != 0 {
		return true, nil
	}
	if !o.executionCandidates(workspaceWindowID(ctx))[ref.DispatchID] {
		return false, nil
	}
	var task OrchestrationTask
	if err = b.app.checkExecutionOrigin(ctx, r.Execution, i); err == nil {
		task, err = b.app.confirmTask(ctx, r.Config, r.Config.Tasks[i])
	}
	if ctx.Err() != nil {
		return false, ctx.Err()
	}
	if err != nil || task.TargetIdentity != r.Tasks[i].TargetIdentity || task.Branch != r.Tasks[i].Branch {
		r.markStopped(i, "failed", errExecutionScope.Error())
		_ = o.save(r)
		b.app.scheduleLocked(r)
		return false, errExecutionScope
	}
	if err = b.app.launchWorker(r, i, o.live[r.ID]); err != nil {
		return false, err
	}
	return true, nil
}

// A worker may stream its protocol response in chunks. Keep the wire format
// out of the transcript while it is being assembled. Ordinary JSON, including
// code examples in prose, is still useful output.
var executionEnvelope = regexp.MustCompile(`(?i)^\{\s*"(?:orchestration"\s*:\s*"(?:ask|edit|worker_done)|type"\s*:\s*"worker_done)(?:"|$)`)

func executionTaskText(text string, ref ExecutionTaskRef) string {
	trim := strings.TrimSpace(text)
	if strings.HasPrefix(trim, "```") {
		_, code, _ := strings.Cut(trim, "\n")
		trim = strings.TrimSpace(code)
	}
	if !strings.HasPrefix(trim, "{") {
		return text
	}
	if kind, _ := parseWorkerQuestion(text); kind != "" {
		// Pending questions and prior answers have their own exchange cards.
		return ""
	}
	if report, err := workerCompletion(text, OrchestrationWorker{TaskID: ref.TaskID, DispatchID: ref.DispatchID}); err == nil {
		return report.Body
	}
	if executionEnvelope.MatchString(trim) {
		return ""
	}
	return text
}

// The cursor also advances for transient streaming output, independently of
// durable orchestration revisions. A new subscription requests a full snapshot.
func (b *ExecutionService) ReadTaskFeed(ctx context.Context, refs []ExecutionTaskRef, after int64) (ExecutionTaskFeed, error) {
	batch := ExecutionTaskFeed{Rows: []ExecutionTaskContent{}}
	if err := b.local(ctx); err != nil {
		return batch, err
	}
	if len(refs) > 32 {
		return batch, errors.New("请求的任务过多")
	}
	o := &b.app.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	if _, err := b.app.orchestrationLocked(); err != nil {
		return batch, err
	}
	batch.Cursor = o.executionCursor
	for _, ref := range refs {
		if ref.DispatchID == "" || after >= 0 && after <= batch.Cursor && o.executionVersions[ref.DispatchID] <= after {
			continue
		}
		r := o.runs[ref.RunID]
		if r == nil || !r.Execution.ownedBy(b.pluginKey) {
			continue
		}
		d := r.dispatch(ref.DispatchID)
		if d == nil || d.TaskID != ref.TaskID {
			continue
		}
		v := ExecutionTaskContent{
			Ref: ref, Files: append([]ExecutionFile{}, d.ExecutionFiles...), ToolsTruncated: d.ExecutionToolsTruncated,
			Text: d.Result, Error: d.Error, Tools: append([]ExecutionTool{}, d.ExecutionTools...),
			History: []string{}, Exchanges: []WorkerExchange{}, Instructions: []string{},
		}
		i := r.taskIndex(ref.TaskID)
		if i >= 0 && r.Workers[i].DispatchID == d.ID {
			w := r.Workers[i]
			v.Note = w.Note
			v.Text = w.Output
			v.Error = w.Error
			v.Warning = cmp.Or(w.Warning, r.Warning)
			v.Truncated = w.Truncated
			v.Exchanges = append(v.Exchanges, w.Exchanges...)
		}
		if i >= 0 && r.executionChecksWeb(i) {
			// Only the validated report goes to the pane, including for old attempts.
			if d.Status != "succeeded" {
				v.Text = ""
				v.Error = executionLinkPattern.ReplaceAllString(v.Error, "[来源链接未核实]")
			}
		} else {
			// Settled reports already contain only the body. Never parse a
			// user's JSON deliverable a second time as a protocol message.
			if d.StopReason != "worker_done" {
				v.Text = executionTaskText(v.Text, ref)
			}
			for _, past := range d.ExecutionTranscript {
				if body := executionTaskText(past, ref); body != "" {
					v.History = append(v.History, body)
				}
			}
		}
		for _, m := range r.Messages {
			if m.To == "dispatch:"+ref.DispatchID && m.Subject == "协调者追加指令" {
				v.Instructions = append(v.Instructions, m.Body)
			}
		}
		batch.Rows = append(batch.Rows, v)
	}
	return batch, nil
}
func (d *WorkerDispatch) addExecutionTool(tool StreamedToolEvent) {
	label := strings.ToLower(tool.Kind + " " + tool.Label)
	web := false
	for _, token := range []string{"websearch", "web_search", "webfetch", "web_fetch", "联网搜索", "网页搜索", "抓取网页", "web search", "web fetch", "fetch_url", "tavily", "exa_search", "browser_navigate"} {
		if strings.Contains(label, token) {
			web = true
			break
		}
	}
	v := ExecutionTool{ID: workerText(tool.CallID, 128), Label: workerText(tool.Label, 160), State: tool.State, Detail: workerText(tool.Detail, 384), Path: workerText(tool.FilePath, 768), At: time.Now().UnixMilli(), Web: web}
	if v.State == "" && tool.Diff != nil {
		v.State = "completed"
	}
	if diff := tool.Diff; diff != nil {
		v.Path = workerText(diff.Path, 768)
		v.Added = diff.Added
		v.Removed = diff.Removed
	}
	if v.ID != "" {
		for i := len(d.ExecutionTools) - 1; i >= 0; i-- {
			prev := d.ExecutionTools[i]
			if prev.ID == v.ID {
				v.At = prev.At
				v.Web = v.Web || prev.Web
				if v.Label == "" {
					v.Label = prev.Label
				}
				if v.Path == "" {
					v.Path = prev.Path
				}
				if v.Detail == "" {
					v.Detail = prev.Detail
				}
				if tool.Diff == nil {
					v.Added = prev.Added
					v.Removed = prev.Removed
				}
				d.ExecutionTools[i] = v
				d.ExecutionWebSuccess = d.ExecutionWebSuccess || v.Web && v.State == "completed"
				return
			}
		}
	}
	if len(d.ExecutionTools) >= 200 {
		d.ExecutionToolsTruncated = true
		d.ExecutionTools = slices.Clone(d.ExecutionTools[len(d.ExecutionTools)-199:])
	}
	d.ExecutionTools = append(d.ExecutionTools, v)
	d.ExecutionWebSuccess = d.ExecutionWebSuccess || v.Web && v.State == "completed"
}

type ExecutionControl struct {
	Model      string           `json:"model,omitempty"`
	Answer     *ExecutionAnswer `json:"answer,omitempty"`
	Skip       bool             `json:"skip,omitempty"`
	Verified   bool             `json:"verified,omitempty"`
	Ref        ExecutionTaskRef `json:"ref"`
	Action     string           `json:"action"`
	Body       string           `json:"body"`
	ExchangeID string           `json:"exchangeId"`
	Interrupt  bool             `json:"interrupt"`
}

func (b *ExecutionService) ControlTask(ctx context.Context, c ExecutionControl) error {
	if err := b.local(ctx); err != nil {
		return err
	}
	window := workspaceWindowID(ctx)
	s := b.app
	o := &s.orchestration
	o.mu.Lock()
	defer o.mu.Unlock()
	if _, err := s.orchestrationLocked(); err != nil {
		return err
	}
	r, i, err := o.ownedExecutionTask(c.Ref, b.pluginKey)
	if err != nil {
		return err
	}
	w := r.Workers[i]
	switch c.Action {
	case "claim", "allow", "reply", "send", "resume", "retry":
		if _, _, err := s.resolveExecutionScope(ctx, r.Execution.Scope); err != nil {
			return err
		}
		// retryTask performs its own target preflight before resetting the worker.
		if scope := r.Execution.taskScope(i); scope != r.Execution.Scope && c.Action != "retry" {
			if _, _, err := s.resolveExecutionScope(ctx, scope); err != nil {
				return err
			}
		}
	}
	switch c.Action {
	case "claim":
		l := o.live[r.ID]
		if l == nil || r.Execution.Scheduled {
			return errRunGone
		}
		if l.executionWindow != nil && *l.executionWindow != window {
			return errors.New("此派单由另一个工作台管理")
		}
		l.executionWindow = &window
		o.touchExecutionRun(r)
		o.signal()
		return nil
	case "stopRun":
		return s.cancelRunLocked(r, "")
	case "stop":
		return s.cancelRunLocked(r, w.ID)
	case "defer":
		// Only the owner can withdraw an unstarted offer. A close racing a
		// successful acknowledgement must never interrupt the live worker.
		if w.StartedAt != 0 || w.CompletedAt != 0 {
			return nil
		}
		l := o.live[r.ID]
		if w.DispatchID == "" || r.Execution.Scheduled || l == nil || l.executionWindow == nil || *l.executionWindow != window {
			return errWorkerGone
		}
		return s.holdLocked(r, w.TaskID, true)
	case "pause", "resume":
		return s.holdLocked(r, w.TaskID, c.Action == "pause")
	}
	if r.Execution.Scheduled {
		return errors.New("定时任务只执行已确认的只读计划")
	}
	if c.Ref.DispatchID == "" {
		return errWorkerGone
	}
	next := r.snapshot()
	var post func()
	switch c.Action {
	case "send":
		post, err = s.prepareControl(ctx, &next, workerControl{TaskID: w.TaskID, Action: "send", Body: c.Body, Interrupt: c.Interrupt})
	case "allow", "deny", "reply":
		if c.Action == "reply" && len(w.Exchanges) > 0 {
			ex := w.Exchanges[len(w.Exchanges)-1]
			if ex.ExecutionQuestion != nil {
				in := ExecutionAnswer{Text: c.Body}
				if c.Answer != nil {
					in = *c.Answer
				}
				answer, e := ex.ExecutionQuestion.answer(in, c.Skip)
				if e != nil {
					return e
				}
				c.Body = answer.describe(*ex.ExecutionQuestion)
				if c.Skip {
					c.Body = "用户已跳过本次提问，请在现有权限内继续。"
				}
			} else if c.Skip || c.Answer != nil {
				return errCardStale
			}
		}
		post, err = o.prepareAnswer(&next, w.ID, c.ExchangeID, c.Action, c.Body, "user")
	case "retry":
		if w.Status == "unconfirmed" && !c.Verified {
			return errors.New("请先核实上次派发状态再重试")
		}
		if c.Model != "" && c.Model != next.Config.Tasks[i].Model {
			if w.Status != "failed" || !next.approved(next.Config.Tasks[i], next.Tasks[i]) {
				return errors.New("只有已确认失败的任务能切换模型")
			}
			task := next.Config.Tasks[i]
			task.Model = c.Model
			task.Effort = ""
			if err := s.resolveWorkerTask(&task); err != nil {
				return err
			}
			next.Config.Tasks[i] = task
			next.grant(task, next.Tasks[i])
		}
		err = s.retryTask(ctx, &next, w.TaskID, w.DispatchID, true)
		if err == nil && w.Status == "cancelled" {
			// An explicit retry supersedes a pause on the cancelled attempt.
			next.Tasks[i].Held = false
		}
	default:
		return errors.New("不支持的 Execution 任务操作")
	}
	if err != nil {
		return err
	}
	if err = o.commit(orchestration.Change{}, c.Action, &next); err != nil {
		return err
	}
	*r = next
	if c.Action == "retry" {
		delete(o.executionRetryWindows, r.ID)
		l := o.execution(r.ID)
		if l.executionWindow == nil {
			l.executionWindow = &window
		}
	}
	if post != nil {
		post()
	}
	s.scheduleLocked(r)
	return nil
}
