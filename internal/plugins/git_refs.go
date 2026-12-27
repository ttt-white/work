package plugins

import (
	"context"
	"errors"
	"os"
	"strings"

	"golang.org/x/mod/semver"
)

// The requested ref remains the update channel. Each inspection, including an
// implicit latest-tag install, downloads only the commit advertised here.
func resolvePluginRef(ctx context.Context, s Source) (string, error) {
	if err := s.validateGit(); err != nil {
		return "", err
	}
	if s.Commit != "" {
		return s.Commit, nil
	}
	if commitPattern.MatchString(s.Ref) {
		return s.Ref, nil
	}
	// No ambient repository, URL rewrite rules, prompts, or local credential helper.
	dir, err := os.MkdirTemp("", "work-plugin-refs-*")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	args := []string{"ls-remote", "--", s.URL}
	if s.Ref == "" {
		args = append(args, "HEAD", "refs/tags/*")
	} else if strings.HasPrefix(s.Ref, "refs/") {
		args = append(args, s.Ref, s.Ref+"^{}")
	} else {
		args = append(args, "refs/heads/"+s.Ref, "refs/tags/"+s.Ref, "refs/tags/"+s.Ref+"^{}")
	}
	output, err := gitOutput(ctx, dir, 4<<20, "", args...)
	if err != nil {
		return "", err
	}
	commit := remoteCommit(string(output), s.Ref, s.Kind == "catalog")
	if commit == "" {
		return "", errors.New("远程仓库没有可用的标签、分支或提交")
	}
	return commit, nil
}

// Annotated tags have a peeled ^{} line. Stable versions win over all
// prereleases. Explicit namespaces are respected even for duplicate names.
func remoteCommit(output, ref string, catalog bool) string {
	refs := map[string]string{}
	newest := ""
	for line := range strings.SplitSeq(output, "\n") {
		id, name, ok := strings.Cut(strings.TrimSpace(line), "\t")
		if !ok || !commitPattern.MatchString(id) {
			continue
		}
		refs[name] = id
		if ref != "" || !strings.HasPrefix(name, "refs/tags/") {
			continue
		}
		tag := strings.TrimSuffix(strings.TrimPrefix(name, "refs/tags/"), "^{}")
		v := strings.TrimPrefix(tag, "v")
		if !validVersion(v) {
			continue
		}
		a, b := "v"+v, "v"+strings.TrimPrefix(newest, "v")
		stable, previous := semver.Prerelease(a) == "", semver.Prerelease(b) == ""
		if newest == "" || stable && !previous || stable == previous && semver.Compare(a, b) > 0 {
			newest = tag
		}
	}
	if ref == "" {
		if newest == "" {
			return refs["HEAD"]
		}
		ref = "refs/tags/" + newest
	}
	if !strings.HasPrefix(ref, "refs/") {
		if branch := refs["refs/heads/"+ref]; branch != "" && (catalog || refs["refs/tags/"+ref] == "" && refs["refs/tags/"+ref+"^{}"] == "") {
			return branch
		}
		ref = "refs/tags/" + ref
	}
	if peeled := refs[ref+"^{}"]; peeled != "" {
		return peeled
	}
	return refs[ref]
}
