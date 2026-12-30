package backend

import (
	"context"
	"os"
	"slices"
	"sync"
	"time"
	"ttjl/work/internal/orchestration"
	orchstore "ttjl/work/internal/orchestration/store"
)

type OrchestrationTask struct {
	ID             string `json:"id"`
	Status         string `json:"status"`
	DispatchID     string `json:"dispatchId"`
	Result         string `json:"result"`
	TargetIdentity string `json:"targetIdentity"`
	Branch         string `json:"branch"`
	Manual         bool   `json:"manual"`
	Held           bool   `json:"held,omitempty"`
}
type WorkerDispatch struct {
	Verification            *VerificationRecord `json:"verification,omitempty"`
	ExecutionFiles          []ExecutionFile     `json:"executionFiles,omitempty"`
	ExecutionWebSuccess     bool                `json:"executionWebSuccess,omitempty"`
	ExecutionToolsTruncated bool                `json:"executionToolsTruncated,omitempty"`
	ExecutionTools          []ExecutionTool     `json:"executionTools,omitempty"`
	ExecutionTranscript     []string            `json:"executionTranscript,omitempty"`
	ForQuestion             string              `json:"forQuestion,omitempty"`
	TerminalOutput          string              `json:"terminalOutput,omitempty"`
	ID                      string              `json:"id"`
	TaskID                  string              `json:"taskId"`
	WorkerID                string              `json:"workerId"`
	Agent                   string              `json:"agent"`
	Surface                 string              `json:"surface"`
	Status                  string              `json:"status"`
	Attempt                 int                 `json:"attempt"`
	StartedAt               int64               `json:"startedAt"`
	CompletedAt             int64               `json:"completedAt"`
	Result                  string              `json:"result"`
	Error                   string              `json:"error"`
	StopReason              string              `json:"stopReason"`
	TerminalID              string              `json:"terminalId"`
	SessionID               string              `json:"sessionId"`
}
type WorkerMessage struct {
	ExecutionWants string `json:"executionWants,omitempty"`
	CreatedMicros  int64  `json:"createdMicros,omitempty"`
	ID             string `json:"id"`
	From           string `json:"from"`
	To             string `json:"to"`
	Type           string `json:"type"`
	Subject        string `json:"subject"`
	Body           string `json:"body"`
	ReplyTo        string `json:"replyTo"`
	ThreadID       string `json:"threadId"`
	Priority       string `json:"priority"`
	Payload        string `json:"payload"`
	Outcome        string `json:"outcome"`
	CreatedAt      int64  `json:"createdAt"`
	ReadAt         int64  `json:"readAt"`
	DeliveryID     string `json:"deliveryId"`
}

// A grant is bound to the confirmed checkout, independently of task order.
type WorkerGrant struct {
	Spec           WorkerTask `json:"spec"`
	TargetIdentity string     `json:"targetIdentity"`
	Branch         string     `json:"branch"`
}
type WorkerGate struct {
	SetupCommand string             `json:"setupCommand,omitempty"`
	Previous     *WorkerTask        `json:"previous,omitempty"`
	PreviousTask *OrchestrationTask `json:"previousTask,omitempty"`
	ID           string             `json:"id"`
	TaskID       string             `json:"taskId"`
	Question     string             `json:"question"`
	Options      []string           `json:"options"`
	Kind         string             `json:"kind"`
	Proposal     *WorkerTask        `json:"proposal"`
	Resolution   string             `json:"resolution"`
	CreatedAt    int64              `json:"createdAt"`
	ResolvedAt   int64              `json:"resolvedAt"`
}
type WorkerTask struct {
	RecoveryOf     []int             `json:"recoveryOf,omitempty"`
	Verification   *TaskVerification `json:"verification,omitempty"`
	When           string            `json:"when,omitempty"`
	NativeApproval bool              `json:"nativeApproval,omitempty"`
	Comment        string            `json:"comment,omitempty"`
	Title          string            `json:"title,omitempty"`
	Surface        string            `json:"surface,omitempty"`
	ProjectPath    string            `json:"projectPath,omitempty"`
	WorkspacePath  string            `json:"workspacePath,omitempty"`
	NewWorktree    bool              `json:"newWorktree,omitempty"`
	ChildWorktree  bool              `json:"childWorktree,omitempty"`
	BaseBranch     string            `json:"baseBranch,omitempty"`
	SetupHash      string            `json:"setupHash,omitempty"`
	WorktreeName   string            `json:"worktreeName,omitempty"`
	ParentID       string            `json:"parentId,omitempty"`
	Prompt         string            `json:"prompt"`
	Agent          string            `json:"agent"`
	Model          string            `json:"model"`
	Effort         string            `json:"effort"`
	Fast           bool              `json:"fast"`
	AllowEdits     bool              `json:"allowEdits"`
	ReviewEdits    bool              `json:"reviewEdits"`
	DependsOn      []int             `json:"dependsOn"`
}

