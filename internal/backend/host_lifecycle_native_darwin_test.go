//go:build roadmap_native && !plugin_native && darwin && !ios

package backend

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"ttjl/work/internal/hostcontrol"
	"ttjl/work/internal/remote"
)

// Only the OS boundary changes: pipe, registry, lifetime lock, executable
// removal and directory lookup. Neither the installed Work profile nor the
// system login items participate. No PowerShell or remote download is run.
func isolatedHostCLI(t *testing.T, token string) (string, func(bool, string, ...string) string) {
	t.Helper()
	root, err := os.MkdirTemp("/tmp", "work-host-") // Unix socket paths must be short.
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(root) })
	read := func(path string) string {
		b, e := os.ReadFile(path)
		if e != nil {
			t.Fatal(e)
		}
		return string(b)
	}
	write := func(path, data string) {
		if e := os.WriteFile(path, []byte(data), 0600); e != nil {
			t.Fatal(e)
		}
	}
	replacements := map[string]string{}
	replace := func(src, fixture, needle, repl string) {
		source, e := filepath.Abs("../../" + src)
		if e != nil {
			t.Fatal(e)
		}
		if fixture == "" {
			fixture = source
		} else {
			fixture = "../../tests/fixtures/host/" + fixture + ".tmpl"
		}
		body := read(fixture)
		if strings.Count(body, needle) != 1 {
			t.Fatal("unexpected test substitution", src)
		}
		path := filepath.Join(root, filepath.Base(src))
		write(path, strings.Replace(body, needle, repl, 1))
		replacements[source] = path
	}
	guard := `runtime.GOOS != "windows" || runtime.GOARCH != "amd64"`
	replace("internal/hostcontrol/cli.go", "", guard, "false && ("+guard+")")
	replace("internal/hostcontrol/control.go", "", "os.UserConfigDir()", fmt.Sprintf("%q, error(nil)", root))
	replace("internal/hostcontrol/platform_other.go", "platform_other.go", "WORK_HOST_TEST_ROOT", root)
	replace("cmd/work-host/main_other.go", "main_other.go", "//go:build !windows", "//go:build darwin")
	replace("internal/remote/host.go", "", `net.Listen("tcp", ":"`, `net.Listen("tcp", "127.0.0.1:"`)
	raw, err := json.Marshal(map[string]any{"Replace": replacements})
	if err != nil {
		t.Fatal(err)
	}
	mapping := filepath.Join(root, "overlay.json")
	write(mapping, string(raw))
	for _, name := range []string{"work", "work-host"} {
		build := exec.CommandContext(t.Context(), "go", "build", "-overlay", mapping, "-o", filepath.Join(root, name), "../../cmd/"+name)
		if out, e := build.CombinedOutput(); e != nil {
			t.Fatalf("build %s: %v %s", name, e, out)
		}
	}
	if err = os.Link(root+"/work-host", root+"/reinstall"); err != nil {
		t.Fatal(err)
	}
	command := func(ctx context.Context, args ...string) *exec.Cmd {
		cmd := exec.CommandContext(ctx, root+"/work", append([]string{"host"}, args...)...)
		cmd.Dir = root
		cmd.Env = []string{"PATH=/usr/bin:/bin", "COMPUTERNAME=work-test", "LOCALAPPDATA=" + root}
		return cmd
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = os.Remove(root + "/pipe-error")
		if err := command(ctx, "stop").Run(); err != nil {
			t.Error("failed to stop test host", err)
		}
	})
	return root, func(ok bool, stdin string, args ...string) string {
		t.Helper()
		cmd := command(t.Context(), args...)
		cmd.Stdin = strings.NewReader(stdin)
		out, e := cmd.CombinedOutput()
		result := string(out)
		if strings.Contains(result, token) {
			t.Fatal("relay key in CLI output")
		}
		if (e == nil) != ok {
			t.Fatalf("host %s expected success=%v, exit error=%v", args[0], ok, e)
		}
		return result
	}
}

