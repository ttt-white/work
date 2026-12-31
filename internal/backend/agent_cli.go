package backend

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"golang.org/x/mod/semver"
)

// Installation is independent of account sign-in and model discovery.
type AgentCLI struct {
	InstallMethod   string `json:"installMethod"`
	Agent           string `json:"agent"`
	Path            string `json:"path"`
	Version         string `json:"version"`
	Latest          string `json:"latest"`
	UpdateAvailable bool   `json:"updateAvailable"`
	UpdateCommand   string `json:"updateCommand"`
	UpdateTarget    string `json:"updateTarget"`
	Manual          bool   `json:"manual"`
	Problem         string `json:"problem"`
}

var cliAgents = func() []string {
	var ids []string
	for _, spec := range agentSpecs {
		ids = append(ids, spec.ID)
	}
	return ids
}()
var cliReleaseClient = &http.Client{}
var cliVersionPattern = regexp.MustCompile(`\b(?:[vV])?(\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?)\b`)

func parseCLIVersion(text string) string {
	version := cliVersionPattern.FindStringSubmatch(text)
	if len(version) != 2 || !semver.IsValid("v"+version[1]) {
		return ""
	}
	return version[1]
}

func readCLIVersion(ctx context.Context, agent, home string) AgentCLI {
	row := AgentCLI{Agent: agent}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	args := []string{"--version"}
	if spec, ok := specFor(agent); ok && len(spec.VersionArgs) > 0 {
		args = spec.VersionArgs
	}
	cmd := agentCommand(ctx, terminalBinary(ctx, agent, home), home, args...)
	if cmd.Path == "" {
		return row
	}
	row.Path = cliEntryPath(cmd)
	cmd.Env = append(cmd.Env, "AGY_CLI_DISABLE_AUTO_UPDATE=true", "DISABLE_AUTOUPDATER=1", "PI_SKIP_VERSION_CHECK=1", "NO_COLOR=1")
	out, diagnostic := &cappedWriter{limit: 16 << 10}, &cappedWriter{limit: 16 << 10}
	cmd.Stdout, cmd.Stderr = out, diagnostic
	if cmd.Run() == nil && !out.exceeded {
		// A runtime warning on stderr can mention an unrelated version.
		text := strings.TrimSpace(out.buffer.String())
		if text == "" && !diagnostic.exceeded {
			text = diagnostic.buffer.String()
		}
		row.Version = parseCLIVersion(text)
	}
	if row.Version == "" {
		row.Problem = "无法读取本机版本，请检查命令是否能正常运行"
	}
	return row
}

func readCLI(ctx context.Context, agent, home string) AgentCLI {
	row := readCLIVersion(ctx, agent, home)
	source := cliRelease(&row, home)
	if row.Version != "" && !row.Manual {
		_, row.UpdateTarget = cliUpdateCommand(ctx, home, row, source)
	}
	return row
}

// A launcher may be redirected to a different installation of the same version.
// Bind a card to both the CLI and its updater (which can be a separate brew),
// including the resolved links and release channel. No client path is executed.
func cliUpdateCommand(ctx context.Context, home string, row AgentCLI, source cliSource) (*exec.Cmd, string) {
	args := strings.Fields(row.UpdateCommand)
	if row.Manual || len(args) == 0 {
		return nil, ""
	}
	cmd := agentCommand(ctx, args[0], home, args[1:]...)
	if row.InstallMethod != "brew" && cliEntryPath(cmd) != row.Path {
		return nil, ""
	}
	entry, err := filepath.EvalSymlinks(row.Path)
	if err != nil {
		return nil, ""
	}
	updater, err := filepath.EvalSymlinks(cmd.Path)
	if err != nil {
		return nil, ""
	}
	key := strings.Join([]string{row.Agent, row.Path, entry, row.InstallMethod, row.UpdateCommand, cmd.Path, updater, source.url, source.formula}, "\x00")
	return cmd, fmt.Sprintf("%x", sha256.Sum256([]byte(key)))
}

