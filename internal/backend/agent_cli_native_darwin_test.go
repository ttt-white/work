//go:build roadmap_native && !plugin_native && darwin

package backend

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// Use real npm but never a login shell, inherited npm settings or an existing
// installation. The prefix, npm config, cache and profile belong to the test.
func isolatedNativeNPM(t *testing.T) (string, string, string) {
	t.Helper()
	if os.Getenv("WORK_TEST_ISOLATED_NPM") != "1" || os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires WORK_TEST_ISOLATED_NPM=1 and WORK_AUDIT_DIST")
	}
	resolve := func(name string) string {
		t.Helper()
		target, err := exec.LookPath(name)
		if err != nil {
			t.Fatal(err)
		}
		target, err = filepath.EvalSymlinks(target)
		if err != nil || !filepath.IsAbs(target) {
			t.Fatal("unexpected executable", name, err)
		}
		return target
	}
	node, npm := resolve("node"), resolve("npm")
	npmDir := filepath.Dir(filepath.Dir(npm))
	if filepath.Base(npmDir) != "npm" || filepath.Base(npm) != "npm-cli.js" {
		t.Fatal("requires standard Node.js npm")
	}
	tmp, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) || home == "/" || strings.HasPrefix(tmp, home+"/") {
		t.Fatal("requires separate temporary directory")
	}
	path := func(name string) string { return filepath.Join(tmp, name) }
	// Copy npm itself to avoid granting read access to the user's NVM tree.
	if err := exec.Command("/bin/cp", "-R", npmDir, path("npm")).Run(); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"empty.npmrc", "global.npmrc"} {
		if err := os.WriteFile(path(name), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	profile := fmt.Sprintf("(version 1)(allow default)(deny file-read-data (subpath %q))(allow file-read* (literal %q))(deny file-write*)(allow file-write* (subpath %q)(literal \"/dev/null\"))", home, node, tmp)
	return node, tmp, profile
}

func isolatedNativeNPMEnv(tmp, registry string) []string {
	path := func(name string) string { return filepath.Join(tmp, name) }
	return []string{"PATH=/usr/bin:/bin", "TMPDIR=" + tmp, "npm_config_prefix=" + path("prefix"), "npm_config_cache=" + path("cache"),
		"npm_config_userconfig=" + path("empty.npmrc"), "npm_config_globalconfig=" + path("global.npmrc"), "npm_config_registry=" + registry,
		"npm_config_ignore_scripts=true", "npm_config_fetch_retries=1", "npm_config_fetch_retry_mintimeout=250", "npm_config_fetch_timeout=45000", "npm_config_audit=false", "npm_config_fund=false", "npm_config_update_notifier=false"}
}

// Real Pi self-update with the documented, profile-local selfUpdateCommand.
// Work can only invoke the private launcher; npm writes into the test prefix.
func TestNativePiSelfUpdate(t *testing.T) {
	node, tmp, profile := isolatedNativeNPM(t)
	path := func(name string) string { return filepath.Join(tmp, name) }
	const old = "1.11.0"
	const pkg = "@earendil-works/pi-coding-agent"
	const registry = "https://registry.npmjs.org/"
	env := isolatedNativeNPMEnv(tmp, registry)
	ctx, stop := context.WithTimeout(t.Context(), 8*time.Minute)
	defer stop()
	npm := path("npm/bin/npm-cli.js")
	install := exec.CommandContext(ctx, "/usr/bin/sandbox-exec", "-p", profile, node, npm, "install", "-g", pkg+"@"+old)
	install.Dir = tmp
	install.Env = env
	if logs, err := install.CombinedOutput(); err != nil {
		t.Fatalf("private Pi install: %v: %s", err, logs[max(0, len(logs)-500):])
	}
	settings, err := json.Marshal(Frame{"selfUpdateCommand": []string{node, npm, "install", "-g", pkg + "@{version}"}})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Mkdir(path("pi-profile"), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path("pi-profile/settings.json"), settings, 0600); err != nil {
		t.Fatal(err)
	}
	env = append(env, "PI_CODING_AGENT_DIR="+path("pi-profile"), "PI_SKIP_VERSION_CHECK=1")
	encoded, err := json.Marshal(env)
	if err != nil {
		t.Fatal(err)
	}
	var misses atomic.Int32
	unavailable := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		misses.Add(1)
		http.NotFound(w, r)
	}))
	t.Cleanup(unavailable.Close)
	nativeOfflineCLI(t, "pi", fmt.Sprintf(`
import os,sys
os.chdir(%q)
args=sys.argv[1:]
assert args in [['--version'],['update','--self']]
env=dict(v.split('=',1) for v in %s)
policy=%q
if args==['--version']:
    policy+='(deny network*)'
else:
    if not os.path.exists('updater.log'):
        env['npm_config_registry']=%q
    output=os.open('updater.log',os.O_CREAT|os.O_WRONLY|os.O_APPEND,0o600)
    os.dup2(output,1)
    os.dup2(output,2)
os.execve('/usr/bin/sandbox-exec',['sandbox-exec','-p',policy,%q,%q]+args,env)
`, tmp, encoded, profile, unavailable.URL+"/", node, path("prefix/bin/pi")))
	before := inspectCLI(ctx, "pi", tmp, true)
	if before.Version != old || before.UpdateCommand != "pi update --self" || before.Manual || !before.UpdateAvailable {
		t.Fatalf("expected Pi update for %s, version=%q latest=%q method=%s", old, before.Version, before.Latest, before.InstallMethod)
	}
	t.Logf("isolated Pi: %s, npm offers %s", before.Version, before.Latest)
	t.Cleanup(func() {
		if t.Failed() {
			if logs, err := os.ReadFile(path("updater.log")); err == nil {
				t.Logf("last update output: %s", logs[max(0, len(logs)-540):])
			}
		}
	})
	var count atomic.Int32
	fixture := func(c context.Context, call mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		switch call.Method {
		case "AppService.CheckAgentCLIs":
			return nativeCLIInventory(inspectCLI(c, "pi", tmp, true)), nil
		case "AppService.UpdateAgentCLI":
			if call.Args[0] != "pi" || call.Args[1] != old || call.Args[2] != before.UpdateTarget || agentCommand(c, "pi", tmp).Path != before.Path || count.Add(1) > 2 {
				return nil, errors.New("unexpected Pi update target")
			}
		}
		return next(c)
	}
	_, run := offlineWorkWindow(t, func(call mygo.CallInfo) bool { return call.Method == "AppService.UpdateAgentCLI" }, fixture)
	run(fmt.Sprintf(`
 (await wait(()=>$('[data-app-rail-item="account"]'))).click();
 (await wait(()=>$('[data-settings-nav="agents"]'))).click();
 (await wait(()=>$('button[aria-label="刷新安装状态、版本和模型"]:not(:disabled)'))).click();
 const row=()=>$('[data-agent-settings="pi"]');const update=()=>row()?.querySelector('[aria-label="更新 Pi"]:not(:disabled)');
 (await wait(()=>row()?.textContent.includes(%q)&&update(),22000)).click();
 await wait(()=>row()?.textContent.includes('更新失败')&&update()?.textContent.includes('重试'),120000);`, old+" → "+before.Latest))
	if misses.Load() == 0 || count.Load() != 1 || readCLI(ctx, "pi", tmp).Version != old {
		t.Fatal("expected a failed npm request with the original Pi still installed")
	}
	t.Log("Pi update --self received npm 404; original version retained and Work offered retry")
	run(fmt.Sprintf(`
 const row=()=>$('[data-agent-settings="pi"]');const update=()=>row()?.querySelector('[aria-label="更新 Pi"]:not(:disabled)');
 update().click();
 await wait(()=>!row().textContent.includes('更新失败') || !update());
 await wait(()=>{const text=row()?.textContent||'';if(/更新失败|未检测到版本变化|无法确认 CLI 版本/.test(text))throw Error(text);return text.includes(%q)&&!text.includes(%q)&&!update()},240000);
 (await wait(()=>$('button[aria-label="刷新安装状态、版本和模型"]:not(:disabled)'))).click();
 await wait(()=>row().querySelector('[title="已是最新版本"]')&&!update(),20000);`, before.Latest, old))
	after := readCLI(ctx, "pi", tmp)
	info, err := os.ReadFile(path("prefix/lib/node_modules/" + pkg + "/package.json"))
	var manifest struct{ Name, Version string }
	if err != nil || json.Unmarshal(info, &manifest) != nil || manifest.Name != pkg || manifest.Version != before.Latest || count.Load() != 2 || after.Version != before.Latest {
		t.Fatalf("package=%q CLI=%q expected=%q", manifest.Version, after.Version, before.Latest)
	}
	t.Logf("Work retried real pi update --self; npm package and CLI now report %s", after.Version)
}

