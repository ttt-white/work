package backend

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	MaxSearchQueryBytes      = 1024
	maxWorkspaceSearchFiles  = maxExplorerFiles
	maxWorkspaceSearchList   = maxExplorerListingBytes
	maxWorkspaceSearchBytes  = 256 << 20
	MaxWorkspaceSearchFile   = 5 << 20
	maxWorkspaceSearchResult = 2000
	maxSessionSearchRecords  = 1000
	maxSessionSearchBytes    = 32 << 20
	maxSessionSearchResult   = 60
)

type WorkspaceSearchMatch struct {
	Path          string `json:"path"`
	Kind          string `json:"kind"` // "name" | "content"
	Line          int    `json:"line"`
	Column        int    `json:"column"`
	Preview       string `json:"preview"`
	PreviewStart  int    `json:"previewStart"`
	PreviewLength int    `json:"previewLength"`
}

type WorkspaceSearchResult struct {
	Matches      []WorkspaceSearchMatch `json:"matches"`
	ScannedFiles int                    `json:"scannedFiles"`
	Truncated    bool                   `json:"truncated"`
}

type SessionSearchMatch struct {
	ID        string `json:"id"`
	Agent     string `json:"agent"`
	Title     string `json:"title"`
	MessageID string `json:"messageId"`
	Message   int    `json:"message"`
	Role      string `json:"role"`
	Preview   string `json:"preview"`
	UpdatedAt int64  `json:"updatedAt"`
}

type SessionSearchResult struct {
	Matches        []SessionSearchMatch `json:"matches"`
	ScannedRecords int                  `json:"scannedRecords"`
	Truncated      bool                 `json:"truncated"`
}

func validateSearchQuery(query string) (string, error) {
	term := strings.TrimSpace(query)
	if term == "" || !utf8.ValidString(term) || len(term) > MaxSearchQueryBytes {
		return "", errors.New("请输入不超过 1024 字节的有效搜索词")
	}
	return strings.ToLower(term), nil
}

func SearchPreview(text string, maxRunes int) string {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return ""
	}
	short := truncateSearchText(trimmed, maxRunes)
	if len(short) < len(trimmed) {
		return short + "…"
	}
	return short
}

func (s *AppService) SearchWorkspaceContent(ctx context.Context, repositoryPath, query string) (WorkspaceSearchResult, error) {
	return s.searchWorkspace(ctx, repositoryPath, query, WorkspaceTextOptions{}, true)
}

// SearchWorkspaceText is invoked only on explicit text-search intent. Name
// filtering uses the workspace listing and cannot exhaust the text hit budget.
func (s *AppService) SearchWorkspaceText(ctx context.Context, repositoryPath, query string, options WorkspaceTextOptions) (WorkspaceSearchResult, error) {
	return s.searchWorkspace(ctx, repositoryPath, query, options, false)
}