// A PATH may mix /usr/local and /opt/homebrew, or point at a wrapper
// that switches installations without changing its own path. Ask the exact
// updater that will run where it keeps this kind of package.
func brewOwnsCLI(ctx context.Context, cmd *exec.Cmd, entry string) bool {
	if len(cmd.Args) != 4 || cmd.Args[1] != "upgrade" {
		return false
	}
	var option string
	switch cmd.Args[2] {
	case "--formula":
		option = "--cellar"
	case "--cask":
		option = "--caskroom"
	default:
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	probe := exec.CommandContext(ctx, cmd.Path, option)
	backgroundCommand(probe)
	probe.Dir, probe.WaitDelay = cmd.Dir, cmd.WaitDelay
	probe.Env = append(slices.Clone(cmd.Env), "HOMEBREW_NO_AUTO_UPDATE=1", "HOMEBREW_NO_ANALYTICS=1")
	out := &cappedWriter{limit: 16 << 10}
	probe.Stdout = out
	if probe.Run() != nil || out.exceeded {
		return false
	}
	root := strings.TrimSpace(out.buffer.String())
	if !filepath.IsAbs(root) {
		return false
	}
	root, err := filepath.EvalSymlinks(root)
	if err != nil {
		return false
	}
	path, err := filepath.EvalSymlinks(entry)
	return err == nil && strings.HasPrefix(path, filepath.Join(root, cmd.Args[3])+string(filepath.Separator))
}

// A Windows npm shim resolves to node plus its script. A native CLI may also
// have a version subcommand, which must never be mistaken for a file path.
func cliEntryPath(cmd *exec.Cmd) string {
	name := strings.ToLower(filepath.Base(cmd.Path))
	if (name == "node.exe" || name == "node" || name == "bun.exe" || name == "bun") && len(cmd.Args) > 1 {
		switch strings.ToLower(filepath.Ext(cmd.Args[1])) {
		case ".js", ".mjs", ".cjs":
			return cmd.Args[1]
		}
	}
	return cmd.Path
}

func claudeChannel(home string) string {
	managed := "/etc/claude-code"
	switch runtime.GOOS {
	case "darwin":
		managed = "/Library/Application Support/ClaudeCode"
	case "windows":
		managed = filepath.Join(os.Getenv("ProgramFiles"), "ClaudeCode")
	}
	managed = skillConfigDir("CLAUDE_CODE_MANAGED_SETTINGS_PATH", managed)
	if filepath.Ext(managed) != ".json" {
		managed = filepath.Join(managed, "managed-settings.json")
	}
	user := filepath.Join(skillConfigDir("CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude")), "settings.json")
	for _, path := range []string{managed, user} {
		f, err := os.Open(path)
		if err != nil {
			continue
		}
		var settings struct{ AutoUpdatesChannel string }
		err = json.NewDecoder(io.LimitReader(f, 1<<20)).Decode(&settings)
		f.Close()
		if err == nil && (settings.AutoUpdatesChannel == "latest" || settings.AutoUpdatesChannel == "stable") {
			return settings.AutoUpdatesChannel
		}
	}
	return "latest"
}

type cliSource struct {
	url     string
	formula string
}

// Pair the release feed with the owner of the resolved executable. Commands
// consist only of fixed arguments, never values supplied by the WebView or feed.
func cliRelease(row *AgentCLI, home string) cliSource {
	path, err := filepath.EvalSymlinks(row.Path)
	if err != nil {
		path = row.Path
	}
	path = strings.ReplaceAll(filepath.ToSlash(path), "\\", "/")
	if source, handled := installationRelease(row, home, path); handled {
		return source
	}
	const npm = "https://registry.npmjs.org/"
	for _, keg := range []struct{ agent, kind, name string }{
		{"pi", "formula", "pi-coding-agent"}, {"codex", "cask", "codex"}, {"codex", "formula", "codex"},
		{"claude", "cask", "claude-code"}, {"claude", "cask", "claude-code@latest"},
		{"antigravity", "cask", "antigravity-cli"},
	} {
		dir := "/Cellar/"
		if keg.kind == "cask" {
			dir = "/Caskroom/"
		}
		if row.Agent == keg.agent && strings.Contains(path, dir+keg.name+"/") {
			row.InstallMethod = "brew"
			row.UpdateCommand = "brew upgrade --" + keg.kind + " " + keg.name
			if keg.kind == "formula" {
				return cliSource{formula: keg.name}
			}
			return cliSource{url: "https://formulae.brew.sh/api/cask/" + keg.name + ".json"}
		}
	}
	switch row.Agent {
	case "pi":
		row.InstallMethod = "native"
		row.UpdateCommand = "pi update --self"
		if strings.Contains(path, "/node_modules/") || semver.Compare("v"+row.Version, "v1.0.0") < 0 {
			row.UpdateCommand = "npm install -g @earendil-works/pi-coding-agent@latest"
			row.Manual = true
		}
		return cliSource{url: npm + "@earendil-works%2fpi-coding-agent/latest"}
	case "claude":
		row.InstallMethod = "native"
		row.UpdateCommand = "claude update"
		if strings.Contains(strings.ToLower(path), "/winget/packages/anthropic.claudecode_") {
			row.Manual = true
			row.InstallMethod = "winget"
			row.UpdateCommand = "winget upgrade --id Anthropic.ClaudeCode -e"
		}
		channel := claudeChannel(home)
		if strings.Contains(path, "/node_modules/") {
			return cliSource{url: npm + "@anthropic-ai%2fclaude-code/" + channel}
		}
		return cliSource{url: "https://downloads.claude.ai/claude-code-releases/" + channel}
	case "codex":
		row.InstallMethod = "native"
		row.UpdateCommand = "codex update"
		if strings.Contains(path, ".app/Contents/") {
			row.Manual = true
			row.InstallMethod = "bundled"
			row.UpdateCommand = "" // bundled with the desktop app
		} else if strings.Contains(strings.ToLower(path), "/winget/packages/openai.codex_") {
			row.Manual = true
			row.InstallMethod = "winget"
			row.UpdateCommand = "winget upgrade --id OpenAI.Codex -e"
		} else if semver.Compare("v"+row.Version, "v0.126.0") < 0 {
			row.Manual = true
			row.UpdateCommand = "npm install -g @openai/codex@latest"
		}
		if strings.Contains(path, "/node_modules/") {
			return cliSource{url: npm + "@openai%2fcodex/latest"}
		}
		return cliSource{url: "https://api.github.com/repos/openai/codex/releases/latest"}
	case "antigravity":
		row.InstallMethod = "native"
		row.UpdateCommand = "agy update"
		platform := runtime.GOOS + "_" + runtime.GOARCH
		if runtime.GOOS == "linux" {
			if files, _ := filepath.Glob("/lib/ld-musl-*.so.1"); len(files) > 0 {
				platform += "_musl"
			}
		}
		return cliSource{url: "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/" + platform + ".json"}
	}
	return cliSource{}
}

