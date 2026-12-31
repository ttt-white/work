//go:build roadmap_native && !plugin_native && !windows

package backend

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"ttjl/work/internal/appinfo"
	"ttjl/work/internal/remote"
)

// Build both production entry points. Change only the OS config directory
// lookup via an overlay; the child receives no user profile in its environment.
func nativeRelayProvision(t *testing.T) (path, token string) {
	t.Helper()
	dir := t.TempDir()
	src, err := filepath.Abs("../appinfo/profile.go")
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(src)
	const lookup = "os.UserConfigDir()"
	if err != nil || strings.Count(string(data), lookup) != 1 {
		t.Fatal("unexpected profile path resolver", err)
	}
	code := strings.Replace(string(data), lookup, fmt.Sprintf("%q, error(nil)", dir), 1)
	overlay := filepath.Join(dir, "go.json")
	profile := filepath.Join(dir, "profile.go")
	mapping, err := json.Marshal(map[string]any{"Replace": map[string]string{src: profile}})
	if err != nil {
		t.Fatal(err)
	}
	for filename, contents := range map[string][]byte{profile: []byte(code), overlay: mapping} {
		if err = os.WriteFile(filename, contents, 0600); err != nil {
			t.Fatal(err)
		}
	}
	work, relay := filepath.Join(dir, "Work"), filepath.Join(dir, "work-relay")
	for binary, target := range map[string]string{work: "../..", relay: "../../cmd/work-relay"} {
		cmd := exec.CommandContext(t.Context(), "go", "build", "-overlay", overlay, "-o", binary, target)
		if out, e := cmd.CombinedOutput(); e != nil {
			t.Fatalf("build %s: %v %s", target, e, out)
		}
	}
	start := func(exe string, args ...string) *exec.Cmd {
		cmd := exec.CommandContext(t.Context(), exe, args...)
		cmd.Dir = dir
		cmd.Env = []string{"PATH=/usr/bin:/bin", "MYGO_ENV=production"}
		return cmd
	}
	cert := []string{"-cert", "relay.pem", "-key", "key.pem"}
	out, err := start(relay, append(cert, "-init-ip", "127.0.0.1")...).Output()
	fields := strings.Fields(string(out))
	if err != nil || len(fields) != 2 || fields[0] != "SHA-256" {
		t.Fatal("certificate generation failed", err)
	}
	pin := fields[1]
	token = rand.Text() + rand.Text()
	cmd := start(relay, append(cert, "-listen", "127.0.0.1:0")...)
	cmd.Env = append(cmd.Env, "WORK_RELAY_TOKEN="+token)
	log, err := cmd.StderrPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	line, err := bufio.NewReader(log).ReadString('\n')
	addr := regexp.MustCompile(`127\.0\.0\.1:\d+`).FindString(line)
	if err != nil || addr == "" || !strings.Contains(line, "TLS=true") {
		t.Fatal("relay did not bind to loopback", err)
	}
	path = filepath.Join(dir, appinfo.Identifier, "remote.v2.json")
	init := func(key, fingerprint, want string, ok bool) {
		t.Helper()
		command := start(work, "--init-relay", addr, fingerprint)
		command.Stdin = strings.NewReader(key + "\r\n")
		result, e := command.CombinedOutput()
		if (e == nil) != ok || !strings.Contains(string(result), want) || strings.Contains(string(result), token) {
			t.Fatalf("--init-relay: expected %q, got exit error %v", want, e)
		}
	}
	init(token, strings.Repeat("0", 64), "指纹", false)
	init(rand.Text()+rand.Text(), pin, "密钥不正确", false)
	if _, err = os.Lstat(path); !os.IsNotExist(err) {
		t.Fatal("failed verification published settings")
	}
	init(token, pin, "生成配对链接", true)
	init(token, pin, "已有远程配置", false)
	for p, perm := range map[string]os.FileMode{path: 0600, filepath.Dir(path): 0700} {
		info, e := os.Stat(p)
		if e != nil || info.Mode().Perm() != perm {
			t.Fatal("invalid profile permissions", e)
		}
	}
	t.Log("Work --init-relay refused mismatched certificate and incorrect key, saved only after registration (0600 / 0700), refused replacement")
	return path, token
}