func (s *AppService) searchWorkspace(ctx context.Context, repositoryPath, query string, options WorkspaceTextOptions, names bool) (WorkspaceSearchResult, error) {
	if err := ctx.Err(); err != nil {
		return WorkspaceSearchResult{}, err
	}
	matcher, err := compileWorkspaceText(query, options)
	if err != nil {
		return WorkspaceSearchResult{}, err
	}
	p := s.Projects
	p.Mu.Lock()
	epoch := p.selectionEpoch(ctx)
	p.Mu.Unlock()
	deadline := time.Now().Add(15 * time.Second)
	listingCtx, cancelListing := context.WithDeadline(ctx, deadline)
	defer cancelListing()
	isCurrent := func() bool {
		p.Mu.Lock()
		defer p.Mu.Unlock()
		return p.activePath(ctx) == repositoryPath && p.selectionEpoch(ctx) == epoch && slices.Contains(p.Paths, repositoryPath)
	}
	if !isCurrent() || !ValidDirectory(repositoryPath) {
		return WorkspaceSearchResult{}, errors.New("请先打开此项目，再搜索文件内容")
	}
	var paths []string
	var capped bool
	if options.Explorer {
		root, openErr := os.OpenRoot(repositoryPath)
		if openErr != nil {
			return WorkspaceSearchResult{}, openErr
		}
		var listing ExplorerFiles
		relative := textSearchDirectory(root, options.IncludePattern)
		if _, e := root.Lstat(".git"); os.IsNotExist(e) {
			listing, err = explorerDiskListing(listingCtx, root, relative, true, explorerFileFilter{text: &matcher})
		} else {
			listing, err = explorerGitListing(listingCtx, root, relative, true, matcher.include != nil && matcher.include.positive, explorerFileFilter{text: &matcher})
		}
		root.Close()
		paths, capped = listing.Paths, listing.Truncated
	} else {
		paths, err = workspaceSearchPaths(listingCtx, repositoryPath)
	}
	if ctx.Err() != nil {
		return WorkspaceSearchResult{}, ctx.Err()
	}
	if listingCtx.Err() != nil {
		return WorkspaceSearchResult{Matches: []WorkspaceSearchMatch{}, Truncated: true}, nil
	}
	if err != nil {
		return WorkspaceSearchResult{}, errors.New("无法读取项目文件列表，请刷新后重试")
	}
	result := WorkspaceSearchResult{Matches: []WorkspaceSearchMatch{}, Truncated: capped}
	bytesScanned := 0
	root, rootErr := CanonicalPath(repositoryPath)
	if rootErr != nil {
		return WorkspaceSearchResult{}, errors.New("项目目录已不可用，请重新选择项目")
	}
	dir, err := os.OpenRoot(root)
	if err != nil {
		return WorkspaceSearchResult{}, errors.New("无法打开项目目录")
	}
	defer dir.Close()
	folder := searchDirectory{root: dir}
	defer folder.close()
	seen := make(map[string]bool, min(len(paths), maxWorkspaceSearchFiles))
	for _, path := range paths {
		if ctx.Err() != nil {
			return WorkspaceSearchResult{}, ctx.Err()
		}
		if time.Now().After(deadline) {
			result.Truncated = true
			break
		}
		if path == "" || seen[path] || !utf8.ValidString(path) || !options.Explorer && !matcher.accepts(path) || !SearchablePath(path) {
			continue
		}
		if result.ScannedFiles >= maxWorkspaceSearchFiles {
			result.Truncated = true
			break
		}
		if !isCurrent() {
			return WorkspaceSearchResult{}, errors.New("项目已切换，请重新搜索")
		}
		seen[path] = true
		parent, name, info := folder.file(path)
		if info == nil {
			continue
		}
		result.ScannedFiles++
		if names && matcher.text.MatchString(path) {
			result.Matches = append(result.Matches, WorkspaceSearchMatch{Path: path, Kind: "name", Preview: path})
			if len(result.Matches) == maxWorkspaceSearchResult {
				result.Truncated = true
				break
			}
		}
		if info.Size() > MaxWorkspaceSearchFile {
			result.Truncated = true
			continue
		}
		if bytesScanned+int(info.Size()) > maxWorkspaceSearchBytes {
			result.Truncated = true
			break
		}
		bytesScanned += int(info.Size())
		content, ok := ReadSearchFile(parent, name, info)
		if !ok {
			continue // Binary or inaccessible files are not indexed.
		}
		// Match the editor's physical lines, including CR-only files.
		content = strings.ReplaceAll(strings.ReplaceAll(content, "\r\n", "\n"), "\r", "\n")
		lineNumber := 0
		for line := range strings.SplitSeq(content, "\n") {
			if ctx.Err() != nil {
				return WorkspaceSearchResult{}, ctx.Err()
			}
			lineNumber++
			if lineNumber%512 == 0 && time.Now().After(deadline) {
				result.Truncated = true
				return result, nil
			}
			if line == "" {
				continue
			}
			const maxCandidates = 4096
			spans := matcher.text.FindAllStringIndex(line, maxCandidates)
			if len(spans) == maxCandidates {
				result.Truncated = true
			}
			column, last := 1, 0
			for _, span := range spans {
				start, end := span[0], span[1]
				if !matcher.acceptsMatch(line, start, end) {
					continue
				}
				column += searchUnits(line[last:start])
				last = start
				preview, offset, length := hitPreview(line, start, end, 220)
				result.Matches = append(result.Matches, WorkspaceSearchMatch{
					Path: path, Kind: "content", Line: lineNumber, Column: column, Preview: preview, PreviewStart: offset, PreviewLength: length,
				})
				if len(result.Matches) == maxWorkspaceSearchResult {
					result.Truncated = true
					return result, nil
				}
			}
		}
	}
	return result, nil
}

func SearchablePath(path string) bool {
	if strings.ContainsAny(path, "\\\x00") || !filepath.IsLocal(filepath.FromSlash(path)) {
		return false
	}
	for segment := range strings.SplitSeq(path, "/") {
		if segment == "" || segment == "." || segment == ".." || strings.EqualFold(segment, ".git") || strings.EqualFold(segment, ".jj") || workspaceTemporaryName(segment) {
			return false
		}
	}
	return true
}