// Homebrew may use a mirror or a local tap that has not caught up with the
// public API. Only advertise a formula upgrade that this brew can perform.
func inspectFormula(ctx context.Context, home, formula string, row *AgentCLI) {
	ctx, cancel := context.WithTimeout(ctx, 7*time.Second)
	defer cancel()
	cmd := agentCommand(ctx, "brew", home, "info", "--json=v2", "--formula", formula)
	cmd.Env = append(cmd.Env, "HOMEBREW_NO_AUTO_UPDATE=1", "HOMEBREW_NO_ANALYTICS=1")
	out := &cappedWriter{limit: 1 << 20}
	cmd.Stdout = out
	var info struct {
		Formulae []struct {
			Name     string
			Versions struct{ Stable string }
			Outdated *bool
			Pinned   bool
			Disabled bool
		}
	}
	if cmd.Run() != nil || out.exceeded || json.Unmarshal(out.buffer.Bytes(), &info) != nil || len(info.Formulae) != 1 {
		return
	}
	pkg := info.Formulae[0]
	latest := pkg.Versions.Stable
	if pkg.Name != filepath.Base(formula) || pkg.Outdated == nil || latest == "" || parseCLIVersion(latest) != latest {
		return
	}
	row.Latest = latest
	switch {
	case pkg.Disabled:
		row.Problem = "Homebrew 已停用此软件包"
	case pkg.Pinned:
		row.Problem = "Homebrew 已锁定此版本"
	case *pkg.Outdated:
		row.UpdateAvailable = semver.Compare("v"+latest, "v"+row.Version) > 0
	}
}

func cliLatest(ctx context.Context, url string) string {
	ctx, cancel := context.WithTimeout(ctx, 7*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return ""
	}
	res, err := cliReleaseClient.Do(req)
	// One retry for a transient failure, within the original time budget.
	if err != nil || res.StatusCode >= 500 {
		if err == nil {
			res.Body.Close()
		}
		select {
		case <-ctx.Done():
			return ""
		case <-time.After(250 * time.Millisecond):
		}
		res, err = cliReleaseClient.Do(req)
	}
	if err != nil {
		return ""
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return ""
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 1<<20+1))
	if err != nil || len(data) > 1<<20 {
		return ""
	}
	if url == "https://formulae.brew.sh/api/cask/antigravity-cli.json" {
		// The cask appends a numeric build ID that agy --version omits.
		var cask struct{ Version string }
		if json.Unmarshal(data, &cask) != nil {
			return ""
		}
		version, build, ok := strings.Cut(cask.Version, ",")
		if ok && (build == "" || strings.Trim(build, "0123456789") != "") {
			return ""
		}
		return validCLIRelease(version)
	}
	return parseCLIRelease(data)
}

func parseCLIRelease(data []byte) string {
	value := strings.TrimSpace(string(data))
	if strings.HasPrefix(value, "{") {
		var release struct {
			Version  string
			Versions struct{ Stable string }
			Tag      string `json:"tag_name"`
		}
		if json.Unmarshal(data, &release) != nil {
			return ""
		}
		value = release.Version
		if value == "" {
			value = release.Versions.Stable
		}
		if value == "" && strings.HasPrefix(release.Tag, "rust-v") {
			value = strings.TrimPrefix(release.Tag, "rust-v")
		}
	}
	return validCLIRelease(value)
}

