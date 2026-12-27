package backend

import (
	"bufio"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// Nested discovery runs outside any checkout. The relevant .gitignore files
// belong to the picked parent folders, so Git's repository check-ignore cannot
// be used here. Match directories only, from the nearest applicable rule.
type projectIgnoreRule struct {
	root     string
	pattern  string
	negated  bool
	anchored bool
}

func projectIgnoreRules(dir string, parent []projectIgnoreRule) []projectIgnoreRule {
	name := filepath.Join(dir, ".gitignore")
	if st, err := os.Lstat(name); err != nil || !st.Mode().IsRegular() || st.Size() > 1024*1024 {
		return parent
	}
	f, err := os.Open(name)
	if err != nil {
		return parent
	}
	defer f.Close()
	rules := parent[:len(parent):len(parent)]
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := scanner.Text()
		for strings.HasSuffix(line, " ") && !strings.HasSuffix(line, "\\ ") {
			line = strings.TrimSuffix(line, " ")
		}
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		pattern, negated := strings.CutPrefix(line, "!")
		pattern = strings.TrimSuffix(pattern, "/")
		if pattern == "" {
			continue
		}
		rules = append(rules, projectIgnoreRule{dir, strings.TrimPrefix(pattern, "/"), negated, strings.Contains(pattern, "/")})
	}
	return rules
}

func projectIgnored(rules []projectIgnoreRule, dir string) bool {
	for i := len(rules) - 1; i >= 0; i-- {
		rule := rules[i]
		name := filepath.Base(dir)
		if rule.anchored {
			relative, err := filepath.Rel(rule.root, dir)
			if err != nil {
				continue
			}
			name = filepath.ToSlash(relative)
		}
		if projectIgnoreMatch(rule.pattern, name) {
			return !rule.negated
		}
	}
	return false
}

func projectIgnoreMatch(pattern, name string) bool {
	// Discovery is at most three segments deep. Keep a set of positions so
	// repeated ** components cannot cause exponential backtracking.
	if !strings.Contains(pattern, "**") {
		ok, _ := path.Match(pattern, name)
		return ok
	}
	parts := strings.Split(name, "/")
	active := make([]bool, len(parts)+1)
	active[0] = true
	for segment := range strings.SplitSeq(pattern, "/") {
		if segment == "**" {
			for i := range parts {
				active[i+1] = active[i+1] || active[i]
			}
		} else {
			for i := len(parts) - 1; i >= 0; i-- {
				matched, _ := path.Match(segment, parts[i])
				active[i+1] = active[i] && matched
			}
			active[0] = false
		}
	}
	return active[len(parts)]
}
