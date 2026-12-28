package plugins

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing/fstest"
	"time"

	"ttjl/work/internal/gitcmd"
)

var commitPattern = regexp.MustCompile(`^[a-f0-9]{40}$`)
var repoPath = regexp.MustCompile(`^/[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)+$`)
var refName = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9_/.-]{0,200}$`)
var sshHost = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9.-]*$`)

func repository(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.RawPath != "" || !repoPath.MatchString(u.Path) || !safePath(strings.TrimPrefix(u.Path, "/")) {
		return nil, errors.New("请输入不含查询参数或片段的 Git 仓库地址")
	}
	https := u.Scheme == "https" && u.User == nil
	ssh := u.Scheme == "ssh" && u.User.String() == "git" && sshHost.MatchString(u.Hostname())
	if !https && !ssh {
		return nil, errors.New("仅支持 HTTPS 或 ssh://git@ 形式的 Git 仓库，不接受密码或令牌")
	}
	return u, nil
}
func (s Source) Owner() string {
	if s.Kind == "folder" || s.Kind == "development" {
		return ""
	}
	u, err := repository(s.URL)
	if err != nil {
		return ""
	}
	return strings.ToLower(strings.Split(u.Path, "/")[1])
}
func validRef(ref string) bool {
	return refName.MatchString(ref) && !strings.Contains(ref, "..") && !strings.Contains(ref, "//") && !strings.HasSuffix(ref, "/")
}
func (s Source) validateGit() error {
	u, err := repository(s.URL)
	if err != nil {
		return err
	}
	// Only an explicitly configured SSH origin can list SSH packages, and
	// it cannot direct a local authentication attempt at any other host.
	if u.Scheme == "ssh" && s.Catalog != "" {
		catalog, err := repository(s.Catalog)
		if err != nil || catalog.Scheme != "ssh" || catalog.Host != u.Host {
			return errors.New("SSH 插件仓库必须与已配置的 SSH 目录同源")
		}
	}
	if !validID(s.Owner()) || s.Path != "" && !safePath(s.Path) || s.Ref != "" && !validRef(s.Ref) || s.Commit != "" && !commitPattern.MatchString(s.Commit) {
		return errors.New("Git 发布者、引用、提交或子目录无效")
	}
	return nil
}

func pluginGitEnv() []string {
	var env []string
	for _, e := range os.Environ() {
		if !strings.HasPrefix(strings.ToUpper(e), "GIT_") {
			env = append(env, e)
		}
	}
	return append(env, "GIT_TERMINAL_PROMPT=0", "GIT_CONFIG_NOSYSTEM=1")
}

// Desktop launches often have no proxy environment. Read only the matching
// global proxy, never repository settings, includes, credentials or rewrites.
func pluginProxy(ctx context.Context, target string) *url.URL {
	if !strings.HasPrefix(target, "https://") {
		return nil
	}
	for _, key := range []string{"HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"} {
		if os.Getenv(key) != "" {
			return nil
		}
	}
	cmd := gitcmd.CommandContext(ctx, "git", "config", "--global", "--no-includes", "--get-urlmatch", "http.proxy", target)
	cmd.Env = pluginGitEnv()
	cmd.Dir = os.TempDir()
	data, err := cmd.Output()
	if err != nil || len(data) > 2048 {
		return nil
	}
	p, err := url.Parse(strings.TrimSpace(string(data)))
	if err != nil || p.Hostname() == "" || p.User != nil || p.Path != "" && p.Path != "/" || p.RawQuery != "" || p.ForceQuery || p.Fragment != "" {
		return nil
	}
	switch p.Scheme {
	case "http", "https", "socks5", "socks5h":
		return p
	}
	return nil
}

// A bare temporary repository avoids hooks, smudge filters, submodules and
// platform-dependent line ending conversions. Only regular blobs are copied.
func gitOutput(ctx context.Context, dir string, limit int, stdin string, args ...string) ([]byte, error) {
	cmd := gitcmd.CommandContext(ctx, "git", args...)
	cmd.Dir = dir
	cmd.Env = append(pluginGitEnv(), "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_ALLOW_PROTOCOL=https:ssh", "GIT_ASKPASS=", "GIT_LFS_SKIP_SMUDGE=1",
		"GIT_SSH_VARIANT=ssh", "GIT_SSH_COMMAND=ssh -F none -o BatchMode=yes -o StrictHostKeyChecking=yes -o ForwardAgent=no -o ClearAllForwardings=yes -o ConnectTimeout=15")
	if args[0] == "fetch" || args[0] == "ls-remote" {
		if i := slices.Index(args, "--"); i >= 0 && i+1 < len(args) {
			if proxy := pluginProxy(ctx, args[i+1]); proxy != nil {
				cmd.Env = append(cmd.Env, "GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=http.proxy", "GIT_CONFIG_VALUE_0="+proxy.String())
			}
		}
	}
	cmd.WaitDelay = 3 * time.Second
	cmd.Stdin = strings.NewReader(stdin)
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err = cmd.Start(); err != nil {
		return nil, fmt.Errorf("无法启动本机 Git %w", err)
	}
	b, err := io.ReadAll(io.LimitReader(out, int64(limit)+1))
	if err != nil || len(b) > limit {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return nil, errors.New("Git 数据超过限制")
	}
	if err = cmd.Wait(); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, fmt.Errorf("Git %s 失败，请检查网络、仓库及版本", args[0])
	}
	return b, nil
}

