package backend

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"slices"

	"ttjl/work/internal/plugins/protocol"
)

type ExecutionRunSource struct {
	PluginKey string           `json:"pluginKey"`
	PluginAPI *int             `json:"pluginApi,omitempty"`
	OriginSeq int64            `json:"originSeq,omitempty"`
	Members   []string         `json:"members,omitempty"`
	Private   json.RawMessage  `json:"private,omitempty"`
	Targets   []ExecutionScope `json:"targets,omitempty"`
	TopicID   string           `json:"topicId"`
	Scope     ExecutionScope   `json:"scope"`
	Revision  int              `json:"revision"`
	Scheduled bool             `json:"scheduled"`
	Web       []bool           `json:"web"`
}

// The host stamps both fields on admission. A missing protocol belongs to
// archived data, even if the user installs a new plugin with the same key.
func (src *ExecutionRunSource) current() bool {
	return src != nil && src.PluginKey != "" && protocol.Matches(src.PluginAPI)
}

func (src *ExecutionRunSource) ownedBy(key string) bool {
	return src.current() && src.PluginKey == key
}

func sameExecutionSource(a, b *ExecutionRunSource) bool {
	if a == nil || b == nil {
		return a == b
	}
	return a.current() && b.ownedBy(a.PluginKey) && a.OriginSeq == b.OriginSeq && bytes.Equal(a.Private, b.Private) && slices.Equal(a.Members, b.Members) && a.TopicID == b.TopicID && a.Scheduled == b.Scheduled && a.Revision == b.Revision && a.Scope == b.Scope && slices.Equal(a.Web, b.Web) && slices.Equal(a.Targets, b.Targets)
}

// A checkout is bound by the user in the plan editor. It never comes from
// a model response or the portable automation workflow JSON.

func (src ExecutionRunSource) taskScope(i int) ExecutionScope {
	if i >= 0 && i < len(src.Targets) {
		return src.Targets[i]
	}
	return src.Scope
}

func (src ExecutionRunSource) bindTargets(c *OrchestrationRequest) error {
	if len(src.Targets) == 0 {
		return nil
	}
	if len(src.Targets) != len(c.Tasks) {
		return errExecutionScope
	}
	for i, target := range src.Targets {
		if target.ProjectPath != src.Scope.ProjectPath || target.WorkspacePath == "" || target.Identity == "" {
			return errExecutionScope
		}
		if target != src.Scope {
			c.Tasks[i].WorkspacePath = target.WorkspacePath
		}
	}
	return nil
}

func (src ExecutionRunSource) check(c OrchestrationRequest, target automationTarget, branch string, tasks []OrchestrationTask) error {
	if !src.current() {
		return errRunGone
	}
	if src.Scope.Identity != target.identity || src.Scope.Branch != branch || src.Scope.ProjectPath != target.project || src.Scope.WorkspacePath != target.path || !validAutomationID(src.TopicID) || len(src.Web) != len(tasks) || c.Autonomous || c.Mode != "graph" || c.Concurrency > executionLimit {
		return errExecutionScope
	}
	for i, t := range c.Tasks {
		expected := src.taskScope(i)
		project, path := taskPaths(c, t)
		if t.Surface != "chat" || t.NewWorktree || project != expected.ProjectPath || path != expected.WorkspacePath || tasks[i].TargetIdentity != expected.Identity || tasks[i].Branch != expected.Branch || src.Scheduled && t.needsExclusiveAccess() {
			return errExecutionScope
		}
	}
	return nil
}

type ExecutionScope struct {
	ProjectPath   string `json:"projectPath"`
	WorkspacePath string `json:"workspacePath"`
	Branch        string `json:"branch"`
	Identity      string `json:"identity"`
}

func (s *AppService) resolveExecutionScope(ctx context.Context, scope ExecutionScope) (ExecutionScope, automationTarget, error) {
	p := s.Projects
	if scope.WorkspacePath == "" {
		return scope, automationTarget{}, errors.New("请先选择本机项目或工作区")
	}
	if scope.ProjectPath == "" {
		p.Mu.Lock()
		scope.ProjectPath = scope.WorkspacePath
		for _, root := range p.Paths {
			if root == scope.WorkspacePath {
				scope.ProjectPath = root
				break
			}
			for _, t := range p.listedWorktrees[root] {
				if t.workspace == scope.WorkspacePath {
					scope.ProjectPath = root
				}
			}
		}
		p.Mu.Unlock()
	}
	target, err := s.orchestrationTarget(ctx, OrchestrationRequest{ProjectPath: scope.ProjectPath, WorkspacePath: scope.WorkspacePath})
	if err != nil {
		return scope, target, err
	}
	branch, _ := CurrentBranch(ctx, target.path)
	if err := ctx.Err(); err != nil {
		return scope, target, err
	}
	if scope.Identity != "" && (scope.Identity != target.identity || scope.Branch != branch) || scope.Branch != "" && scope.Branch != branch {
		return scope, target, errExecutionScope
	}
	scope.Identity, scope.Branch = target.identity, branch
	return scope, target, nil
}

// Never call the native bridge while holding a scheduler or SQLite lock.
// Only invalidations cross window boundaries, even for background runs.

const executionLimit = 9

var errExecutionScope = errors.New("工作区或分支已变化，请重新选择并确认")