func TestNativeCLIInstallRetry(t *testing.T) {
	node, tmp, profile := isolatedNativeNPM(t)
	method, err := installMethodFor("dsh", "npm", "darwin")
	if err != nil || method.Command != "npm install -g @deepseek-ai/dsh@latest" {
		t.Fatal("unexpected installation registry", err)
	}
	path := func(name string) string { return filepath.Join(tmp, name) }
	// The new package can only answer --version. No inherited credentials,
	// network or fallback to a pre-existing dsh.
	quote := ShellSingleQuote
	entry := path("prefix/bin/dsh")
	probe := "#!/bin/sh\nexec /usr/bin/env -i PATH=/usr/bin:/bin TMPDIR=" + quote(tmp) + " DSH_HOME=" + quote(path("dsh-profile")) + " /usr/bin/sandbox-exec -p " + quote(profile+"(deny network*)") + " " + quote(node) + " " + quote(entry) + " --version\n"
	if err := os.WriteFile(path("probe"), []byte(probe), 0700); err != nil {
		t.Fatal(err)
	}
	old := agentSpecs
	agentSpecs = append([]agentSpec(nil), old...)
	t.Cleanup(func() { agentSpecs = old })
	for idx := range agentSpecs {
		if agentSpecs[idx].ID == "dsh" {
			agentSpecs[idx].CLI = path("probe")
			agentSpecs[idx].Aliases = nil
		}
	}
	if terminalBinary(t.Context(), "dsh", tmp) != path("probe") {
		t.Fatal("unexpected CLI probe")
	}
	var misses, attempts atomic.Int32
	unavailable := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { misses.Add(1); http.NotFound(w, r) }))
	t.Cleanup(unavailable.Close)
	s := nativeRoadmap
	ctx, cancel := context.WithTimeout(t.Context(), 9*time.Minute)
	t.Cleanup(func() {
		if t.Failed() {
			logs, _ := filepath.Glob(path("cache/_logs/*.log"))
			if len(logs) > 1 {
				data, _ := os.ReadFile(logs[len(logs)-1])
				lines := strings.Split(string(data), "\n")
				for _, line := range lines[max(0, len(lines)-24):] {
					if strings.Contains(line, " error ") {
						t.Log(line[:min(220, len(line))])
					}
				}
			}
		}
	})
	t.Cleanup(cleanNativeInstaller)
	t.Cleanup(cancel)
	fixture := func(c context.Context, call mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		switch call.Method {
		case "AppService.CheckAgentCLIs":
			row := AgentCLI{Agent: "dsh"}
			if current, e := s.GetAgentCLIInstallation(c, ""); e == nil && current.Phase == "succeeded" && current.CLI != nil {
				row = *current.CLI
				row.Path = entry
				cliRelease(&row, tmp)
			}
			return nativeCLIInventory(row), nil
		case "AppService.InstallAgentCLI":
			if call.Args[0] != "dsh" || call.Args[1] != "npm" || !s.cliUpdate.TryLock() {
				return nil, errors.New("unexpected installer")
			}
			registry := "https://registry.npmjs.org/"
			if attempts.Add(1) == 1 {
				registry = unavailable.URL + "/"
			}
			args := append([]string{"-p", profile, node, path("npm/bin/npm-cli.js")}, strings.Fields(method.Command)[1:]...)
			cmd := exec.CommandContext(ctx, "/usr/bin/sandbox-exec", args...)
			cmd.Dir = tmp
			cmd.Env = isolatedNativeNPMEnv(tmp, registry)
			return s.startCLIInstallation(c, "dsh", method, tmp, cmd)
		default:
			return next(c)
		}
	}
	_, run := offlineWorkWindow(t, func(call mygo.CallInfo) bool {
		switch call.Method {
		case "AppService.GetAgentCLIInstallation", "AppService.CancelAgentCLIInstallation", "AppService.TerminalAttach", "AppService.TerminalResize":
			return true
		}
		return false
	}, fixture)
	run(`
    (await wait(()=>$('[data-app-rail-item="account"]'))).click();
    (await wait(()=>$('[data-settings-nav="agents"]'))).click();
    (await wait(()=>$('button[aria-label="刷新安装状态、版本和模型"]:not(:disabled)'))).click();
    (await wait(()=>$('[data-agent-settings="dsh"] button[aria-label^="安装 "]:not(:disabled)'))).click();
    await wait(()=>$('[role="progressbar"][aria-label$="安装进度"]'));
    await wait(()=>$('[aria-label="安装日志终端"] .xterm'));
    await wait(()=>$('[aria-valuetext="安装未完成"]'));
    window.firstInstall=await mygo.call('AppService.GetAgentCLIInstallation','');
    if(firstInstall.phase!=='failed'||!firstInstall.problem) throw Error('missing failed installation');`)
	if misses.Load() == 0 {
		t.Fatal("no registry request")
	}
	t.Log("Window observed real npm 404, failed status and installation terminal")
	run(`
    const button=name=>[...document.querySelectorAll('[role="dialog"] button')].find(b=>b.textContent.trim()===name);
    (await wait(()=>button('重试安装'))).click();
    await wait(()=>$('[role="progressbar"][aria-label$="安装进度"]'));
    await wait(()=>$('[aria-valuetext="安装成功"],[aria-valuetext="安装未完成"]'),550000);
    const result=await mygo.call('AppService.GetAgentCLIInstallation','');
    if(result.phase!=='succeeded'||result.id===firstInstall.id||!result.cli?.version)throw Error('retry failed: '+result.problem+' '+$('[aria-label="安装日志终端"]').innerText.slice(-450));
    (await wait(()=>button('完成'))).click();
    await wait(()=>$('[data-agent-settings="dsh"]').textContent.includes(result.cli.version));`)
	if attempts.Load() != 2 {
		t.Fatal("wrong number of installation requests")
	}
	real, err := filepath.EvalSymlinks(entry)
	if err != nil || !strings.HasPrefix(real, path("prefix/lib/node_modules/@deepseek-ai/dsh")+"/") {
		t.Fatal("wrong npm installation owner", err)
	}
	row := readCLI(t.Context(), "dsh", tmp)
	if row.Version == "" {
		t.Fatal("CLI unreadable after installation")
	}
	row.Path = entry
	source := cliRelease(&row, tmp)
	if row.InstallMethod != "npm" || !row.Manual || row.UpdateCommand != method.UpdateCommand || source.url != "https://registry.npmjs.org/@deepseek-ai%2fdsh/latest" {
		t.Fatal("wrong manual update route")
	}
	t.Logf("Retried against public npm: isolated DSH %s detected, explicit manual npm upgrade route verified", row.Version)
}

