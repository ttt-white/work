package backend

import (
	"crypto/rand"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
	"ttjl/work/internal/orchestration"
)

func buildOrchestrationTestCLI(t *testing.T, dir string) string {
	t.Helper()
	cli := filepath.Join(dir, appSlug)
	if runtime.GOOS == "windows" {
		cli += ".exe"
	}
	cmd := exec.CommandContext(t.Context(), "go", "build", "-o", cli, "../../cmd/work")
	if body, err := cmd.CombinedOutput(); err != nil {
		t.Fatal(err, string(body))
	}
	return cli
}

func TestOrchestrationCoordinatorUsesCLI(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX process fixture")
	}
	dir := t.TempDir()
	cli := buildOrchestrationTestCLI(t, dir)
	// The adapter speaks Pi RPC. Every mutation below is made by the real
	// CLI executable through the desktop's local listener, never a test hook.
	script := `#!/bin/sh
set -eu
read -r setup
echo '{"type":"response","command":"set_model","success":true}'
IFS= read -r line
echo '{"type":"agent_start"}'
run(){ "$WORK_CLI_COMMAND" orchestration "$@" --json; }
reject(){ if run "$@" >/dev/null 2>&1; then echo "$1" >> rejected; exit 3; fi; }
case "$line" in
  *本轮已获授权*)
    run run-current --environment local >> events
    run task-list --ready --brief >> events
    run worker-list >> events
    reject run-create --objective other
    reject check
    reject run-show --id run_other
    reject inbox --run run_other
    reject reset --all
    reject run-current --from fake
    reject worker-start --spec duplicate --agent pi --dispatch-capability fake
    if [ ! -f started ]; then
      printf '%s' "$WORK_ORCHESTRATION_CAPABILITY" > "$HOME/proof"
      touch started
      task=$(run task-list --ready --brief | grep -oE 'task_[a-zA-Z0-9]+' | head -1)
      run worker-start --task "$task" --retry-request cli-start >> events
      run worker-start --task "$task" --retry-request cli-start >> events
      reject worker-start --task "$task"
      run worker-start --agent pi --spec '复核材料' --allow-edits >> events
      gate=$(run gate-list --status pending | grep -oE 'gate_[a-zA-Z0-9]+' | head -1)
      reject gate-resolve --id "$gate" --resolution allow
      response='{"note":"已提交任务","tasks":[{"agent":"pi","prompt":"不要重复"}]}'
    elif [ ! -f replied ] && run inbox --pending-questions | grep -q 'msg_';then
      id=$(run inbox --pending-questions | grep -oE 'msg_[a-zA-Z0-9]+' | head -1)
      run reply --id "$id" --body '核对当前版本' >> events
      touch replied
      response='{"note":"已处理提问"}'
    elif echo "$line" | grep -q '请用中文对照原目标' && [ ! -f extended ];then
      touch extended
      newtask=$(run task-create --spec '确认最后结论' | grep -oE 'task_[a-zA-Z0-9]+' | head -1)
      run worker-start --task "$newtask" >> events
      response='{"summary":"过时的汇总"}'
    elif echo "$line" | grep -q '请用中文对照原目标';then
      response='{"summary":"整体核查完成"}'
    else response='{}'; fi;;
  *编排任务*)
    reject run-create --objective fake
    reject run-current --run wrong
    run task-update --note '核对中' >> events
    task=$(printf '%s' "$line"|grep -oE 'task_[a-zA-Z0-9]+'|tail -1)
    dispatch=$(printf '%s' "$line"|grep -oE 'dispatch_[a-zA-Z0-9]+'|tail -1)
    case "$line" in
      *根据上述答复*) run send --type worker_done --task-id "$task" --dispatch-id "$dispatch" --outcome succeeded --subject '已完成' --body '收到协调者答复' >> events;;
      *需要询问*) run ask --question '核对哪个版本' >> events;;
      *) run send --type worker_done --task-id "$task" --dispatch-id "$dispatch" --outcome succeeded --subject '已完成' --body '已核查' >> events;;
    esac
    response='已通过命令提交';;
  *) exit 1;;
esac
printf '%s\n' "$response" | sed 's/"/\\"/g;s/^/{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"/;s/$/"}}/'
echo '{"type":"agent_end"}'
`
	if err := os.WriteFile(filepath.Join(dir, "pi"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("HOME", dir)
	project := t.TempDir()
	s := &AppService{Projects: &ProjectStore{File: filepath.Join(dir, "projects.json"), Current: project, Paths: []string{project}}, Models: &ModelCatalog{Models: []Model{{Agent: "pi", Value: "demo/model", Default: true}}}}
	t.Cleanup(func() { StopOrchestrations(s) })
	stop, err := StartOrchestrationIPC(t.Context(), s)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(stop)
	s.orchestration.cliBinary = cli
	config := OrchestrationRequest{RequestID: rand.Text(), SourceTab: "source", Autonomous: true, ProjectPath: project, WorkspacePath: project, Mode: "graph", Goal: "核对版本", Coordinator: WorkerTask{Agent: "pi"}, Tasks: []WorkerTask{{Agent: "pi", Prompt: "需要询问"}}}
	r, err := s.StartOrchestration(t.Context(), config)
	if err != nil {
		t.Fatal(err)
	}
	approved := false
	for deadline := time.Now().Add(12 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		r, err = s.ReadOrchestration(r.ID)
		if err != nil {
			t.Fatal(err)
		}
		if len(r.Gates) == 1 && !approved {
			if r.Gates[0].Kind != "scope" || r.Workers[1].StartedAt != 0 || !r.Gates[0].Proposal.AllowEdits {
				t.Fatal("unexpected start before confirmation", r.Gates)
			}
			if err = s.ResolveOrchestrationGate(t.Context(), r.ID, r.Gates[0].ID, "allow"); err != nil {
				t.Fatal(err)
			}
			approved = true
		}
		if r.CompletedAt != 0 {
			break
		}
	}
	data, _ := os.ReadFile(filepath.Join(project, "events"))
	if !approved || r.Status != "completed" || r.Summary != "整体核查完成" || len(r.Workers) != 3 || len(r.Dispatches) != 3 || r.Workers[0].Output != "收到协调者答复" || r.Workers[0].Exchanges[0].By != "coordinator" {
		t.Fatalf("status=%s summary=%s workers=%+v warning=%s events=%s", r.Status, r.Summary, r.Workers, r.Warning, data)
	}
	var starts, reports, replied, blocked int
	for _, entry := range r.CommandLog {
		switch {
		case entry.Role == "coordinator" && entry.Name == "worker-start":
			if entry.DispatchID == "" || entry.TaskID == "" {
				t.Fatal(entry)
			}
			starts++
			if entry.Blocked {
				blocked++
			}
		case entry.Role == "coordinator" && entry.Name == "reply":
			replied++
		case entry.Role == "worker" && entry.Name == "send --type worker_done":
			reports++
		}
	}
	if starts != 3 || reports != 3 || replied != 1 || blocked != 1 {
		t.Fatal(r.CommandLog)
	}
	old, err := os.ReadFile(filepath.Join(dir, "proof"))
	if err != nil || len(old) == 0 {
		t.Fatal(err)
	}
	if _, err := s.handleCommand(t.Context(), orchestration.Command{ID: rand.Text(), Name: "run-current", Capability: string(old)}); err == nil {
		t.Fatal("stale coordinator was accepted")
	}
	if denied, err := os.ReadFile(filepath.Join(project, "rejected")); err == nil {
		t.Fatalf("accepted command %s", denied)
	}
	raw, _ := json.Marshal(r)
	if strings.Contains(string(raw), string(old)) || strings.Contains(string(raw), "不要重复") {
		t.Fatal("credential persisted or command replayed")
	}
	events, err := s.OrchestrationEvents(0)
	if err != nil || !slices.ContainsFunc(events, func(e orchestration.Event) bool { return e.Kind == "worker-start" }) {
		t.Fatal(events, err)
	}
}