// Old Git clients and some proxies do not support filtered or object-ID fetches.
// Retry those failures in a clean repository at the same pin. A bad tree or
// mismatched commit is a validation failure and must not trigger another fetch.
var errPartialFetch = errors.New("Git 无法按插件目录下载")

func gitRepo(ctx context.Context, s Source) (string, string, error) {
	if s.Kind == "catalog" && s.Path != "" && s.Commit != "" && strings.HasPrefix(s.URL, "https://github.com/") {
		dir, commit, err := fetchGitRepo(ctx, s, true)
		if !errors.Is(err, errPartialFetch) || ctx.Err() != nil {
			return dir, commit, err
		}
	}
	return fetchGitRepo(ctx, s, false)
}

func fetchGitRepo(ctx context.Context, s Source, partial bool) (dir, commit string, err error) {
	if err = s.validateGit(); err != nil {
		return "", "", err
	}
	dir, err = os.MkdirTemp("", "work-plugin-git-*")
	if err != nil {
		return "", "", err
	}
	defer func() {
		if err != nil {
			os.RemoveAll(dir)
		}
	}()
	if _, err = gitOutput(ctx, dir, 4096, "", "init", "--quiet", "--bare", "--template="); err != nil {
		return
	}
	rev := s.Commit
	if rev == "" {
		rev = s.Ref
	}
	if rev == "" {
		rev = "HEAD"
	}
	fetch := []string{"fetch", "--quiet", "--no-tags", "--depth=1", "--no-recurse-submodules"}
	args := slices.Clone(fetch)
	if partial {
		args = append(args, "--filter=blob:none")
	}
	if _, err = gitOutput(ctx, dir, 4096, "", append(args, "--", s.URL, rev)...); err != nil {
		if partial && ctx.Err() == nil {
			err = errPartialFetch
		}
		return
	}
	var b []byte
	b, err = gitOutput(ctx, dir, 512, "", "rev-parse", "--verify", "FETCH_HEAD^{commit}")
	if err != nil {
		return
	}
	commit = strings.TrimSpace(string(b))
	if !commitPattern.MatchString(commit) || s.Commit != "" && commit != s.Commit {
		err = errors.New("Git 提交与固定版本不符")
		return
	}
	if partial {
		// Read just the names and object IDs from the pinned subtree. Asking for
		// sizes here would require the blobs before we can fetch them in bulk.
		var ids string
		_, ids, _, err = gitFiles(ctx, dir, commit+":"+s.Path, false)
		if err != nil || ids == "" {
			return
		}
		_, err = gitOutput(ctx, dir, 4096, ids, append(fetch, "--stdin", "--", s.URL)...)
		if err != nil && ctx.Err() == nil {
			err = errPartialFetch
		}
	}
	return
}

func gitFiles(ctx context.Context, dir, root string, sizes bool) ([]string, string, int, error) {
	args := []string{"ls-tree", "-r", "-z"}
	columns := 3
	if sizes {
		args = append(args, "-l")
		columns++
	}
	listing, err := gitOutput(ctx, dir, 3<<20, "", append(args, root)...)
	if err != nil {
		return nil, "", 0, err
	}
	var ids strings.Builder
	var paths []string
	total := 0
	for item := range bytes.SplitSeq(listing, []byte{0}) {
		if len(item) == 0 {
			continue
		}
		header, name, ok := strings.Cut(string(item), "\t")
		fields := strings.Fields(header)
		if !ok || !safePath(name) || len(fields) != columns || fields[1] != "blob" || fields[0] != "100644" && fields[0] != "100755" || !commitPattern.MatchString(fields[2]) {
			return nil, "", 0, errors.New("插件含非法路径、链接或子模块")
		}
		var n int
		var e error
		if sizes {
			n, e = strconv.Atoi(fields[3])
		}
		if e != nil || n < 0 || n > maxBytes-total || len(paths) >= maxEntries {
			return nil, "", 0, errors.New("插件超过 50 MiB 或 2000 项")
		}
		total += n
		ids.WriteString(fields[2] + "\n")
		paths = append(paths, name)
	}
	return paths, ids.String(), total, nil
}