func hostNativeRelease(t *testing.T) mygo.Middleware {
	public, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	const base = hostReleaseBase + "v1.2.3/"
	m := hostPackageManifest{Version: "1.2.3", Target: "windows-amd64", URL: base + "work-host-1.2.3-windows-amd64.zip", SHA256: strings.Repeat("a", 64), Size: 4500000, InstallerURL: base + "install-work-host-1.2.3.ps1", InstallerSHA256: strings.Repeat("b", 64)}
	m.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(key, []byte(m.statement())))
	var attempts atomic.Int32
	release := func(ctx context.Context) (hostPackageManifest, error) {
		if attempts.Add(1) == 1 {
			return fetchHostPackage(ctx, m.Version, &http.Client{Transport: hostRoundTrip(func(*http.Request) (*http.Response, error) {
				return &http.Response{StatusCode: 404, Body: io.NopCloser(strings.NewReader("missing"))}, nil
			})})
		}
		return m, verifyHostPackage(m, m.Version, public)
	}
	return func(ctx context.Context, c mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		if c.Method != "RemoteService.PrepareHostSetup" {
			return next(ctx)
		}
		raw, e := json.Marshal(c.Args[0])
		var s remote.Settings
		if e != nil || json.Unmarshal(raw, &s) != nil {
			return nil, errors.New("malformed setup settings")
		}
		return nativeRoadmap.remote.prepareHostSetup(ctx, s, release)
	}
}

