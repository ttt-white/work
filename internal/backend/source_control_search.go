package backend

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"slices"
	"strconv"
	"strings"
	"time"
)

// The client converts calendar dates in its own timezone to [after, before).
type GitSearchQuery struct {
	Text   string `json:"text"`
	Author string `json:"author"`
	After  int64  `json:"after"`
	Before int64  `json:"before"`
	Path   string `json:"path"`
	Merge  string `json:"merge"`
}

type GitSearchPage struct {
	Items          []WorkspaceCommit `json:"items"`
	Total          int               `json:"total"`
	HistoryChanged bool              `json:"historyChanged"`
}

type GitCommitLocation struct {
	Offset         int      `json:"offset"`
	Children       []string `json:"children"`
	HistoryChanged bool     `json:"historyChanged"`
}

func historyCommit(fields []string) WorkspaceCommit {
	stamp, _ := strconv.ParseInt(fields[4], 10, 64)
	message := strings.TrimSuffix(fields[6], "\n")
	subject, _, _ := strings.Cut(message, "\n")
	subject = strings.TrimSpace(subject)
	if subject == "" {
		subject = "（无提交信息）"
	}
	return WorkspaceCommit{Hash: fields[0], Parents: strings.Fields(fields[1]), Author: fields[2], AuthorEmail: fields[3], Time: stamp, Refs: []GitHistoryRef{}, Subject: subject, Message: message}
}

func (s *AppService) graphSnapshot(ctx context.Context, path string, req GitHistoryRequest) (pinnedHistory, bool, error) {
	if err := s.checkGitWorkspace(ctx, path); err != nil {
		return pinnedHistory{}, false, err
	}
	if req.Token == "" || req.Offset < 0 || len(req.Refs) > 1000 {
		return pinnedHistory{}, false, errors.New("提交快照无效")
	}
	req.Refs = slices.Clone(req.Refs)
	slices.Sort(req.Refs)
	req.Refs = slices.Compact(req.Refs)
	snapshot, ok := s.History.get(path, req)
	return snapshot, ok, nil
}

const searchFormat = "%H%x00%P%x00%aN%x00%aE%x00%at%x00%x00%B"