// A blocked PTY lets us test disconnection, terminal input and cancellation
// without consulting a package manager, shell profile or external registry.
func TestNativeCLIInstallCancel(t *testing.T) {
	if os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires WORK_AUDIT_DIST")
	}
	dir := t.TempDir()
	method, err := installMethodFor("dsh", "npm", "darwin")
	if err != nil {
		t.Fatal(err)
	}
	s := nativeRoadmap
	t.Cleanup(cleanNativeInstaller)
	var attempts, attaches, polls atomic.Int32
	fixture := func(c context.Context, call mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		switch call.Method {
		case "AppService.CheckAgentCLIs":
			return nativeCLIInventory(AgentCLI{Agent: "dsh"}), nil
		case "AppService.InstallAgentCLI":
			if call.Args[0] != "dsh" || call.Args[1] != "npm" || !s.cliUpdate.TryLock() {
				return nil, errors.New("unexpected installer")
			}
			attempts.Add(1)
			cmd := exec.CommandContext(t.Context(), "/bin/sh", "-c", `echo 'Ready for input'; read -r value || exit 1; echo "Received: $value"; [ "$value" = ok ] && : > receipt; read -r stop; exit 1`)
			cmd.Dir, cmd.Env = dir, []string{"PATH=/usr/bin:/bin"}
			return s.startCLIInstallation(c, "dsh", method, dir, cmd)
		case "AppService.TerminalAttach":
			if attaches.Add(1) == 1 {
				return nil, errors.New("attachment interrupted")
			}
		case "AppService.GetAgentCLIInstallation":
			if call.Args[0] != "" && polls.Add(1) == 1 {
				return nil, errors.New("poll interrupted")
			}
		}
		return next(c)
	}
	_, run := offlineWorkWindow(t, func(call mygo.CallInfo) bool {
		switch call.Method {
		case "AppService.GetAgentCLIInstallation", "AppService.CancelAgentCLIInstallation", "AppService.TerminalAttach", "AppService.TerminalResize", "AppService.TerminalWrite":
			return true
		}
		return false
	}, fixture)
	run(`
    (await wait(()=>$('[data-app-rail-item="account"]'))).click();
    (await wait(()=>$('[data-settings-nav="agents"]'))).click();
    (await wait(()=>$('button[aria-label="刷新安装状态、版本和模型"]:not(:disabled)'))).click();
    (await wait(()=>$('[data-agent-settings="dsh"] button[aria-label^="安装 "]:not(:disabled)'))).click();
    const button=name=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===name);
    (await wait(()=>button('重新连接日志'))).click();
    await wait(()=>document.body.innerText.includes('暂时无法读取进度'));
    await wait(()=>!document.body.innerText.includes('暂时无法读取进度'));
    (await wait(()=>button('收起进度'))).click();
    await wait(()=>!$('[role="dialog"]'));
    if(!$('[data-agent-settings="pi"] button[aria-label^="安装 "]:disabled')) throw Error('second installer was not locked');
    (await wait(()=>button('查看安装进度'))).click();
    const terminal=await wait(()=>$('[aria-label="安装日志终端"] .xterm-helper-textarea'));
    const data=new DataTransfer();data.setData('text/plain','ok\n');
    terminal.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
    `)
	deadline := time.Now().Add(3 * time.Second)
	for {
		if _, err := os.Stat(filepath.Join(dir, "receipt")); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("input did not reach the PTY")
		}
		time.Sleep(25 * time.Millisecond)
	}
	run(`
    const button=name=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===name);
    (await wait(()=>button('停止安装'))).click();
    await wait(()=>$('[aria-valuetext="安装已停止"]'));
    (await wait(()=>button('完成'))).click();
    await wait(()=>!$('[role="dialog"]'));
    (await wait(()=>button('查看安装日志'))).click();
    await wait(()=>$('[aria-label="安装日志终端"] .xterm') && button('重试安装'));`)
	if attempts.Load() != 1 || attaches.Load() < 4 || polls.Load() < 2 {
		t.Fatal("unexpected installation or reconnect count", attempts.Load(), attaches.Load(), polls.Load())
	}
	s.cliInstall.mu.Lock()
	session, status := s.cliInstall.session, s.cliInstall.status
	s.cliInstall.mu.Unlock()
	if session == nil || status.Phase != "cancelled" {
		t.Fatal("missing stopped installer")
	}
	_, initial, _, closed := session.Subscribe()
	decoded, _ := base64.StdEncoding.DecodeString(initial)
	if !closed || !strings.Contains(string(decoded), "Received: ok") {
		t.Fatal("terminal not closed or output not retained")
	}
	t.Log("Failed log connection and poll recovered, input reached PTY, cancel stopped process, retained log reopened")
}

