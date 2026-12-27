package backend

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const historyPageSize = 50
const historyMemoryLimit = 8 << 20

type GitHistoryRef struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Revision string `json:"revision"`
}

type WorkspaceCommit struct {
	Hash        string          `json:"hash"`
	Parents     []string        `json:"parents"`
	Author      string          `json:"author"`
	AuthorEmail string          `json:"authorEmail"`
	Time        int64           `json:"time"`
	Refs        []GitHistoryRef `json:"refs"`
	Subject     string          `json:"subject"`
	Message     string          `json:"message"`
}

type GitHistoryRequest struct {
	Mode   string   `json:"mode"`
	Refs   []string `json:"refs"`
	Offset int      `json:"offset"`
	Token  string   `json:"token"`
}

type GitHistoryPage struct {
	Items          []WorkspaceCommit `json:"items"`
	More           bool              `json:"more"`
	Token          string            `json:"token"`
	Head           string            `json:"head"`
	CurrentRef     string            `json:"currentRef"`
	Upstream       string            `json:"upstream"`
	ResolvedRefs   []string          `json:"resolvedRefs"`
	HistoryChanged bool              `json:"historyChanged"`
}

// Pages pin the set of tips on the host. A fetch or a new commit between
// scroll events must not silently reorder or omit older commits.
type pinnedHistory struct {
	path, mode, token string
	refs, revisions   []string
	Touched           time.Time
	size              int
}
type gitHistoryCache struct {
	mu      sync.Mutex
	Entries []pinnedHistory
}

func (c *gitHistoryCache) get(path string, req GitHistoryRequest) (pinnedHistory, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for i, entry := range c.Entries {
		if entry.token == req.Token && entry.path == path && req.Mode == entry.mode && slices.Equal(entry.refs, req.Refs) && time.Since(entry.Touched) < 15*time.Minute {
			entry.Touched = time.Now()
			c.Entries = append(slices.Delete(c.Entries, i, i+1), entry)
			return entry, true
		}
	}
	return pinnedHistory{}, false
}
func (c *gitHistoryCache) put(snapshot pinnedHistory) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	snapshot.token = rand.Text()
	snapshot.Touched = time.Now()
	snapshot.size = len(snapshot.path)
	for _, list := range [][]string{snapshot.refs, snapshot.revisions} {
		for _, str := range list {
			snapshot.size += len(str) + 16
		}
	}
	if snapshot.size > historyMemoryLimit {
		return "", errors.New("提交历史引用超过内存上限")
	}
	total := snapshot.size
	for _, entry := range c.Entries {
		total += entry.size
	}
	for len(c.Entries) > 0 && (len(c.Entries) >= 32 || total > historyMemoryLimit || time.Since(c.Entries[0].Touched) >= 15*time.Minute) {
		total -= c.Entries[0].size
		c.Entries = slices.Delete(c.Entries, 0, 1)
	}
	c.Entries = append(c.Entries, snapshot)
	return snapshot.token, nil
}

