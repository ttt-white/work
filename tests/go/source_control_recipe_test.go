package backend_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

func TestCommitMessageArguments(t *testing.T) {
	s := &backend.AppService{Models: &backend.ModelCatalog{Models: []backend.Model{
		{Agent: "pi", Value: "demo/mock", Default: true, DefaultEffort: "high"},
		{Agent: "claude", Value: "sonnet", Efforts: []string{"low", "high"}},
		{Agent: "codex", Value: "account-model", Default: true, Efforts: []string{"low", "medium"}},
	}}}
	for _, tc := range []struct {
		agent, raw   string
		want, absent []string
	}{
		{"pi", "", []string{"--print", "--no-session", "--no-tools"}, []string{"--model", "--thinking", "demo/mock"}},
		{"pi", `--model "provider/name with space" --thinking=high`, []string{"--model", "provider/name with space", "--thinking", "high"}, []string{"demo/mock"}},
		{"claude", "", []string{"--model", "sonnet", "--effort", "low"}, nil},
		{"claude", `--model opus --model sonnet --effort high --append-system-prompt 'in Chinese; $HOME'`, []string{"--model", "opus", "--effort", "high", "in Chinese; $HOME"}, []string{"sonnet", "low"}},
		{"codex", "", []string{"exec", "--ephemeral", "read-only", "--model", "account-model", "model_reasoning_effort=low"}, nil},
		{"codex", `-m "new-model" -cmodel_reasoning_effort=high --config 'model_verbosity="low"'`, []string{"-m", "new-model", "model_reasoning_effort=high", `model_verbosity="low"`}, []string{"--model", "account-model", "model_reasoning_effort=low"}},
		{"codex", `--config=model=local -c model_reasoning_effort=medium`, []string{"model=local", "model_reasoning_effort=medium"}, []string{"--model", "model_reasoning_effort=low"}},
	} {
		r := backend.CommitMessageRecipe{Agent: tc.agent, AgentArgs: tc.raw, Prompt: "{basePrompt}"}
		if err := s.ValidateCommitMessageRecipe(r); err != nil {
			t.Fatal(tc, err)
		}
		args, err := backend.CommitAgentArgs(s, r)
		if err != nil {
			t.Fatal(tc, err)
		}
		for _, v := range tc.want {
			if !slices.Contains(args, v) {
				t.Errorf("%s missing %q in %q", tc.raw, v, args)
			}
		}
		for _, v := range tc.absent {
			if slices.Contains(args, v) {
				t.Errorf("%s unexpected %q in %q", tc.raw, v, args)
			}
		}
	}
	for _, bad := range []backend.CommitMessageRecipe{
		{Agent: "other", Prompt: "x"}, {Agent: "pi", Prompt: "  "}, {Agent: "pi", Prompt: strings.Repeat("{stagedPatch}", 5)},
		{Agent: "codex", Prompt: "{basePrompt}", AgentArgs: "-c features.plugins=true"},
		{Agent: "codex", Prompt: "x", AgentArgs: "--sandbox workspace-write"}, {Agent: "pi", Prompt: "x", AgentArgs: "--extension fake"},
		{Agent: "pi", Prompt: "x", AgentArgs: "--model '\""}, {Agent: "pi", Prompt: "x", AgentArgs: "--model"},
		{Agent: "pi", Prompt: "x", AgentArgs: "--model bad\x00flag"}, {Agent: "pi", Prompt: "x", AgentArgs: "--model " + strings.Repeat("a", 8192)},
		{Agent: "claude", Prompt: "x", AgentArgs: "--tools write"},
	} {
		if err := s.ValidateCommitMessageRecipe(bad); err == nil {
			t.Errorf("unexpectedly accepted %q", bad)
		}
	}
	for _, tc := range []struct {
		input  string
		escape bool
		want   []string
	}{
		{`--model 'large model' --thinking "hi"gh '' 'a'"'"'b'`, true, []string{"--model", "large model", "--thinking", "high", "", "a'b"}},
		{`one\ token "a\"b"`, true, []string{"one token", `a"b`}},
		{`"C:\dir name\model"`, false, []string{`C:\dir name\model`}},
	} {
		got, err := backend.SplitCommitArguments(tc.input, tc.escape)
		if err != nil || !slices.Equal(got, tc.want) {
			t.Fatal(tc, got, err)
		}
	}
}

func TestStagedMessagePromptPreservesCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, _, err := backend.StagedMessagePrompt(ctx, t.TempDir(), "main", "{basePrompt}"); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context cancellation, got %v", err)
	}
}