func (t WorkerTask) needsExclusiveAccess() bool {
	return t.AllowEdits || t.ReviewEdits || t.NativeApproval || t.Agent == "antigravity" && t.Surface == "terminal"
}

type OrchestrationRequest struct {
	PreviewID      string       `json:"previewId,omitempty"`
	SourceMessage  string       `json:"sourceMessage,omitempty"`
	SourceThread   *CodexResume `json:"sourceThread,omitempty"`
	SourceTab      string       `json:"sourceTab,omitempty"`
	Autonomous     bool         `json:"autonomous,omitempty"`
	Concurrency    int          `json:"concurrency,omitempty"`
	SetupHash      string       `json:"setupHash,omitempty"`
	RequestID      string       `json:"requestId"`
	Goal           string       `json:"goal"`
	Context        string       `json:"context"`
	Mode           string       `json:"mode"`
	ProjectPath    string       `json:"projectPath"`
	WorkspacePath  string       `json:"workspacePath"`
	BaseBranch     string       `json:"baseBranch"`
	Coordinator    WorkerTask   `json:"coordinator"`
	Tasks          []WorkerTask `json:"tasks"`
	ParentRunID    string       `json:"parentRunId"`
	ParentWorkerID string       `json:"parentWorkerId"`
	FollowUp       bool         `json:"followUp"`
	Summarize      bool         `json:"summarize"`
}

// Planning suggestions are intentionally narrower than WorkerTask. A preview
// can select a provider and model but cannot grant access or pick a checkout.
type OrchestrationAssignment struct {
	Agent  string `json:"agent,omitempty"`
	Model  string `json:"model,omitempty"`
	Effort string `json:"effort,omitempty"`
}
type OrchestrationPlan struct {
	Assignments  []OrchestrationAssignment `json:"assignments,omitempty"`
	Dependencies [][]int                   `json:"dependencies,omitempty"`
	Mode         string                    `json:"mode"`
	Prompts      []string                  `json:"prompts"`
}
type WorkerExchange struct {
	ExecutionQuestion *ExecutionCardSpec `json:"executionQuestion,omitempty"`
	ID                string             `json:"id"`
	Kind              string             `json:"kind"`
	Question          string             `json:"question"`
	Answer            string             `json:"answer"`
	Decision          string             `json:"decision"`
	By                string             `json:"by"`
	CreatedAt         int64              `json:"createdAt"`
	AnsweredAt        int64              `json:"answeredAt"`
}
type OrchestrationWorker struct {
	Verification   *VerificationRecord `json:"verification,omitempty"`
	ExecutionWants string              `json:"executionWants,omitempty"`
	EditGranted    bool                `json:"editGranted,omitempty"`
	Attached       bool                `json:"attached,omitempty"`
	Inject         bool                `json:"inject,omitempty"`
	TaskID         string              `json:"taskId,omitempty"`
	DispatchID     string              `json:"dispatchId,omitempty"`
	Attempt        int                 `json:"attempt,omitempty"`
	Failures       int                 `json:"failures,omitempty"`
	Outcome        string              `json:"outcome,omitempty"`
	StopReason     string              `json:"stopReason,omitempty"`
	Note           string              `json:"note,omitempty"`
	SessionID      string              `json:"sessionId,omitempty"`
	Thread         *CodexResume        `json:"thread,omitempty"`
	SessionMode    string              `json:"sessionMode,omitempty"`
	TerminalID     string              `json:"terminalId,omitempty"`
	Owned          bool                `json:"owned,omitempty"`
	TakenOver      bool                `json:"takenOver,omitempty"`
	ResourceState  string              `json:"resourceState,omitempty"`
	Setup          *AutomationCheck    `json:"setup,omitempty"`
	ID             string              `json:"id"`
	Status         string              `json:"status"`
	WorkspacePath  string              `json:"workspacePath"`
	WorktreeID     string              `json:"worktreeId"`
	WorktreeParent string              `json:"worktreeParent,omitempty"`
	Branch         string              `json:"branch"`
	Identity       string              `json:"identity"`
	StartedAt      int64               `json:"startedAt"`
	CompletedAt    int64               `json:"completedAt"`
	ReleaseAt      int64               `json:"releaseAt"`
	ClosedAt       int64               `json:"closedAt"`
	KeepOpen       bool                `json:"keepOpen"`
	Output         string              `json:"output"`
	Error          string              `json:"error"`
	Warning        string              `json:"warning"`
	Tokens         int                 `json:"tokens"`
	Truncated      bool                `json:"truncated"`
	Exchanges      []WorkerExchange    `json:"exchanges"`
}

