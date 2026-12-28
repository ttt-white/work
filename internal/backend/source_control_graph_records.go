package backend

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type GitReferenceRecord struct {
	Hash     string   `json:"hash"`
	Parents  []string `json:"parents"`
	Selector string   `json:"selector"`
	Time     int64    `json:"time"`
	Message  string   `json:"message"`
}

type GitReferencePage struct {
	Items []GitReferenceRecord `json:"items"`
	More  bool                 `json:"more"`
}

func (s *AppService) GitReflog(ctx context.Context, path, ref string, offset int) (GitReferencePage, error) {
	if err := s.checkGitWorkspace(ctx, path); err != nil {
		return GitReferencePage{}, err
	}
	if ref == "" {
		ref = "HEAD"
	}
	if ref != "HEAD" && !validHistoryRef(ref) {
		return GitReferencePage{}, errors.New("请选择 HEAD 或完整分支引用")
	}
	return graphRecords(ctx, path, ref, offset)
}
func (s *AppService) GitStashes(ctx context.Context, path string, offset int) (GitReferencePage, error) {
	if err := s.checkGitWorkspace(ctx, path); err != nil {
		return GitReferencePage{}, err
	}
	return graphRecords(ctx, path, "refs/stash", offset)
}
func graphRecords(ctx context.Context, path, ref string, offset int) (GitReferencePage, error) {
	page := GitReferencePage{Items: []GitReferenceRecord{}}
	if offset < 0 || offset > 1000000 {
		return page, errors.New("记录位置无效")
	}
	if _, err := Git(ctx, path, "rev-parse", "--verify", "--quiet", ref); err != nil {
		if ctx.Err() != nil {
			return page, ctx.Err()
		}
		if ref == "refs/stash" || ref == "HEAD" {
			return page, nil
		}
		return page, errors.New("引用已不存在")
	}
	raw, err := gitBounded(ctx, path, historyMemoryLimit, "reflog", "show", "--no-show-signature", "--no-color", "--date=unix", "-z", "--format=%H%x00%P%x00%gD%x00%gs", "--skip="+strconv.Itoa(offset), "-n"+strconv.Itoa(historyPageSize+1), ref, "--")
	if err != nil {
		return page, errors.New("无法加载引用记录")
	}
	fields := strings.Split(raw, "\x00")
	for len(fields) >= 4 {
		if len(page.Items) == historyPageSize {
			page.More = true
			break
		}
		if !validHistoryObject(fields[0]) {
			return page, errors.New("引用记录格式无效")
		}
		_, stamp, _ := strings.Cut(fields[2], "@{")
		ts, _ := strconv.ParseInt(strings.TrimSuffix(stamp, "}"), 10, 64)
		label := strings.TrimPrefix(ref, "refs/") + "@{" + strconv.Itoa(offset+len(page.Items)) + "}"
		page.Items = append(page.Items, GitReferenceRecord{Hash: fields[0], Parents: strings.Fields(fields[1]), Selector: label, Time: ts, Message: fields[3]})
		fields = fields[4:]
	}
	return page, nil
}

type GitTagInfo struct {
	Hash      string `json:"hash"`
	Annotated bool   `json:"annotated"`
	Author    string `json:"author"`
	Time      int64  `json:"time"`
	Message   string `json:"message"`
}

func (s *AppService) GitTagDetails(ctx context.Context, path, ref string) (GitTagInfo, error) {
	var result GitTagInfo
	if err := s.checkGitWorkspace(ctx, path); err != nil {
		return result, err
	}
	if !strings.HasPrefix(ref, "refs/tags/") || !validHistoryRef(ref) {
		return result, errors.New("无效的标签引用")
	}
	raw, err := gitBounded(ctx, path, 1<<20, "for-each-ref", "--format=%(refname)%00%(objecttype)%00%(taggername)%00%(taggerdate:unix)%00%(contents)%00", ref)
	fields := strings.SplitN(raw, "\x00", 6)
	if err != nil || len(fields) < 6 || fields[0] != ref {
		return result, errors.New("无法读取标签")
	}
	result.Hash, err = graphRevision(ctx, path, ref)
	if err != nil {
		return result, err
	}
	result.Annotated = fields[1] == "tag"
	if result.Annotated {
		result.Author = fields[2]
		result.Time, _ = strconv.ParseInt(fields[3], 10, 64)
		result.Message = strings.TrimSpace(fields[4])
	}
	return result, nil
}

