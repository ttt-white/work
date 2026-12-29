package backend

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"

	"go.yaml.in/yaml/v3"
)

// Only a registered project or a Git worktree whose repository was verified by
// the backend can be targeted. An unopened arbitrary path is never sufficient.
type automationTarget struct {
	project, path, identity, treeID string
}

var errAutomationTarget = errors.New("项目或工作区已移动、被替换或不再可用，请在编辑任务时重新选择")

func automationDirectoryIdentity(path string) (string, error) {
	canonical, err := CanonicalPath(path)
	if err != nil {
		return "", errAutomationTarget
	}
	info, err := os.Stat(canonical)
	if err != nil || !info.IsDir() {
		return "", errAutomationTarget
	}
	identity := canonical + "\x00" + pathFileID(info, canonical, "")
	marker, err := os.Lstat(filepath.Join(canonical, ".git"))
	if err == nil {
		identity += "\x00git:" + pathFileID(marker, canonical, ".git")
	} else if !os.IsNotExist(err) {
		return "", errAutomationTarget
	}
	return identity, nil
}
func automationIdentity(project, path string) (string, error) {
	root, err := automationDirectoryIdentity(project)
	if err != nil {
		return "", err
	}
	target := root
	if path != project {
		target, err = automationDirectoryIdentity(path)
		if err != nil {
			return "", err
		}
	}
	sum := sha256.Sum256([]byte(root + "\x00" + target))
	return hex.EncodeToString(sum[:]), nil
}

// Called under the project mutex just before launch. Interactive requests keep
// their original active-window check and cannot provide a background target.
func (t automationTarget) valid(p *ProjectStore, path string) bool {
	if path != t.path || !slices.Contains(p.Paths, t.project) {
		return false
	}
	identity, err := automationIdentity(t.project, path)
	return err == nil && identity == t.identity
}
func (s *AppService) automationTarget(ctx context.Context, c AutomationConfig) (automationTarget, error) {
	p := s.Projects
	p.Mu.Lock()
	registered := slices.Contains(p.Paths, c.ProjectPath)
	p.Mu.Unlock()
	if !registered || !ValidDirectory(c.ProjectPath) {
		return automationTarget{}, errAutomationTarget
	}
	t := automationTarget{project: c.ProjectPath, path: c.ProjectPath}
	if c.WorkspaceMode == "existing" {
		if c.WorkspacePath == "" {
			return t, errors.New("请选择要运行的工作区")
		}
		t.path = c.WorkspacePath
		if t.path != c.ProjectPath {
			board, err := s.ListWorktrees(ctx, c.ProjectPath)
			if err != nil {
				return t, errAutomationTarget
			}
			for _, tree := range board.Worktrees {
				if tree.Path == t.path && matchesWorktree(ctx, c.ProjectPath, tree) {
					t.treeID = tree.ID
					break
				}
			}
			if t.treeID == "" {
				return t, errAutomationTarget
			}
		}
	} else if c.WorkspaceMode == "new_per_run" {
		if _, err := worktreeRoot(ctx, c.ProjectPath); err != nil {
			return t, err
		}
		if c.BaseBranch == "" {
			return t, errors.New("请选择新工作树的基础分支")
		}
		if _, err := ScopeBase(ctx, c.ProjectPath, c.BaseBranch); err != nil {
			return t, err
		}
	} else {
		return t, errors.New("请选择已有工作区或每次新建工作树")
	}
	var err error
	t.identity, err = automationIdentity(t.project, t.path)
	return t, err
}

func normalizeAutomation(c *AutomationConfig) error {
	if c.Workflow != "" {
		if _, e := workflowRequest(*c, "validation"); e != nil {
			return e
		}
	}
	c.Name = strings.TrimSpace(c.Name)
	if c.Retries < 0 || c.Retries > 2 {
		return errors.New("重试次数为 0 到 2 次")
	}
	c.Prompt = strings.TrimSpace(c.Prompt)
	c.Precheck = strings.TrimSpace(c.Precheck)
	c.Rule = strings.TrimSpace(c.Rule)
	c.Timezone = strings.TrimSpace(c.Timezone)
	if c.Name == "" || utf8.RuneCountInString(c.Name) > 160 || strings.ContainsAny(c.Name, "\r\n\x00") {
		return errors.New("请输入 1 到 160 个字符的单行任务名称")
	}
	if c.Surface == pluginSurface && c.PluginPlan == "" {
		return errActionReview
	}
	if c.PluginPlan != "" {
		if _, err := parseActionPlan(c.PluginPlan); err != nil || c.BuildPlan != "" || c.PluginAction == "" || c.PluginHash == "" || c.Workflow != "" || c.Retries != 0 || c.Surface == buildSurface {
			return errActionReview
		}
	}
	if c.BuildPlan != "" {
		plan, err := parseBuildPlan(c.BuildPlan)
		if err != nil || c.PluginAction == "" || c.PluginHash == "" || c.Workflow != "" || c.Retries != 0 || c.Surface != buildSurface && plan.Mode != "build" {
			return errBuildReview
		}
	}
	if !c.background() && c.Prompt == "" || len(c.Prompt) > 256<<10 || strings.ContainsRune(c.Prompt, 0) {
		return errors.New("请输入提示词，限制为 256 KiB")
	}
	if c.MissedRunGraceMinutes < 0 || c.MissedRunGraceMinutes > 7*24*60 {
		return errors.New("补跑宽限时间需在 0 到 10080 分钟之间")
	}
	if len(c.Precheck) > 32<<10 || strings.ContainsRune(c.Precheck, 0) {
		return errors.New("运行前检查命令过长或包含无效字符")
	}
	if c.Precheck == "" {
		c.PrecheckTimeoutSeconds = 60
	}
	if c.PrecheckTimeoutSeconds < 1 || c.PrecheckTimeoutSeconds > 600 {
		return errors.New("检查超时应为 1 到 600 秒")
	}
	if c.background() {
		if c.plan() == "" || c.Agent != c.Surface || c.Prompt != "" || c.Model != "" || c.Effort != "" || c.Fast || c.AllowEdits || c.Precheck != "" || c.ExtraAgentArgs != "" || c.ReuseSession || c.WorkspaceMode != "existing" || c.WorkspacePath != c.ProjectPath || c.SetupHash != "" || c.BaseBranch != "" {
			return errBuildReview
		}
		return nil
	}
	if c.Surface != "chat" && c.Surface != "terminal" {
		return errors.New("打开方式无效")
	}
	c.ExtraAgentArgs = strings.TrimSpace(c.ExtraAgentArgs)
	if _, err := automationArguments(c.ExtraAgentArgs); err != nil {
		return err
	}
	if c.Surface == "terminal" && c.ExtraAgentArgs != "" && c.ReuseSession {
		return errors.New("附加的终端启动参数需要新会话")
	}
	if c.Surface == "terminal" || c.Agent != "pi" && c.Agent != "claude" {
		c.AllowEdits = false
	}
	if !slices.Contains([]string{"pi", "claude", "codex", "opencode", "cursor", "antigravity"}, c.Agent) {
		return errors.New("请选择可用的智能体")
	}
	return nil
}

