package backend

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Non-cone patterns describe matches, not roots that the explorer can navigate to.
func explorerSparseDirectories(ctx context.Context, project string) (bool, []string) {
	enabled, err := Git(ctx, project, "config", "--bool", "core.sparseCheckout")
	if err != nil || strings.TrimSpace(enabled) != "true" {
		return false, nil
	}
	cone, err := Git(ctx, project, "config", "--bool", "core.sparseCheckoutCone")
	if err != nil || strings.TrimSpace(cone) != "true" {
		return true, nil
	}
	list, err := Git(ctx, project, "-c", "core.quotePath=false", "sparse-checkout", "list")
	if err != nil {
		return true, nil
	}
	root, err := os.OpenRoot(project)
	if err != nil {
		return true, nil
	}
	defer root.Close()
	var dirs []string
	seen := make(map[string]bool)
	for name := range strings.SplitSeq(list, "\n") {
		if ctx.Err() != nil {
			break
		}
		if strings.HasPrefix(name, "\"") {
			unquoted, e := strconv.Unquote(name)
			if e != nil {
				continue
			}
			name = unquoted
		}
		if _, e := validateRelativeGitPath(name); e != nil || seen[name] || !utf8.ValidString(name) || strings.ContainsAny(name, "\r\n") || filepath.IsAbs(name) {
			continue
		}
		dir, e := workspaceDirectory(root, name)
		if e != nil {
			continue
		}
		dir.Close()
		seen[name] = true
		dirs = append(dirs, name)
	}
	return true, dirs
}
