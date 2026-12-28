package backend

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"unicode/utf8"
)

type GitFileRevision struct {
	Commit  WorkspaceCommit `json:"commit"`
	Path    string          `json:"path"`
	OldPath string          `json:"oldPath"`
	Status  string          `json:"status"`
}
type GitFileHistoryPage struct {
	Items []GitFileRevision `json:"items"`
	More  bool              `json:"more"`
}

// For files retain the path at each commit, including both names at a rename.
// --follow only accepts one file, directories use normal path-limited history.
func (s *AppService) GitFileHistory(ctx context.Context, root, hash, path string, directory bool, offset int) (GitFileHistoryPage, error) {
	page := GitFileHistoryPage{Items: []GitFileRevision{}}
	if err := s.checkGitWorkspace(ctx, root); err != nil {
		return page, err
	}
	if err := commitObject(ctx, root, hash); err != nil {
		return page, err
	}
	if _, err := validateRelativeGitPath(path); err != nil {
		return page, err
	}
	if offset < 0 {
		return page, errors.New("文件历史位置无效")
	}
	args := []string{"--literal-pathspecs", "log", "--topo-order", "--no-show-signature", "--no-color", "--no-ext-diff", "--no-textconv", "--no-decorate", "--encoding=UTF-8", "--format=" + searchFormat, "-z", "--skip=" + strconv.Itoa(offset), "-n" + strconv.Itoa(historyPageSize+1)}
	if !directory {
		args = append(args, "--follow", "--find-renames", "--name-status", "--relative")
	}
	raw, err := gitBounded(ctx, root, historyMemoryLimit, append(args, hash, "--", path)...)
	if err != nil {
		return page, errors.New("无法加载文件历史")
	}
	fields := strings.Split(raw, "\x00")
	for len(fields) > 1 {
		if len(page.Items) == historyPageSize {
			page.More = true
			break
		}
		if len(fields) < 7 || !validHistoryObject(fields[0]) {
			return page, errors.New("文件历史格式无效")
		}
		item := GitFileRevision{Commit: historyCommit(fields), Path: path}
		fields = fields[7:]
		if !directory && len(fields) > 1 && !validHistoryObject(fields[0]) {
			item.Status = strings.TrimSpace(fields[0])
			item.Path = fields[1]
			fields = fields[2:]
			if strings.HasPrefix(item.Status, "R") || strings.HasPrefix(item.Status, "C") {
				if len(fields) == 0 {
					return page, errors.New("无法读取重命名路径")
				}
				item.OldPath, item.Path = item.Path, fields[0]
				fields = fields[1:]
			}
			for _, name := range []string{item.Path, item.OldPath} {
				if name != "" {
					if _, err := validateRelativeGitPath(name); err != nil || !utf8.ValidString(name) {
						return page, errors.New("历史文件不在当前项目中")
					}
				}
			}
		}
		page.Items = append(page.Items, item)
	}
	return page, nil
}

func (s *AppService) GitCommitReferences(ctx context.Context, root, hash string) ([]GitHistoryRef, error) {
	if err := s.checkGitWorkspace(ctx, root); err != nil {
		return nil, err
	}
	if err := commitObject(ctx, root, hash); err != nil {
		return nil, err
	}
	return readHistoryRefs(ctx, root, "", hash)
}

type GitGraphSync struct {
	Outgoing []string `json:"outgoing"`
	Incoming []string `json:"incoming"`
}

// Read only the locally tracked upstream. Opening the graph never fetches.
func (s *AppService) GitGraphSync(ctx context.Context, path string, req GitHistoryRequest) (GitGraphSync, error) {
	result := GitGraphSync{Outgoing: []string{}, Incoming: []string{}}
	snapshot, ok, err := s.graphSnapshot(ctx, path, req)
	if err != nil {
		return result, err
	}
	if !ok {
		return result, errors.New("图谱快照已过期，请刷新")
	}
	if snapshot.upstream == "" || snapshot.head == "" {
		return result, nil
	}
	var remote string
	for hash, refs := range snapshot.labels {
		for _, ref := range refs {
			if ref.ID == snapshot.upstream {
				remote = hash
				break
			}
		}
	}
	if remote == "" || remote == snapshot.head {
		return result, nil
	}
	raw, err := gitBounded(ctx, path, 16<<20, "rev-list", "--left-right", snapshot.head+"..."+remote, "--")
	if err != nil {
		return result, err
	}
	for line := range strings.SplitSeq(raw, "\n") {
		if len(line) < 2 {
			continue
		}
		if line[0] == '<' {
			result.Outgoing = append(result.Outgoing, line[1:])
		} else if line[0] == '>' {
			result.Incoming = append(result.Incoming, line[1:])
		}
	}
	return result, nil
}