func nativeRelayWindow(t *testing.T, fixtures ...mygo.Middleware) (*mygo.Window, func(string), func() string) {
	t.Helper()
	w, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool {
		switch c.Method {
		case "RemoteService.Status", "RemoteService.Configure", "RemoteService.Pending", "RemoteService.Invite", "RemoteService.Request", "RemoteService.CancelPair", "RemoteService.Pair", "RemoteService.Decide", "RemoteService.Grant", "RemoteService.Inspect", "RemoteService.Revoke":
			return true
		}
		return false
	}, fixtures...)
	if hidden, err := w.Page().EvalContext(t.Context(), "document.hidden"); err == nil && hidden == true {
		w.SetOpacity(.01)
		w.ShowInactive()
	}
	run(`window.clickLabel=async(label,scope=document)=>(await wait(()=>[...scope.querySelectorAll('button:not(:disabled)')].find(b=>b.innerText.trim()===label&&b.getClientRects().length))).click();
 window.fillField=(el,value)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}))};
 window.dialog=()=>document.querySelector('[role=dialog]');
 (await wait(()=>$('[data-app-rail-item=account]'))).click();
 (await wait(()=>$('[data-settings-nav=remote]'))).click();
 await wait(()=>$('[data-remote-settings] input'));`)
	return w, run, func() string {
		t.Helper()
		run(`await wait(()=>dialog()?.querySelector('textarea[readonly]')?.value)`)
		value, err := w.Page().EvalContext(t.Context(), `dialog().querySelector('textarea[readonly]').value`)
		link, _ := value.(string)
		if err != nil || !strings.HasPrefix(link, "work://pair/v1#") {
			t.Fatal("pairing link unavailable", err)
		}
		return link
	}
}

// A remote request expires independently of this computer's own pairing
// state. Keep Status unchanged and use real time with a short-lived fixture.
func TestRelayNativeGrantExpiry(t *testing.T) {
	fixture := func(ctx context.Context, call mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		switch call.Method {
		case "RemoteService.Status":
			return remote.Status{
				Self:        remote.Device{ID: "00001111222233334444", Name: "Host", OS: "darwin"},
				Settings:    remote.Settings{Enabled: true, Mode: "relay", Name: "Host", Relay: "wss://relay.invalid", Port: 8443},
				RelayOnline: true, Addresses: []string{}, Hosts: []remote.Host{}, Authorized: []remote.Approval{},
			}, nil
		case "RemoteService.Inspect":
			return remote.Approval{Device: remote.Device{ID: "44443333222211110000", Name: "Client", OS: "darwin"}, Expires: time.Now().Unix() + 3}, nil
		case "RemoteService.Grant":
			return "work://pair/v1#fixture", nil
		}
		return next(ctx)
	}
	for _, phase := range []string{"review", "output"} {
		t.Run(phase, func(t *testing.T) {
			_, run, _ := nativeRelayWindow(t, fixture)
			run(`await clickLabel('导入申请');
 fillField(await wait(()=>dialog()?.querySelector('textarea')),'work://pair/v1#request');
 await clickLabel('查看申请',dialog());
 await wait(()=>dialog()?.innerText.includes('确认授权'));`)
			if phase == "output" {
				run(`await clickLabel('确认授权',dialog());
 await wait(()=>dialog()?.querySelector('textarea[readonly]') && dialog().innerText.includes('复制'));
 (await wait(()=>$('[aria-label="放大二维码"]'))).click();
 await wait(()=>$('img[alt="放大的手机配对二维码"]'));`)
			}
			run(`await wait(()=>dialog()?.innerText.includes('已过期'),5000);
 if(dialog().innerText.includes('确认授权') || dialog().innerText.includes('复制') || dialog().querySelector('textarea') || $('img[alt*="配对二维码"]')) throw Error('expired grant still actionable');
 await clickLabel('关闭', dialog()); await wait(()=>!dialog());
 await clickLabel('导入申请'); await wait(()=>dialog()?.querySelector('textarea')?.value==='');
 if(dialog().innerText.includes('已过期')) throw Error('new import inherited previous expiry');`)
		})
	}
}

