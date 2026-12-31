//go:build roadmap_native && !plugin_native

package backend

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// A dedicated non-activating browser accepts one local URL, opens it in a
// non-persistent WebKit view, and exits. No URL scheme is registered.
const portBrowserSwift = `import AppKit
import WebKit
final class Browser: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    let view: WKWebView = {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        return WKWebView(frame: .zero, configuration: config)
    }()
    func application(_ application: NSApplication, open urls: [URL]) {
        guard urls.count == 1, let url = urls.first,
              url.absoluteString == "http://localhost:PORT_NUMBER" else {exit(2)}
        view.navigationDelegate = self
        view.load(URLRequest(url: url))
    }
    func webView(_ v: WKWebView, didFinish nav: WKNavigation!) {
        v.evaluateJavaScript("document.title + '@' + location.host") { value, err in
            guard let value = value as? String,
                  value == "Work local service@localhost:PORT_NUMBER" else {exit(3)}
            v.evaluateJavaScript("fetch('/rendered')")
            DispatchQueue.main.asyncAfter(deadline: .now()+0.5){exit(0)}
        }
    }
}
let app = NSApplication.shared
let browser = Browser()
app.delegate = browser
app.setActivationPolicy(.prohibited)
DispatchQueue.main.asyncAfter(deadline: .now()+12){exit(4)}
app.run()`

func makePortBrowser(t *testing.T, port string) string {
	t.Helper()
	root := t.TempDir()
	bundle := filepath.Join(root, "LinkReader.app")
	binary := filepath.Join(bundle, "Contents", "MacOS", "LinkReader")
	if err := os.MkdirAll(filepath.Dir(binary), 0700); err != nil {
		t.Fatal(err)
	}
	plist := `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
    <key>CFBundleIdentifier</key><string>invalid.example.work.links.PORT_NUMBER</string>
    <key>CFBundleExecutable</key><string>LinkReader</string>
    <key>CFBundlePackageType</key><string>APPL</string><key>LSBackgroundOnly</key><true/>
    </dict></plist>`
	src := filepath.Join(root, "main.swift")
	for path, data := range map[string]string{src: portBrowserSwift, filepath.Join(bundle, "Contents", "Info.plist"): plist} {
		if err := os.WriteFile(path, []byte(strings.ReplaceAll(data, "PORT_NUMBER", port)), 0600); err != nil {
			t.Fatal(err)
		}
	}
	cmd := exec.CommandContext(t.Context(), "/usr/bin/swiftc", src, "-o", binary)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("browser: %v %s", err, output)
	}
	return bundle
}

// A Go test overlay changes only the system browser choice at the last
// call site. The actual IPC, current-process check and URL construction
// remain in OpenWorkspacePort. Never open the user's default browser.
var testPortTarget func(string) error
var testPortOverlay bool

func TestLinksNativeWorkspacePort(t *testing.T) {
	if os.Getenv("WORK_AUDIT_LINKS") != "1" || os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires opt-in and built frontend")
	}
	if testPortOverlay {
		runPortBrowser(t)
		return
	}
	root := t.TempDir()
	src, err := filepath.Abs("workspace_ports.go")
	if err != nil {
		t.Fatal(err)
	}
	original, err := os.ReadFile(src)
	if err != nil {
		t.Fatal(err)
	}
	const dispatch = "return mygo.Shell.OpenExternal("
	if strings.Count(string(original), dispatch) != 1 {
		t.Fatal("unexpected external dispatch implementation")
	}
	code := strings.Replace(string(original), dispatch, "_ = mygo.Shell.OpenExternal; return testPortTarget(", 1) + "\nfunc init(){testPortOverlay=true}\n"
	replacement := filepath.Join(root, "ports.go")
	overlay := filepath.Join(root, "browser.json")
	mapping, err := json.Marshal(map[string]any{"Replace": map[string]string{src: replacement}})
	if err != nil {
		t.Fatal(err)
	}
	for path, data := range map[string][]byte{replacement: []byte(code), overlay: mapping} {
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	cmd := exec.CommandContext(t.Context(), "go", "test", "-tags", "roadmap_native", "-count=1", "-overlay", overlay, "-run", "^TestLinksNativeWorkspacePort$", "-timeout=85s", "-v", ".")
	output, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(output), "browser verified port") {
		t.Fatalf("%v %s", err, output)
	}
	t.Log(string(output))
}

func runPortBrowser(t *testing.T) {
	// Run a separate listener: Work deliberately ignores its own process.
	root := t.TempDir()
	service := exec.CommandContext(t.Context(), "python3", "-I", "-c", `from http.server import BaseHTTPRequestHandler,HTTPServer
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/rendered':open('verified','w').write(self.headers['Host'])
        self.send_response(200);self.send_header('Content-Type','text/html');self.end_headers()
        self.wfile.write(b'<title>Work local service</title>')
server=HTTPServer(('127.0.0.1',0),Handler)
print(server.server_port,flush=True)
server.serve_forever()`)
	service.Dir = root
	service.Env = []string{"PATH=/usr/bin:/bin"}
	output, err := service.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = service.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if service.ProcessState == nil {
			_ = service.Process.Kill()
			_ = service.Wait()
		}
	}()
	line, err := bufio.NewReader(output).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	port := strings.TrimSpace(line)
	num, err := strconv.Atoi(port)
	if err != nil {
		t.Fatal(err)
	}
	bundle := makePortBrowser(t, port)
	address := "localhost:" + port
	opened := make(chan error, 2)
	testPortTarget = func(url string) error {
		if url != "http://"+address {
			err := fmt.Errorf("wrong destination: %q", url)
			opened <- err
			return err
		}
		cmd := exec.CommandContext(t.Context(), "/usr/bin/open", "-n", "-g", "-j", "-W", "-a", bundle, url)
		out, err := cmd.CombinedOutput()
		if err != nil {
			err = fmt.Errorf("Launch Services: %w %s", err, out)
		}
		opened <- err
		return err
	}
	run, _ := externalLinkWindow(t, func(call mygo.CallInfo) bool { return call.Method == "AppService.OpenWorkspacePort" }, func(ctx context.Context, call mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
		if call.Method != "AppService.WorkspacePorts" {
			return next(ctx)
		}
		ports, err := nativeRoadmap.WorkspacePorts(ctx)
		if err != nil {
			return nil, err
		}
		for _, row := range ports {
			if row.Port == num && row.PID == service.Process.Pid {
				return []WorkspacePort{row}, nil
			}
		}
		return []WorkspacePort{}, nil
	})
	run(`(await wait(()=>$('[data-ports-trigger]'))).click();
    (await wait(()=>$('[data-external-ports]'))).click();
    window.portButton=()=>$('[data-workspace-port="` + port + `"] [aria-label="在浏览器中打开"]');
    (await wait(portButton)).click()`)
	select {
	case err := <-opened:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("no browser launch")
	}
	data, err := os.ReadFile(filepath.Join(root, "verified"))
	if err != nil || string(data) != address {
		t.Fatal("no successful render", string(data), err)
	}
	_ = service.Process.Kill()
	_ = service.Wait()
	run(`portButton().click();await wait(()=>document.body.innerText.includes('端口已关闭或进程已变化，请刷新后重试'));`)
	select {
	case <-opened:
		t.Fatal("stale port opened a URL")
	default:
	}
	t.Log("browser verified port and stale listener was rejected before dispatch")
}
