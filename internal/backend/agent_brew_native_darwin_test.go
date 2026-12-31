//go:build roadmap_native && !plugin_native && darwin

package backend

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// Only the Homebrew engine is real: both packages and the cask feed are local
// fixtures. Homebrew uses its own sandbox and a temporary prefix without user
// taps, API downloads, analytics, metadata refresh or global installs.
func TestNativeHomebrewUpdate(t *testing.T) {
	if os.Getenv("WORK_TEST_ISOLATED_BREW") != "1" || os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires WORK_TEST_ISOLATED_BREW=1 and WORK_AUDIT_DIST")
	}
	brew, err := exec.LookPath("brew")
	if err != nil {
		t.Fatal(err)
	}
	brew, err = filepath.EvalSymlinks(brew)
	if err != nil || !filepath.IsAbs(brew) || filepath.Base(filepath.Dir(brew)) != "bin" {
		t.Fatal("expected a Homebrew installation")
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(root, "prefix", "bin")
	ctx, stop := context.WithTimeout(t.Context(), 90*time.Second)
	defer stop()
	// This launcher allows only the fixed local fixture packages. It also
	// verifies all writable installation roots before invoking install/upgrade.
	nativeOfflineCLI(t, "brew", fmt.Sprintf(`
import hashlib,os,shutil,subprocess,sys,tarfile
from pathlib import Path
root=Path(%q)
os.chdir(root)
brew=root/'prefix'
app=brew/'bin/brew'
env={k:v for k,v in os.environ.items() if k in ['HOME','USER','LOGNAME']}
env.update(PATH='/usr/bin:/bin:/usr/sbin:/sbin',LANG='en_US.UTF-8',TMPDIR=str(root/'tmp'),XDG_CONFIG_HOME=str(root/'config'),XDG_CACHE_HOME=str(root/'cache'),XDG_DATA_HOME=str(root/'data'),HOMEBREW_CACHE=str(root/'cache'),HOMEBREW_LOGS=str(root/'logs'),HOMEBREW_TEMP=str(root/'tmp'),HOMEBREW_GIT_PATH=str(root/'git'))
for flag in ('NO_AUTO_UPDATE','NO_ANALYTICS','NO_INSTALL_CLEANUP','NO_INSTALLED_DEPENDENTS_CHECK','NO_ENV_HINTS','NO_INSTALL_FROM_API','NO_BOOTSNAP'):
    env['HOMEBREW_'+flag]='1'
formula=brew/'Library/Taps/homebrew/homebrew-core/Formula/p/pi-coding-agent.rb'
cask=brew/'Library/Taps/homebrew/homebrew-cask/Casks/c/codex.rb'
agy=cask.parents[1]/'a/antigravity-cli.rb'
def binary(name,version):
    path=root/name
    path.write_text('#!/bin/sh\n[ "$1" = --version ] || exit 1\necho '+version+'\n')
    path.chmod(0o700)
    return path
def packages(pi,codex,agy_version):
    archive=root/f'pi-coding-agent-{pi}.tar.gz'
    with tarfile.open(archive,'w:gz')as a:a.add(binary('pi',pi),arcname='pi')
    formula.write_text(f'''class PiCodingAgent < Formula
  desc "Local Pi test fixture"
  homepage "https://example.invalid/"
  url "{archive.as_uri()}"
  sha256 "{hashlib.sha256(archive.read_bytes()).hexdigest()}"
  license "MIT"
  def install
    bin.install "pi"
  end
end
''')
    target=binary('codex-'+codex,codex)
    cask.write_text(f'''cask "codex" do
  version "{codex}"
  sha256 "{hashlib.sha256(target.read_bytes()).hexdigest()}"
  url "{target.as_uri()}"
  name "Local Codex fixture"
  homepage "https://example.invalid/"
  container type: :naked
  binary "{target.name}", target: "codex"
end
''')
    bundle=root/f'antigravity-{agy_version}.tar.gz'
    with tarfile.open(bundle,'w:gz') as a:a.add(binary('antigravity',agy_version.split(',')[0]),arcname='antigravity')
    agy.write_text(f'''cask "antigravity-cli" do
  version "{agy_version}"
  sha256 "{hashlib.sha256(bundle.read_bytes()).hexdigest()}"
  url "{bundle.as_uri()}"
  name "Local Antigravity fixture"
  homepage "https://example.invalid/"
  command_wrapper "agy", executable: "#{{staged_path}}/antigravity", env: {{ "AGY_CLI_DISABLE_AUTO_UPDATE" => "true" }}
end
''')
def check_prefix():
    for option,target in [('--prefix',brew),('--cellar',brew/'Cellar'),('--caskroom',brew/'Caskroom'),('--cache',root/'cache')]:
        assert subprocess.check_output([str(app),option],env=env,text=True).strip()==str(target)
args=sys.argv[1:]
if args in [['--cellar'],['--caskroom']]:
    if (root/'other-prefix').exists():
        print(root/'other-prefix')
        sys.exit(0)
    os.execve(app,[str(app)]+args,env)
if args==['setup']:
    for p in [app.parent,formula.parent,cask.parent,agy.parent,root/'tmp',root/'logs',root/'cache',root/'config']:
        p.mkdir(parents=True,exist_ok=True)
    original=Path(%q)
    subprocess.run(['/bin/cp','-cR',str(original.parent.parent/'Library/Homebrew'),str(brew/'Library')],check=True)
    shutil.copyfile(original,app)
    app.chmod(0o500)
    git=root/'git'
    git.write_text('#!/bin/sh\nexport GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1\nexec /usr/bin/git "$@"\n')
    git.chmod(0o700)
    check_prefix()
    packages('1.8.1','0.177.0','1.6.5,6320729260687360')
    for package in [['--formula','pi-coding-agent'],['--cask','codex'],['--cask','antigravity-cli']]:
        subprocess.run([str(app),'install']+package,env=env,check=True)
    packages('1.8.2','0.178.0','1.6.6,5246849309868032')
    sys.exit(0)
assert args in [['info','--json=v2','--formula','pi-coding-agent'],['upgrade','--formula','pi-coding-agent'],['upgrade','--cask','codex'],['upgrade','--cask','antigravity-cli']]
if args[0]=='upgrade':
    if (root/'other-prefix').exists():
        (root/'wrong-upgrade').touch()
        sys.exit(1)
    check_prefix()
    with open('upgrade.log','a') as log:
        os.dup2(log.fileno(),1)
        os.dup2(log.fileno(),2)
os.execve(app,[str(app)]+args,env)
`, root, brew))
	launcher := agentCommand(ctx, "brew", root).Path
	if launcher == "" || launcher == brew {
		t.Fatal("missing isolated launcher")
	}
	t.Setenv("PATH", filepath.Dir(launcher)+":"+bin+":/usr/bin:/bin")
	cmd := exec.CommandContext(ctx, launcher, "setup")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("setup: %v: %s", err, out[max(0, len(out)-1800):])
	}
	t.Cleanup(func() {
		if t.Failed() {
			out, _ := os.ReadFile(filepath.Join(root, "upgrade.log"))
			t.Log(string(out[max(0, len(out)-1800):]))
		}
	})
	previous := cliReleaseClient
	t.Cleanup(func() { cliReleaseClient = previous })
	cliReleaseClient = &http.Client{Transport: cliFeed(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() == "https://formulae.brew.sh/api/cask/antigravity-cli.json" {
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"version":"1.6.6,5246849309868032"}`))}, nil
		}
		if r.URL.String() != "https://formulae.brew.sh/api/cask/codex.json" {
			return nil, errors.New("unexpected release feed")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"version":"0.178.0"}`))}, nil
	})}
	for _, tc := range []struct{ agent, binary, label, path, command, old, latest string }{
		{"pi", "pi", "Pi", "Cellar/pi-coding-agent", "brew upgrade --formula pi-coding-agent", "1.8.1", "1.8.2"},
		{"antigravity", "agy", "Antigravity", "Caskroom/antigravity-cli", "brew upgrade --cask antigravity-cli", "1.6.5", "1.6.6"},
		{"codex", "codex", "Codex", "Caskroom/codex", "brew upgrade --cask codex", "0.177.0", "0.178.0"},
	} {
		t.Run(tc.agent, func(t *testing.T) {
			verify := func(version string) {
				t.Helper()
				entry := agentCommand(ctx, tc.binary, root).Path
				if tc.agent == "antigravity" {
					if version == tc.old {
						version += ",6320729260687360"
					} else {
						version += ",5246849309868032"
					}
					version = filepath.Join(version, ".homebrew-command-wrappers")
				}
				resolved, err := filepath.EvalSymlinks(entry)
				if err != nil || entry != filepath.Join(bin, tc.binary) || !strings.HasPrefix(resolved, filepath.Join(root, "prefix", tc.path, version)+"/") {
					t.Fatal("unexpected package", entry, resolved, err)
				}
			}
			verify(tc.old)
			before := inspectCLI(ctx, tc.agent, root, true)
			if before.InstallMethod != "brew" || before.UpdateCommand != tc.command || before.Manual || !before.UpdateAvailable || before.Latest != tc.latest || before.Version != tc.old {
				t.Fatal(before)
			}
			fixture := func(c context.Context, call mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
				switch call.Method {
				case "AppService.CheckAgentCLIs":
					return nativeCLIInventory(inspectCLI(c, tc.agent, root, true)), nil
				case "AppService.UpdateAgentCLI":
					if call.Args[0] != tc.agent || call.Args[1] != tc.old || call.Args[2] != before.UpdateTarget || agentCommand(c, "brew", root).Path != launcher {
						return nil, errors.New("unexpected target")
					}
				}
				return next(c)
			}
			_, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool { return c.Method == "AppService.UpdateAgentCLI" }, fixture)
			other := filepath.Join(root, "other-prefix")
			if tc.agent == "antigravity" {
				if err := os.Mkdir(other, 0700); err != nil {
					t.Fatal(err)
				}
			}
			run(fmt.Sprintf(`(await wait(()=>$('[data-app-rail-item="account"]'))).click();
 (await wait(()=>$('[data-settings-nav="agents"]'))).click();
 (await wait(()=>$('button[aria-label="刷新安装状态、版本和模型"]:not(:disabled)'))).click();
 const row=()=>$('[data-agent-settings="%s"]');const button=()=>row()?.querySelector('button[aria-label="更新 %s"]:not(:disabled)');
 (await wait(()=>row()?.textContent.includes(%q)&&button(),16000)).click();`, tc.agent, tc.label, tc.old+" → "+tc.latest))
			if tc.agent == "antigravity" {
				run(`const row=()=>$('[data-agent-settings="antigravity"]');
 await wait(()=>row().textContent.includes('无法确认当前 Homebrew') && row().textContent.includes('重试'));`)
				verify(tc.old)
				if _, err := os.Stat(filepath.Join(root, "wrong-upgrade")); !os.IsNotExist(err) {
					t.Fatal("dispatched to another Homebrew installation")
				}
				if err := os.Remove(other); err != nil {
					t.Fatal(err)
				}
				run(`(await wait(()=>$('[data-agent-settings="antigravity"] button[aria-label="更新 Antigravity"]:not(:disabled)'))).click();`)
			}
			run(fmt.Sprintf(`const row=()=>$('[data-agent-settings="%s"]');
 await wait(()=>{const text=row()?.textContent||'';if(/更新失败|未检测到版本变化/.test(text))throw Error(text);return text.includes(%q)&&!text.includes(%q)&&!row()?.querySelector('button[aria-label="更新 %s"]')},30000);`, tc.agent, tc.latest, tc.old, tc.label))
			verify(tc.latest)
			after := inspectCLI(ctx, tc.agent, root, true)
			if after.Version != tc.latest || after.Latest != tc.latest || after.UpdateAvailable {
				t.Fatal(after)
			}
			t.Logf("real %s with local fixture %s → %s; verified new symlink and CLI version", tc.command, tc.old, tc.latest)
		})
	}
}
