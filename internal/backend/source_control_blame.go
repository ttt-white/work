package backend

import (
	"context"
	"encoding/hex"
	"errors"
	"strconv"
	"strings"
)

// Commits are shared between lines. Only the committed baseline crosses the
// bridge, so a cursor move or a keystroke never sends drafts to a subprocess.
type EditorBlame struct {
	Text    string        `json:"text"`
	Commits []BlameCommit `json:"commits"`
	Lines   []int         `json:"lines"`
}

type BlameCommit struct {
	Hash    string `json:"hash"`
	Author  string `json:"author"`
	Email   string `json:"email"`
	Time    int64  `json:"time"`
	Subject string `json:"subject"`
}

func (s *AppService) ReadEditorBlame(ctx context.Context, root, path string) (EditorBlame, error) {
	var empty EditorBlame
	name, err := validateRelativeGitPath(path)
	if err != nil {
		return empty, err
	}
	if err = s.checkGitWorkspace(ctx, root); err != nil {
		return empty, err
	}
	head, err := Git(ctx, root, "rev-parse", "--verify", "HEAD^{commit}")
	if err != nil {
		return empty, errors.New("无法确定当前提交")
	}
	text, err := readEditorBlob(ctx, root, head, name)
	if err != nil || text == "" {
		return empty, err
	}
	lineCount := strings.Count(strings.TrimSuffix(text, "\n"), "\n") + 1
	if lineCount > 120000 {
		return empty, errors.New("此文件行数过多，已略过 Git blame")
	}
	raw, err := gitBounded(ctx, root, 8<<20, "--literal-pathspecs", "blame", "--encoding=UTF-8", "--root", "--no-textconv", "--incremental", head, "--", name)
	if err != nil {
		return empty, errors.New("无法读取行提交记录")
	}
	invalid := errors.New("行提交记录与文件版本不匹配")
	index := make(map[string]int)
	result := EditorBlame{Text: text, Lines: make([]int, lineCount)}
	for i := range result.Lines {
		result.Lines[i] = -1
	}
	// Git reports hunks out of file order, writing the author and subject only
	// the first time a given commit appears. Each hunk ends in a filename.
	for raw != "" {
		var line string
		line, raw, _ = strings.Cut(raw, "\n")
		fields := strings.Fields(line)
		if len(fields) != 4 || len(fields[0]) != len(head) {
			return empty, invalid
		}
		hash := fields[0]
		if _, err := hex.DecodeString(hash); err != nil {
			return empty, invalid
		}
		start, e1 := strconv.Atoi(fields[2])
		n, e2 := strconv.Atoi(fields[3])
		start--
		if e1 != nil || e2 != nil || start < 0 || start >= lineCount || n <= 0 || n > lineCount-start {
			return empty, invalid
		}
		id, ok := index[hash]
		if !ok {
			id = len(result.Commits)
			index[hash] = id
			result.Commits = append(result.Commits, BlameCommit{Hash: hash})
		}
		commit := &result.Commits[id]
		for {
			if raw == "" {
				return empty, invalid
			}
			line, raw, _ = strings.Cut(raw, "\n")
			key, value, _ := strings.Cut(line, " ")
			if key == "filename" {
				break
			}
			switch key {
			case "author":
				commit.Author = value
			case "author-mail":
				commit.Email = strings.Trim(value, "<>")
			case "author-time":
				commit.Time, _ = strconv.ParseInt(value, 10, 64)
			case "summary":
				commit.Subject = value
			}
		}
		for i := start; i < start+n; i++ {
			if result.Lines[i] != -1 {
				return empty, invalid
			}
			result.Lines[i] = id
		}
	}
	for _, id := range result.Lines {
		if id < 0 {
			return empty, invalid
		}
	}
	return result, nil
}