func validHistoryObject(id string) bool {
	if len(id) != 40 && len(id) != 64 {
		return false
	}
	_, err := hex.DecodeString(id)
	return err == nil
}
func historyRefName(id string) string {
	for _, prefix := range []string{"refs/heads/", "refs/remotes/", "refs/tags/"} {
		if name, ok := strings.CutPrefix(id, prefix); ok {
			return name
		}
	}
	return ""
}
func isRemoteHead(ref string) bool {
	rest, remote := strings.CutPrefix(ref, "refs/remotes/")
	_, branch, _ := strings.Cut(rest, "/")
	return remote && branch == "HEAD"
}
func validHistoryRef(ref string) bool {
	name := historyRefName(ref)
	if name == "" || strings.ContainsAny(name, `~^:?*[\`) || strings.Contains(name, "..") || strings.Contains(name, "@{") || strings.HasSuffix(name, ".") || strings.IndexFunc(name, func(r rune) bool { return r <= 32 || r == 127 }) >= 0 {
		return false
	}
	for part := range strings.SplitSeq(name, "/") {
		if part == "" || strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".lock") {
			return false
		}
	}
	return true
}

func (s *AppService) GitHistoryRefs(ctx context.Context, path, query string) ([]GitHistoryRef, error) {
	if err := s.checkGitWorkspace(ctx, path); err != nil {
		return nil, err
	}
	return historyRefs(ctx, path, strings.ToLower(query))
}
func historyRefs(ctx context.Context, path, query string) ([]GitHistoryRef, error) {
	raw, err := gitBounded(ctx, path, 16<<20, "for-each-ref", "--format=%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(symref)%00%(refname)", "refs/heads", "refs/remotes", "refs/tags")
	if err != nil {
		return nil, errors.New("无法加载分支和标签")
	}
	refs := []GitHistoryRef{}
	var nested []int
	var batch strings.Builder
	for line := range strings.SplitSeq(raw, "\n") {
		f := strings.Split(line, "\x00")
		if len(f) != 6 || f[4] != "" || isRemoteHead(f[5]) || !strings.Contains(strings.ToLower(f[5]), query) {
			continue
		}
		id := f[5]
		revision := f[0]
		switch {
		case f[1] == "commit":
		case f[3] == "commit":
			revision = f[2]
		case f[3] == "tag":
			nested = append(nested, len(refs))
			batch.WriteString(revision + "^{commit}\n")
			revision = ""
		default:
			continue
		}
		refs = append(refs, GitHistoryRef{ID: id, Name: historyRefName(id), Revision: revision})
	}
	if len(nested) > 0 {
		result, err := GitWithInput(ctx, path, strings.NewReader(batch.String()), "cat-file", "--batch-check=%(objectname) %(objecttype)")
		if err != nil {
			return nil, errors.New("无法解析标签")
		}
		for i, line := range strings.Split(result, "\n") {
			if id, ok := strings.CutSuffix(line, " commit"); ok && i < len(nested) {
				refs[nested[i]].Revision = id
			}
		}
	}
	return slices.DeleteFunc(refs, func(ref GitHistoryRef) bool { return !validHistoryObject(ref.Revision) }), nil
}

func (s *AppService) GitHistory(ctx context.Context, path string, req GitHistoryRequest) (GitHistoryPage, error) {
	page := GitHistoryPage{Items: []WorkspaceCommit{}, ResolvedRefs: []string{}}
	if err := s.checkGitWorkspace(ctx, path); err != nil {
		return page, err
	}
	if req.Offset < 0 || req.Offset > 0 && req.Token == "" || len(req.Refs) > 1000 || req.Mode != "head" && req.Mode != "all" && req.Mode != "chosen" || (req.Mode == "chosen") != (len(req.Refs) > 0) {
		return page, errors.New("提交筛选条件无效")
	}
	for _, ref := range req.Refs {
		if !validHistoryRef(ref) {
			return page, errors.New("请选择完整的分支或标签引用")
		}
	}
	req.Refs = slices.Clone(req.Refs)
	slices.Sort(req.Refs)
	req.Refs = slices.Compact(req.Refs)
	page.Head, _ = Git(ctx, path, "rev-parse", "--verify", "HEAD^{commit}")
	page.CurrentRef, _ = Git(ctx, path, "symbolic-ref", "--quiet", "HEAD")
	if page.CurrentRef != "" {
		page.Upstream, _ = Git(ctx, path, "rev-parse", "--symbolic-full-name", "@{upstream}")
	}
	if err := ctx.Err(); err != nil {
		return page, err
	}
	var snapshot pinnedHistory
	if req.Token != "" {
		var ok bool
		snapshot, ok = s.History.get(path, req)
		if !ok {
			page.HistoryChanged = true
			return page, nil
		}
		page.Token = req.Token
	} else {
		snapshot = pinnedHistory{path: path, mode: req.Mode, refs: []string{}}
		seen := map[string]bool{}
		add := func(id string) {
			if !seen[id] && validHistoryObject(id) {
				seen[id] = true
				snapshot.revisions = append(snapshot.revisions, id)
			}
		}
		if req.Mode != "chosen" {
			add(page.Head)
		}
		if req.Mode != "head" {
			refs, err := historyRefs(ctx, path, "")
			if err != nil {
				return page, err
			}
			for _, ref := range refs {
				if req.Mode == "chosen" {
					if _, ok := slices.BinarySearch(req.Refs, ref.ID); !ok {
						continue
					}
					snapshot.refs = append(snapshot.refs, strings.Clone(ref.ID))
				}
				add(strings.Clone(ref.Revision))
			}
			slices.Sort(snapshot.refs)
			if req.Mode == "chosen" && len(snapshot.refs) == 0 {
				snapshot.mode = "head"
				add(page.Head)
			}
		}
		var err error
		page.Token, err = s.History.put(snapshot)
		if err != nil {
			return page, err
		}
	}
	page.ResolvedRefs = snapshot.refs
	if len(snapshot.revisions) == 0 {
		return page, nil
	}
	rows, more, err := readGitHistory(ctx, path, snapshot.revisions, req.Offset)
	if err != nil && req.Token != "" && ctx.Err() == nil {
		page.HistoryChanged = true
		return page, nil
	}
	page.Items, page.More = rows, more
	return page, err
}

func readGitHistory(ctx context.Context, path string, revisions []string, offset int) ([]WorkspaceCommit, bool, error) {
	args := []string{"log", "--topo-order", "--no-show-signature", "--no-color", "--encoding=UTF-8", "--decorate=full", "--format=%H%x00%P%x00%aN%x00%aE%x00%at%x00%D%x00%B", "-z", "--skip=" + strconv.Itoa(offset), "-n" + strconv.Itoa(historyPageSize+1), "--stdin", "--"}
	if prefix, err := Git(ctx, path, "rev-parse", "--show-prefix"); err != nil {
		return nil, false, errors.New("无法读取当前 Git 目录")
	} else if prefix != "" {
		args = append(args, ".")
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := workspaceGitCommand(ctx, path, args...)
	cmd.Stdin = strings.NewReader(strings.Join(revisions, "\n") + "\n")
	out := &cappedWriter{limit: historyMemoryLimit}
	cmd.Stdout = out
	if err := cmd.Run(); err != nil || out.exceeded {
		return nil, false, errors.New("无法加载 Git 历史记录")
	}
	fields := strings.Split(out.buffer.String(), "\x00")
	rows := []WorkspaceCommit{}
	for len(fields) >= 7 {
		if len(rows) == historyPageSize {
			return rows, true, nil
		}
		stamp, _ := strconv.ParseInt(fields[4], 10, 64)
		message := strings.TrimSuffix(fields[6], "\n")
		subject, _, _ := strings.Cut(message, "\n")
		subject = strings.TrimSpace(subject)
		if subject == "" {
			subject = "（无提交信息）"
		}
		row := WorkspaceCommit{Hash: fields[0], Parents: strings.Fields(fields[1]), Author: fields[2], AuthorEmail: fields[3], Time: stamp, Refs: []GitHistoryRef{}, Subject: subject, Message: message}
		// Ref names cannot contain spaces. Splitting on comma plus space preserves
		// names containing a comma on both old and new Git versions.
		for ref := range strings.SplitSeq(fields[5], ", ") {
			id := strings.TrimPrefix(strings.TrimPrefix(ref, "HEAD -> "), "tag: ")
			if name := historyRefName(id); name != "" && !isRemoteHead(id) {
				row.Refs = append(row.Refs, GitHistoryRef{ID: id, Name: name, Revision: row.Hash})
			}
		}
		slices.SortFunc(row.Refs, func(a, b GitHistoryRef) int { return strings.Compare(a.ID, b.ID) })
		rows = append(rows, row)
		fields = fields[7:]
	}
	return rows, false, nil
}
