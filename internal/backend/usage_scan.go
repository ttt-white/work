package backend

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/klauspost/compress/zstd"
)

type usageRoot struct{ Agent, Path string }

func usageRoots(home string) []usageRoot {
	roots := []usageRoot{}
	add := func(agent string, paths ...string) {
		for _, p := range paths {
			if filepath.IsAbs(p) {
				roots = append(roots, usageRoot{agent, p})
			}
		}
	}
	for _, spec := range agentSpecs {
		base := agentHome(spec.ID, home)
		switch spec.ID {
		case "pi":
			add(spec.ID, filepath.Join(skillConfigDir("PI_CODING_AGENT_DIR", filepath.Join(home, ".pi", "agent")), "sessions"))
		case "claude":
			add(spec.ID, filepath.Join(skillConfigDir("CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude")), "projects"))
		case "codex":
			add(spec.ID, filepath.Join(codexHome(home), "sessions"), filepath.Join(codexHome(home), "archived_sessions"))
		case "opencode":
			data := skillConfigDir("XDG_DATA_HOME", filepath.Join(home, ".local", "share"))
			add(spec.ID, filepath.Join(data, "opencode", "storage", "message"), filepath.Join(data, "opencode", "opencode.db"))
		case "dsh":
			add(spec.ID, filepath.Join(base, "sessions"), filepath.Join(base, "state.db"), filepath.Join(base, "sessions.db"))
		case "gemini":
			add(spec.ID, filepath.Join(base, ".gemini", "tmp"))
		case "antigravity":
			add(spec.ID, filepath.Join(home, ".gemini", "antigravity", "conversations"), filepath.Join(home, ".antigravity", "sessions"))
		case "kimi":
			add(spec.ID, filepath.Join(base, "sessions"), filepath.Join(home, ".kimi", "sessions"))
		case "codebuddy", "qoder", "qoder-cn":
			add(spec.ID, filepath.Join(base, "projects"), filepath.Join(base, "sessions"), filepath.Join(base, "chats"))
		case "copilot":
			add(spec.ID, filepath.Join(base, "session-state"))
		case "hermes":
			add(spec.ID, filepath.Join(base, "sessions"), filepath.Join(base, "state.db"))
		case "omp":
			add(spec.ID, filepath.Join(base, "sessions"))
			profiles, _ := filepath.Glob(filepath.Join(home, ".omp", "profiles", "*", "agent", "sessions"))
			add(spec.ID, profiles...)
		case "openclaw":
			profiles, _ := filepath.Glob(filepath.Join(base, "agents", "*", "sessions"))
			add(spec.ID, profiles...)
		default:
			add(spec.ID, filepath.Join(base, "sessions"), filepath.Join(base, "chats"))
		}
	}
	return roots
}
func usageHistoryFile(path string) bool {
	for _, ext := range []string{".jsonl", ".jsonl.zstd", ".jsonl.zst", ".json", ".db", ".sqlite", ".sqlite3"} {
		if strings.HasSuffix(path, ext) {
			return true
		}
	}
	return false
}
func supportedUsageParser(agent string) bool {
	switch agent {
	case "pi", "claude", "codex", "dsh", "opencode", "omp", "openclaw", "gemini", "codebuddy", "qoder", "qoder-cn":
		return true
	}
	return false
}
func usagePrefix(f *os.File, n int) (string, error) {
	buf := make([]byte, n)
	_, err := f.ReadAt(buf, 0)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(buf)
	return hex.EncodeToString(sum[:]), nil
}