// Resetting tasks preserves compact provenance but no prompts or transcripts.
type RemovedWorkerRecord struct {
	Sequence  int    `json:"seq"`
	Kind      string `json:"kind"`
	ID        string `json:"id"`
	TaskID    string `json:"taskId,omitempty"`
	Status    string `json:"status"`
	RemovedAt string `json:"removedAt"`
}

// OrchestrationCommand records a committed CLI action, without arguments,
// provider credentials, message content or raw terminal identifiers.
type OrchestrationCommand struct {
	At         int64  `json:"at"`
	Role       string `json:"role"`
	Name       string `json:"name"`
	TaskID     string `json:"taskId,omitempty"`
	DispatchID string `json:"dispatchId,omitempty"`
	Blocked    bool   `json:"blocked,omitempty"`
}

type OrchestrationRun struct {
	// Set only by the desktop Execution service or its confirmed workflow.
	Execution *ExecutionRunSource `json:"execution,omitempty"`
	// The coordinator's display stream can contain progress messages. Only
	// this separately captured final answer may be copied to the journal.
	journalSummary     string
	CommandLog         []OrchestrationCommand `json:"commandLog,omitempty"`
	CoordinatorSession string                 `json:"coordinatorSession,omitempty"`
	CoordinatorThread  *CodexResume           `json:"coordinatorThread,omitempty"`
	Removed            []RemovedWorkerRecord  `json:"removed,omitempty"`
	Tasks              []OrchestrationTask    `json:"tasks,omitempty"`
	Dispatches         []WorkerDispatch       `json:"dispatches,omitempty"`
	Messages           []WorkerMessage        `json:"messages,omitempty"`
	Gates              []WorkerGate           `json:"gates,omitempty"`
	Grants             []WorkerGrant          `json:"grants,omitempty"`
	Revision           int                    `json:"revision,omitempty"`
	OriginalRequest    string                 `json:"originalRequest,omitempty"`
	CoordinatorRounds  int                    `json:"coordinatorRounds,omitempty"`
	Manual             bool                   `json:"manual,omitempty"`
	Legacy             bool                   `json:"legacy,omitempty"`
	TargetIdentity     string                 `json:"targetIdentity,omitempty"`
	Branch             string                 `json:"branch,omitempty"`
	ID                 string                 `json:"id"`
	Status             string                 `json:"status"`
	CreatedAt          int64                  `json:"createdAt"`
	CompletedAt        int64                  `json:"completedAt"`
	Depth              int                    `json:"depth"`
	Config             OrchestrationRequest   `json:"config"`
	Workers            []OrchestrationWorker  `json:"workers"`
	Summary            string                 `json:"summary"`
	Error              string                 `json:"error"`
	Warning            string                 `json:"warning"`
}
type WorkerTree struct {
	Comment  string `json:"comment,omitempty"`
	ID       string `json:"id"`
	ParentID string `json:"parentId,omitempty"`
	BaseRef  string `json:"baseRef"`
}
type OrchestrationSummary struct {
	Coordinated    bool         `json:"coordinated,omitempty"`
	ParentWorkerID string       `json:"parentWorkerId,omitempty"`
	Trees          []WorkerTree `json:"trees,omitempty"`
	Active         int          `json:"active"`
	SourceTab      string       `json:"sourceTab,omitempty"`
	Revision       int          `json:"revision,omitempty"`
	ParentRunID    string       `json:"parentRunId,omitempty"`
	ID             string       `json:"id"`
	Status         string       `json:"status"`
	Goal           string       `json:"goal"`
	Mode           string       `json:"mode"`
	ProjectPath    string       `json:"projectPath"`
	CreatedAt      int64        `json:"createdAt"`
	CompletedAt    int64        `json:"completedAt"`
	WorkerCount    int          `json:"workerCount"`
	Finished       int          `json:"finished"`
	Open           int          `json:"open"`
	Waiting        int          `json:"waiting"`
}

