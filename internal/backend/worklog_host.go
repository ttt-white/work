package backend

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

// Only the workbench sees this one-use review. The sandbox receives the
// completed day or an error, never an approval token or the model prompt.
type WorklogReview struct {
	Date   string `json:"date"`
	Count  int    `json:"count"`
	Edited bool   `json:"edited"`
}

const worklogGenerate = "worklog.generate"

func (s *PluginService) worklogCall(ctx context.Context, scope pluginScope, key, hash, instance, method string, raw json.RawMessage) (any, error) {
	var p struct{ Date, Month, ID, Agent, Model, Effort string }
	if json.Unmarshal(raw, &p) != nil {
		return nil, errors.New("工作日志参数无效")
	}
	j := &s.journal
	checkLocked := func() error {
		f, ok := s.frames[instance]
		if !ok || f.key != key || f.hash != hash || f.scope != scope || !isPanelSurface(f.surface) || scope != s.scope(scope.window) || ctx.Err() != nil {
			return errPluginChanged
		}
		i, err := s.currentLocked(key, hash, true)
		if err != nil || !i.has(worklogCapability) || i.WorklogSince <= 0 {
			return errWorklogDenied
		}
		return nil
	}
	check := func() error {
		s.mu.Lock()
		defer s.mu.Unlock()
		return checkLocked()
	}
	switch method {
	case "worklog.month":
		return j.month(key, hash, p.Month)
	case "worklog.day":
		return j.day(key, hash, p.Date)
	case "worklog.openSource":
		return j.source(key, hash, p.Date, p.ID)
	case "worklog.edit":
		var edit workEdit
		if json.Unmarshal(raw, &edit) != nil {
			return nil, errors.New("请输入有效的日志内容")
		}
		return j.edit(key, hash, edit)
	case "worklog.models":
		if err := check(); err != nil {
			return nil, err
		}
		models := s.app.Models
		models.mu.RLock()
		defer models.mu.RUnlock()
		options := []map[string]any{}
		for _, m := range models.Models {
			options = append(options, map[string]any{"agent": m.Agent, "model": m.Value, "label": m.Label, "default": m.Default})
		}
		return options, nil
	case worklogGenerate:
		d, err := j.day(key, hash, p.Date)
		if err != nil {
			return nil, err
		}
		prompt, err := workPrompt(d.Entries)
		if err != nil {
			return nil, err
		}
		m, err := s.app.Models.Lookup(p.Agent, p.Model, p.Effort)
		if err != nil {
			return nil, err
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if err = checkLocked(); err != nil {
			return nil, err
		}
		review := s.stageReviewLocked(scope, PluginRef{Key: key, Hash: hash}, PluginOperation{
			Kind: worklogGenerate, Agent: m.Agent, Model: m.Value, Effort: p.Effort,
			Worklog: &WorklogReview{Date: d.Date, Count: len(d.Entries), Edited: d.Edited},
		})
		pending := s.pending[review.ID]
		pending.target, pending.workFacts = instance, sha256.Sum256([]byte(prompt))
		pending.expires = time.Now().Add(2 * time.Minute)
		s.pending[review.ID] = pending
		return review, nil
	case "worklog.export":
		d, err := j.day(key, hash, p.Date)
		if err != nil {
			return nil, err
		}
		path, err := mygo.Dialog.Save(mygo.SaveDialogOptions{Parent: mygo.CallerWindow(ctx), Title: "导出工作日志", DefaultPath: "工作日志-" + d.Date + ".md", CreateDirectories: true, Filters: []mygo.FileFilter{{Name: "Markdown", Extensions: []string{"md"}}}})
		if err != nil || path == "" {
			return map[string]bool{"saved": false}, err
		}
		if !strings.EqualFold(filepath.Ext(path), ".md") {
			return nil, errors.New("请用 .md 扩展名保存日志")
		}
		if err = check(); err != nil {
			return nil, err
		}
		if writeAppSettings(path, []byte(workMarkdown(d))) != nil {
			return nil, errors.New("无法保存 Markdown，请检查所选目录")
		}
		return map[string]bool{"saved": true}, nil
	}
	return nil, errors.New("未知的工作日志操作")
}

// GenerateWorklog consumes the same kind of per-window approval used for
// other plugin actions. No plugin-supplied method can confirm its own review.
func (s *PluginService) GenerateWorklog(ctx context.Context, token string) (string, error) {
	id, err := s.caller(ctx)
	if err != nil {
		return "", err
	}
	d, err := s.generateReviewedWorklog(ctx, id, token, s.app.generateWorkText)
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(d)
	return string(data), err
}

func (s *PluginService) generateReviewedWorklog(ctx context.Context, window int, token string, generate workGenerator) (workDay, error) {
	s.mu.Lock()
	p, err := s.takeLocked(window, token, worklogGenerate)
	f, ok := s.frames[p.target]
	s.mu.Unlock()
	if err != nil {
		return workDay{}, err
	}
	if !ok || f.scope != p.scope || f.key != p.key || f.hash != p.hash || !isPanelSurface(f.surface) || p.op.Worklog == nil {
		return workDay{}, errPluginChanged
	}
	return s.journal.generate(ctx, p.key, p.hash, p.op.Worklog.Date, p.op.Agent, p.op.Model, func(ctx context.Context, agent, model, prompt string) (string, error) {
		// New records arriving during review require a fresh user decision.
		if sha256.Sum256([]byte(prompt)) != p.workFacts {
			return "", errors.New("当天工作记录已更新，请重新确认生成")
		}
		return generate(context.WithValue(ctx, worklogEffort{}, p.op.Effort), agent, model, prompt)
	})
}

func workMarkdown(d workDay) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# %s 工作日志\n", d.Date)
	if d.Summary != "" {
		fmt.Fprintf(&b, "\n## AI 总结\n\n%s\n", d.Summary)
	}
	if d.Notes != "" {
		fmt.Fprintf(&b, "\n## 手写补充\n\n%s\n", d.Notes)
	}
	if len(d.Entries) > 0 {
		b.WriteString("\n## 工作记录\n\n")
	}
	names := map[string]string{"workbench": "工作台", "automation": "自动化", "orchestration": "编排"}
	states := map[string]string{
		"completed": "已完成", "failed": "失败", "dispatch_failed": "失败", "cancelled": "已取消", "continued": "跨日继续",
		"running": "进行中", "active": "进行中", "dispatching": "启动中", "starting": "启动中", "dispatched": "运行中",
		"waiting": "等待中", "queued": "排队中", "pending": "等待中", "paused": "暂停", "summarizing": "汇总中",
		"skipped_unavailable": "不可用", "skipped_precheck": "检查未通过", "skipped_needs_interactive_auth": "等待授权",
		"skipped": "已跳过", "skipped_missed": "已错过", "unconfirmed": "待确认", "blocked": "受阻",
	}
	escape := strings.NewReplacer("\\", "\\\\", "[", "\\[", "]", "\\]", "<", "&lt;", ">", "&gt;", "\n", " ")
	for _, e := range d.Entries {
		status := states[e.Status]
		if status == "" {
			status = e.Status
		}
		fmt.Fprintf(&b, "- %s · %s · %s · %s — %s\n", time.UnixMilli(e.At).Local().Format("15:04"), names[e.Kind], escape.Replace(e.Project), status, escape.Replace(e.Title))
		if e.Result != "" {
			fmt.Fprintf(&b, "  - %s\n", escape.Replace(e.Result))
		}
	}
	return b.String()
}
