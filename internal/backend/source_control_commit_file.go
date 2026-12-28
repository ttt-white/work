package backend

import (
	"context"
	"encoding/base64"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

// CommitFileDiff contains the two immutable sides of a single history entry.
// The frontend can reveal unchanged regions without reading the working copy.
type CommitFileDiff struct {
	Kind         string `json:"kind"`
	Original     string `json:"original"`
	Modified     string `json:"modified"`
	OriginalMode string `json:"originalMode"`
	ModifiedMode string `json:"modifiedMode"`
}

// ReadCommitFileDiff uses Git's raw, NUL-delimited records. The blob IDs and
// modes come only from Git, including the first parent of merges and the
// empty side of a root commit. A symlink's contents are never dereferenced.
func (s *AppService) ReadCommitFileDiff(ctx context.Context, root, hash, path, oldPath string) (CommitFileDiff, error) {
	return s.readHistoricalFile(ctx, root, "", hash, path, oldPath)
}

func (s *AppService) ReadComparedFileDiff(ctx context.Context, root, left, right, path, oldPath string) (CommitFileDiff, error) {
	if !validHistoryObject(left) {
		return CommitFileDiff{}, errors.New("请选择完整的比较起点")
	}
	return s.readHistoricalFile(ctx, root, left, right, path, oldPath)
}

func (s *AppService) readHistoricalFile(ctx context.Context, root, left, hash, path, oldPath string) (CommitFileDiff, error) {
	var result CommitFileDiff
	if err := s.checkGitWorkspace(ctx, root); err != nil {
		return result, err
	}
	if _, err := validateRelativeGitPath(path); err != nil {
		return result, err
	}
	if oldPath != "" {
		if _, err := validateRelativeGitPath(oldPath); err != nil {
			return result, err
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := commitObject(ctx, root, hash); err != nil {
		return result, err
	}
	args := append(scopeDiffArgs(true), "--root", "--raw", "--no-abbrev", hash, "--", path)
	if left != "" {
		if err := commitObject(ctx, root, left); err != nil {
			return result, err
		}
		args = append(scopeDiffArgs(false), "--raw", "--no-abbrev", left, hash, "--", path)
	}
	if oldPath != "" && oldPath != path {
		args = append(args, oldPath)
	}
	raw, err := gitBounded(ctx, root, MaxWorkspaceDiffBytes, args...)
	if err != nil {
		return result, err
	}
	for raw != "" {
		var record, name, previous string
		record, raw, _ = strings.Cut(raw, "\x00")
		fields := strings.Fields(strings.TrimPrefix(record, ":"))
		if len(fields) != 5 {
			return result, errors.New("无法读取文件的提交版本")
		}
		name, raw, _ = strings.Cut(raw, "\x00")
		if fields[4][0] == 'R' || fields[4][0] == 'C' {
			previous = name
			name, raw, _ = strings.Cut(raw, "\x00")
		}
		if name != path || (previous != "" && previous != oldPath) {
			continue
		}
		result.OriginalMode, result.ModifiedMode = fields[0], fields[1]
		before, kind, err := commitFileSide(ctx, root, fields[0], fields[2])
		if err != nil {
			return CommitFileDiff{}, err
		}
		after, other, err := commitFileSide(ctx, root, fields[1], fields[3])
		if err != nil {
			return CommitFileDiff{}, err
		}
		switch {
		case kind == "large" || other == "large":
			result.Kind = "large"
		case kind == "binary" || other == "binary" || kind != "" && other != "" && kind != other:
			result.Kind = "binary"
		default:
			result.Kind = kind
			if result.Kind == "" {
				result.Kind = other
			}
			result.Original, result.Modified = before, after
		}
		return result, nil
	}
	return result, errors.New("此提交中没有该文件的更改")
}

func commitFileSide(ctx context.Context, root, mode, oid string) (string, string, error) {
	switch mode {
	case "000000":
		return "", "", nil
	case "160000":
		return "Subproject commit " + oid + "\n", "text", nil
	case "100644", "100755", "120000":
	default:
		return "", "binary", nil
	}
	// Cap each blob independently. A large sibling never blocks the section list.
	cmd := workspaceGitCommand(ctx, root, "cat-file", "blob", oid)
	data := &cappedWriter{limit: 6_000_000}
	cmd.Stdout = data
	if err := cmd.Run(); err != nil {
		return "", "", errors.New("无法读取文件的提交版本")
	}
	if data.exceeded {
		return "", "large", nil
	}
	b := data.buffer.Bytes()
	if mime := http.DetectContentType(b); isTranscriptRasterMIME(mime) && validTranscriptImage(b, mime) {
		return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(b), "image", nil
	}
	if !utf8.Valid(b) || strings.IndexByte(data.buffer.String(), 0) >= 0 {
		return "", "binary", nil
	}
	return data.buffer.String(), "text", nil
}
