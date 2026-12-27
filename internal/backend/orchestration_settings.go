package backend

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"ttjl/work/internal/orchestration"
)

// Work supplies this guide to its own coordinator and worker processes. Never
// replace a user's globally installed orchestration skill for a different host.
var orchestrationGuide = orchestration.Guide

// Skill metadata is for discovery, not part of a conversation or its title.
func orchestrationInstructions() string {
	_, body, found := strings.Cut(orchestrationGuide, "\n---\n")
	if !found {
		return orchestrationGuide
	}
	return strings.TrimSpace(body)
}

type OrchestrationPreferences struct {
	Revision                    int  `json:"revision"`
	NestedWorkerMaxDepth        int  `json:"nestedWorkerMaxDepth"`
	WorkerAutoReleaseEnabled    bool `json:"workerAutoReleaseEnabled"`
	CoordinatorApprovalsEnabled bool `json:"coordinatorApprovalsEnabled"`
}
type OrchestrationCoverage struct {
	Agent  string `json:"agent"`
	Path   string `json:"path"`
	Status string `json:"status"`
}
type OrchestrationSetup struct {
	Coverage    []OrchestrationCoverage  `json:"coverage,omitempty"`
	Warnings    []string                 `json:"warnings,omitempty"`
	Preferences OrchestrationPreferences `json:"preferences"`
	SkillStatus string                   `json:"skillStatus"`
	SkillPath   string                   `json:"skillPath"`
	Agents      []string                 `json:"agents"`
}