func TestCommitMessageStagedPromptAndResult(t *testing.T) {
	s, root, run, write := testGitWorkspace(t)
	ctx := t.Context()
	write("demo.txt", "staged {branch} {basePrompt}\n")
	run("add", "demo.txt")
	write("demo.txt", "not staged")
	write("untracked.txt", "untracked")
	prompt, version, err := backend.StagedMessagePrompt(ctx, root, "main", "{basePrompt}\nIssue={linkedIssue} Branch={branch} Files={stagedFiles}")
	if err != nil || version == "" || !strings.Contains(prompt, "简体中文") || !strings.Contains(prompt, "+staged {branch} {basePrompt}") || strings.Contains(prompt, "not staged") || strings.Contains(prompt, "untracked") || !strings.Contains(prompt, "Issue= Branch=main Files=A\tdemo.txt") {
		t.Fatal(prompt, err)
	}
	if !strings.Contains(prompt, "feat: ") || !strings.Contains(prompt, "fix(git): ") {
		t.Fatal("missing commit title examples", prompt)
	}
	if _, _, err = backend.StagedMessagePrompt(ctx, root, "main", "{linkedIssue}"); err == nil {
		t.Fatal("empty expanded template")
	}
	if runtime.GOOS == "windows" {
		return
	}
	bin := t.TempDir()
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("HOME", t.TempDir())
	s.Models.Models = []backend.Model{{Agent: "pi", Value: "demo"}}
	script := `#!/bin/sh
printf '%s\n' "$@" > "$HOME/argv"
cat > "$HOME/prompt"
if [ -f "$HOME/block" ]; then exec sleep 30; fi
printf 'Generating...\n<think>hidden</think>\n' 
` + "printf '\x60\x60\x60text\\n- FIX(git)：修复测试。\\n说明修复原因\\n\x60\x60\x60\\n'\n"
	if err := os.WriteFile(filepath.Join(bin, "pi"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	read := func(name string) string {
		b, e := os.ReadFile(filepath.Join(os.Getenv("HOME"), name))
		if e != nil {
			t.Fatal(e)
		}
		return string(b)
	}
	recipe := backend.CommitMessageRecipe{Agent: "pi", AgentArgs: `--model 'two words' --thinking high`, Prompt: "{stagedPatch}"}
	text, err := s.GenerateCommitMessage(ctx, root, "main", recipe)
	if err != nil || text != "fix(git): 修复测试\n\n说明修复原因" || !strings.Contains(read("argv"), "--model\ntwo words\n--thinking\nhigh\n") || !strings.Contains(read("prompt"), "简体中文") || !strings.Contains(read("prompt"), "+staged") || strings.Contains(read("prompt"), "not staged") {
		t.Fatal(text, err)
	}
	if !strings.Contains(read("prompt"), "type(scope): ") || !strings.Contains(read("prompt"), "feat、fix") {
		t.Fatal("custom template omitted commit rules")
	}
	if err := os.WriteFile(filepath.Join(os.Getenv("HOME"), "block"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	stop, cancel := context.WithTimeout(ctx, 350*time.Millisecond)
	defer cancel()
	if _, err = s.GenerateCommitMessage(stop, root, "main", recipe); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal(err)
	}
	if run("show", ":demo.txt") != "staged {branch} {basePrompt}" || run("log", "-1", "--format=%s") != "initial" {
		t.Fatal("generation changed repository")
	}
}

func TestGitChineseOutputCorrection(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fixture")
	}
	s, _, _ := namingFixture(t)
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	writePickerFixture(t, filepath.Join(dir, "pi"), `#!/bin/sh
input=$(cat)
case "$input" in *简体中文*) ;; *) exit 3 ;; esac
case "$input" in
  *PATCH_MARKER*) echo 'Fix Git status' ;;
  *'Fix Git status'*'type(scope)'*) echo 'fix: 修复 Git 状态显示' ;;
  *'Fix Git status'*) echo '修复 Git 状态显示' ;;
  *MISSING_PREFIX*) echo '支持导出记录' ;;
  *'支持导出记录'*'type(scope)'*) echo 'feat: 支持导出记录' ;;
  *BAD_PREFIX*|*'update: 更新说明'*) echo 'update: 更新说明' ;;
  *) echo 'Still in English' ;;
esac
`)
	for purpose, want := range map[string]string{"提交信息": "fix: 修复 Git 状态显示", "分支名称": "修复 Git 状态显示"} {
		got, err := backend.RunGitGenerator(s, t.Context(), "pi", nil, "PATCH_MARKER", purpose)
		if err != nil || got != want {
			t.Fatal(purpose, got, err)
		}
		if result, err := backend.RunGitGenerator(s, t.Context(), "pi", nil, "错误语言", purpose); result != "" || err == nil || !strings.Contains(err.Error(), "中文") {
			t.Fatal(result, err)
		}
	}
	if got, err := backend.RunGitGenerator(s, t.Context(), "pi", nil, "MISSING_PREFIX", "提交信息"); err != nil || got != "feat: 支持导出记录" {
		t.Fatal(got, err)
	}
	if got, err := backend.RunGitGenerator(s, t.Context(), "pi", nil, "BAD_PREFIX", "提交信息"); got != "" || err == nil || !strings.Contains(err.Error(), "类型前缀") {
		t.Fatal(got, err)
	}
}

func TestGitChineseOutputLanguage(t *testing.T) {
	for _, body := range []string{
		"English title\n\n正文", "修复登录\n\nTry again", "Fix timeout",
		"fix(用户): Fix login timeout", "Update `中文.ts`",
		"修复登录\n\n- 保留草稿\n- Handle retries", "支持分支切换\n\nUpdate settings\n\n保留现有分支",
	} {
		if backend.ChineseGitText(body, "提交信息") {
			t.Fatalf("accepted foreign output %q", body)
		}
	}
	for _, text := range []string{
		"fix(ui): 修复 Git 侧栏\n\n避免重复打开 WebView",
		"feat(工作区)!: 支持 `@` 补全\n\n- 修复 `src/main.ts`\n- 运行以下命令\n  `pnpm typecheck`",
		"重构 ACP 启动流程", "修复终端输入\n\n兼容 Pi 1.10.0\n\n保留中文和 emoji",
	} {
		if !backend.ChineseGitText(text, "提交信息") {
			t.Fatalf("rejected Chinese with technical names %q", text)
		}
	}
	if backend.ChineseGitText("修复超时\n分支说明", "分支名称") || !backend.ChineseGitText("修复-API-超时", "分支名称") {
		t.Fatal("expected a single Chinese branch name")
	}
}