func (r OrchestrationRun) snapshot() OrchestrationRun {
	if r.Config.SourceThread != nil {
		thread := *r.Config.SourceThread
		r.Config.SourceThread = &thread
	}
	if r.CoordinatorThread != nil {
		thread := *r.CoordinatorThread
		r.CoordinatorThread = &thread
	}
	r.CommandLog = slices.Clone(r.CommandLog)
	r.Removed = slices.Clone(r.Removed)
	r.Tasks = slices.Clone(r.Tasks)
	r.Dispatches = slices.Clone(r.Dispatches)
	for i := range r.Dispatches {
		r.Dispatches[i].Verification = cloneVerification(r.Dispatches[i].Verification)
		r.Dispatches[i].ExecutionFiles = slices.Clone(r.Dispatches[i].ExecutionFiles)
		r.Dispatches[i].ExecutionTools = slices.Clone(r.Dispatches[i].ExecutionTools)
		r.Dispatches[i].ExecutionTranscript = slices.Clone(r.Dispatches[i].ExecutionTranscript)
	}
	r.Grants = slices.Clone(r.Grants)
	for i := range r.Grants {
		r.Grants[i].Spec.Verification = cloneVerification(r.Grants[i].Spec.Verification)
		r.Grants[i].Spec.RecoveryOf = slices.Clone(r.Grants[i].Spec.RecoveryOf)
		r.Grants[i].Spec.DependsOn = slices.Clone(r.Grants[i].Spec.DependsOn)
	}
	r.Gates = slices.Clone(r.Gates)
	for i := range r.Gates {
		g := &r.Gates[i]
		g.Options = slices.Clone(g.Options)
		if g.Previous != nil {
			t := *g.Previous
			t.Verification = cloneVerification(t.Verification)
			t.RecoveryOf = slices.Clone(t.RecoveryOf)
			t.DependsOn = slices.Clone(t.DependsOn)
			g.Previous = &t
		}
		if g.PreviousTask != nil {
			t := *g.PreviousTask
			g.PreviousTask = &t
		}
		if g.Proposal != nil {
			t := *g.Proposal
			t.Verification = cloneVerification(t.Verification)
			t.RecoveryOf = slices.Clone(t.RecoveryOf)
			t.DependsOn = slices.Clone(t.DependsOn)
			g.Proposal = &t
		}
	}
	r.Messages = slices.Clone(r.Messages)
	r.Workers = append([]OrchestrationWorker{}, r.Workers...)
	for i := range r.Workers {
		r.Workers[i].Verification = cloneVerification(r.Workers[i].Verification)
		if r.Workers[i].Thread != nil {
			v := *r.Workers[i].Thread
			r.Workers[i].Thread = &v
		}
		if r.Workers[i].Setup != nil {
			v := *r.Workers[i].Setup
			r.Workers[i].Setup = &v
		}
		r.Workers[i].Exchanges = append([]WorkerExchange{}, r.Workers[i].Exchanges...)
	}
	r.Config.Coordinator.DependsOn = slices.Clone(r.Config.Coordinator.DependsOn)
	r.Config.Tasks = cloneWorkerTasks(r.Config.Tasks)
	return r
}

