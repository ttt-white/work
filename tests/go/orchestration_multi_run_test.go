package backend_test

import (
	"testing"
)

func TestOrchestrationCLIMultipleRuns(t *testing.T) {
	_, cli, _ := cliFixture(t)
	first := cliValue(t, cli("run-create", "from", "coordinator", "objective", "核对接口", "environment", "local"), "runId")
	second := cliValue(t, cli("run-create", "from", "coordinator", "objective", "检查文档"), "runId")
	if cli("run-current", "from", "coordinator")["runId"] != second {
		t.Fatal("default run changed")
	}
	cliValue(t, cli("task-create", "from", "coordinator", "run", first, "spec", "核实返回值"), "taskId")
	if rows := cli("task-list", "from", "coordinator")["tasks"].([]any); len(rows) != 0 {
		t.Fatal("explicit target changed default", rows)
	}
	if out := cli("task-create", "from", "other", "run", first, "spec", "无权调整"); out["error"] == nil {
		t.Fatal(out)
	}
	cliValue(t, cli("send", "from", "coordinator", "run", first, "subject", "请核对参数", "type", "escalation"), "id")
	cliValue(t, cli("send", "from", "coordinator", "subject", "正在阅读文档"), "id")
	out := cli("check", "from", "coordinator", "wait", "true", "types", "escalation", "timeout-ms", "800")
	rows, ok := out["messages"].([]any)
	if !ok || len(rows) != 1 || rows[0].(map[string]any)["runId"] != first {
		t.Fatal("old run did not wake owner", out)
	}
	if next := cli("check", "from", "coordinator"); len(next["messages"].([]any)) != 1 {
		t.Fatal("unrelated messages were consumed", next)
	}
	if next := cli("check", "from", "coordinator", "run", first); next["empty"] != true {
		t.Fatal("duplicate delivery", next)
	}
	if out := cli("run-use", "from", "coordinator", "id", first); out["runId"] != first {
		t.Fatal(out)
	}
	if out := cli("task-create", "from", "coordinator", "run", second, "spec", "已放弃运行"); out["error"] == nil {
		t.Fatal("run-use failed to release other runs", out)
	}
	if out := cli("run-use", "from", "other", "id", first); out["previousCoordinator"] == nil {
		t.Fatal(out)
	}
	if out := cli("task-create", "from", "coordinator", "run", first, "spec", "已被接管"); out["error"] == nil {
		t.Fatal("former owner changed run", out)
	}
}
