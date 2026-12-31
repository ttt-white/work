//go:build roadmap_native && !plugin_native && !windows

package backend

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"

	"ttjl/work/internal/remote"
)

// TestMobileNativeDesktop runs in the browser fixture's own process. It uses
// the production desktop settings and the exact node serving the H5 client.
func TestMobileNativeDesktop(t *testing.T) {
	if os.Getenv("WORK_MOBILE_NATIVE_WINDOW") != "1" {
		t.Skip("started by the mobile window tests")
	}
	runMobileBrowser(t, func(host *remote.Node) mobilePairing {
		return nativeMobileDesktop(t, host)
	})
}

func nativeMobileDesktop(t *testing.T, host *remote.Node) mobileDesktopPairing {
	t.Helper()
	service := nativeRoadmap.remote
	service.mu.Lock()
	previous := service.node
	service.node = host
	service.mu.Unlock()
	t.Cleanup(func() { service.mu.Lock(); service.node = previous; service.mu.Unlock() })
	go host.WatchChanges(func() { _ = RemoteStatusChanged.Broadcast(true) })
	_, run, output := nativeRelayWindow(t)
	run(`await wait(()=>$('#remote-sharing')?.innerText.includes('中继已连接'));`)
	return mobileDesktopPairing{host, run, output}
}

type mobileDesktopPairing struct {
	host   *remote.Node
	run    func(string)
	output func() string
}

func (d mobileDesktopPairing) Grant(request string) (string, error) {
	approval, err := remote.Inspect(request)
	if err != nil {
		return "", err
	}
	d.run(`await clickLabel('导入申请');fillField(await wait(()=>dialog()?.querySelector('textarea')),` + fmt.Sprintf("%q", request) + `);
 await clickLabel('查看申请',dialog());await clickLabel('确认授权',dialog());`)
	link := d.output()
	d.run(`await clickLabel('关闭',dialog());await wait(()=>!dialog());`)
	if devices := d.host.Status().Authorized; len(devices) != 1 || devices[0].Device.ID != approval.Device.ID {
		return "", errors.New("wrong mobile grant")
	}
	return link, nil
}

func (d mobileDesktopPairing) Decide(id string, allow bool) error {
	if p := d.host.Status().Pending; p == nil || p.Device.ID != id || !allow {
		return errors.New("expected one pending device to approve")
	}
	d.run(`await clickLabel('审核请求');await clickLabel('允许连接',await wait(()=>dialog()));await wait(()=>!dialog()&&document.body.innerText.includes('已授权设备'));`)
	if devices := d.host.Status().Authorized; len(devices) != 1 || devices[0].Device.ID != id {
		return errors.New("wrong mobile authorization")
	}
	return nil
}

func (d mobileDesktopPairing) Revoke(id string) error {
	if devices := d.host.Status().Authorized; len(devices) != 1 || devices[0].Device.ID != id {
		return errors.New("unexpected device to revoke")
	}
	d.run(`await clickLabel('撤销授权');await clickLabel('撤销设备授权',await wait(()=>dialog()));await wait(()=>!dialog()&&!document.body.innerText.includes('已授权设备'));`)
	if len(d.host.Status().Authorized) != 0 {
		return errors.New("authorization still present")
	}
	return nil
}

// Reuse the browser suite's complete acceptance cases. Each case launches a
// separate desktop test process and an isolated, headed mobile browser.
func mobileNativeCase(t *testing.T, pattern string, count int) {
	t.Helper()
	if os.Getenv("WORK_MOBILE_TEST_SITE") == "" || os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires the production mobile and desktop builds")
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), "node", "--test", "--test-reporter=tap", "--test-name-pattern=^H5 (webkit|chromium) ("+pattern+")", "tests/browser/mobile/mobile.test.mjs")
	cmd.Dir = "../.."
	cmd.Env = append(os.Environ(), "WORK_MOBILE_HOST_BINARY="+exe, "WORK_MOBILE_NATIVE_WINDOW=1")
	output, err := cmd.CombinedOutput()
	for _, line := range strings.Split(string(output), "\n") {
		if strings.HasPrefix(line, "ok ") {
			t.Log(line)
			count--
		}
	}
	if err != nil || count != 0 || !strings.Contains(string(output), "# skipped 0\n") {
		t.Fatalf("mobile browser: %v; unmatched cases: %d\n%s", err, count, output)
	}
}

func TestMobileNativeBatchStage(t *testing.T) { mobileNativeCase(t, "Git 分组折叠", 2) }
func TestMobileNativePairExpiry(t *testing.T) { mobileNativeCase(t, "异地申请过期", 2) }
func TestMobileNativeTakeover(t *testing.T) {
	mobileNativeCase(t, "同步电脑对话、授权接管|跟随电脑新一轮对话", 4)
}