// The invitation and grant travel through private pipes instead of the real
// clipboard. The Work processes share neither profile nor network state.
func nativeRelayClient(t *testing.T) {
	in := bufio.NewScanner(os.Stdin)
	read := func() string {
		if !in.Scan() {
			t.Fatal("missing host input")
		}
		return in.Text()
	}
	workspace, link := read(), read()
	_, run, output := nativeRelayWindow(t)
	run(`window.startAdd=async()=>{
 await clickLabel('添加主机');await wait(()=>dialog()?.querySelector('textarea'));
 fillField(dialog().querySelector('input'),'Test Remote');
 };
 window.submitLink=async value=>{fillField(dialog().querySelector('textarea'),value);await clickLabel('添加主机',dialog())};`)
	if link == "request" {
		run(`await clickLabel('生成异地申请');`)
		request := output()
		run(`await clickLabel('关闭',dialog());await wait(()=>!dialog());await startAdd();await submitLink(` + fmt.Sprintf("%q", request) + `);
 await wait(()=>dialog()?.querySelector('[role=alert]')?.innerText.includes('不能直接添加主机'));`)
		fmt.Println("pair-request", request)
		link = read()
	} else {
		run(`await startAdd();`)
	}
	run(`await submitLink(` + fmt.Sprintf("%q", link) + `);
 await wait(()=>!dialog()&&$('#remote-servers')?.innerText.includes('Test Remote')&&$('#remote-servers').innerText.includes('加密中继'),15000);`)
	client, err := nativeRoadmap.remote.load()
	if err != nil {
		t.Fatal(err)
	}
	status := client.Status()
	if len(status.Hosts) != 1 || !status.Hosts[0].Connected || status.Hosts[0].Via != "relay" || status.Hosts[0].Device.Name != "Test Remote" || status.RequestExpires != 0 {
		t.Fatal("missing host or stale request")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	actual := mustRemote[Workspace](t, ctx, client, status.Hosts[0].Device.ID, "workspace", "")
	if actual.Path != workspace || actual.Path == nativeRoadmap.Projects.Current {
		t.Fatal("wrong remote workspace")
	}
	fmt.Println("paired", status.Self.ID)
}

func TestRelayNativePairing(t *testing.T) {
	if os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("needs production renderer")
	}
	if os.Getenv("WORK_RELAY_TEST_CLIENT") == "1" {
		nativeRelayClient(t)
		return
	}
	path, token := nativeRelayProvision(t)
	r := nativeRoadmap.remote
	r.mu.Lock()
	oldNode, oldPath := r.node, r.path
	r.path, r.node = path, nil
	r.mu.Unlock()
	t.Cleanup(func() {
		r.mu.Lock()
		current := r.node
		r.node, r.path = oldNode, oldPath
		r.mu.Unlock()
		if current != nil {
			current.Close()
		}
	})
	r.restore()
	_, run, output := nativeRelayWindow(t)
	run(`window.online=()=>$('#remote-sharing')?.innerText.includes('中继已连接');
 await wait(online);
 const token=$('#remote-sharing [type=password]');
 if(token.value||!token.placeholder.includes('已保存'))throw Error('unexpected key field');
 fillField(token,'incorrect'.repeat(5));await clickLabel('应用并重连');
 await wait(()=>$('#remote-sharing').innerText.includes('中继密钥不正确'));`)
	// Reserve the exact LAN listener address without accepting any traffic.
	occupied, err := net.Listen("tcp", ":0")
	if err != nil {
		t.Fatal(err)
	}
	defer occupied.Close()
	port := occupied.Addr().(*net.TCPAddr).Port
	run(`window.chooseMode=async label=>{
 const enter=el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 const select=$('#remote-sharing [aria-label="连接方式"]');enter(select);
 enter(await wait(()=>[...document.querySelectorAll('[role=option]')].find(el=>el.title===label)));
 await wait(()=>select.innerText.includes(label));
 };
 await chooseMode('自动选择');
 fillField(await wait(()=>$('#remote-sharing [type=number]')),` + fmt.Sprintf("'%d'", port) + `);
 fillField($('#remote-sharing [type=password]'),` + fmt.Sprintf("%q", token) + `);await clickLabel('应用并重连');
 await wait(()=>online()&&!$('#remote-sharing').innerText.includes('应用并重连'));
 if(!$('#remote-sharing').innerText.includes('局域网监听失败'))throw Error('relay cleared the LAN warning');`)
	run(`fillField($('#remote-sharing [type=number]'),'');await chooseMode('公网加密中继');
 await wait(()=>!$('#remote-sharing [type=number]'));await clickLabel('应用并重连');
 await wait(()=>{if(document.body.innerText.includes('请检查设备名称')) throw Error('hidden port rejected');
 return online()&&!$('#remote-sharing').innerText.includes('局域网监听失败')&&!$('#remote-sharing').innerText.includes('应用并重连')});`)
	status, err := r.Status(t.Context())
	if err != nil || status.Settings.Mode != "relay" || status.Settings.Port != port || !status.RelayOnline || status.Warning != "" {
		t.Fatal("relay-only mode did not preserve the saved port and clear the LAN warning", err)
	}
	t.Log("occupied LAN port remained visible after relay recovery; switching to relay-only with a blank port retained the saved port")
	run(`await clickLabel('生成配对链接');`)
	invitation := output()
	if strings.Contains(invitation, token) {
		t.Fatal("unexpected key in invitation")
	}
	t.Log("host loaded CLI profile; wrong key visible and correct key reconnected in settings before fallback poll")
	for _, link := range []string{invitation, "request"} {
		func() {
			ctx, cancel := context.WithTimeout(t.Context(), 35*time.Second)
			defer cancel()
			exe, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			cmd := exec.CommandContext(ctx, exe, "-test.run=^TestRelayNativePairing$")
			cmd.Env = append(os.Environ(), "WORK_RELAY_TEST_CLIENT=1")
			pipe, err := cmd.StdinPipe()
			if err != nil {
				t.Fatal(err)
			}
			defer pipe.Close()
			stdout, err := cmd.StdoutPipe()
			if err != nil {
				t.Fatal(err)
			}
			if err = cmd.Start(); err != nil {
				t.Fatal(err)
			}
			defer func() {
				if cmd.ProcessState == nil {
					cancel()
					_ = cmd.Wait()
				}
			}()
			fmt.Fprintln(pipe, nativeRoadmap.Projects.Current)
			fmt.Fprintln(pipe, link)
			if link != "request" {
				run(`await clickLabel('允许连接',await wait(()=>dialog()));await wait(()=>!dialog());`)
			}
			scan := bufio.NewScanner(stdout)
			peer := ""
			var logs []string
			for scan.Scan() {
				line := scan.Text()
				if request, ok := strings.CutPrefix(line, "pair-request "); ok {
					run(`await clickLabel('导入申请');const text=await wait(()=>dialog()?.querySelector('textarea'));
     fillField(text,` + fmt.Sprintf("%q", request) + `);await clickLabel('查看申请',dialog());await clickLabel('确认授权',dialog());`)
					grant := output()
					run(`await clickLabel('关闭',dialog());await wait(()=>!dialog()&&document.body.innerText.includes('待首次连接'));`)
					fmt.Fprintln(pipe, grant)
				} else if id, ok := strings.CutPrefix(line, "paired "); ok {
					peer = id
				} else if !strings.Contains(line, "work://") {
					logs = append(logs, line)
				}
			}
			if err = cmd.Wait(); err != nil || peer == "" {
				t.Fatalf("remote child: %v %v", err, logs)
			}
			run(`await wait(()=>document.body.innerText.includes('已授权设备')&&!document.body.innerText.includes('待首次连接'));`)
			status, err := r.Status(ctx)
			if err != nil || len(status.Authorized) != 1 || status.Authorized[0].Device.ID != peer || status.Authorized[0].Expires != 0 {
				t.Fatal("unexpected authorization", err)
			}
			run(`await clickLabel('撤销授权');await clickLabel('撤销设备授权',await wait(()=>dialog()));await wait(()=>!dialog()&&!document.body.innerText.includes('已授权设备'));`)
			if remaining, err := r.Status(ctx); err != nil || len(remaining.Authorized) != 0 {
				t.Fatal("revoke failed", err)
			}
			t.Logf("offline grant=%t: separate native client connected via relay, checked remote workspace and host authorization, then revoked", link == "request")
		}()
	}
}