func cleanNativeInstaller() {
	s := nativeRoadmap
	s.cliInstall.mu.Lock()
	session := s.cliInstall.session
	s.cliInstall.mu.Unlock()
	if session != nil {
		session.closePTY()
		<-session.processExited
	}
	s.cliUpdate.Lock()
	defer s.cliUpdate.Unlock()
	s.cliInstall.mu.Lock()
	s.cliInstall.session = nil
	s.cliInstall.status = AgentCLIInstallation{}
	s.cliInstall.mu.Unlock()
	if session != nil {
		s.Terminals.Mu.Lock()
		delete(s.Terminals.Sessions, session.ID)
		s.Terminals.Mu.Unlock()
	}
}

func nativeCLIInventory(active AgentCLI) []AgentCLI {
	rows := make([]AgentCLI, len(cliAgents))
	for i, id := range cliAgents {
		rows[i].Agent = id
		if id == active.Agent {
			rows[i] = active
		}
	}
	return rows
}

// Exercise the updater with a disposable, self-replacing command. No user's
// CLI, profile, registry or real release feed participates in this test.
func TestNativeCLIUpdateRoute(t *testing.T) {
	if os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires WORK_AUDIT_DIST")
	}
	dir := t.TempDir()
	pi := filepath.Join(dir, "pi")
	write := func(file, body string) {
		t.Helper()
		if err := os.WriteFile(file, []byte("#!/bin/sh\ncd "+ShellSingleQuote(dir)+" || exit 1\n"+body), 0700); err != nil {
			t.Fatal(err)
		}
	}
	const original = `[ "$*" = --version ] || exit 1
echo 1.9.1`
	write(filepath.Join(dir, "original"), original)
	write(filepath.Join(dir, "external"), `case "$*" in
        --version) echo 1.9.2 ;;
        'update --self') : > dispatched; exit 1 ;;
        *) exit 2 ;;
    esac`)
	if err := os.Symlink("original", pi); err != nil {
		t.Fatal(err)
	}
	write(filepath.Join(dir, "replacement"), `case "$*" in
        --version) echo 1.9.1 ;;
        'update --self')
            if [ ! -f failed ]; then : > failed; exit 1; fi
            exec /bin/mv next pi ;;
        *) exit 2 ;;
    esac`)
	write(filepath.Join(dir, "next"), `[ "$*" = --version ] || exit 1
echo 1.9.2`)
	t.Setenv("PATH", dir+":/usr/bin:/bin")
	t.Setenv("BASH_ENV", "")
	t.Setenv("ENV", "")
	if agentCommand(t.Context(), "pi", dir).Path != pi || readCLI(t.Context(), "pi", dir).UpdateCommand != "pi update --self" {
		t.Fatal("unexpected CLI selection")
	}
	previous := cliReleaseClient
	t.Cleanup(func() { cliReleaseClient = previous })
	var replaceDuringCheck, withdrawn atomic.Bool
	cliReleaseClient = &http.Client{Transport: cliFeed(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "registry.npmjs.org" || r.URL.Path != "/@earendil-works/pi-coding-agent/latest" {
			return nil, errors.New("unexpected release feed")
		}
		// A separate updater completed after --version but before the reply.
		if replaceDuringCheck.Swap(false) {
			if err := os.Rename(filepath.Join(dir, "external"), filepath.Join(dir, "original")); err != nil {
				return nil, err
			}
		}
		if withdrawn.Load() {
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{"version":"1.9.0"}`))}, nil
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{"version":"1.9.2"}`))}, nil
	})}
	var attempts atomic.Int32
	fixture := func(c context.Context, call mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		switch call.Method {
		case "AppService.CheckAgentCLIs":
			return nativeCLIInventory(inspectCLI(c, "pi", dir, true)), nil
		case "AppService.UpdateAgentCLI":
			if call.Args[0] != "pi" || call.Args[1] != "1.9.1" || agentCommand(c, "pi", dir).Path != pi {
				return nil, errors.New("unexpected update target")
			}
			replaceDuringCheck.Store(attempts.Add(1) == 1)
		}
		return next(c)
	}
	_, run := offlineWorkWindow(t, func(call mygo.CallInfo) bool { return call.Method == "AppService.UpdateAgentCLI" }, fixture)
	run(`
    (await wait(()=>$('[data-app-rail-item="account"]'))).click();
    (await wait(()=>$('[data-settings-nav="agents"]'))).click();
    (await wait(()=>$('button[aria-label="刷新安装状态、版本和模型"]:not(:disabled)'))).click();
    const row=()=>$('[data-agent-settings="pi"]');
    const update=()=>row()?.querySelector('button[aria-label="更新 Pi"]:not(:disabled)');
    await wait(()=>row()?.textContent.includes('1.9.1 → 1.9.2') && update());`)
	run(`const row=()=>$('[data-agent-settings="pi"]');
    row().querySelector('button[aria-label="更新 Pi"]').click();
    await wait(()=>row().textContent.includes('请刷新后重试') || row().textContent.includes('更新失败'));`)
	if _, err := os.Stat(filepath.Join(dir, "dispatched")); !os.IsNotExist(err) || readCLI(t.Context(), "pi", dir).Version != "1.9.2" {
		t.Fatal("stale update card dispatched after a version change at the same path")
	}
	write(filepath.Join(dir, "original"), original)
	run(`const row=()=>$('[data-agent-settings="pi"]');
    await wait(()=>row().textContent.includes('请刷新后重试'));
    (await wait(()=>$('button[aria-label="刷新安装状态、版本和模型"]:not(:disabled)'))).click();
    await wait(()=>!row().textContent.includes('请刷新后重试') && row().querySelector('button[aria-label="更新 Pi"]:not(:disabled)'));`)
	// An external rollback and a withdrawn release leave no upgrade to run.
	// Returning that older version as a successful result would announce it
	// as an upgrade. The same card should still allow a no-op after recovery.
	withdrawn.Store(true)
	write(filepath.Join(dir, "original"), strings.Replace(original, "1.9.1", "1.9.0", 1))
	run(`const row=()=>$('[data-agent-settings="pi"]');
    row().querySelector('button[aria-label="更新 Pi"]').click();
    await wait(()=>{if($('.app-toast')?.textContent.includes('已更新至 1.9.0'))throw Error('rollback reported as an upgrade');
      return row().textContent.includes('请刷新后重试') && row().querySelector('button[aria-label="更新 Pi"]:not(:disabled)')});`)
	write(filepath.Join(dir, "original"), original)
	run(`const row=()=>$('[data-agent-settings="pi"]');
    row().querySelector('button[aria-label="更新 Pi"]').click();
    await wait(()=>$('.app-toast')?.textContent.includes('当前没有可用更新') && !row().querySelector('button[aria-label="更新 Pi"]'));`)
	withdrawn.Store(false)
	run(`(await wait(()=>$('button[aria-label="刷新安装状态、版本和模型"]:not(:disabled)'))).click();
    await wait(()=>$('[data-agent-settings="pi"] button[aria-label="更新 Pi"]:not(:disabled)'));`)
	t.Log("Rejected external rollback to 1.9.0; retry with original 1.9.1 and no offer displayed no update")
	// The launcher path, version and update verb all stay the same, but
	// a different installation now owns the symlink shown on the card.
	link := filepath.Join(dir, "link")
	if err := os.Symlink("replacement", link); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(link, pi); err != nil {
		t.Fatal(err)
	}
	run(`const row=()=>$('[data-agent-settings="pi"]');
    const update=()=>row()?.querySelector('button[aria-label="更新 Pi"]:not(:disabled)');
    update().click();
    await wait(()=>row().textContent.includes('请刷新后重试') || row().textContent.includes('更新失败'));`)
	if _, err := os.Stat(filepath.Join(dir, "failed")); !os.IsNotExist(err) {
		t.Fatal("stale update card ran the replacement installation")
	}
	run(`const row=()=>$('[data-agent-settings="pi"]');
    const update=()=>row()?.querySelector('button[aria-label="更新 Pi"]:not(:disabled)');
    await wait(()=>row().textContent.includes('请刷新后重试'));
    (await wait(()=>$('button[aria-label="刷新安装状态、版本和模型"]:not(:disabled)'))).click();
    (await wait(()=>!row().textContent.includes('请刷新后重试') && update())).click();
    await wait(()=>row().textContent.includes('更新失败') && update()?.textContent.includes('重试'));
    update().click();
    await wait(()=>row().textContent.includes('1.9.2') && !row().textContent.includes('1.9.1') && !update());
    (await wait(()=>$('button[aria-label="刷新安装状态、版本和模型"]:not(:disabled)'))).click();
    await wait(()=>row().querySelector('[title="已是最新版本"]') && !update());`)
	if attempts.Load() != 6 || readCLI(t.Context(), "pi", dir).Version != "1.9.2" {
		t.Fatal("expected three stale rejections, one no-op, two further attempts and a new executable")
	}
	t.Log("Temporary Pi updater: rejected a version change during release lookup and a same-version symlink change, refreshed, observed failure, UI retry, replacement executable and no remaining update")
}

