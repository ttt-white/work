//go:build !windows

package backend

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"mime"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"ttjl/work/internal/remote"
)

// Tests drive approval through a private temporary directory, never an HTTP
// endpoint. The model CLI and OS trash are isolated fixtures. The browser,
// crypto, gateway, relay, router, Git and terminal all run normally.
type mobileSiteResponse struct {
	http.ResponseWriter
	bytes *atomic.Int64
}

func (w mobileSiteResponse) Write(b []byte) (int, error) {
	n, err := w.ResponseWriter.Write(b)
	w.bytes.Add(int64(n))
	return n, err
}

type mobileFixture struct {
	*remoteRouter
	project                                   string
	dropReceipt, hideTasks, refuse, lateStage atomic.Bool
	starts                                    atomic.Int32
	legacy, benchmarkFull                     atomic.Bool
	approvals                                 atomic.Int32
	dropApprovalReceipt                       atomic.Bool
}

func (f *mobileFixture) Handle(ctx context.Context, peer, method string, body json.RawMessage) (any, error) {
	if f.legacy.Load() {
		switch method {
		case "mobileRuns", "watchTaskStates", "readTaskChanges", "selectWorkspace", "desktopChats", "readDesktopTurn", "controlDesktopTurn", "mobileSessionHistory", "mobileSessionDetail":
			return nil, errRemoteUnsupported
		}
	}
	if method == "selectWorkspace" && f.benchmarkFull.Load() {
		method = "workspace"
	}
	decision := method == "resolveTurnApproval"
	if method == "controlDesktopTurn" {
		var args []string
		decision = json.Unmarshal(body, &args) == nil && len(args) == 5 && args[4] != ""
	}
	if decision {
		f.approvals.Add(1)
	}
	if method == "catalog" {
		f.app.Models.mu.RLock()
		defer f.app.Models.mu.RUnlock()
		return Catalog{Models: f.app.Models.Models, Unavailable: []string{}}, nil
	}
	if method == "tasks" && f.hideTasks.Load() {
		return []RemoteTask{}, nil
	}
	if method == "commitChanges" && f.lateStage.Swap(false) {
		if err := os.WriteFile(filepath.Join(f.project, "late.txt"), []byte("unreviewed"), 0600); err != nil {
			return nil, err
		}
		if _, err := Git(ctx, f.project, "add", "late.txt"); err != nil {
			return nil, err
		}
	}
	if method == "startTurn" && f.refuse.Swap(false) {
		return nil, fmt.Errorf("主机拒绝此任务")
	}
	result, err := f.remoteRouter.Handle(ctx, peer, method, body)
	if decision && err == nil && f.dropApprovalReceipt.Swap(false) {
		return nil, remote.ErrUnknown
	}
	if method == "startTurn" && err == nil {
		f.starts.Add(1)
		if f.dropReceipt.Swap(false) {
			return nil, remote.ErrUnknown
		}
	}
	return result, err
}

type mobilePairing interface {
	Decide(string, bool) error
	Revoke(string) error
	Grant(string) (string, error)
}

func TestMobileBrowser(t *testing.T) {
	runMobileBrowser(t, nil)
}

