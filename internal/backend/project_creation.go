package backend

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

type ProjectCloneProgress struct {
	Phase   string `json:"phase"`
	Percent int    `json:"percent"`
}

var clonePercent = regexp.MustCompile(`(Counting objects|Compressing objects|Receiving objects|Resolving deltas|Updating files):\s*(\d{1,3})%`)

type projectCloneReporter struct {
	output *mygo.Channel[ProjectCloneProgress]
	tail   string
	last   ProjectCloneProgress
}

func (r *projectCloneReporter) Write(chunk []byte) (int, error) {
	if r.output == nil {
		return len(chunk), nil
	}
	// Never forward remote output, paths or a URL to the renderer as progress.
	text := r.tail + string(chunk)
	for _, match := range clonePercent.FindAllStringSubmatch(text, -1) {
		percent, _ := strconv.Atoi(match[2])
		if percent > 100 {
			continue
		}
		current := ProjectCloneProgress{Phase: match[1], Percent: percent}
		if current != r.last {
			_ = r.output.Send(current)
			r.last = current
		}
	}
	text = text[strings.LastIndexAny(text, "\r\n%")+1:]
	if len(text) > 60 {
		text = text[len(text)-60:]
	}
	r.tail = text
	return len(chunk), nil
}

var scpGitSource = regexp.MustCompile(`^(?:[^@/:\s]+@)?(?:\[[^\]]+\]|[^:/\s]+):(.+)$`)

// Mirror the local clone dialog's folder derivation for URLs, SCP notation,
// and absolute paths. A pasted GitHub page refers to its owner/repository.
func ProjectCloneSource(raw string) (source, name, owner string, err error) {
	invalid := errors.New("请输入有效的 Git URL")
	source = strings.TrimSpace(raw)
	if source == "" || strings.HasPrefix(source, "-") || strings.ContainsAny(source, "\x00\r\n") || strings.Contains(source, "::") {
		return "", "", "", invalid
	}
	path := source
	if filepath.IsAbs(source) {
		path = filepath.ToSlash(source)
	} else if strings.Contains(source, "://") {
		u, e := url.Parse(source)
		if e != nil || u.Scheme == "" || (u.Host == "" && u.Scheme != "file") {
			return "", "", "", invalid
		}
		switch u.Scheme {
		case "http", "https", "git", "ssh", "file":
		default:
			return "", "", "", invalid
		}
		if u.User != nil {
			if _, hasPassword := u.User.Password(); hasPassword {
				return "", "", "", invalid
			}
		}
		path = u.Path
		host := strings.TrimPrefix(strings.ToLower(u.Hostname()), "www.")
		if (u.Scheme == "http" || u.Scheme == "https") && host == "github.com" {
			parts := strings.Split(strings.Trim(path, "/"), "/")
			if len(parts) >= 2 && !slices.Contains(parts, ".") && !slices.Contains(parts, "..") {
				u.Path = "/" + strings.Join(parts[:2], "/")
				u.RawPath = ""
				u.RawQuery = ""
				u.Fragment = ""
				u.ForceQuery = false
				source = u.String()
				path = u.Path
			}
		}
	} else if parts := scpGitSource.FindStringSubmatch(source); len(parts) > 1 {
		path = parts[1]
	} else {
		return "", "", "", invalid
	}
	parts := strings.Split(strings.Trim(strings.TrimSuffix(strings.TrimRight(path, "/"), ".git"), "/"), "/")
	name = parts[len(parts)-1]
	if !projectNameValid(name) || strings.EqualFold(strings.TrimRight(path, "/"), ".git") {
		return "", "", "", invalid
	}
	if len(parts) > 1 {
		owner = parts[len(parts)-2]
	}
	if owner == "_git" && len(parts) > 2 && strings.Contains(source, "://") {
		owner = parts[len(parts)-3]
	}
	if !projectNameValid(owner) || strings.Contains(owner, ":") {
		owner = ""
	}
	return source, name, owner, nil
}

func freeProjectName(parent, name, owner string) string {
	candidates := []string{}
	if owner != "" {
		candidates = append(candidates, name+"-"+owner)
	}
	for n := 2; n <= 21; n++ {
		candidates = append(candidates, fmt.Sprintf("%s-%d", name, n))
	}
	for _, candidate := range candidates {
		if _, err := os.Lstat(filepath.Join(parent, candidate)); errors.Is(err, os.ErrNotExist) {
			return candidate
		}
	}
	return ""
}