// Exercise real vendor updaters that may not currently have a newer release.
// The release feed alone is synthetic. Each signed CLI copy runs offline, with
// no profile, no IPC with an installed agent and writes confined to its temp dir.
func TestNativeVendorUpdateOffline(t *testing.T) {
	sources := os.Getenv("WORK_TEST_ISOLATED_UPDATERS")
	if sources == "" || os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires a disposable directory of signed standalone CLIs and WORK_AUDIT_DIST")
	}
	profileDir, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(profileDir) || !filepath.IsAbs(sources) {
		t.Fatal("absolute directories required")
	}
	for _, tc := range []struct{ agent, binary, label string }{{"codex", "codex", "Codex"}, {"claude", "claude", "Claude"}, {"antigravity", "agy", "Antigravity"}} {
		t.Run(tc.agent, func(t *testing.T) {
			root, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil || strings.HasPrefix(root, profileDir+"/") {
				t.Fatal("requires separate temporary directory")
			}
			path := func(file string) string { return filepath.Join(root, file) }
			app := path(tc.binary)
			source := filepath.Join(sources, tc.binary)
			if st, err := os.Lstat(source); err != nil || !st.Mode().IsRegular() {
				t.Fatal("requires a standalone executable", err)
			}
			if err := exec.Command("/bin/cp", "-c", source, app).Run(); err != nil {
				t.Fatal(err)
			}
			if err := exec.Command("/usr/bin/codesign", "--verify", app).Run(); err != nil {
				t.Fatal("requires a signed CLI", err)
			}
			policy := fmt.Sprintf(`(version 1)(allow default)(deny network*)(deny signal)(allow signal (target self))(deny appleevent-send)(deny mach-lookup)(deny file-read* (subpath %q))(deny file-write*)(allow file-write* (subpath %q)(literal "/dev/null"))`, profileDir, root)
			t.Setenv("CLAUDE_CONFIG_DIR", path("settings"))
			t.Setenv("CLAUDE_CODE_MANAGED_SETTINGS_PATH", path("managed"))
			nativeOfflineCLI(t, tc.binary, fmt.Sprintf(`
import os,sys,subprocess
root=%q
os.chdir(root)
args=sys.argv[1:]
assert args in [['--version'],['update']]
env=dict(PATH='/usr/bin:/bin',TMPDIR=root,XDG_CACHE_HOME=root+'/cache',XDG_DATA_HOME=root+'/data',XDG_CONFIG_HOME=root+'/config',CLAUDE_CONFIG_DIR=root+'/settings',NO_COLOR='1')
command=['/usr/bin/sandbox-exec','-p',%q,%q]+args
if args==['--version']:
    env.update(AGY_CLI_DISABLE_AUTO_UPDATE='true',DISABLE_AUTOUPDATER='1')
    os.execve(command[0],command,env)
result=subprocess.run(command,env=env,timeout=20,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
with open('result','a') as f:f.write(str(result.returncode))
sys.exit(result.returncode)
`, root, policy, app))
			ctx := t.Context()
			cli := readCLI(ctx, tc.agent, root)
			if cli.Version == "" || cli.UpdateCommand != tc.binary+" update" || cli.Manual || cli.UpdateTarget == "" {
				t.Fatal(cli)
			}
			sourceURL := cliRelease(&cli, root).url
			old := cliReleaseClient
			t.Cleanup(func() { cliReleaseClient = old })
			var current atomic.Bool
			cliReleaseClient = &http.Client{Transport: cliFeed(func(r *http.Request) (*http.Response, error) {
				if r.URL.String() != sourceURL || sourceURL == "" {
					return nil, errors.New("unplanned request")
				}
				version := "999.0.0"
				if current.Load() {
					version = cli.Version
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(version))}, nil
			})}
			fixture := func(c context.Context, call mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
				switch call.Method {
				case "AppService.CheckAgentCLIs":
					return nativeCLIInventory(inspectCLI(c, tc.agent, root, true)), nil
				case "AppService.UpdateAgentCLI":
					if call.Args[0] != tc.agent || call.Args[1] != cli.Version || call.Args[2] != cli.UpdateTarget || agentCommand(c, tc.binary, root).Path != cli.Path {
						return nil, errors.New("unexpected updater")
					}
				}
				return next(c)
			}
			_, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool { return c.Method == "AppService.UpdateAgentCLI" }, fixture)
			row := fmt.Sprintf(`const row=()=>$('[data-agent-settings="%s"]');const update=()=>row()?.querySelector('[aria-label="更新 %s"]:not(:disabled)');`, tc.agent, tc.label)
			run(row + `
 (await wait(()=>$('[data-app-rail-item="account"]'))).click();
 (await wait(()=>$('[data-settings-nav="agents"]'))).click();
 (await wait(()=>$('button[aria-label="刷新安装状态、版本和模型"]:not(:disabled)'))).click();
 (await wait(()=>row()?.textContent.includes('→ 999.0.0')&&update())).click();
 await wait(()=>/更新失败|未检测到版本变化/.test(row().textContent)&&update()?.textContent.includes('重试'),28000);`)
			code, err := os.ReadFile(path("result"))
			if err != nil || len(code) == 0 || strings.HasPrefix(string(code), "-") || readCLI(ctx, tc.agent, root).Version != cli.Version {
				t.Fatal("no normal exit or original version changed", string(code), err)
			}
			current.Store(true)
			run(row + `update().click();await wait(()=>row()?.querySelector('[title="已是最新版本"]')&&!update()&&!row()?.textContent.includes('重试'));`)
			if oldCode, e := os.ReadFile(path("result")); e != nil || string(oldCode) != string(code) {
				t.Fatal("second invocation after withdrawal")
			}
			t.Logf("signed %s %s offline updater exited %s; original version retained and stale offer cleared on retry", tc.binary, cli.Version, code)
		})
	}
}