func (s *AppService) usageCursors(ctx context.Context) (map[string]usageCursor, error) {
	s.usage.mu.Lock()
	defer s.usage.mu.Unlock()
	db, err := s.openUsageDB(ctx)
	if err != nil {
		return nil, err
	}
	defer db.Close()
	rows, err := db.Query(ctx, "SELECT path,data FROM usage_files")
	if err != nil {
		return nil, err
	}
	cursors := map[string]usageCursor{}
	for _, row := range rows.Values {
		var c usageCursor
		if json.Unmarshal(usageBytes(row[1]), &c) == nil {
			path, _ := row[0].(string)
			cursors[path] = c
		}
	}
	return cursors, nil
}
func (s *AppService) importUsageFile(ctx context.Context, agent, path string, old usageCursor, projects map[string]string) error {
	// A root scan never follows directory links. Reject a file replaced by a
	// link between discovery and opening as well.
	before, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !before.Mode().IsRegular() {
		return errors.New("历史文件不是普通文件")
	}
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !os.SameFile(before, st) {
		return errors.New("历史文件已变更，将在下次刷新重试")
	}
	id := sessionFileID(f, st)
	database := strings.HasSuffix(path, ".db") || strings.HasSuffix(path, ".sqlite") || strings.HasSuffix(path, ".sqlite3")
	if !database && old.Identity == id && old.Size == st.Size() && old.Mtime == st.ModTime().UnixNano() {
		return nil
	}
	cursor := usageCursor{Identity: id, Size: st.Size(), Mtime: st.ModTime().UnixNano(), State: usageParseState{Session: strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))}}
	if agent == "opencode" {
		cursor.State.Project = projects[filepath.Base(filepath.Dir(path))]
	}
	compressed := strings.HasSuffix(path, ".zstd") || strings.HasSuffix(path, ".zst")
	jsonFile := strings.HasSuffix(path, ".json")
	appendOnly := !compressed && !jsonFile && !database && old.Identity == id && old.Offset > 0 && st.Size() > old.Size && old.PrefixBytes > 0
	if appendOnly {
		prefix, e := usagePrefix(f, old.PrefixBytes)
		appendOnly = e == nil && prefix == old.Prefix
	}
	if appendOnly {
		cursor.State = old.State
		cursor.Offset = old.Offset
		if _, err = f.Seek(old.Offset, io.SeekStart); err != nil {
			return err
		}
	}
	var receipts []usageReceipt
	if database {
		receipts, err = readUsageDatabase(ctx, agent, path)
	} else if jsonFile {
		receipts, err = parseUsageJSON(ctx, f, agent, &cursor.State)
	} else {
		var reader io.Reader = f
		if compressed {
			decoder, e := zstd.NewReader(f, zstd.WithDecoderConcurrency(1), zstd.WithDecoderMaxMemory(64<<20))
			if e != nil {
				return e
			}
			defer decoder.Close()
			reader = decoder
		}
		receipts, cursor.Offset, err = parseUsageLines(ctx, reader, agent, &cursor.State, cursor.Offset)
	}
	if err != nil {
		return err
	}
	// All requests in a stream belong to its native session, even if its
	// header appeared after a provider record. File names are hints only.
	cursor.PrefixBytes = int(min(st.Size(), 4096))
	cursor.Prefix, err = usagePrefix(f, cursor.PrefixBytes)
	if err != nil {
		return err
	}
	for i := range receipts {
		receipts[i].Imported = true
		if receipts[i].Project == "" {
			receipts[i].Project = cursor.State.Project
		}
	}
	after, err := f.Stat()
	if err != nil || !os.SameFile(st, after) || after.Size() < st.Size() {
		return errors.New("历史文件已替换，将在下次刷新重试")
	}
	return s.saveUsageReceipts(ctx, path, receipts, !appendOnly, &cursor)
}

// RefreshUsageSources starts at most one host-wide scan. It returns immediately
// so a large first import never holds a WebView request open.
func (s *AppService) RefreshUsageSources(ctx context.Context) (UsageScanStatus, error) {
	if err := ctx.Err(); err != nil {
		return UsageScanStatus{}, err
	}
	if s.Projects == nil || s.Projects.File == "" {
		return UsageScanStatus{}, errors.New("用量存储不可用")
	}
	s.usage.mu.Lock()
	if s.usage.scan.Scanning {
		status := s.usage.scan
		s.usage.mu.Unlock()
		return status, nil
	}
	task, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	s.usage.cancel = cancel
	s.usage.scan.Scanning = true
	s.usage.scan.Error = ""
	status := s.usage.scan
	s.usage.mu.Unlock()
	go func() {
		defer cancel()
		home, err := os.UserHomeDir()
		if err == nil {
			err = s.scanUsageSources(task, usageRoots(home))
		}
		s.usage.mu.Lock()
		s.usage.scan.Scanning = false
		s.usage.scan.UpdatedAt = time.Now().UnixMilli()
		if err != nil {
			s.usage.scan.Error = "用量扫描未完成，请刷新重试：" + err.Error()
		}
		s.usage.cancel = nil
		s.usage.mu.Unlock()
		_ = UsageChanged.Broadcast(true)
	}()
	return status, nil
}
func (s *AppService) stopUsageScan() {
	s.usage.mu.Lock()
	defer s.usage.mu.Unlock()
	if s.usage.cancel != nil {
		s.usage.cancel()
	}
}

