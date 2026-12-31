package backend

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os/exec"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"

	"ttjl/work/internal/plugins"
)

type PluginVMStatus struct {
	Recipe  plugins.VMRecipe `json:"recipe"`
	Name    string           `json:"name"`
	State   string           `json:"state"`
	Problem string           `json:"problem"`
}

// Only the local workbench can act. A recipe is data, not a plugin host method.
func (s *PluginService) ManageVMRecipe(ctx context.Context, key, hash, id, action string) (PluginVMStatus, error) {
	if _, err := s.caller(ctx); err != nil {
		return PluginVMStatus{}, err
	}
	return s.manageVMRecipe(ctx, key, hash, id, action, multipass)
}

type vmCommand func(context.Context, ...string) ([]byte, error)

var vmNamePattern = regexp.MustCompile(`^work-[a-z2-7]{26}$`)

func multipass(ctx context.Context, args ...string) ([]byte, error) {
	bin := "multipass"
	if runtime.GOOS == "windows" {
		bin += ".exe"
	}
	exe, err := exec.LookPath(bin)
	if err != nil {
		return nil, errors.New("未找到 Multipass，请在本机安装并将其加入 PATH，再刷新状态。")
	}
	timeout := 10 * time.Second
	if args[0] != "list" {
		timeout = 10 * time.Minute
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, args...)
	backgroundCommand(cmd)
	cmd.WaitDelay = time.Second
	out := &cappedWriter{limit: 1 << 20}
	cmd.Stdout = out
	if err = cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, errors.New("操作已超时或取消，请刷新检查实例状态。")
		}
		return nil, fmt.Errorf("Multipass %s 失败，请检查服务、镜像与可用资源后刷新：%w", args[0], err)
	}
	if out.exceeded {
		return nil, errors.New("Multipass 输出过大，请在本机检查实例状态。")
	}
	return out.buffer.Bytes(), nil
}

// Never return information about other instances to the renderer.
func (v *PluginVMStatus) refresh(ctx context.Context, run vmCommand) error {
	v.State = "unknown"
	raw, err := run(ctx, "list", "--format", "json")
	if err != nil {
		return err
	}
	var result struct {
		List []struct{ Name, State string }
	}
	invalid := errors.New("无法读取 Multipass 实例列表。")
	if json.Unmarshal(raw, &result) != nil || result.List == nil {
		return invalid
	}
	// A nameless row may be our instance. Do not offer a second launch or
	// act on a conflicting state until the full list has been checked.
	var state string
	for _, item := range result.List {
		if item.Name == "" || item.Name != strings.TrimSpace(item.Name) {
			return invalid
		}
		if v.Name == item.Name {
			if state != "" || strings.TrimSpace(item.State) == "" {
				return invalid
			}
			state = strings.ToLower(item.State)
		}
	}
	switch state {
	case "":
		v.State = "missing"
	case "running", "stopped", "suspended":
		v.State = state
	}
	return nil
}

func (s *PluginService) manageVMRecipe(ctx context.Context, key, hash, id, action string, run vmCommand) (PluginVMStatus, error) {
	var v PluginVMStatus
	if !slices.Contains([]string{"status", "launch", "start", "stop"}, action) {
		return v, errors.New("无效的虚拟机操作")
	}
	if !s.vmMu.TryLock() {
		return v, errors.New("正在处理另一项虚拟机操作，请稍后刷新。")
	}
	defer s.vmMu.Unlock()
	raw, err := s.asset(key, hash, "vmRecipes", id)
	if err != nil {
		return v, err
	}
	if err := json.Unmarshal([]byte(raw), &v.Recipe); err != nil {
		return v, err
	}
	// The registry owns the name. Neither the plugin nor a frontend parameter
	// can select an arbitrary VM. A changed recipe never adopts an older VM.
	slot := key + "/" + id + "/" + raw
	s.mu.Lock()
	v.Name = s.db.VMInstances[slot]
	s.mu.Unlock()
	if v.Name != "" && !vmNamePattern.MatchString(v.Name) {
		return v, errors.New("虚拟机实例记录无效")
	}
	if err := v.refresh(ctx, run); err != nil {
		v.Problem = err.Error()
		return v, nil
	}
	if action == "status" {
		return v, nil
	}
	if !(action == "launch" && v.State == "missing" || action == "start" && (v.State == "stopped" || v.State == "suspended") || action == "stop" && v.State == "running") {
		return v, errors.New("实例状态已变化，请刷新后重试。")
	}
	// Listing may take seconds. Re-check the digest and feature gate at the
	// point of dispatch and persist the name first so failures are recoverable.
	if _, err := s.asset(key, hash, "vmRecipes", id); err != nil {
		return v, err
	}
	if v.Name == "" {
		v.Name = "work-" + strings.ToLower(rand.Text())
		s.mu.Lock()
		db := s.nextLocked()
		db.VMInstances = maps.Clone(db.VMInstances)
		if db.VMInstances == nil {
			db.VMInstances = map[string]string{}
		}
		db.VMInstances[slot] = v.Name
		err = s.commitLocked(db, key, "已为虚拟机配方预留实例名 "+v.Name, false)
		s.mu.Unlock()
		if err != nil {
			return v, err
		}
	}
	args := []string{action, v.Name}
	if action == "launch" {
		r := v.Recipe
		args = []string{"launch", r.Image, "--name", v.Name, "--cpus", strconv.Itoa(r.CPUs), "--memory", strconv.Itoa(r.MemoryGiB) + "G", "--disk", strconv.Itoa(r.DiskGiB) + "G"}
	}
	_, commandErr := run(ctx, args...)
	if err := v.refresh(ctx, run); err != nil {
		v.Problem = err.Error()
		// A failed follow-up read must not hide why the operation failed.
		if commandErr != nil && commandErr.Error() != v.Problem {
			v.Problem = commandErr.Error() + "；" + v.Problem
		}
	} else if commandErr != nil {
		v.Problem = commandErr.Error()
	} else if action == "stop" && v.State != "stopped" || action != "stop" && v.State != "running" {
		v.Problem = "实例尚未达到目标状态，请稍后刷新。"
	}
	return v, nil
}
