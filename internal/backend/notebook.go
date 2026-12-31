package backend

import (
	"bufio"
	"context"
	"crypto/rand"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

//go:embed assets/scripts/notebook_kernel.py
var notebookBridge string

type notebookPool struct {
	sync.Mutex
	sessions map[string]*notebookKernel
}

type notebookKernel struct {
	window     int
	root, path string
	process    *os.Process
	input      io.WriteCloser
	write      sync.Mutex
	busy       atomic.Bool
	closing    sync.Once
	replies    chan string
	done       chan struct{}
}

func (s *AppService) notebookDirectory(ctx context.Context, root, path string) (string, error) {
	name, err := validateRelativeGitPath(path)
	if err != nil || !strings.EqualFold(filepath.Ext(name), ".ipynb") {
		return "", errors.New("请选择工作区中的 Jupyter 笔记本")
	}
	dir, relative, err := s.projectFileRoot(ctx, root, name)
	if err != nil {
		return "", err
	}
	defer dir.Close()
	if info, err := dir.Lstat(relative); err != nil || !info.Mode().IsRegular() || info.Size() > editorTextLimit {
		return "", errors.New("只能运行工作区内的普通笔记本文件（最大 2 MB）")
	}
	if filepath.ToSlash(relative) != name {
		return "", errors.New("无法在符号链接路径上启动笔记本内核")
	}
	return filepath.Dir(filepath.Join(root, relative)), nil
}

// Listing is passive. A repository can supply its own .venv, so never
// execute an interpreter just to discover its version or dependencies.
func (s *AppService) NotebookEnvironments(ctx context.Context, root, path string) ([]string, error) {
	dir, err := s.notebookDirectory(ctx, root, path)
	if err != nil {
		return nil, err
	}
	result := []string{}
	add := func(p string) {
		if !filepath.IsAbs(p) || slices.Contains(result, p) {
			return
		}
		if info, e := os.Stat(p); e == nil && info.Mode().IsRegular() && (runtime.GOOS == "windows" || info.Mode().Perm()&0111 != 0) {
			result = append(result, p)
		}
	}
	for parent := dir; ; parent = filepath.Dir(parent) {
		if runtime.GOOS == "windows" {
			add(filepath.Join(parent, ".venv", "Scripts", "python.exe"))
		} else {
			add(filepath.Join(parent, ".venv", "bin", "python"))
		}
		if parent == filepath.Clean(root) || parent == filepath.Dir(parent) {
			break
		}
	}
	for _, name := range []string{"python3", "python"} {
		if p, e := exec.LookPath(name); e == nil {
			add(p)
		}
	}
	return result, nil
}

func (s *AppService) StartNotebookKernel(ctx context.Context, root, path, python string, trusted bool) (string, error) {
	if !trusted {
		return "", errors.New("请先确认信任此笔记本和解释器")
	}
	candidates, err := s.NotebookEnvironments(ctx, root, path)
	if err != nil {
		return "", err
	}
	if !slices.Contains(candidates, python) {
		return "", errors.New("Python 环境已变化，请重新选择内核")
	}
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	cmd := exec.Command(python, "-I", "-u", "-c", notebookBridge)
	cmd.Dir = filepath.Dir(filepath.Join(root, path))
	in, err := cmd.StdinPipe()
	if err != nil {
		return "", errors.New("无法连接笔记本内核")
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		in.Close()
		return "", errors.New("无法连接笔记本内核")
	}
	k := &notebookKernel{window: workspaceWindowID(ctx), root: root, path: path, input: in, done: make(chan struct{}), replies: make(chan string, 1)}
	id := rand.Text()
	pool := &s.notebooks
	pool.Lock()
	if pool.sessions == nil {
		pool.sessions = map[string]*notebookKernel{}
	}
	if len(pool.sessions) >= 16 || ctx.Err() != nil {
		pool.Unlock()
		in.Close()
		out.Close()
		return "", errors.New("无法启动新内核，请先关闭其他内核")
	}
	// On Windows the bridge and its kernel must exit together.
	if err = startAgentProcess(cmd, nil); err != nil {
		pool.Unlock()
		in.Close()
		out.Close()
		return "", errors.New("无法启动所选 Python 环境")
	}
	k.process = cmd.Process
	pool.sessions[id] = k
	pool.Unlock()
	go func() {
		reader := bufio.NewScanner(out)
		reader.Buffer(nil, editorTextLimit)
		for reader.Scan() {
			select {
			case k.replies <- reader.Text():
				continue
			default:
			}
			break
		}
		_ = in.Close()
		_ = out.Close()
		_ = cmd.Wait()
		close(k.done)
		pool.Lock()
		delete(pool.sessions, id)
		pool.Unlock()
	}()
	startup, cancel := context.WithTimeout(ctx, 55*time.Second)
	defer cancel()
	raw, err := k.wait(startup)
	var reply struct {
		Status string `json:"status"`
	}
	if err == nil && json.Unmarshal([]byte(raw), &reply) == nil && reply.Status == "ready" {
		return id, nil
	}
	k.stop()
	if reply.Status == "missing" {
		return "", errors.New("此 Python 环境缺少 ipykernel 或 jupyter_client，请选择已有内核的环境，或在终端中安装 ipykernel")
	}
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	return "", errors.New("笔记本内核启动失败，请检查 Python 环境")
}

func (k *notebookKernel) wait(ctx context.Context) (string, error) {
	select {
	case <-ctx.Done():
		return "", ctx.Err()
	case raw := <-k.replies:
		return raw, nil
	case <-k.done:
		// A missing-dependency reply can be followed immediately by EOF.
		select {
		case raw := <-k.replies:
			return raw, nil
		default:
		}
		return "", errors.New("内核已停止，请重新启动")
	}
}

func (k *notebookKernel) stop() {
	k.closing.Do(func() {
		// EOF is also observed when the WebView or desktop process goes away.
		_ = k.input.Close()
		go func() {
			select {
			case <-k.done:
			case <-time.After(5 * time.Second):
				_ = k.process.Kill()
			}
		}()
	})
}

func (k *notebookKernel) send(op, code string) error {
	k.write.Lock()
	defer k.write.Unlock()
	if err := json.NewEncoder(k.input).Encode(map[string]string{"op": op, "code": code}); err != nil {
		return errors.New("内核已停止，请重新启动")
	}
	return nil
}

func (s *AppService) notebook(ctx context.Context, id string) *notebookKernel {
	s.notebooks.Lock()
	defer s.notebooks.Unlock()
	k := s.notebooks.sessions[id]
	if k == nil || k.window != workspaceWindowID(ctx) {
		return nil
	}
	return k
}

// The response stays in nbformat's original JSON representation. Its MIME
// bundle is read as data, never evaluated by the desktop WebView.
func (s *AppService) RunNotebookCell(ctx context.Context, id, code string) (string, error) {
	k := s.notebook(ctx, id)
	if k == nil {
		return "", errors.New("内核已停止，请重新启动")
	}
	if _, err := s.notebookDirectory(ctx, k.root, k.path); err != nil {
		return "", err
	}
	if len(code) > editorTextLimit || strings.IndexByte(code, 0) >= 0 {
		return "", errors.New("单元格源码无效")
	}
	if !k.busy.CompareAndSwap(false, true) {
		return "", errors.New("内核正在运行其他单元格")
	}
	defer k.busy.Store(false)
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if err := k.send("run", code); err != nil {
		return "", err
	}
	raw, err := k.wait(ctx)
	if err != nil || !json.Valid([]byte(raw)) {
		k.stop()
		if err != nil {
			return "", err
		}
		return "", errors.New("无法读取内核的响应")
	}
	return raw, nil
}

func (s *AppService) InterruptNotebookCell(ctx context.Context, id string) error {
	if k := s.notebook(ctx, id); k != nil && k.busy.Load() {
		return k.send("interrupt", "")
	}
	return nil
}

func (s *AppService) StopNotebookKernel(ctx context.Context, id string) {
	if k := s.notebook(ctx, id); k != nil {
		s.notebooks.Lock()
		delete(s.notebooks.sessions, id)
		s.notebooks.Unlock()
		k.stop()
	}
}

func (p *notebookPool) closeWindow(window int) {
	p.Lock()
	var jobs []*notebookKernel
	for id, k := range p.sessions {
		// Only -1 is an application shutdown. Remote workspaces have IDs below -1.
		if k.window == window || window == -1 {
			delete(p.sessions, id)
			jobs = append(jobs, k)
		}
	}
	p.Unlock()
	for _, k := range jobs {
		k.stop()
	}
}