func validCLIRelease(value string) string {
	if !semver.IsValid("v"+value) || parseCLIVersion(value) != value {
		return ""
	}
	return value
}

func inspectCLI(ctx context.Context, agent, home string, updates bool) AgentCLI {
	row := readCLI(ctx, agent, home)
	if row.Version != "" && updates {
		source := cliRelease(&row, home)
		if source.formula == "" && source.url == "" {
			row.Manual = true
			return row
		}
		if source.formula != "" {
			inspectFormula(ctx, home, source.formula, &row)
		} else {
			row.Latest = cliLatest(ctx, source.url)
			row.UpdateAvailable = semver.Compare("v"+row.Latest, "v"+row.Version) > 0
		}
		if row.Latest == "" {
			row.Problem = "无法获取最新版本，请稍后刷新"
		}
	}
	return row
}

func (s *AppService) CheckAgentCLIs(ctx context.Context, updates bool) ([]AgentCLI, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	rows := make([]AgentCLI, len(cliAgents))
	var wg sync.WaitGroup
	for i, agent := range cliAgents {
		wg.Go(func() { rows[i] = inspectCLI(ctx, agent, home, updates) })
	}
	wg.Wait()
	return rows, ctx.Err()
}

// Only local, explicit clicks can update. A second window may already have
// changed the installation since the card was rendered.
func (s *AppService) UpdateAgentCLI(ctx context.Context, agent, version, target string) (AgentCLI, error) {
	if !slices.Contains(cliAgents, agent) || ctx.Value(remoteOwnerKey{}) != nil {
		return AgentCLI{}, errors.New("不支持此智能体更新")
	}
	if !s.cliUpdate.TryLock() {
		return AgentCLI{}, errors.New("另一个 CLI 正在安装或更新，请稍后重试")
	}
	defer s.cliUpdate.Unlock()
	home, err := os.UserHomeDir()
	if err != nil {
		return AgentCLI{}, err
	}
	before := inspectCLI(ctx, agent, home, true)
	if before.Version == "" || before.Latest == "" {
		return AgentCLI{}, errors.New("无法确认 CLI 版本，请刷新后重试")
	}
	stale := errors.New("CLI 安装位置、方式或版本已变化，请刷新后重试")
	if !before.UpdateAvailable {
		// Another window may have upgraded the CLI already, but a rollback
		// must never be returned to the card as a successful upgrade.
		if semver.Compare("v"+before.Version, "v"+version) < 0 {
			return AgentCLI{}, stale
		}
		return before, nil
	}
	if before.Version != version || target == "" || before.UpdateTarget != target {
		return AgentCLI{}, stale
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Minute)
	defer cancel()
	if before.InstallMethod == "brew" {
		source := cliRelease(&before, home)
		cmd, key := cliUpdateCommand(ctx, home, before, source)
		if cmd == nil || key != target {
			return AgentCLI{}, stale
		}
		if !brewOwnsCLI(ctx, cmd, before.Path) {
			return AgentCLI{}, errors.New("无法确认当前 Homebrew 管理此 CLI，请检查 PATH 中的安装位置后重试")
		}
	}
	// Another updater can replace the binary in place during the network
	// lookup. Re-read the version as well as the launcher and update channel.
	current := readCLIVersion(ctx, agent, home)
	source := cliRelease(&current, home)
	cmd, currentTarget := cliUpdateCommand(ctx, home, current, source)
	if cmd == nil || current.Version != version || currentTarget != target {
		return AgentCLI{}, stale
	}
	if err := cmd.Run(); err != nil {
		return AgentCLI{}, errors.New("更新失败，请在终端运行 " + before.UpdateCommand + " 查看详情")
	}
	after := readCLI(ctx, agent, home)
	if after.Version == before.Version {
		// An upgrade can refresh Homebrew's metadata and find nothing to do.
		if source := cliRelease(&after, home); source.formula != "" {
			inspectFormula(ctx, home, source.formula, &after)
			if after.Latest != "" && !after.UpdateAvailable {
				return after, nil
			}
		}
	}
	if after.Version == "" || semver.Compare("v"+after.Version, "v"+before.Version) <= 0 {
		return AgentCLI{}, errors.New("未检测到版本变化，请在终端运行 " + before.UpdateCommand + " 并刷新")
	}
	after.Latest = before.Latest
	cliRelease(&after, home)
	after.UpdateAvailable = semver.Compare("v"+after.Latest, "v"+after.Version) > 0
	return after, nil
}
