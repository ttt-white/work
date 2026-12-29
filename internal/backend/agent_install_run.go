package backend

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strings"
	"sync"
)

type AgentCLIInstallation struct {
	ID      string    `json:"id"`
	Agent   string    `json:"agent"`
	Method  string    `json:"method"`
	Command string    `json:"command"`
	Phase   string    `json:"phase"`
	Problem string    `json:"problem"`
	CLI     *AgentCLI `json:"cli,omitempty"`
}

type agentCLIInstaller struct {
	mu      sync.Mutex
	status  AgentCLIInstallation
	session *PTYSession
}

func installMethodFor(agent, method, platform string) (agentInstallMethod, error) {
	for _, m := range agentInstallations[agent].Methods {
		if m.ID == method && slices.Contains(m.Platforms, platform) && m.Command != "" {
			return m, nil
		}
	}
	return agentInstallMethod{}, errors.New("此智能体或安装方式不支持当前系统，请查看官方安装文档")
}

// Always use the registry's shell syntax, regardless of the user's default shell.
func installShellCommand(command, platform string) (string, []string) {
	if platform == "windows" {
		return "powershell.exe", []string{"-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
			"$ErrorActionPreference = 'Stop'; $global:LASTEXITCODE = 0; " + command + "; if (-not $?) { exit 1 }; exit $LASTEXITCODE"}
	}
	return "/bin/bash", []string{"-l", "-c", "set -o pipefail; " + command}
}

// InstallAgentCLI accepts registry identities only. Installation is local and
// shares the update lock across every window until the process and check finish.
func (s *AppService) InstallAgentCLI(ctx context.Context, agent, method string) (AgentCLIInstallation, error) {
	if ctx.Value(remoteOwnerKey{}) != nil {
		return AgentCLIInstallation{}, errors.New("请在目标电脑的本地窗口执行安装")
	}
	m, err := installMethodFor(agent, method, runtime.GOOS)
	if err != nil {
		return AgentCLIInstallation{}, err
	}
	if !s.cliUpdate.TryLock() {
		return AgentCLIInstallation{}, errors.New("另一个 CLI 正在安装或更新，请等待完成")
	}
	home, err := os.UserHomeDir()
	if err != nil || !ValidDirectory(home) {
		s.cliUpdate.Unlock()
		return AgentCLIInstallation{}, errors.New("无法打开用户目录")
	}
	if err := ctx.Err(); err != nil {
		s.cliUpdate.Unlock()
		return AgentCLIInstallation{}, err
	}
	bin, args := installShellCommand(m.Command, runtime.GOOS)
	cmd := agentCommand(context.Background(), bin, home, args...)
	return s.startCLIInstallation(ctx, agent, m, home, cmd)
}

// The caller holds cliUpdate. Keep the completed PTY until the next installation
// so even a fast installer can be attached and its full log reopened.
func (s *AppService) startCLIInstallation(ctx context.Context, agent string, method agentInstallMethod, home string, cmd *exec.Cmd) (AgentCLIInstallation, error) {
	manager := s.ensureTerminals()
	id := fmt.Sprintf("install-%d", manager.counter.Add(1))
	session, err := startPTY(cmd, TerminalStartRequest{Command: method.Command}, home, 100, 18, workspaceWindowID(ctx), id, nil)
	if err != nil {
		s.cliUpdate.Unlock()
		return AgentCLIInstallation{}, err
	}
	manager.Mu.Lock()
	manager.Sessions[id] = session
	manager.Mu.Unlock()

	installer := &s.cliInstall
	installer.mu.Lock()
	previous := installer.session
	installer.session = session
	installer.status = AgentCLIInstallation{ID: id, Agent: agent, Method: method.ID, Command: method.Command, Phase: "installing"}
	status := installer.status
	installer.mu.Unlock()
	if previous != nil {
		manager.Mu.Lock()
		delete(manager.Sessions, previous.ID)
		manager.Mu.Unlock()
	}
	go func() {
		<-session.processExited
		<-session.Done
		installer.mu.Lock()
		if installer.status.Phase == "cancelling" {
			installer.status.Phase = "cancelled"
		} else if cmd.ProcessState == nil || !cmd.ProcessState.Success() {
			installer.status.Phase = "failed"
			installer.status.Problem = "安装进程未成功结束，请查看日志后重试或选择其他安装方式"
		} else {
			installer.status.Phase = "checking"
			installer.mu.Unlock()
			row := readCLI(context.Background(), agent, home)
			installer.mu.Lock()
			installer.status.CLI = &row
			installer.status.Phase = "succeeded"
			if row.Path == "" || row.Version == "" {
				installer.status.Phase = "failed"
				installer.status.Problem = "安装命令已结束，但未检测到可运行的 CLI。请查看日志；若安装器修改了 PATH，可重启 Work 后重新检测"
			}
		}
		s.cliUpdate.Unlock()
		installer.mu.Unlock()
	}()
	return status, nil
}

func (s *AppService) GetAgentCLIInstallation(ctx context.Context, id string) (AgentCLIInstallation, error) {
	installer := &s.cliInstall
	installer.mu.Lock()
	defer installer.mu.Unlock()
	if ctx.Value(remoteOwnerKey{}) != nil || (installer.session != nil && installer.session.WindowID != workspaceWindowID(ctx)) {
		return AgentCLIInstallation{}, errors.New("请在发起安装的本地窗口查看进度")
	}
	if id != "" && id != installer.status.ID {
		return AgentCLIInstallation{}, errors.New("安装记录已失效，请重新检测")
	}
	return installer.status, nil
}

func (s *AppService) CancelAgentCLIInstallation(ctx context.Context, id string) error {
	installer := &s.cliInstall
	installer.mu.Lock()
	session := installer.session
	if ctx.Value(remoteOwnerKey{}) != nil || session == nil || session.ID != strings.TrimSpace(id) || session.WindowID != workspaceWindowID(ctx) {
		installer.mu.Unlock()
		return errors.New("无权停止此安装")
	}
	if installer.status.Phase != "installing" {
		installer.mu.Unlock()
		return nil
	}
	installer.status.Phase = "cancelling"
	installer.mu.Unlock()
	session.closePTY()
	return nil
}
