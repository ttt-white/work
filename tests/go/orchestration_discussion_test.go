package backend_test

import (
	"crypto/rand"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"ttjl/work/internal/backend"
)

func TestOrchestrationDiscussionRequiresConfirmation(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "handoff", "核对接口")
	t.Cleanup(func() { backend.StopOrchestrations(s) })
	// An inherited terminal identity or a permission on the source tab must
	// never expose command tools or file writes to a planning invocation.
	t.Setenv("WORK_ORCHESTRATION_CAPABILITY", "outside-turn")
	t.Setenv("WORK_CLI_COMMAND", "outside-turn")
	t.Setenv("CHAT_ORCHESTRATION_CAPABILITY", "legacy-turn")
	t.Setenv("CHAT_CLI_COMMAND", "legacy-turn")
	file := filepath.Join(bin, "pi")
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	script := strings.Replace(string(data), " *只做规划*)", ` *对话式编排的只读规划阶段*)
    test -z "${WORK_ORCHESTRATION_CAPABILITY:-}" && test -z "${WORK_CLI_COMMAND:-}" || exit 12
    test -z "${CHAT_ORCHESTRATION_CAPABILITY:-}" && test -z "${CHAT_CLI_COMMAND:-}" || exit 12
    case "$*" in *work_orchestration*|*,write*|*,edit*|*,bash*) exit 13;; esac
    case "$line" in
      *请核查接口*) response='{"reply":"先核查接口，再报告差异。","goal":"核对接口","mode":"graph","prompts":["核对接口"],"dependencies":[[]],"assignments":[{"agent":"pi","allowEdits":true,"projectPath":"other"}]}' ;;
      *) response='{"reply":"这次希望我检查什么？"}' ;;
    esac ;;
 *只做规划*)`, 1)
	writePickerFixture(t, file, script)
	c.SourceTab = "source-chat"
	c.SourceMessage = "source-message"
	c.Autonomous = true
	c.Coordinator.AllowEdits = true
	c.Goal = ""
	c.Context = ""
	d := backend.OrchestrationDiscussion{Config: c, Branch: c.BaseBranch}
	var output strings.Builder
	emit := func(u backend.TurnUpdate) error { output.WriteString(u.Delta); return nil }
	res, err := backend.StreamOrchestrationDiscussion(s, t.Context(), d, emit)
	if err != nil || res.Proposal == nil || res.Proposal.Plan != nil || res.Proposal.PreviewID == "" {
		t.Fatal(res, err)
	}
	for _, part := range []string{"核对本机编排环境", "查看当前聊天的运行和收件箱", "检查工作区", "这次希望我检查什么"} {
		if !strings.Contains(output.String(), part) {
			t.Fatal(part, output.String())
		}
	}
	d.Config.PreviewID = res.Proposal.PreviewID
	d.Message = "请核查接口"
	next, err := backend.StreamOrchestrationDiscussion(s, t.Context(), d, emit)
	if err != nil || next.Proposal == nil || next.Proposal.Plan == nil || next.Proposal.PreviewID == d.Config.PreviewID || next.Proposal.Goal != "核对接口" {
		t.Fatal(next, err)
	}
	if _, err := backend.StreamOrchestrationDiscussion(s, t.Context(), d, emit); err == nil {
		t.Fatal("stale plan could be revised")
	}
	c.Goal = next.Proposal.Goal
	c.PreviewID = d.Config.PreviewID
	if _, err := s.StartOrchestration(t.Context(), c); err == nil {
		t.Fatal("superseded plan started")
	}
	c.PreviewID = next.Proposal.PreviewID
	other := c
	other.SourceTab = "other-chat"
	if _, err := s.StartOrchestration(t.Context(), other); err == nil {
		t.Fatal("another chat used the preview")
	}
	other = c
	other.SourceMessage = ""
	if _, err := s.StartOrchestration(t.Context(), other); err == nil {
		t.Fatal("no message for the source chat")
	}
	if rows, err := s.ListOrchestrations(); err != nil || len(rows) != 0 {
		t.Fatal("planning should never start work", rows, err)
	}
	r := startWorkers(t, s, c)
	if again := startWorkers(t, s, c); again.ID != r.ID {
		t.Fatal("repeated user confirmation dispatched twice")
	}
	other = c
	other.RequestID = rand.Text()
	if _, err := s.StartOrchestration(t.Context(), other); err == nil {
		t.Fatal("used preview twice")
	}
	r = checkWorkers(t, s, r.ID, func(r backend.OrchestrationRun) bool { return r.CompletedAt > 0 })
	if len(r.Dispatches) != 1 || r.Config.Coordinator.AllowEdits || r.Config.Tasks[0].AllowEdits || r.Status != "completed" {
		t.Fatal(r.Status, r.Config, r.Warning)
	}
}

func TestOrchestrationDiscussionBranchChange(t *testing.T) {
	s, c, _ := orchestrationFixture(t, "handoff", "检查")
	t.Cleanup(func() { backend.StopOrchestrations(s) })
	c.SourceTab = "source-chat"
	c.SourceMessage = "source-message"
	c.Autonomous = true
	d := backend.OrchestrationDiscussion{Config: c, Branch: c.BaseBranch, Message: "检查表单"}
	send := func(backend.TurnUpdate) error { return nil }
	result, err := backend.StreamOrchestrationDiscussion(s, t.Context(), d, send)
	if err != nil || result.Proposal == nil || result.Proposal.Plan == nil {
		t.Fatal(err, result)
	}
	if _, err := backend.Git(t.Context(), c.ProjectPath, "checkout", "-b", "changed-preview"); err != nil {
		t.Fatal(err)
	}
	c.PreviewID = result.Proposal.PreviewID
	if _, err := s.StartOrchestration(t.Context(), c); err == nil {
		t.Fatal("plan followed the workspace to another branch")
	}
	if _, err := backend.StreamOrchestrationDiscussion(s, t.Context(), d, send); err == nil {
		t.Fatal("stale workspace accepted")
	}
}