func runMobileBrowser(t *testing.T, desktop func(*remote.Node) mobilePairing) {
	t.Helper()
	control := os.Getenv("WORK_MOBILE_BROWSER_FIXTURE")
	if control == "" {
		t.Skip("run tests/browser/mobile/mobile.test.mjs with the mobile site built")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Minute)
	defer cancel()
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	project := filepath.Join(base, "手机工作区")
	// Resolve MyGo SQLite from the normal runtime cache before isolating HOME.
	app := &AppService{Projects: &ProjectStore{File: filepath.Join(base, "projects.json"), Paths: []string{project}, Current: project}, Terminals: NewTerminalManager(), Models: &ModelCatalog{Models: []Model{{Agent: "claude", Value: "fixture", Label: "Claude · 验收", Default: true, Efforts: []string{"medium", "high"}, DefaultEffort: "medium"}}}}
	defer StopOrchestrations(app)
	if _, err := app.ListOrchestrations(); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", base)
	t.Setenv("CODEX_HOME", filepath.Join(base, ".codex"))
	t.Setenv("SHELL", "/bin/sh")
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("PATH", base+":/usr/bin:/bin:/usr/sbin:/sbin")
	write := func(path, text string) {
		t.Helper()
		if e := os.WriteFile(path, []byte(text), 0600); e != nil {
			t.Fatal(e)
		}
	}
	write(filepath.Join(base, "claude"), `#!/bin/sh
read -r line
case "$line" in
  *desktop-after-mobile*)
    printf '%s\n' '{"type":"result","subtype":"success","result":"电脑接续手机对话完成"}'
    exit 0;;
  *phone-follow-up*)
    printf '%s' "$line" > "$WORK_MOBILE_BROWSER_FIXTURE/phone-input"
    printf '%s\n' '{"type":"result","subtype":"success","result":"已收到手机追问"}'
    exit 0;;
  *desktop-review*)
    case "$line" in *desktop-review-empty*) ;; *) printf '%s\n' '{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"正在核对电脑上的修改。"}}}';; esac
    printf '%s\n' '{"type":"control_request","request_id":"review","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"echo desktop-review"},"tool_use_id":"cmd"}}'
    read -r decision
    case "$decision" in *'"behavior":"allow"'*) ;; *) exit 1;; esac
    printf '%s\n' '{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"电脑已完成审核。"}}}' '{"type":"result","subtype":"success"}'
    exit 0;;
  *mobile-approval*)
    case "$*" in *"--permission-mode default"*) ;; *) exit 1;; esac
    printf '%s\n' '{"type":"control_request","request_id":"p","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"echo mobile-review","path":"src/check.ts"},"tool_use_id":"cmd"}}'
    read -r decision
    case "$decision" in
      *'"behavior":"allow"'*)
        printf '%s\n' '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"edit","name":"Edit","input":{"file_path":"src/check.ts"}}]}}' '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"edit","content":"done"}]}}' '{"type":"result","subtype":"success","result":"操作已允许","modelUsage":{"fixture":{"inputTokens":123,"outputTokens":5,"contextWindow":4096}}}' ;;
      *) printf '%s\n' '{"type":"result","subtype":"success","result":"操作已拒绝"}' ;;
    esac
    exit 0;;
  *mobile-image*)
    case "$line" in *'"media_type":"image/jpeg"'*) ;; *) exit 1;; esac
    case "$*" in *"只做分析"*"--permission-mode dontAsk"*) ;; *) exit 1;; esac
    printf '%s\n' '{"type":"result","subtype":"success","result":"收到图片和计划模式"}'
    exit 0;;
esac
printf '%s\n' '{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"正在处理"}}}'
sleep 2
printf '%s\n' '{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"，已完成测试。"}}}' '{"type":"result","subtype":"success"}'
`)
	if err = os.Chmod(filepath.Join(base, "claude"), 0700); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(base, "另一个 项目")
	if err = os.Mkdir(other, 0700); err != nil {
		t.Fatal(err)
	}
	write(filepath.Join(other, "其他项目.txt"), "另一份文件\n")
	if err = os.MkdirAll(filepath.Join(project, "文档"), 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(project, "文档", "说明 文件.md")
	write(file, "原始内容\n")
	write(filepath.Join(project, "README.md"), "# Work\n\n~~~sh\nhello\n~~~\n\n![示例](https://example.invalid/pixel.png)\n\n<script>bad()</script>\n")
	write(filepath.Join(project, "行尾.txt"), "第一行\r\n😀定位命中\r\n第三行\r\n")
	for _, args := range [][]string{{"init", "-b", "main"}, {"config", "user.name", "Work Test"}, {"config", "user.email", "test@example.invalid"}, {"add", "."}, {"commit", "-m", "fixture"}} {
		if _, err = Git(ctx, project, args...); err != nil {
			t.Fatal(err)
		}
	}
	secret := rand.Text() + rand.Text()
	relay, err := remote.NewRelay(secret, 24, 2<<20)
	if err != nil {
		t.Fatal(err)
	}
	var live atomic.Pointer[remote.Relay]
	live.Store(relay)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if r := live.Load(); r != nil {
			r.ServeHTTP(w, req)
			return
		}
		http.Error(w, "offline", http.StatusServiceUnavailable)
	}))
	defer server.Close()
	defer func() {
		if r := live.Load(); r != nil {
			r.Close()
		}
	}()
	fp := sha256.Sum256(server.Certificate().Raw)
	route := remote.Route{Relay: "wss" + strings.TrimPrefix(server.URL, "https"), Pin: hex.EncodeToString(fp[:])}
	router := newRemoteRouter(app)
	trash := filepath.Join(base, "trash")
	if err = os.Mkdir(trash, 0700); err != nil {
		t.Fatal(err)
	}
	// Never send test files to the developer's real recycle bin.
	router.methods["applyGitChanges"] = func(ctx context.Context, root string, action GitChangeAction, version string) (Workspace, error) {
		return ApplyGitChanges(app, ctx, root, action, version, func(path string) error {
			return os.Rename(path, filepath.Join(trash, filepath.Base(path)))
		})
	}
	fixture := &mobileFixture{remoteRouter: router, project: project}
	host, err := remote.New(&memoryIdentity{}, fixture)
	if err != nil {
		t.Fatal(err)
	}
	defer host.Close()
	settings := remote.Settings{Enabled: true, Mode: "relay", Name: "办公室 Mac", Relay: route.Relay, Pin: route.Pin, Port: 48438}
	if err = host.Configure(settings, secret); err != nil {
		t.Fatal(err)
	}
	for !host.Status().RelayOnline {
		if ctx.Err() != nil {
			t.Fatal(ctx.Err())
		}
		time.Sleep(10 * time.Millisecond)
	}
	mux := http.NewServeMux()
	front := httptest.NewUnstartedServer(mux)
	origin := "https://" + front.Listener.Addr().String()
	gateway, err := remote.NewMobileGateway(origin, route, 12, 2<<20)
	if err != nil {
		t.Fatal(err)
	}
	mux.Handle(remote.MobilePath, gateway)
	var dropWASM atomic.Bool
	var requests, transfer atomic.Int64
	root := os.Getenv("WORK_MOBILE_TEST_SITE")
	if root == "" {
		root = "../../build/mobile/site"
	}
	encoding := os.Getenv("WORK_MOBILE_TEST_ENCODING")
	suffix := map[string]string{"br": ".br", "gzip": ".gz"}[encoding]
	site := http.StripPrefix("/mobile", http.FileServer(http.Dir(root)))
	mux.HandleFunc("/mobile/", func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, ".wasm") && dropWASM.Swap(false) {
			http.Error(w, "offline", http.StatusServiceUnavailable)
			return
		}
		// Exercise the same precompressed JS/CSS/WASM files distributed by
		// the deployment package. The normal benchmark uses identity encoding.
		ext := filepath.Ext(r.URL.Path)
		if suffix != "" && (ext == ".js" || ext == ".css" || ext == ".wasm") {
			if !strings.Contains(r.Header.Get("Accept-Encoding"), encoding) {
				http.Error(w, "test encoding not advertised", http.StatusNotAcceptable)
				return
			}
			w.Header().Set("Content-Type", mime.TypeByExtension(ext))
			w.Header().Set("Content-Encoding", encoding)
			w.Header().Set("Vary", "Accept-Encoding")
			r.URL.Path += suffix
		}
		requests.Add(1)
		site.ServeHTTP(mobileSiteResponse{w, &transfer}, r)
	})
	front.StartTLS()
	defer front.Close()
	emit := func(key, value string) {
		temp := filepath.Join(control, key+".tmp")
		write(temp, value)
		if e := os.Rename(temp, filepath.Join(control, key)); e != nil {
			t.Fatal(e)
		}
	}
	invite := func() {
		value, e := host.Invite()
		if e != nil {
			t.Fatal(e)
		}
		emit("invite", value)
	}
	var pairing mobilePairing = host
	if desktop != nil {
		pairing = desktop(host)
	}
	invite()
	git := func(args ...string) string {
		t.Helper()
		out, err := Git(ctx, project, args...)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	emit("otherProject", other)
	var desktopResult chan string
	var releaseThread func()
	var batchPaths []string
	paths := func(raw string) []string {
		names := strings.Split(strings.TrimSuffix(raw, "\x00"), "\x00")
		slices.Sort(names)
		return names
	}
	emit("url", origin+"/mobile/")
	for ctx.Err() == nil {
		path := filepath.Join(control, "action")
		data, e := os.ReadFile(path)
		if e != nil {
			time.Sleep(30 * time.Millisecond)
			continue
		}
		if e = os.Remove(path); e != nil {
			t.Fatal(e)
		}
		status := host.Status()
		switch string(data) {
		case "quit":
			return
		case "approve", "reject":
			if status.Pending == nil {
				emit("result", "waiting")
				continue
			}
			if e = pairing.Decide(status.Pending.Device.ID, string(data) == "approve"); e != nil {
				t.Fatal(e)
			}
			emit("result", status.Pending.Device.ID)
			continue
		case "revoke":
			for _, a := range status.Authorized {
				if e = pairing.Revoke(a.Device.ID); e != nil {
					t.Fatal(e)
				}
			}
		case "invite":
			invite()
		case "failNextWASM":
			dropWASM.Store(true)
		case "authorized":
			if len(status.Authorized) != 0 {
				t.Fatal("unexpected authorization")
			}
		case "legacy":
			fixture.legacy.Store(true)
		case "seedChatHistory":
			const thread = "01945678-1234-7000-9000-123456789012"
			file := filepath.Join(base, ".codex", "sessions", "mobile-test.jsonl")
			writeChatLog(t, file,
				Frame{"type": "session_meta", "payload": Frame{"id": thread, "cwd": project}},
				Frame{"type": "turn_context", "payload": Frame{"model": "fixture", "effort": "high"}},
				Frame{"type": "event_msg", "payload": Frame{"type": "user_message", "message": "历史里的 Codex 问题"}},
				Frame{"type": "event_msg", "payload": Frame{"type": "agent_message", "message": "Codex 的历史答复"}},
			)
			writeChatLog(t, filepath.Join(base, ".claude", "projects", "history.jsonl"),
				Frame{"type": "user", "cwd": project, "message": Frame{"content": "旧项目记录"}},
				Frame{"type": "assistant", "message": Frame{"model": "fixture", "content": "旧记录的最后一句"}},
			)
			writeChatLog(t, filepath.Join(base, ".claude", "projects", "foreign.jsonl"), Frame{"type": "user", "cwd": other, "message": Frame{"content": "别的项目的对话"}})
			app.Models.mu.Lock()
			app.Models.Models = append(app.Models.Models, Model{Agent: "codex", Value: "fixture", Label: "Codex · 验收", Efforts: []string{"medium", "high"}, DefaultEffort: "medium"})
			app.Models.mu.Unlock()
			response, _ := json.Marshal(Frame{"id": 2, "result": Frame{"thread": Frame{"id": thread, "cwd": project, "path": file}, "sandbox": "read-only", "approvalPolicy": "never"}})
			emit("codex-open", string(response))
			write(filepath.Join(base, "codex"), `#!/bin/sh
set -eu
IFS= read -r line
printf '%s\n' '{"id":1,"result":{}}'
IFS= read -r line
IFS= read -r line
printf '%s' "$line" > "$WORK_MOBILE_BROWSER_FIXTURE/codex-thread"
cat "$WORK_MOBILE_BROWSER_FIXTURE/codex-open"
echo
IFS= read -r line
printf '%s' "$line" > "$WORK_MOBILE_BROWSER_FIXTURE/codex-input"
printf '%s\n' '{"id":3,"result":{"turn":{"id":"t"}}}' '{"method":"item/completed","params":{"threadId":"01945678-1234-7000-9000-123456789012","turnId":"t","item":{"type":"agentMessage","id":"m","text":"已继续原线程"}}}' '{"method":"turn/completed","params":{"threadId":"01945678-1234-7000-9000-123456789012","turn":{"id":"t","status":"completed"}}}'
`)
			if err := os.Chmod(filepath.Join(base, "codex"), 0700); err != nil {
				t.Fatal(err)
			}
		case "changeChatLog":
			file := filepath.Join(base, ".claude", "projects", "history.jsonl")
			later := time.Now().Add(time.Second)
			if err := os.Chtimes(file, later, later); err != nil {
				t.Fatal(err)
			}
		case "lockChatThread":
			releaseThread, e = app.orchestration.acquireThread(ctx, "01945678-1234-7000-9000-123456789012")
			if e != nil {
				t.Fatal(e)
			}
		case "unlockChatThread":
			releaseThread()
		case "mobileContinuation":
			rows, err := json.Marshal(app.MobileChatContinuations(ctx, nil))
			if err != nil {
				t.Fatal(err)
			}
			emit("result", string(rows))
			continue
		case "desktopChat", "desktopFollowUp", "desktopLong", "desktopAfterMobile":
			result := make(chan string, 1)
			desktopResult = result
			req := TurnRequest{
				TabID: "local-tab", MessageID: "reply-1", Path: project, Branch: "main", Agent: "claude", Model: "fixture",
				Effort: "high", PermissionMode: permissionAsk, Prompt: "desktop-review", DisplayPrompt: "继续检查桌面修改",
				DisplayHistory: []SessionMessagePreview{{"user", "上次对话的问题"}, {"assistant", "先核对文件再运行检查。"}},
			}
			if string(data) == "desktopAfterMobile" {
				rows := app.MobileChatContinuations(ctx, nil)
				if len(rows) == 0 {
					t.Fatal("missing mobile continuation")
				}
				latest := rows[len(rows)-1]
				req.PreviousMessageID, req.MessageID = latest.MessageID, "desktop-after-mobile-answer"
				req.Prompt, req.DisplayPrompt = "desktop-after-mobile", "电脑接着提问"
				req.DisplayHistory = append(req.DisplayHistory, SessionMessagePreview{"user", latest.Prompt}, SessionMessagePreview{"assistant", "已收到手机追问"})
			} else if string(data) == "desktopFollowUp" {
				req.PreviousMessageID, req.MessageID = req.MessageID, "reply-2"
				req.DisplayHistory = append(req.DisplayHistory, SessionMessagePreview{"user", req.DisplayPrompt}, SessionMessagePreview{"assistant", "正在核对电脑上的修改。电脑已完成审核。"})
				req.DisplayPrompt = "在电脑发出下一轮问题"
			} else if string(data) == "desktopLong" {
				req.Prompt = "desktop-review-empty"
				req.DisplayPrompt = strings.Repeat("例子", 2000) + "请检查最后一句"
			}
			go func() {
				out, err := app.desktopChat(ctx, req, func(TurnUpdate) error { return nil })
				if err != nil {
					result <- err.Error()
				} else if out.Interrupted {
					result <- "interrupted"
				} else {
					result <- "completed"
				}
			}()
		case "desktopResult":
			select {
			case answer := <-desktopResult:
				emit("result", answer)
			case <-time.After(5 * time.Second):
				t.Fatal("desktop chat did not finish")
			}
			continue
		case "chat-enable", "chat-disable":
			if len(status.Authorized) != 1 {
				t.Fatal("expected paired test device")
			}
			service := &RemoteService{app: app, node: host}
			if _, err := service.MobileControl(ctx, status.Authorized[0].Device.ID, string(data)); err != nil {
				t.Fatal(err)
			}
		case "staticTraffic":
			emit("result", fmt.Sprintf("%d %d", requests.Load(), transfer.Load()))
			continue
		case "fullWorkspace":
			fixture.benchmarkFull.Store(true)
		case "lightWorkspace":
			fixture.benchmarkFull.Store(false)
		case "largeProject":
			folder := filepath.Join(project, "large")
			if err := os.Mkdir(folder, 0700); err != nil {
				t.Fatal(err)
			}
			for i := range 9997 {
				write(filepath.Join(folder, fmt.Sprintf("file-%05d.txt", i)), "mobile benchmark\n")
			}
			git("add", "-A")
			git("commit", "-m", "large project")
			if len(strings.Split(git("ls-files", "-z"), "\x00")) != 10001 {
				t.Fatal("unexpected project size")
			}
		case "dropApprovalReceipt":
			fixture.dropApprovalReceipt.Store(true)
		case "approvals":
			emit("result", fmt.Sprint(fixture.approvals.Load()))
			continue
		case "seedChanges":
			if len(status.Authorized) != 1 {
				t.Fatal("expected paired test device")
			}
			w := router.owner(ctx, status.Authorized[0].Device.ID)
			turn := &remoteTurn{owner: w, changed: make(chan struct{}), cancel: func() {}, task: RemoteTask{ID: "review-task-00001", Kind: "chat", Workspace: project, Branch: "main", Agent: "codex", Model: "fixture", Prompt: "审阅历史补丁", StartedAt: time.Now().UnixMilli()}}
			changeCtx := context.WithValue(ctx, remoteChangeKey{}, turn)
			for range maxTurnEvents + 2 {
				_ = turn.append(TurnUpdate{Delta: ""})
			}
			_ = turn.append(TurnUpdate{Delta: "已完成变更"})
			for range 2 {
				recordRemoteChange(changeCtx, "first", "src/main.ts", "modified", "@@ -1 +1 @@\n-old code\n+new code\n")
			}
			recordRemoteChange(changeCtx, "second", "src/path.ts", "added", "")
			recordRemoteChange(changeCtx, "third", "src/large.ts", "modified", strings.Repeat("+large patch line\n", maxTaskPatch/10))
			turn.task.Done = true
			close(turn.changed)
			w.mu.Lock()
			w.turns[turn.task.ID] = turn
			w.signalTasksLocked()
			w.mu.Unlock()
		case "reviewProject":
			git("branch", "baseline")
			write(filepath.Join(project, "README.md"), "review version\n")
			git("add", "README.md")
			git("commit", "-m", "review change")
			write(filepath.Join(project, "one.txt"), "one\n")
			write(filepath.Join(project, "two.txt"), "two\n")
			if err := os.Mkdir(filepath.Join(project, "long"), 0700); err != nil {
				t.Fatal(err)
			}
			for i := range 160 {
				write(filepath.Join(project, "long", fmt.Sprintf("row-%03d.txt", i)), "many-results\n")
			}
		case "localSelection":
			app.Projects.Mu.Lock()
			unchanged := app.Projects.Current == project
			app.Projects.Mu.Unlock()
			if !unchanged {
				t.Fatal("mobile changed the host window's project")
			}
		case "pauseRelay":
			if old := live.Swap(nil); old != nil {
				old.Close()
			}
		case "resumeRelay":
			next, e := remote.NewRelay(secret, 24, 2<<20)
			if e != nil {
				t.Fatal(e)
			}
			live.Store(next)
		case "dropReceipt":
			fixture.dropReceipt.Store(true)
		case "hideTasks":
			fixture.hideTasks.Store(true)
		case "showTasks":
			fixture.hideTasks.Store(false)
		case "refuse":
			fixture.refuse.Store(true)
		case "turnCount":
			emit("result", fmt.Sprint(fixture.starts.Load()))
			continue
		case "lateStage":
			fixture.lateStage.Store(true)
		case "editAfterDiff":
			write(file, "B 版本\n")
		case "stagedFiles":
			emit("result", git("diff", "--cached", "--name-only"))
			continue
		case "stageExternal":
			write(filepath.Join(project, "README.md"), "# edited elsewhere")
			if _, e := Git(ctx, project, "add", "README.md"); e != nil {
				t.Fatal(e)
			}
		case "commitExample":
			write(file, "补充手机配对步骤\n")
			git("add", "--", "文档/说明 文件.md")
			write(file, "仅在工作区的修改\n")
			write(filepath.Join(project, "未跟踪.txt"), "未跟踪内容\n")
			emit("generations", "")
			emit("mode", "success")
			// Keep the actual Git generator, stdin and cancellation path. Replace
			// only the external CLIs so the test never accesses an AI account.
			for _, agent := range []string{"claude", "codex", "pi"} {
				bin := filepath.Join(base, agent)
				write(bin, `#!/bin/sh
cd "$WORK_MOBILE_BROWSER_FIXTURE" || exit 1
cat > commit-prompt
mode=$(cat mode)
printf '%s\n' "$(basename "$0")" >> generations
case "$mode" in
  fail) exit 1 ;;
  block) exec sleep 30 ;;
  wait) while [ "$(cat mode)" = wait ]; do sleep 0.05; done ;;
esac
printf 'docs: 补充手机配对步骤\n\n说明如何在主机上确认配对。\n'
`)
				if err := os.Chmod(bin, 0700); err != nil {
					t.Fatal(err)
				}
			}
			app.Models.mu.Lock()
			app.Models.Models = []Model{{Agent: "antigravity", Value: "chat-only"}}
			app.Models.mu.Unlock()
		case "commitAgents":
			app.Models.mu.Lock()
			app.Models.Models = append(app.Models.Models, Model{Agent: "claude", Value: "fixture"}, Model{Agent: "codex", Value: "fixture"}, Model{Agent: "pi", Value: "fixture"})
			app.Models.mu.Unlock()
		case "batchEdits":
			for i := range 64 {
				write(filepath.Join(project, fmt.Sprintf("example-%02d.go", i)), "initial\n")
			}
			git("add", ".")
			git("commit", "-m", "before mobile batch")
			for i := range 63 {
				write(filepath.Join(project, fmt.Sprintf("example-%02d.go", i)), "changed\n")
			}
			if e := os.Remove(filepath.Join(project, "example-63.go")); e != nil {
				t.Fatal(e)
			}
			write(file, "磁盘编辑\n")
			write(filepath.Join(project, "新增 文件.txt"), "new file\n")
			write(filepath.Join(project, "[hello].txt"), "literal path\n")
			batchPaths = paths(git("diff", "--name-only", "-z") + git("ls-files", "--others", "--exclude-standard", "-z"))
			if len(batchPaths) != 67 || git("diff", "--cached", "--name-only") != "" {
				t.Fatal("unexpected initial batch or index")
			}
		case "batchLate":
			write(filepath.Join(project, "README.md"), "created after reading the list\n")
		case "batchOverlap":
			if !slices.Equal(paths(git("diff", "--cached", "--name-only", "-z")), batchPaths) || git("diff", "--name-only") != "README.md" {
				t.Fatal("staged files differ from the original 67 paths")
			}
			// Two long groups make it possible to fold a pinned header mid-scroll.
			for i := range 24 {
				write(filepath.Join(project, fmt.Sprintf("example-%02d.go", i)), "edited after staging\n")
			}
		case "batchPartial":
			// This fixture is reused to set up a later discard conflict. Only
			// the first call follows the unstage operation.
			if batchPaths != nil {
				if git("diff", "--cached", "--name-only") != "" {
					t.Fatal("unstage left changes in the index")
				}
				for i := range 24 {
					data, err := os.ReadFile(filepath.Join(project, fmt.Sprintf("example-%02d.go", i)))
					if err != nil || string(data) != "edited after staging\n" {
						t.Fatalf("unstage lost a later edit to example-%02d.go", i)
					}
				}
				batchPaths = nil
			}
			git("restore", "--worktree", "--", "README.md")
			write(file, "暂存版本\n")
			git("add", "--", "文档/说明 文件.md")
			write(file, "磁盘编辑\n")
		case "batchCheck":
			if git("diff", "--name-only") != "" || git("ls-files", "--others", "--exclude-standard") != "" || git("show", ":文档/说明 文件.md") != "暂存版本" {
				t.Fatal("worktree or staged contents did not match the reviewed batch")
			}
			for name, expected := range map[string]string{"新增 文件.txt": "new file\n", "[hello].txt": "literal path\n"} {
				if data, e := os.ReadFile(filepath.Join(trash, name)); e != nil || string(data) != expected {
					t.Fatalf("missing from temporary trash: %s", name)
				}
			}
		case "batchMerge":
			git("commit", "-m", "preserved staging")
			git("switch", "-c", "other")
			write(filepath.Join(project, "README.md"), "other branch\n")
			git("commit", "-am", "other change")
			git("switch", "main")
			write(filepath.Join(project, "README.md"), "main branch\n")
			git("commit", "-am", "main change")
			if _, e := Git(ctx, project, "merge", "--no-edit", "other"); e == nil || git("status", "--porcelain") != "UU README.md" {
				t.Fatal("expected a merge conflict in README.md")
			}
			write(filepath.Join(project, "example-00.go"), "unrelated edit\n")
		case "batchMergeCheck":
			if git("status", "--porcelain") != "UU README.md" || !strings.Contains(git("diff", "--", "README.md"), "<<<<<<<") {
				t.Fatal("bulk actions must preserve the unresolved conflict")
			}
		case "commitSubject":
			subject, e := Git(ctx, project, "log", "-1", "--pretty=%s")
			if e != nil {
				t.Fatal(e)
			}
			emit("result", strings.TrimSpace(subject))
			continue
		case "conflict":
			write(file, "电脑端已修改\n")
		case "savedCRLF":
			body, e := os.ReadFile(filepath.Join(project, "行尾.txt"))
			if e != nil {
				t.Fatal(e)
			}
			emit("result", string(body))
			continue
		case "saved":
			body, e := os.ReadFile(file)
			if e != nil {
				t.Fatal(e)
			}
			emit("result", string(body))
			continue
		case "grant":
			request, e := os.ReadFile(filepath.Join(control, "request"))
			if e != nil {
				t.Fatal(e)
			}
			grant, e := pairing.Grant(string(request))
			if e != nil {
				t.Fatal(e)
			}
			emit("grant", grant)
		default:
			t.Fatal("unknown test action")
		}
		emit("result", "ok")
	}
	t.Fatal(ctx.Err())
}