func clearNativeRequest(t *testing.T) {
	t.Helper()
	n, err := nativeRoadmap.remote.load()
	if err != nil {
		t.Error(err)
		return
	}
	if err = n.CancelPair("request"); err != nil {
		t.Error(err)
	}
}

// A second workbench must not keep a link (or a revoke action) for a
// superseded request, even when both requests expire in the same second.
func TestRelayNativeSharedRequests(t *testing.T) {
	_, first, firstOutput := nativeRelayWindow(t)
	_, second, secondOutput := nativeRelayWindow(t)
	defer clearNativeRequest(t)
	first(`await clickLabel('生成异地申请');`)
	old := firstOutput()
	second(`await wait(()=>$('#remote-servers').innerText.includes('等待异地授权'),2000);
 await clickLabel('生成异地申请');`)
	if secondOutput() == old {
		t.Fatal("replacement did not issue a new request")
	}
	first(`await wait(()=>dialog()?.innerText.includes('失效')||dialog()?.innerText.includes('已过期'),2000);
 if(dialog().querySelector('textarea')||dialog().innerText.includes('复制')||[...dialog().querySelectorAll('button')].some(b=>b.innerText.trim()==='撤销'))throw Error('stale request remains actionable');
 await clickLabel('关闭',dialog());await wait(()=>!dialog());`)
	second(`await clickLabel('撤销',dialog());await wait(()=>!dialog());`)
	first(`await wait(()=>!$('#remote-servers').innerText.includes('等待异地授权'),2000);`)
	t.Log("both workbenches reflected issuance, replacement and withdrawal without reopening settings")
}