func workspaceSearchPaths(ctx context.Context, path string) ([]string, error) {
	// A plain folder nested in a repository must keep its own scope. Do not
	// let Git discover a parent and silently switch to a recursive search.
	if _, statErr := os.Lstat(filepath.Join(path, ".git")); !os.IsNotExist(statErr) {
		files, err := gitBounded(ctx, path, maxWorkspaceSearchList, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ".")
		if err != nil {
			return nil, err
		}
		return strings.Split(strings.TrimSuffix(files, "\x00"), "\x00"), nil
	}
	// Match readWorkspaceDetails for ordinary folders. Never recurse through
	// an arbitrary directory (which could be the user's home) or follow links.
	entries, err := os.ReadDir(path)
	if err != nil {
		return nil, err
	}
	var paths []string
	for _, entry := range entries {
		if entry.Type().IsRegular() && !strings.HasPrefix(entry.Name(), ".") {
			paths = append(paths, entry.Name())
		}
	}
	return paths, nil
}

// Keep the descriptor inside the registered root and limit reads to the
// previously charged byte count, including when the file grows or is replaced.
func ReadSearchFile(root *os.Root, name string, info os.FileInfo) (string, bool) {
	file, err := root.Open(name)
	if err != nil {
		return "", false
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) || opened.Size() != info.Size() || !opened.ModTime().Equal(info.ModTime()) {
		return "", false
	}
	data, err := io.ReadAll(io.LimitReader(file, info.Size()))
	if err != nil || int64(len(data)) != info.Size() || bytes.IndexByte(data, 0) >= 0 || !utf8.Valid(data) {
		return "", false
	}
	return string(data), true
}

func (s *AppService) SearchSessionContent(ctx context.Context, query string) (SessionSearchResult, error) {
	if err := ctx.Err(); err != nil {
		return SessionSearchResult{}, err
	}
	term, err := validateSearchQuery(query)
	if err != nil {
		return SessionSearchResult{}, err
	}
	pattern := regexp.MustCompile(`(?i)` + regexp.QuoteMeta(term))
	records, err := s.SessionHistoryDepth(ctx, maxSessionResults)
	if err != nil {
		return SessionSearchResult{}, err
	}
	if ctx.Err() != nil {
		return SessionSearchResult{}, ctx.Err()
	}
	result := SessionSearchResult{Matches: []SessionSearchMatch{}, Truncated: len(records) == maxSessionSearchRecords}
	bytesScanned := 0
	for _, record := range records {
		if ctx.Err() != nil {
			return SessionSearchResult{}, ctx.Err()
		}
		if result.ScannedRecords >= maxSessionSearchRecords || bytesScanned >= maxSessionSearchBytes {
			result.Truncated = true
			break
		}
		file, _, openErr := openLocalSessionFile(record.FilePath, record.Agent)
		if openErr != nil {
			result.Truncated = true
			continue
		}
		info, statErr := file.Stat()
		if statErr != nil || !info.Mode().IsRegular() || info.ModTime().UnixMilli() != record.UpdatedAt || info.Size() <= 0 || info.Size() > maxSessionReadBytes {
			file.Close()
			result.Truncated = true
			continue
		}
		if bytesScanned+int(info.Size()) > maxSessionSearchBytes {
			file.Close()
			result.Truncated = true
			break
		}
		bytesScanned += int(info.Size())
		result.ScannedRecords++
		detail, detailErr := ParseSessionSnapshot(file, record.FilePath, record.Agent, info)
		file.Close()
		if detailErr != nil || detail.ID != record.ID {
			result.Truncated = true
			continue
		}
		for messageIndex, message := range detail.Messages {
			if ctx.Err() != nil {
				return SessionSearchResult{}, ctx.Err()
			}
			sources := []string{message.Markdown, message.Reasoning}
			for _, tool := range message.ToolLines {
				sources = append(sources, tool.Command, tool.Output, tool.Detail)
			}
			preview := ""
			for _, source := range sources {
				if span := pattern.FindStringIndex(source); span != nil {
					preview, _, _ = hitPreview(source, span[0], span[1], 240)
					break
				}
			}
			if preview == "" {
				continue
			}
			result.Matches = append(result.Matches, SessionSearchMatch{
				ID: record.ID, Agent: record.Agent, Title: record.Title, MessageID: message.ID,
				Message: messageIndex + 1, Role: message.Role, Preview: SearchPreview(preview, 240), UpdatedAt: record.UpdatedAt,
			})
			if len(result.Matches) == maxSessionSearchResult {
				result.Truncated = true
				return result, nil
			}
		}
	}
	return result, nil
}