func (s *AppService) validateAutomation(ctx context.Context, c *AutomationConfig) (string, error) {
	if err := normalizeAutomation(c); err != nil {
		return "", err
	}
	if c.Workflow != "" {
		req, e := workflowRequest(*c, "workflow_validation_01")
		if e != nil {
			return "", e
		}
		if e = s.prepareWorkerTasks(ctx, &req); e != nil {
			return "", e
		}
	}
	if c.PluginAction != "" || c.PluginHash != "" {
		if s.plugins == nil {
			return "", errPluginDesktop
		}
		if _, err := s.plugins.caller(ctx); err != nil {
			return "", err
		}
		if _, _, err := s.plugins.automationAction(*c); err != nil {
			return "", err
		}
	}
	if c.Model != "" {
		model, err := s.Models.Lookup(c.Agent, c.Model, c.Effort)
		if err != nil {
			return "", err
		}
		if c.Fast && !model.Fast {
			return "", errors.New("所选模型不支持快速模式")
		}
	} else if c.Effort != "" || c.Fast {
		return "", errors.New("设置推理强度或快速模式前请选择模型")
	}
	if c.WorkspaceMode == "new_per_run" {
		if c.ReuseSession {
			return "", errors.New("新工作树无法复用已有会话")
		}
		c.WorkspacePath = ""
		if c.BaseBranch != "" && !strings.HasPrefix(c.BaseBranch, "refs/") {
			c.BaseBranch = "refs/heads/" + c.BaseBranch
		}
	} else {
		c.BaseBranch = ""
		c.SetupHash = ""
	}
	target, err := s.automationTarget(ctx, *c)
	if err != nil {
		return "", err
	}
	if c.SetupHash != "" {
		setup, err := s.PreviewAutomationSetup(ctx, c.ProjectPath, c.BaseBranch)
		if err != nil {
			return "", err
		}
		if setup.Hash != c.SetupHash {
			return "", errors.New("初始化脚本已变更，请重新检查并确认内容")
		}
	}
	return target.identity, ctx.Err()
}

func (s *AppService) PreviewAutomationSetup(ctx context.Context, project, base string) (AutomationSetup, error) {
	_, err := s.automationTarget(ctx, AutomationConfig{ProjectPath: project, WorkspaceMode: "new_per_run", BaseBranch: base})
	if err != nil {
		return AutomationSetup{}, err
	}
	return readAutomationSetup(ctx, project, base)
}
func readAutomationSetup(ctx context.Context, project, ref string) (AutomationSetup, error) {
	// Review the file from the selected branch, never the caller's dirty checkout.
	raw, err := readEditorBlob(ctx, project, ref, "orca.yaml")
	if err != nil {
		return AutomationSetup{}, err
	}
	var cfg struct {
		Scripts struct {
			Setup string `yaml:"setup"`
		} `yaml:"scripts"`
	}
	if len(raw) > 128<<10 || yaml.Unmarshal([]byte(raw), &cfg) != nil {
		return AutomationSetup{}, errors.New("无法读取基础分支的 orca.yaml")
	}
	command := strings.TrimSpace(cfg.Scripts.Setup)
	if command == "" {
		return AutomationSetup{}, nil
	}
	if len(command) > 32<<10 || strings.ContainsRune(command, 0) {
		return AutomationSetup{}, errors.New("初始化脚本过长或包含无效字符")
	}
	sum := sha256.Sum256([]byte(command))
	return AutomationSetup{Command: command, Hash: hex.EncodeToString(sum[:])}, nil
}