// A still-invalid LAN edit should not block a relay-only command, but
// the command itself needs a usable port if LAN is enabled later.
func TestHostNativeSetupRelayPort(t *testing.T) {
	w, run, _ := nativeRelayWindow(t, hostNativeRelease(t))
	initial, err := nativeRoadmap.remote.Status(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	run(`await clickLabel('添加主机');await clickLabel('Windows 无界面主机',await wait(()=>dialog()));
 fillField(await wait(()=>$('#host-setup-port')),'65536');
 fillField($('#host-setup-relay'),'relay.invalid');
 await clickLabel('生成安装命令'); await wait(()=>dialog()?.querySelector('[role=alert]')?.innerText.includes('端口'));
 const enter=el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 enter($('#host-setup-mode'));
 enter(await wait(()=>[...document.querySelectorAll('[role=option]')].find(el=>el.title==='仅中继')));
 await wait(()=>!$('#host-setup-port')); await clickLabel('生成安装命令');
 await wait(()=>dialog().querySelector('[role=alert]')?.innerText.includes('HTTP 404'),2000);
 await clickLabel('生成安装命令'); await wait(()=>$('#host-install-command')?.value);`)
	defer clearNativeRequest(t)
	value, err := w.Page().EvalContext(t.Context(), `document.querySelector('#host-install-command').value`)
	command, _ := value.(string)
	match := regexp.MustCompile(`-Config '([A-Za-z0-9+/=]+)'`).FindStringSubmatch(command)
	if err != nil || len(match) != 2 {
		t.Fatal("missing host configuration")
	}
	raw, err := base64.StdEncoding.DecodeString(match[1])
	var setup hostcontrol.Setup
	if err != nil || json.Unmarshal(raw, &setup) != nil || setup.Settings.Mode != "relay" || setup.Settings.Port != initial.Settings.Port {
		t.Fatal("relay-only setup did not retain the saved port")
	}
}

// Preparing the command creates an offline request even when the user
// closes the wizard to continue later. No installer or host is executed.
func TestHostNativeSetupPendingRequest(t *testing.T) {
	_, run, _ := nativeRelayWindow(t, hostNativeRelease(t))
	pending := func() bool {
		t.Helper()
		status, err := nativeRoadmap.remote.Status(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		return status.RequestExpires > time.Now().Unix()
	}
	run(`await clickLabel('添加主机');await clickLabel('Windows 无界面主机',await wait(()=>dialog()));
 const enter=el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 enter(await wait(()=>$('#host-setup-mode')));
 enter(await wait(()=>[...document.querySelectorAll('[role=option]')].find(el=>el.title==='仅局域网')));
 await wait(()=>!$('#host-setup-relay'));await clickLabel('生成安装命令');
 await wait(()=>dialog()?.querySelector('[role=alert]')?.innerText.includes('HTTP 404'));`)
	if pending() {
		t.Fatal("failed release lookup created a request")
	}
	run(`await clickLabel('生成安装命令');await wait(()=>$('#host-install-command')?.value);
 await clickLabel('关闭',dialog());await wait(()=>!dialog());`)
	if !pending() {
		t.Fatal("closing setup discarded the request")
	}
	t.Log("request persisted after closing the wizard without installing or pairing")
	run(`await wait(()=>$('#remote-servers')?.innerText.includes('等待异地授权'),2000);
 await clickLabel('撤销申请',$('#remote-servers'));
 await wait(()=>!$('#remote-servers').innerText.includes('等待异地授权'),2000);`)
	if pending() {
		t.Fatal("withdrawn request remained active")
	}
}

func TestHostNativeLifecycle(t *testing.T) {
	if os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires production renderer")
	}
	path, token := nativeRelayProvision(t)
	var saved struct{ Settings remote.Settings }
	b, err := os.ReadFile(path)
	if err != nil || json.Unmarshal(b, &saved) != nil || !strings.HasPrefix(saved.Settings.Relay, "wss://127.0.0.1:") || saved.Settings.Pin == "" {
		t.Fatal("missing isolated relay")
	}
	root, cli := isolatedHostCLI(t, token)
	profile := root + "/com.ttjl.work-host"
	check := func(ok bool, detail string) {
		t.Helper()
		if !ok {
			t.Fatal(detail)
		}
	}
	exists := func(path string) bool { _, e := os.Stat(path); return e == nil }
	status := func() hostcontrol.Result {
		t.Helper()
		var result hostcontrol.Result
		check(json.Unmarshal([]byte(cli(true, "", "status", "--json")), &result) == nil, "malformed host status")
		return result
	}
	devices := func() []remote.Approval {
		t.Helper()
		var list []remote.Approval
		check(json.Unmarshal([]byte(cli(true, "", "devices", "list")), &list) == nil && list != nil, "missing authorization array")
		return list
	}
	fault := func(name string, action func()) {
		target := root + "/" + name
		if e := os.WriteFile(target, nil, 0600); e != nil {
			t.Fatal(e)
		}
		defer os.Remove(target)
		action()
	}
	check(!status().Running, "unexpected running host")
	cli(false, "", "logs")
	cli(false, "", "setup", "--config", "invalid")
	fault("pipe-error", func() {
		for _, op := range []string{"status", "start", "stop"} {
			check(strings.Contains(cli(false, "", op), "无法连接"), "unexpected IPC error")
		}
	})
	fault("lock-error", func() {
		for _, op := range []string{"status", "start", "stop"} {
			check(strings.Contains(cli(false, "", op), "lock check failed"), "lock error hidden by missing pipe")
		}
	})
	check(!exists(profile), "failed probe started another host")
	cli(true, "", "start")
	cli(true, "", "start")
	fault("pipe-pending", func() {
		fault("slow-reply", func() {
			cli(true, "", "start")
			check(!exists(root+"/slow-reply"), "did not probe the pending process")
		})
	})
	fault("pipe-pending", func() {
		if !status().Running {
			t.Error("status reported stopped while host held its lock and the pipe was opening")
		}
	})
	check(status().Running && !status().Configured && len(devices()) == 0, "bad initial status")
	cli(false, "", "configure", "--port", "1")
	check(!status().Configured && !exists(profile+"/remote.v2.json"), "invalid first configure persisted identity")
	check(strings.Count(cli(true, "", "logs"), "Work Host 已启动") == 1, "duplicate host startup")
	t.Log("initial status, invalid setup and configure, missing logs, failed IPC probes, repeat start and empty device list checked")

	w, run, output := nativeRelayWindow(t, hostNativeRelease(t))
	read := func(js string) string {
		t.Helper()
		value, e := w.Page().EvalContext(t.Context(), js)
		s, _ := value.(string)
		check(e == nil && s != "", "missing native result")
		return s
	}
	run(`await clickLabel('添加主机');await clickLabel('Windows 无界面主机',await wait(()=>dialog()));
 fillField(await wait(()=>$('#host-setup-name')),'CLI Test');
 const enter=el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 enter($('#host-setup-mode'));
 enter(await wait(()=>[...document.querySelectorAll('[role=option]')].find(el=>el.title==='仅中继')));
 await wait(()=>!$('#host-setup-port'));fillField($('#host-setup-relay'),'');await clickLabel('生成安装命令');
 await wait(()=>dialog().querySelector('[role=alert]')?.innerText.includes('中继地址'));`)
	run(`fillField($('#host-setup-relay'),` + fmt.Sprintf("%q", saved.Settings.Relay) + `);
 fillField($('#host-setup-pin'),` + fmt.Sprintf("%q", saved.Settings.Pin) + `);
 await clickLabel('生成安装命令');await wait(()=>dialog().querySelector('[role=alert]')?.innerText.includes('HTTP 404'));
 await clickLabel('生成安装命令');await wait(()=>$('#host-install-command')?.value&&dialog().innerText.includes('v1.2.3'));`)
	command := read(`document.querySelector('#host-install-command').value`)
	match := regexp.MustCompile(`-Config '([A-Za-z0-9+/=]+)'`).FindStringSubmatch(command)
	check(len(match) == 2 && !strings.Contains(command, token) && strings.Contains(command, "Get-FileHash"), "unexpected install command")
	var setup hostcontrol.Setup
	raw, err := base64.StdEncoding.DecodeString(match[1])
	check(err == nil && json.Unmarshal(raw, &setup) == nil && setup.Settings.Relay == saved.Settings.Relay && setup.Settings.Pin == saved.Settings.Pin && setup.Settings.Name == "CLI Test" && setup.Settings.Mode == "relay", "wrong public setup settings")
	approval, err := remote.Inspect(setup.Request)
	check(err == nil && approval.Expires > time.Now().Unix(), "expired or missing request")
	fingerprint := read(`dialog().querySelector('code').innerText`)
	check(strings.ReplaceAll(fingerprint, " ", "") == strings.ToUpper(approval.Device.ID[:20]), "wizard fingerprint mismatch")
	args := []string{"setup", "--config", match[1], "--token-stdin"}
	cli(false, "short\r\n", args...)
	check(!status().Configured, "rejected secret configured host")
	result := cli(true, token+"\r\nyes\r\n", args...)
	grant := func(result string) string {
		t.Helper()
		s := regexp.MustCompile(`work://pair/v1#\S+`).FindString(result)
		check(s != "", "grant missing")
		return s
	}
	check(strings.Contains(result, fingerprint) && strings.Contains(result, "已启用当前用户登录自启"), "missing fingerprint or setup confirmation")
	if strings.Contains(result, "TCP 48438") {
		t.Error("relay-only setup offers LAN firewall instructions")
	}
	initial := status()
	check(initial.Configured && initial.Status != nil && initial.Status.RelayOnline && initial.Autostart && len(initial.Status.Addresses) == 0, "relay-only setup incomplete")
	list := devices()
	check(len(list) == 1 && list[0].Device.ID == approval.Device.ID && list[0].Expires == approval.Expires, "incorrect grant before pairing")
	run(`window.completeHost=async link=>{fillField($('#host-setup-grant'),link);await clickLabel('完成连接',dialog())};
 await completeHost('invalid');await wait(()=>dialog()?.querySelector('[role=alert]'));
 await completeHost(` + fmt.Sprintf("%q", grant(result)) + `);
 window.hostOnline=()=>!dialog()&&$('#remote-servers')?.innerText.includes('CLI Test')&&$('#remote-servers').innerText.includes('加密中继');
 await wait(hostOnline,15000);`)
	client, err := nativeRoadmap.remote.load()
	if err != nil {
		t.Fatal(err)
	}
	id := initial.Status.Self.ID
	defer client.Forget(id)
	list = devices()
	check(len(list) == 1 && list[0].Expires == 0 && client.Status().RequestExpires == 0, "grant not consumed")
	t.Log("native wizard handled empty relay and 404, verified fixture manifest, matched CLI fingerprint/expiry and paired after rejected grant; host consumed first-use authorization")

	project, err := CanonicalPath(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	file := "test.txt"
	if err = os.WriteFile(filepath.Join(project, file), []byte("before"), 0600); err != nil {
		t.Fatal(err)
	}
	verify := func(want string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
		defer cancel()
		if e := client.Wait(ctx, id); e != nil {
			t.Fatal(e)
		}
		check(mustRemote[Workspace](t, ctx, client, id, "addProject", project).Path == project, "wrong workspace")
		check(mustRemote[WorkspaceDocument](t, ctx, client, id, "readEditorDocument", project, file, "").Content == want, "wrong remote file")
	}
	verify("before")
	mustRemote[string](t, t.Context(), client, id, "saveWorkspaceText", project, file, "before", "after")
	cli(false, "", "configure", "--port", "65536")
	cli(true, "", "configure", "--name", "Renamed host", "--port", "53123")
	next := status()
	check(next.Status.Settings.Name == "Renamed host" && next.Status.Settings.Port == 53123 && next.Status.RelayOnline && next.Status.HasToken, "configuration update dropped relay")
	verify("after")
	checkDisconnected := func() {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
		defer cancel()
		_, err := callRemote[Workspace](ctx, client, id, "workspace", "")
		check(err != nil, "host still serving workspace requests")
		run(`await wait(()=>!hostOnline());`)
	}
	fault("pipe-pending", func() {
		fault("lost-reply", func() {
			check(strings.Contains(cli(false, "", "stop"), "EOF"), "lost stop reply was hidden")
		})
	})
	check(status().Running, "stop was replayed after its reply was lost")
	fault("pipe-pending", func() { cli(true, "", "stop") })
	cli(true, "", "stop")
	checkDisconnected()
	check(!status().Running && status().Autostart, "stop changed autostart")
	t.Log("pending pipe preserved running status, lost stop reply was not replayed, retry stopped the host and kept autostart")
	cli(false, "", "devices", "list")
	cli(false, "", "devices", "revoke", approval.Device.ID)
	cli(true, "", "start")
	check(status().Status.Self.ID == id, "restart changed identity")
	verify("after")
	run(`await wait(hostOnline);`)
	cli(true, "", "devices", "revoke", approval.Device.ID)
	checkDisconnected()
	check(len(devices()) == 0, "revoke retained device")
	check(client.Forget(id) == nil, "could not discard revoked host")
	run(`await clickLabel('生成异地申请');`)
	request := output()
	cli(false, "yes\n", "authorize", "invalid")
	cli(false, "no\n", "authorize", request)
	check(len(devices()) == 0, "cancel created authorization")
	second := grant(cli(true, request+"\r\nyes\r\n", "authorize"))
	cli(false, "yes\n", "authorize", request)
	run(`await clickLabel('关闭',dialog());await wait(()=>!dialog());await clickLabel('添加主机');
 await wait(()=>dialog()?.querySelector('textarea'));fillField(dialog().querySelector('input'),'CLI Test');
 fillField(dialog().querySelector('textarea'),` + fmt.Sprintf("%q", second) + `);await clickLabel('添加主机',dialog());await wait(hostOnline,15000);`)
	verify("after")
	t.Log("CLI configure, relay remote read/write, stop/start, revocation blocking calls, rejected/replayed request and fresh interactive authorization passed")

	autostart := func(op string, on bool) {
		t.Helper()
		var value map[string]bool
		check(json.Unmarshal([]byte(cli(true, "", "autostart", op)), &value) == nil && len(value) == 1 && value["autostart"] == on, "wrong autostart state after "+op)
	}
	fault("read-error", func() {
		check(strings.Contains(cli(false, "", "autostart", "status"), "registry read failed"), "missing autostart read error")
		current := status()
		check(current.Running && strings.Contains(current.AutostartError, "registry read failed"), "status hid autostart read error")
	})
	fault("write-error", func() {
		cli(false, "", "autostart", "disable")
		autostart("status", true)
	})
	autostart("disable", false)
	autostart("status", false)
	check(status().Running, "autostart disable stopped host")
	verify("after")
	fault("write-error", func() {
		cli(false, "", "autostart", "enable")
		autostart("status", false)
		cli(false, "", "uninstall", "--purge")
		check(status().Running && exists(profile), "failed autostart removal stopped host")
	})
	autostart("enable", true)
	autostart("status", true)
	logs := cli(true, "", "logs")
	check(strings.Contains(logs, "Work Host 已停止") && strings.Count(logs, "Work Host 已启动") == 2, "missing lifecycle logs")
	logfile := profile + "/host.log"
	f, e := os.OpenFile(logfile, os.O_WRONLY|os.O_APPEND, 0600)
	if e != nil {
		t.Fatal(e)
	}
	_, e = f.WriteString(strings.Repeat("x", 70<<10) + "tail")
	check(f.Close() == nil && e == nil, "could not extend fixture log")
	logs = cli(true, "", "logs")
	check(len(logs) == 64<<10 && strings.HasSuffix(logs, "tail"), "incorrect log tail")
	t.Log("isolated login-item read/write errors surfaced, disabling left active session intact, re-enable and 64 KiB log tail checked")
	fault("remove-error", func() {
		check(strings.Contains(cli(false, "", "uninstall", "--purge"), "remove failed"), "missing uninstall error")
		check(exists(profile+"/remote.v2.json") && exists(root+"/work-host"), "failed removal deleted profile or executable")
	})
	cli(true, "", "uninstall")
	check(!exists(root+"/work-host") && exists(profile+"/remote.v2.json") && !status().Autostart, "default uninstall did not preserve identity")
	if err = os.Link(root+"/reinstall", root+"/work-host"); err != nil {
		t.Fatal(err)
	}
	cli(true, "", "start")
	list = devices()
	check(status().Status.Self.ID == id && len(list) == 1 && list[0].Device.ID == approval.Device.ID && list[0].Expires == 0, "lost authorization on reinstall")
	cli(true, "", "uninstall", "--purge")
	check(!exists(profile) && !exists(root+"/work-host") && !status().Running, "explicit purge incomplete")
	t.Log("sandbox uninstall failure preserved both files; default removal kept identity and granted device through reinstall; explicit purge removed host and profile")
}

// Keep status fixed, as if the refresh after the initial confirmation were offline.
// The local deadline must still remove the command and the unsubmitted grant.
func TestHostNativeSetupExpired(t *testing.T) {
	var expires atomic.Int64
	var issued atomic.Int32
	fixture := func(ctx context.Context, c mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		switch c.Method {
		case "RemoteService.Status":
			s, err := nativeRoadmap.remote.Status(ctx)
			s.RequestExpires = expires.Load()
			s.RequestRevision = uint64(issued.Load())
			return s, err
		case "RemoteService.PrepareHostSetup":
			n := issued.Add(1)
			expires.Store(time.Now().Unix() + int64(3*n))
			return HostSetup{Command: fmt.Sprintf("fixture-%d", n), Version: "1.2.3", Device: remote.Device{Name: "Mac fixture", ID: "00001111222233334444"}, Expires: expires.Load(), Revision: uint64(n)}, nil
		}
		return next(ctx)
	}
	_, run, _ := nativeRelayWindow(t, fixture)
	run(`await clickLabel('添加主机');await clickLabel('Windows 无界面主机',await wait(()=>dialog()));
 fillField(await wait(()=>$('#host-setup-name')),'临时 Windows');
 await clickLabel('生成安装命令');await wait(()=>$('#host-install-command')?.value==='fixture-1');
 fillField($('#host-setup-grant'),'旧授权');
 await wait(()=>dialog().querySelector('[role=alert]')?.innerText.includes('已过期'),5000);
 if($('#host-install-command')||$('#host-setup-grant')||dialog().innerText.includes('复制安装命令'))throw Error('expired command still offered');
 if($('#host-setup-name')?.value!=='临时 Windows')throw Error('configuration lost on expiry');
 await clickLabel('生成安装命令');await wait(()=>$('#host-install-command')?.value==='fixture-2');
 if($('#host-setup-grant')?.value!=='')throw Error('new setup inherited stale grant');`)
}