func gitTree(ctx context.Context, s Source) (*Tree, string, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	if s.Kind == "git" && s.Commit == "" {
		commit, err := resolvePluginRef(ctx, s)
		if err != nil {
			return nil, "", err
		}
		s.Commit = commit
	}
	dir, commit, err := gitRepo(ctx, s)
	if err != nil {
		return nil, "", err
	}
	defer os.RemoveAll(dir)
	root := commit
	if s.Path != "" {
		root += ":" + s.Path
	}
	paths, ids, total, err := gitFiles(ctx, dir, root, true)
	if err != nil {
		return nil, "", err
	}
	data, err := gitOutput(ctx, dir, total+len(paths)*100, ids, "cat-file", "--batch")
	if err != nil {
		return nil, "", err
	}
	files := fstest.MapFS{}
	for _, path := range paths {
		header, body, ok := bytes.Cut(data, []byte{'\n'})
		fields := strings.Fields(string(header))
		if !ok || len(fields) != 3 || fields[1] != "blob" {
			return nil, "", errors.New("Git 文件格式错误")
		}
		n, e := strconv.Atoi(fields[2])
		if e != nil || n < 0 || n >= len(body) || body[n] != '\n' {
			return nil, "", errors.New("Git 文件长度错误")
		}
		files[path] = &fstest.MapFile{Data: body[:n], Mode: 0600}
		data = body[n+1:]
	}
	tr, err := readTree(files, false)
	return tr, commit, err
}

func githubFile(ctx context.Context, s Source, file string, limit int64) ([]byte, error) {
	u, err := repository(s.URL)
	if err != nil || u.Scheme != "https" || u.Host != "github.com" || !safePath(file) || strings.Count(u.Path, "/") != 2 {
		return nil, errors.New("当前仓库不支持远程预览")
	}
	ref := s.Commit
	if ref == "" {
		ref = s.Ref
	}
	if !validRef(ref) {
		return nil, errors.New("非法版本")
	}
	addr := url.URL{Scheme: "https", Host: "raw.githubusercontent.com", Path: strings.TrimSuffix(u.Path, ".git") + "/" + ref + "/" + file}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, addr.String(), nil)
	if err != nil {
		return nil, err
	}
	client := http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if transport, ok := http.DefaultTransport.(*http.Transport); ok {
		if proxy := pluginProxy(ctx, addr.String()); proxy != nil {
			tr := transport.Clone()
			tr.Proxy = http.ProxyURL(proxy)
			defer tr.CloseIdleConnections()
			client.Transport = tr
		}
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("GitHub 返回 %d", res.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || int64(len(b)) > limit {
		return nil, errors.New("下载的文件不完整或过大")
	}
	return b, nil
}
func Preview(ctx context.Context, s Source, img Image) (string, error) {
	return CachedPreview(ctx, "", s, img)
}
func FetchCatalog(ctx context.Context, url, ref string) ([]Release, string, error) {
	return FetchCatalogWithPreviews(ctx, url, ref, "")
}
func FetchCatalogWithPreviews(ctx context.Context, url, ref, previews string) ([]Release, string, error) {
	if ref == "" {
		ref = "main"
	}
	s := Source{Kind: "catalog", URL: url, Ref: ref}
	if err := ValidateCatalog(url, ref); err != nil {
		return nil, "", err
	}
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	const file = "work-catalog.json"
	const limit = 8 << 20
	// The catalog commit, rather than a listed release's commit, owns the
	// catalog's assets/ tree. Pin it before either file can be requested.
	commit, err := resolvePluginRef(ctx, s)
	if err != nil {
		return nil, "", err
	}
	s.Commit = commit
	b, err := githubFile(ctx, s, file, limit)
	var dir string
	if err != nil {
		var e error
		dir, _, e = gitRepo(ctx, s)
		if e != nil {
			return nil, "", e
		}
		defer os.RemoveAll(dir)
		b, err = gitOutput(ctx, filepath.Clean(dir), limit, "", "cat-file", "blob", commit+":"+file)
		if err != nil {
			return nil, "", err
		}
	}
	rows, err := ParseCatalog(b, url, ref)
	if err == nil && dir != "" && previews != "" {
		cacheGitPreviews(ctx, dir, commit, previews, rows)
	}
	return rows, commit, err
}