func cloneWorkerTasks(tasks []WorkerTask) []WorkerTask {
	rows := append([]WorkerTask{}, tasks...)
	for i := range rows {
		rows[i].Verification = cloneVerification(rows[i].Verification)
		rows[i].RecoveryOf = slices.Clone(rows[i].RecoveryOf)
		rows[i].DependsOn = append([]int{}, rows[i].DependsOn...)
	}
	return rows
}
func (r OrchestrationRun) summary() OrchestrationSummary {
	row := OrchestrationSummary{ParentWorkerID: r.Config.ParentWorkerID, SourceTab: r.Config.SourceTab, Revision: r.Revision, ParentRunID: r.Config.ParentRunID, ID: r.ID, Status: r.Status, Goal: workerText(r.Config.Goal, 384), Mode: r.Config.Mode, ProjectPath: r.Config.ProjectPath, CreatedAt: r.CreatedAt, CompletedAt: r.CompletedAt, WorkerCount: len(r.Workers)}
	row.Coordinated = r.chatCoordinator()
	for i, w := range r.Workers {
		if !r.Legacy && w.WorktreeID != "" {
			if spec := r.effectiveTask(r.Config.Tasks[i]); spec.NewWorktree {
				row.Trees = append(row.Trees, WorkerTree{ID: w.WorktreeID, ParentID: w.WorktreeParent, BaseRef: spec.BaseBranch, Comment: spec.Comment})
			}
		}
		if w.CompletedAt > 0 {
			row.Finished++
		}
		if w.StartedAt != 0 && w.CompletedAt == 0 {
			row.Active++
		}
		if w.ClosedAt == 0 && w.StartedAt != 0 {
			row.Open++
		}
		if w.Status == "waiting" || w.Status == "interacting" {
			row.Waiting++
		}
	}
	for _, g := range r.Gates {
		if g.ResolvedAt == 0 && r.CompletedAt == 0 {
			row.Waiting++
		}
	}
	return row
}

const workerReleaseDelay = 2 * time.Minute
const workerLimit = orchestration.MaxTasks

type orchestrationStore struct {
	executionRetrySince   map[string]int64
	executionCursor       int64
	executionVersions     map[string]int64
	executionRetryWindows map[string]int // transient, released on window close or process exit
	acceptance            acceptanceManager
	journal               *workJournal
	cliBinary             string
	previews              map[string]coordinatorPreview
	writerMu              sync.Mutex
	writers               map[string]chan struct{}
	mu                    sync.Mutex
	wg                    sync.WaitGroup
	path                  string
	lock                  *os.File
	db                    *orchstore.Store
	stopped               bool
	lifetime              context.Context
	shutdown              context.CancelFunc
	notify                func()
	ready                 bool
	runs                  map[string]*OrchestrationRun
	live                  map[string]*orchestrationExecution
	autoRelease           bool
	dirty                 map[string]bool
	warnings              []string
	changed               chan struct{}
	readers               map[*mailWaiter]struct{}
	terminals             map[string]*automationTerminal
}
type orchestrationExecution struct {
	executionWindow *int
	cli             *coordinatorCLI
	userTurns       int
	ctx             context.Context
	cancel          context.CancelFunc
	cancelled       bool
	workers         map[int]*workerAttempt
	answers         map[string]chan WorkerExchange
	coordinating    bool
	lastReview      int
	reviewedMail    int
}

// Tool activity is a live preview keyed by dispatch. Neither arguments nor
// tool results are fed back to the coordinator or written to the run journal.
type WorkerActivity struct {
	DispatchID string `json:"dispatchId"`
	Label      string `json:"label"`
	Detail     string `json:"detail"`
	State      string `json:"state"`
	StartedAt  int64  `json:"startedAt"`
}
type workerAttempt struct {
	parked               bool
	activity             WorkerActivity
	toolID               string
	reported             bool
	abandon              chan struct{}
	id, capability       string
	cancel               context.CancelFunc
	interrupt            context.CancelFunc
	wake                 chan struct{}
	finish               chan WorkerMessage
	cancelled, abandoned bool
}