func (s *AppService) scanUsageSources(ctx context.Context, roots []usageRoot) error {
	cursors, err := s.usageCursors(ctx)
	if err != nil {
		return err
	}
	byAgent := map[string][]string{}
	rootErrors := map[string]bool{}
	seen := map[string]bool{}
	for _, root := range roots {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		canonical, e := filepath.EvalSymlinks(root.Path)
		if os.IsNotExist(e) {
			continue
		}
		if e != nil {
			rootErrors[root.Agent] = true
			continue
		}
		e = filepath.WalkDir(canonical, func(path string, d fs.DirEntry, e error) error {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if e != nil {
				rootErrors[root.Agent] = true
				return nil
			}
			if d.IsDir() {
				if path != canonical && (d.Name() == "node_modules" || d.Name() == ".git") {
					return filepath.SkipDir
				}
				return nil
			}
			if d.Type()&os.ModeSymlink != 0 || !usageHistoryFile(path) || seen[root.Agent+"\x00"+path] {
				return nil
			}
			seen[root.Agent+"\x00"+path] = true
			byAgent[root.Agent] = append(byAgent[root.Agent], path)
			return nil
		})
		if e != nil {
			return e
		}
	}
	sources := []UsageSource{}
	for _, spec := range agentSpecs {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		paths := byAgent[spec.ID]
		source := UsageSource{Agent: spec.ID, Label: spec.Label, Status: "no-history", Files: len(paths), UpdatedAt: time.Now().UnixMilli()}
		if !supportedUsageParser(spec.ID) && len(paths) > 0 {
			source.Status = "unsupported"
			source.Detail = "已发现历史文件，当前格式尚无可验证的用量解析器"
			sources = append(sources, source)
			continue
		}
		projects := map[string]string{}
		if spec.ID == "opencode" {
			projects = readOpenCodeUsageProjects(paths)
		}
		var mu sync.Mutex
		failures := 0
		jobs := make(chan string)
		var workers sync.WaitGroup
		for range min(4, len(paths)) {
			workers.Go(func() {
				for path := range jobs {
					if e := s.importUsageFile(ctx, spec.ID, path, cursors[path], projects); e != nil {
						mu.Lock()
						failures++
						mu.Unlock()
					}
				}
			})
		}
		for _, path := range paths {
			select {
			case jobs <- path:
			case <-ctx.Done():
				close(jobs)
				workers.Wait()
				return ctx.Err()
			}
		}
		close(jobs)
		workers.Wait()
		switch {
		case failures > 0 || rootErrors[spec.ID]:
			source.Status = "error"
			source.Detail = "部分历史无法读取；已保留可用统计，可刷新重试"
		case len(paths) > 0:
			source.Status = "no-usage"
			source.Detail = "已检查历史文件，未找到可验证的请求用量"
		default:
			source.Detail = "未发现本机历史记录"
		}
		sources = append(sources, source)
	}
	latestCursors, err := s.usageCursors(ctx)
	if err != nil {
		return err
	}
	for i := range sources {
		for _, path := range byAgent[sources[i].Agent] {
			if latestCursors[path].State.Malformed > 0 {
				sources[i].Status = "error"
				sources[i].Detail = "部分记录格式无法读取；已导入可识别的用量"
				break
			}
		}
	}
	receipts, _, err := s.readUsageReceipts(ctx)
	if err != nil {
		return err
	}
	for _, r := range receipts {
		if r.Imported {
			for i := range sources {
				if sources[i].Agent == r.Agent {
					sources[i].Records++
					break
				}
			}
		}
	}
	for i := range sources {
		if sources[i].Records > 0 && sources[i].Status != "error" {
			sources[i].Status = "ready"
			sources[i].Detail = "已接入本机历史；未报告的分项显示未知"
		}
	}
	if err = s.saveUsageSources(ctx, sources); err != nil {
		return err
	}
	return ctx.Err()
}