func (p *ProjectStore) prepareProject(ctx context.Context, request ProjectAdmission, result *ProjectAdmissionResult, progress *mygo.Channel[ProjectCloneProgress]) (string, error) {
	parent := strings.TrimSpace(request.Parent)
	name := strings.TrimSpace(request.Name)
	var source, owner string
	if request.Kind == "clone" {
		var derived string
		var err error
		source, derived, owner, err = ProjectCloneSource(request.URL)
		if err != nil {
			return "", err
		}
		if name == "" {
			name = derived
		}
	}
	if name == "" {
		return "", errors.New("名称不能为空")
	}
	if !projectNameValid(name) {
		return "", errors.New("名称不能包含斜杠，也不能是 . 或 ..")
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err := os.MkdirAll(parent, 0755); err != nil {
		return "", fmt.Errorf("无法创建父目录：%w", err)
	}
	parent, err := CanonicalPath(parent)
	if err != nil {
		return "", err
	}
	target := filepath.Join(parent, name)
	if filepath.Dir(target) != parent {
		return "", errors.New("项目目录必须位于所选文件夹内")
	}
	p.Mu.Lock()
	if p.preparing == nil {
		p.preparing = make(map[string]bool)
	}
	if p.preparing[target] {
		p.Mu.Unlock()
		return "", errors.New("正在准备此项目")
	}
	p.preparing[target] = true
	registered := slices.Contains(p.Paths, target)
	full := !registered && len(p.Paths) >= MaxRecentProjects
	p.Mu.Unlock()
	defer func() { p.Mu.Lock(); delete(p.preparing, target); p.Mu.Unlock() }()
	info, statErr := os.Lstat(target)
	if statErr != nil && !errors.Is(statErr, os.ErrNotExist) {
		return "", statErr
	}
	if info != nil {
		occupied := !info.IsDir()
		if !occupied {
			if registered && request.Kind != "clone" {
				return target, nil
			}
			if registered && request.Kind == "clone" {
				origin, e := Git(ctx, target, "config", "--local", "--get", "remote.origin.url")
				_, rootErr := worktreeRoot(ctx, target)
				if rootErr == nil && e == nil && origin == source {
					return target, nil
				}
				result.OtherRepository = rootErr == nil
			}
			children, e := os.ReadDir(target)
			if e != nil {
				return "", e
			}
			occupied = len(children) > 0
		}
		if occupied {
			if request.Kind == "clone" {
				result.Conflict = name
				result.SuggestedName = freeProjectName(parent, name, owner)
				return "", nil
			}
			return "", fmt.Errorf("此位置已存在“%s”，且不为空", name)
		}
	}
	if full {
		return "", errors.New("最近打开的项目过多，请先移除不使用的项目")
	}
	if request.Kind == "folder" {
		if info == nil {
			if err := os.Mkdir(target, 0755); err != nil {
				return "", err
			}
		}
		return target, nil
	}
	// Prepare in a private sibling. A failed init, interrupted clone or missing
	// Git identity leaves both occupied and pre-existing empty folders intact.
	staging, err := os.MkdirTemp(parent, ".work-project-*")
	if err != nil {
		return "", err
	}
	owned, err := os.Lstat(staging)
	if err != nil {
		return "", err
	}
	defer func() {
		if current, e := os.Lstat(staging); e == nil && os.SameFile(owned, current) {
			_ = os.RemoveAll(staging)
		}
	}()
	if request.Kind == "git" {
		if _, err := Git(ctx, staging, "init"); err != nil {
			return "", errors.New("初始化 Git 仓库失败，请检查 Git 安装")
		}
		if _, err := Git(ctx, staging, "commit", "--allow-empty", "-m", "初始化项目"); err != nil {
			var exit *exec.ExitError
			if errors.As(err, &exit) && (strings.Contains(string(exit.Stderr), "user.email") || strings.Contains(string(exit.Stderr), "user.name")) {
				return "", errors.New("未配置 Git 作者身份。请配置 Git 的 user.name 和 user.email 后重试")
			}
			return "", errors.New("创建初始提交失败，请检查 Git 作者身份和签名设置")
		}
	} else {
		cmd := workspaceGitCommand(ctx, staging, "clone", "--progress", "--", source, ".")
		cmd.Env = append(cmd.Env, "GIT_ALLOW_PROTOCOL=https:http:git:ssh:file", "LC_ALL=C")
		cmd.WaitDelay = 2 * time.Second
		cmd.Stderr = &projectCloneReporter{output: progress}
		if err := cmd.Run(); err != nil {
			if ctx.Err() != nil {
				return "", ctx.Err()
			}
			return "", errors.New("克隆失败，请检查 Git URL、网络连接和仓库访问权限")
		}
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err := publishProject(parent, staging, target, info); err != nil {
		return "", err
	}
	return target, nil
}

func publishProject(parent, staging, target string, existing os.FileInfo) error {
	if existing == nil {
		dir, err := os.Open(parent)
		if err != nil {
			return err
		}
		defer dir.Close()
		return moveExclusive(dir, filepath.Base(staging), dir, filepath.Base(target))
	}
	// Preserve an explicitly chosen empty directory and its permissions. Each
	// move refuses a new file that appeared during a long-running clone.
	from, err := os.Open(staging)
	if err != nil {
		return err
	}
	defer from.Close()
	to, err := os.Open(target)
	if err != nil {
		return err
	}
	defer to.Close()
	current, err := to.Stat()
	if err != nil || !os.SameFile(existing, current) {
		return errors.New("目标文件夹已变化，请重试")
	}
	if files, e := to.ReadDir(1); len(files) != 0 || (e != nil && !errors.Is(e, io.EOF)) {
		return errors.New("目标文件夹不再为空，请重试")
	}
	entries, err := from.ReadDir(-1)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if err := moveExclusive(from, entry.Name(), to, entry.Name()); err != nil {
			return err
		}
	}
	return nil
}
