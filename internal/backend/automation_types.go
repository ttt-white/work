package backend

import (
	"context"
	"encoding/json"
	"os"
	"sync"

	"github.com/egoist/mygo"
)

var OrchestrationChanged = mygo.NewEvent[bool]("orchestration-changed")
var AutomationsChanged = mygo.NewEvent[bool]("automations-changed")

// Inputs contain only editable choices. Identity, revision and schedule cursors
// are minted by the local owner and cannot be moved by a stale WebView.
type AutomationConfig struct {
	PluginPlan             string `json:"pluginPlan,omitempty"`
	BuildPlan              string `json:"buildPlan,omitempty"`
	Workflow               string `json:"workflow,omitempty"`
	Retries                int    `json:"retries,omitempty"`
	PluginAction           string `json:"pluginAction,omitempty"`
	PluginHash             string `json:"pluginHash,omitempty"`
	Name                   string `json:"name"`
	Prompt                 string `json:"prompt"`
	Enabled                bool   `json:"enabled"`
	ProjectPath            string `json:"projectPath"`
	WorkspaceMode          string `json:"workspaceMode"`
	WorkspacePath          string `json:"workspacePath"`
	BaseBranch             string `json:"baseBranch"`
	SetupHash              string `json:"setupHash"`
	Agent                  string `json:"agent"`
	Surface                string `json:"surface"`
	Model                  string `json:"model"`
	Effort                 string `json:"effort"`
	Fast                   bool   `json:"fast"`
	AllowEdits             bool   `json:"allowEdits"`
	ExtraAgentArgs         string `json:"extraAgentArgs"`
	ReuseSession           bool   `json:"reuseSession"`
	Rule                   string `json:"rule"`
	Timezone               string `json:"timezone"`
	MissedRunGraceMinutes  int    `json:"missedRunGraceMinutes"`
	Precheck               string `json:"precheck"`
	PrecheckTimeoutSeconds int    `json:"precheckTimeoutSeconds"`
}

type Automation struct {
	Execution      *ExecutionRunSource `json:"executionSource,omitempty"`
	ID             string              `json:"id"`
	Revision       int                 `json:"revision"`
	Config         AutomationConfig    `json:"config"`
	TargetIdentity string              `json:"targetIdentity"`
	CreatedAt      int64               `json:"createdAt"`
	UpdatedAt      int64               `json:"updatedAt"`
	NextRunAt      int64               `json:"nextRunAt"`
	LastRunAt      int64               `json:"lastRunAt"`
	RunCount       int                 `json:"runCount"`
}

type AutomationRun struct {
	ExecutionTopic string `json:"executionTopic,omitempty"`
	Retry          int    `json:"retry,omitempty"`
	PluginResult   string `json:"pluginResult,omitempty"`
	ID             string `json:"id"`
	AutomationID   string `json:"automationId"`
	Number         int    `json:"number"`
	Name           string `json:"name"`
	Agent          string `json:"agent"`
	Model          string `json:"model"`
	Surface        string `json:"surface"`
	ProjectPath    string `json:"projectPath"`
	WorkspacePath  string `json:"workspacePath"`
	WorktreeID     string `json:"worktreeId"`
	Branch         string `json:"branch"`
	Trigger        string `json:"trigger"`
	Status         string `json:"status"`
	RerunOf        string `json:"rerunOf"`
	ReusedFrom     string `json:"reusedFrom"`
	ScheduledFor   int64  `json:"scheduledFor"`
	CreatedAt      int64  `json:"createdAt"`
	StartedAt      int64  `json:"startedAt"`
	CompletedAt    int64  `json:"completedAt"`
	Error          string `json:"error"`
	Tokens         int    `json:"tokens"`
}

type AutomationCheck struct {
	Command    string `json:"command"`
	ExitCode   int    `json:"exitCode"`
	TimedOut   bool   `json:"timedOut"`
	DurationMs int64  `json:"durationMs"`
	Stdout     string `json:"stdout"`
	Stderr     string `json:"stderr"`
	Truncated  bool   `json:"truncated"`
	Error      string `json:"error"`
}

type AutomationRunDetail struct {
	Run        AutomationRun    `json:"run"`
	Config     AutomationConfig `json:"config"`
	Output     string           `json:"output"`
	Truncated  bool             `json:"truncated"`
	Precheck   *AutomationCheck `json:"precheck,omitempty"`
	Setup      *AutomationCheck `json:"setup,omitempty"`
	Warning    string           `json:"warning"`
	Thread     *CodexResume     `json:"thread,omitempty"`
	TerminalID string           `json:"terminalId,omitempty"`
}

type AutomationList struct {
	Automations []Automation    `json:"automations"`
	Runs        []AutomationRun `json:"runs"`
	Warning     string          `json:"warning"`
}

type AutomationSetup struct {
	Hash    string `json:"hash"`
	Command string `json:"command"`
}

// One scheduler owns the app profile, independent of the selected project and
// of how many windows or automation pages are mounted.
type automationManager struct {
	metrics   []AutomationMetric
	mu        sync.Mutex
	wg        sync.WaitGroup
	path      string
	lock      *os.File
	snapshot  os.FileInfo
	held      map[string]bool
	loaded    bool
	stopped   bool
	notify    func()
	state     AutomationList
	retired   []json.RawMessage
	live      map[string]*automationExecution
	terminals map[string]*automationTerminal
}

type automationExecution struct {
	cancel context.CancelFunc
	detail AutomationRunDetail
}

func (r AutomationRun) active() bool {
	return r.Status == "pending" || r.Status == "dispatching" || r.Status == "dispatched"
}