func (m *orchestrationStore) orchestrationFile(names ...string) string {
	return filepath.Join(append([]string{m.path}, names...)...)
}
func (m *orchestrationStore) workerPreferences() (OrchestrationPreferences, error) {
	var prefs OrchestrationPreferences
	file := m.orchestrationFile("settings.json")
	info, err := os.Lstat(file)
	if os.IsNotExist(err) {
		return OrchestrationPreferences{NestedWorkerMaxDepth: 4, WorkerAutoReleaseEnabled: true}, nil
	}
	if err != nil {
		return prefs, err
	}
	if !info.Mode().IsRegular() || info.Size() > 8192 {
		return prefs, errors.New("编排设置文件无效")
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return prefs, err
	}
	if json.Unmarshal(data, &prefs) != nil || prefs.Revision < 1 || prefs.NestedWorkerMaxDepth < 1 {
		return prefs, errors.New("无法读取编排设置，已保留原文件")
	}
	return prefs, nil
}
func (m *orchestrationStore) orchestrationSkill() (string, string) {
	file := m.orchestrationFile("skills", "orchestration", "SKILL.md")
	return checkWorkerGuide(file)
}
func checkWorkerGuide(file string) (string, string) {
	if dir, err := os.Lstat(filepath.Dir(file)); err == nil && !dir.IsDir() {
		return file, "conflict"
	}
	info, err := os.Lstat(file)
	if os.IsNotExist(err) {
		return file, "missing"
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > 128<<10 {
		return file, "conflict"
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return file, "conflict"
	}
	if string(data) == orchestrationGuide {
		return file, "current"
	}
	text := string(data)
	if strings.HasPrefix(text, "---\nname: orchestration\n") &&
		(strings.Contains(text, "\nmetadata:\n  owner: work\n  version: ") || strings.Contains(text, "\nmetadata:\n  owner: chat\n  version: ")) {
		return file, "outdated"
	}
	return file, "conflict"
}
func (s *AppService) ReadOrchestrationSetup(ctx context.Context) (OrchestrationSetup, error) {
	var setup OrchestrationSetup
	m := &s.orchestration
	m.mu.Lock()
	if err := m.open(s.Projects.File); err != nil {
		m.mu.Unlock()
		return setup, err
	}
	prefs, err := m.workerPreferences()
	setup.Preferences = prefs
	setup.Warnings = slices.Clone(m.warnings)
	setup.SkillPath, setup.SkillStatus = m.orchestrationSkill()
	m.mu.Unlock()
	if err != nil {
		return setup, err
	}
	setup.Agents = []string{}
	for _, id := range []string{"pi", "claude", "codex", "antigravity"} {
		cmd := agentCommand(ctx, agentBinary(id), "")
		if cmd.Path != "" && cmd.Err == nil {
			setup.Agents = append(setup.Agents, id)
		}
	}
	// Catalog entries also cover launchers configured outside the GUI PATH.
	if s.Models != nil {
		s.Models.mu.RLock()
		for _, model := range s.Models.Models {
			if orchestration.Agent(model.Agent) && !slices.Contains(setup.Agents, model.Agent) {
				setup.Agents = append(setup.Agents, model.Agent)
			}
		}
		s.Models.mu.RUnlock()
	}
	for _, id := range []string{"pi", "claude", "codex", "antigravity"} {
		row := workerCoverage(id)
		setup.Coverage = append(setup.Coverage, row)
	}
	return setup, ctx.Err()
}
func (s *AppService) InstallOrchestrationSkill(ctx context.Context) (OrchestrationSetup, error) {
	m := &s.orchestration
	err := func() error {
		m.mu.Lock()
		defer m.mu.Unlock()
		if err := m.open(s.Projects.File); err != nil {
			return err
		}
		file, status := m.orchestrationSkill()
		if status == "conflict" {
			return errors.New("同名技能由其他来源管理，已保留现有文件")
		}
		if status == "current" {
			return nil
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		return installWorkerGuide(file, status)
	}()
	if err != nil {
		return OrchestrationSetup{}, err
	}
	return s.ReadOrchestrationSetup(ctx)
}
func (s *AppService) SaveOrchestrationPreferences(prefs OrchestrationPreferences) (OrchestrationPreferences, error) {
	m := &s.orchestration
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.open(s.Projects.File); err != nil {
		return prefs, err
	}
	prev, err := m.workerPreferences()
	if err != nil {
		return prefs, err
	}
	if prefs.Revision != prev.Revision {
		return prev, errors.New("编排设置已在其他窗口更新，请重新检查")
	}
	if prefs.NestedWorkerMaxDepth < 1 {
		return prev, errors.New("工作者嵌套层数上限至少为 1")
	}
	prefs.Revision++
	raw, err := json.Marshal(prefs)
	if err == nil {
		err = writeAppSettings(m.orchestrationFile("settings.json"), raw)
	}
	if err != nil {
		return prev, err
	}
	if prefs.WorkerAutoReleaseEnabled != prev.WorkerAutoReleaseEnabled {
		m.rescheduleRelease(prefs.WorkerAutoReleaseEnabled, time.Now())
	}
	return prefs, nil
}

func workerCoverage(agent string) OrchestrationCoverage {
	home, err := os.UserHomeDir()
	row := OrchestrationCoverage{Agent: agent, Status: "conflict"}
	if err != nil || !orchestration.Agent(agent) {
		return row
	}
	for _, root := range AgentSkillRoots(agent, "", home) {
		if root.scope != "home" {
			continue
		}
		path, status := checkWorkerGuide(filepath.Join(root.dir, "orchestration", "SKILL.md"))
		if status != "missing" {
			row.Path = path
			row.Status = status
			return row
		}
		if row.Path == "" || strings.Contains(row.Path, filepath.Join(".agents", "skills")) {
			row.Path = path
			row.Status = "missing"
		}
	}
	return row
}
func installWorkerGuide(path, status string) error {
	if path == "" || status == "conflict" {
		return errors.New("已有其他来源的编排技能，已保留原文件")
	}
	if status == "current" {
		return nil
	}
	if status == "missing" {
		return publishAppSettings(path, []byte(orchestrationGuide), os.Link)
	}
	return publishAppSettings(path, []byte(orchestrationGuide), func(tmp, path string) error {
		if _, observed := checkWorkerGuide(path); observed != "outdated" {
			return errors.New("技能文件已变化，请重新检查")
		}
		return os.Rename(tmp, path)
	})
}
func (s *AppService) InstallWorkerGuide(ctx context.Context, agent string) (OrchestrationSetup, error) {
	o := &s.orchestration
	o.mu.Lock()
	if err := o.open(s.Projects.File); err != nil {
		o.mu.Unlock()
		return OrchestrationSetup{}, err
	}
	row := workerCoverage(agent)
	err := ctx.Err()
	if err == nil {
		err = installWorkerGuide(row.Path, row.Status)
	}
	o.mu.Unlock()
	if err != nil {
		return OrchestrationSetup{}, err
	}
	return s.ReadOrchestrationSetup(ctx)
}
