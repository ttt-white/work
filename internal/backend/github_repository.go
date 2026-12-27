package backend

import (
	"context"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// Repository is a credential-free, canonical host/owner/name. Pin it when
// connecting so changing a remote never silently switches subscriptions.
type GitHubRemote struct {
	Name       string `json:"name"`
	Repository string `json:"repository"`
}

var (
	githubHost = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$`)
	githubSlug = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}/[a-zA-Z0-9_.-]{1,100}$`)
	githubSCP  = regexp.MustCompile(`^(?:[^@/:\s]+@)?([^/:\s]+):([^:\s]+)$`)
)

func githubRepository(raw string, manual bool) string {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 2048 || strings.ContainsAny(raw, "\x00\r\n\\?#%") {
		return ""
	}
	var host, slug string
	switch {
	case strings.Contains(raw, "://"):
		u, err := url.Parse(raw)
		if err != nil || u.Host == "" {
			return ""
		}
		if manual && u.User != nil && !((u.Scheme == "ssh" || u.Scheme == "git+ssh") && u.User.String() == "git") {
			return ""
		}
		switch u.Scheme {
		case "https", "http":
			if u.Port() != "" && u.Port() != "443" && u.Port() != "80" {
				return ""
			}
		case "git", "ssh", "git+ssh":
		default:
			return ""
		}
		host, slug = u.Hostname(), strings.TrimPrefix(u.Path, "/")
	case githubSCP.MatchString(raw):
		if manual && strings.Contains(raw, "@") && !strings.HasPrefix(raw, "git@") {
			return ""
		}
		m := githubSCP.FindStringSubmatch(raw)
		host, slug = m[1], m[2]
	case manual:
		host, slug = "github.com", strings.TrimSuffix(raw, "/")
		if strings.Count(slug, "/") == 2 {
			host, slug, _ = strings.Cut(slug, "/")
		}
	default:
		return ""
	}
	host = strings.ToLower(host)
	if host == "www.github.com" || host == "ssh.github.com" {
		host = "github.com"
	}
	slug = strings.TrimSuffix(slug, "/")
	if strings.HasSuffix(strings.ToLower(slug), ".git") {
		slug = slug[:len(slug)-4]
	}
	if !githubHost.MatchString(host) || len(host) > 253 || !githubSlug.MatchString(slug) || strings.HasSuffix(slug, "/.") || strings.HasSuffix(slug, "/..") {
		return ""
	}
	return host + "/" + slug
}

func (s *AppService) GitHubRemotes(ctx context.Context, path string) ([]GitHubRemote, error) {
	p := s.Projects
	p.Mu.Lock()
	known := slices.Contains(p.Paths, path)
	p.Mu.Unlock()
	if !known {
		return nil, errors.New("请先在 Work 中打开此项目")
	}
	return githubRemotes(ctx, path), ctx.Err()
}

func githubRemotes(ctx context.Context, path string) []GitHubRemote {
	remotes := []GitHubRemote{}
	// Never inherit a parent repository for a plain subfolder project.
	if _, err := os.Lstat(filepath.Join(path, ".git")); err != nil {
		return remotes
	}
	raw, err := gitBounded(ctx, path, 256<<10, "config", "--local", "--null", "--get-regexp", `^remote\..*\.url$`)
	if err != nil {
		return remotes
	}
	var enterprise []string
	for entry := range strings.SplitSeq(raw, "\x00") {
		key, value, ok := strings.Cut(entry, "\n")
		if !ok {
			continue
		}
		name := strings.TrimSuffix(strings.TrimPrefix(key, "remote."), ".url")
		repo := githubRepository(value, false)
		if name == "" || strings.ContainsAny(name, "\r\n\t") || repo == "" {
			continue
		}
		host, _, _ := strings.Cut(repo, "/")
		if host != "github.com" {
			// Never infer a GitHub Enterprise server from a URL alone. Only gh's
			// own configured logins may authorize non-public API destinations.
			if enterprise == nil {
				enterprise = githubEnterpriseHosts(ctx)
			}
			if !slices.Contains(enterprise, host) {
				continue
			}
		}
		remotes = append(remotes, GitHubRemote{Name: name, Repository: repo})
	}
	slices.SortStableFunc(remotes, func(a, b GitHubRemote) int {
		rank := func(name string) int {
			switch name {
			case "origin":
				return 0
			case "upstream":
				return 1
			}
			return 2
		}
		return rank(a.Name) - rank(b.Name)
	})
	return remotes
}

// A fork can have a branch with exactly the same name. Match its repository
// too, and respect a local branch tracking a differently named remote ref.
func githubMatchBranches(ctx context.Context, path, repo string, remotes []GitHubRemote, rows []GitHubPullRequest) {
	if len(rows) == 0 {
		return
	}
	byName := make(map[string]string)
	for _, remote := range remotes {
		byName[remote.Name] = remote.Repository
	}
	origin := byName["origin"]
	if origin == "" {
		origin = repo
	}
	type branch struct{ repository, ref string }
	refs := map[branch][]string{}
	if _, err := os.Lstat(filepath.Join(path, ".git")); err != nil {
		return
	}
	raw, err := gitBounded(ctx, path, 2<<20, "for-each-ref", "--format=%(refname:strip=2)%09%(upstream:remotename)%09%(upstream:remoteref)", "refs/heads/")
	if err != nil {
		return
	}
	for line := range strings.SplitSeq(raw, "\n") {
		name, rest, ok := strings.Cut(line, "\t")
		if !ok || name == "" {
			continue
		}
		remote, upstream, _ := strings.Cut(rest, "\t")
		target := branch{strings.ToLower(origin), name}
		if remote != "" && remote != "." {
			if byName[remote] == "" || !strings.HasPrefix(upstream, "refs/heads/") {
				continue
			}
			target = branch{strings.ToLower(byName[remote]), strings.TrimPrefix(upstream, "refs/heads/")}
		}
		refs[target] = append(refs[target], name)
	}
	for i, row := range rows {
		rows[i].LocalBranches = refs[branch{strings.ToLower(row.HeadRepository), row.Head}]
	}
}