// Walk the same pinned tips, ordering and directory as GitHistory. Stream one
// field at a time so memory is bounded by one message and one page of results.
func (p pinnedHistory) walk(ctx context.Context, pathspec string, locate bool, visit func([]string) bool) error {
	if len(p.revisions) == 0 {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	format, n := searchFormat, 7
	if locate {
		format, n = "%H%x00%P", 2
	}
	args := []string{"--literal-pathspecs", "log", historyOrder(p.dateOrder), "--no-show-signature", "--no-color", "--encoding=UTF-8", "--no-decorate", "--format=" + format, "-z"}
	if p.firstParent {
		args = append(args, "--first-parent")
	}
	args = append(args, "--stdin", "--")
	if pathspec != "" {
		args = append(args, pathspec)
	} else if prefix, err := Git(ctx, p.path, "rev-parse", "--show-prefix"); err != nil {
		return err
	} else if prefix != "" {
		args = append(args, ".")
	}
	cmd := workspaceGitCommand(ctx, p.path, args...)
	cmd.Stdin = strings.NewReader(strings.Join(p.revisions, "\n") + "\n")
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	stream := &io.LimitedReader{R: stdout, N: (512 << 20) + 1}
	scanner := bufio.NewScanner(stream)
	scanner.Buffer(make([]byte, 64<<10), historyMemoryLimit)
	scanner.Split(func(data []byte, eof bool) (int, []byte, error) {
		if i := bytes.IndexByte(data, 0); i >= 0 {
			return i + 1, data[:i], nil
		}
		if eof && len(data) > 0 {
			return 0, nil, io.ErrUnexpectedEOF
		}
		return 0, nil, nil
	})
	fields := make([]string, n)
	i := 0
	for scanner.Scan() {
		fields[i] = scanner.Text()
		i++
		if i == n {
			if !validHistoryObject(fields[0]) {
				break
			}
			if !visit(fields) {
				cancel()
				_ = stdout.Close()
				_ = cmd.Wait()
				return nil
			}
			i = 0
		}
	}
	_ = stdout.Close()
	err = cmd.Wait()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if stream.N == 0 {
		return errors.New("提交历史超过 512 MiB，请缩小筛选范围")
	}
	if err != nil || scanner.Err() != nil || i != 0 {
		return errors.New("无法读取完整提交历史，请缩小筛选范围或刷新图谱")
	}
	return nil
}

func (s *AppService) SearchGitHistory(ctx context.Context, path string, req GitHistoryRequest, query GitSearchQuery) (GitSearchPage, error) {
	result := GitSearchPage{Items: []WorkspaceCommit{}}
	snapshot, ok, err := s.graphSnapshot(ctx, path, req)
	if err != nil {
		return result, err
	}
	if !ok {
		result.HistoryChanged = true
		return result, nil
	}
	if len(query.Text)+len(query.Author)+len(query.Path) > 4096 || query.Merge != "" && query.Merge != "merge" && query.Merge != "normal" || query.Before != 0 && query.After >= query.Before && query.After != 0 {
		return result, errors.New("搜索条件或时间范围无效")
	}
	if query.Path != "" {
		query.Path, err = validateRelativeGitPath(strings.TrimSuffix(query.Path, "/"))
		if err != nil {
			return result, err
		}
	}
	words := strings.Fields(strings.ToLower(query.Text))
	author := strings.ToLower(strings.TrimSpace(query.Author))
	size := 0
	err = snapshot.walk(ctx, query.Path, false, func(fields []string) bool {
		stamp, _ := strconv.ParseInt(fields[4], 10, 64)
		if query.After != 0 && stamp < query.After || query.Before != 0 && stamp >= query.Before || query.Merge != "" && (query.Merge == "merge") != strings.Contains(fields[1], " ") {
			return true
		}
		person := strings.ToLower(fields[2] + " " + fields[3])
		if !strings.Contains(person, author) {
			return true
		}
		var body string
		if len(words) > 0 {
			body = strings.ToLower(fields[6])
		}
		for _, word := range words {
			if strings.HasPrefix(fields[0], word) || strings.Contains(person, word) || strings.Contains(body, word) || word == "head" && fields[0] == snapshot.head {
				continue
			}
			if !slices.ContainsFunc(snapshot.labels[fields[0]], func(ref GitHistoryRef) bool { return strings.Contains(strings.ToLower(ref.ID), word) }) {
				return true
			}
		}
		result.Total++
		if result.Total > req.Offset && len(result.Items) < historyPageSize {
			for _, f := range fields {
				size += len(f)
			}
			if size > historyMemoryLimit {
				return false
			}
			row := historyCommit(fields)
			row.Refs = snapshot.decorations(row.Hash)
			result.Items = append(result.Items, row)
		}
		return true
	})
	if size > historyMemoryLimit {
		return GitSearchPage{}, errors.New("搜索结果超过单页大小限制")
	}
	return result, err
}

// An exact ID comes from the result picker. Ambiguous prefixes stay in the
// picker, never silently navigating to or operating on the first match.
func (s *AppService) LocateGitCommit(ctx context.Context, path string, req GitHistoryRequest, hash string) (GitCommitLocation, error) {
	result := GitCommitLocation{Offset: -1, Children: []string{}}
	snapshot, ok, err := s.graphSnapshot(ctx, path, req)
	if err != nil {
		return result, err
	}
	if !ok {
		result.HistoryChanged = true
		return result, nil
	}
	if !validHistoryObject(hash) {
		return result, errors.New("请选择完整提交标识")
	}
	index := 0
	err = snapshot.walk(ctx, "", true, func(fields []string) bool {
		if fields[0] == hash {
			result.Offset = index
			return false
		}
		if len(result.Children) < 1000 && strings.Contains(fields[1], hash) && slices.Contains(strings.Fields(fields[1]), hash) {
			result.Children = append(result.Children, fields[0])
		}
		index++
		return true
	})
	return result, err
}