type GitBisectState struct {
	Active   bool   `json:"active"`
	Current  string `json:"current"`
	FirstBad string `json:"firstBad"`
	Log      string `json:"log"`
}

func (s *AppService) GitBisectStatus(ctx context.Context, path string) (GitBisectState, error) {
	if err := s.checkGitWorkspace(ctx, path); err != nil {
		return GitBisectState{}, err
	}
	return graphBisectStatus(ctx, path)
}
func graphBisectStatus(ctx context.Context, path string) (GitBisectState, error) {
	var state GitBisectState
	dir, err := Git(ctx, path, "rev-parse", "--absolute-git-dir")
	if err != nil {
		return state, err
	}
	if _, err := os.Lstat(filepath.Join(dir, "BISECT_START")); os.IsNotExist(err) {
		return state, nil
	} else if err != nil {
		return state, err
	}
	state.Active = true
	state.Current, _ = Git(ctx, path, "rev-parse", "--verify", "BISECT_HEAD^{commit}")
	log, err := gitBounded(ctx, path, 256<<10, "bisect", "log")
	if err != nil {
		return state, errors.New("无法查询二分定位状态")
	}
	state.Log = strings.TrimSpace(log)
	for line := range strings.SplitSeq(log, "\n") {
		// Newer Git versions quote the bisect term in the result line.
		id, ok := strings.CutPrefix(line, "# first 'bad' commit: [")
		if !ok {
			id, ok = strings.CutPrefix(line, "# first bad commit: [")
		}
		if !ok {
			continue
		}
		if hash, _, closed := strings.Cut(id, "]"); closed && validHistoryObject(hash) {
			state.FirstBad = hash
		}
	}
	return state, nil
}

// Limit rewriting to a complete linear range. A merge, omitted commit or
// duplicate must not silently flatten history or drop a user's work.
func (s *AppService) GitRebaseRange(ctx context.Context, path, head, base string) ([]GitGraphStep, error) {
	if err := s.checkGitWorkspace(ctx, path); err != nil {
		return nil, err
	}
	return graphRebaseRange(ctx, path, head, base)
}
func graphRebaseRange(ctx context.Context, path, head, base string) ([]GitGraphStep, error) {
	if !validHistoryObject(head) || !validHistoryObject(base) {
		return nil, errors.New("请选择完整的提交哈希")
	}
	raw, err := gitBounded(ctx, path, 1<<20, "log", "--no-show-signature", "--no-color", "--format=%H%x00%P%x00%B", "--reverse", "-z", "-n51", base+".."+head, "--")
	if err != nil {
		return nil, errors.New("无法读取变基范围")
	}
	fields := strings.Split(raw, "\x00")
	rows := []GitGraphStep{}
	prev := base
	for len(fields) >= 3 {
		if len(rows) >= 50 || !validHistoryObject(fields[0]) || fields[1] != prev {
			return nil, errors.New("请选择当前分支上不超过 50 条且不含合并的连续提交")
		}
		prev = fields[0]
		rows = append(rows, GitGraphStep{Hash: prev, Action: "pick", Message: strings.TrimSuffix(fields[2], "\n")})
		fields = fields[3:]
	}
	if len(rows) == 0 || prev != head {
		return nil, errors.New("请选择当前 HEAD 之前的基础提交")
	}
	return rows, nil
}
