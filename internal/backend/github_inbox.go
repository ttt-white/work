package backend

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

var GitHubInboxChanged = mygo.NewEvent[bool]("github-inbox-changed")
var GitHubInboxClicked = mygo.NewEvent[string]("github-inbox-clicked")

// Only the association and read receipts are saved in projects.json. Private
// titles, authors, branch names and the active login live in memory only.
type githubSubscription struct {
	Repository          string                `json:"repository"`
	Notifications       bool                  `json:"notifications,omitempty"`
	LatestUpdate        int64                 `json:"latestUpdate,omitempty"`
	Seen                map[int]githubReceipt `json:"seen"`
	snapshot            GitHubProject
	cancel              context.CancelFunc
	next                time.Time
	dirty               bool
	refreshPending      bool
	notificationCtx     context.Context
	cancelNotifications context.CancelFunc
	notificationProblem string
}
type githubReceipt struct {
	Version    string `json:"version"`
	Unread     bool   `json:"unread,omitempty"`
	ActivityAt int64  `json:"activityAt,omitempty"`
}

type GitHubProject struct {
	NotificationProblem string              `json:"notificationProblem"`
	Path                string              `json:"path"`
	Repository          string              `json:"repository"`
	Notifications       bool                `json:"notifications"`
	Viewer              string              `json:"viewer"`
	Pulls               []GitHubPullRequest `json:"pulls"`
	More                bool                `json:"more"`
	Syncing             bool                `json:"syncing"`
	SyncedAt            int64               `json:"syncedAt"`
	NextSync            int64               `json:"nextSync"`
	Problem             string              `json:"problem"`
}

type GitHubReadTarget struct {
	Path       string `json:"path"`
	Repository string `json:"repository"`
	Number     int    `json:"number"`
	Version    string `json:"version"`
}

func registeredGitHub(items map[string]*githubSubscription, paths []string) map[string]*githubSubscription {
	valid := make(map[string]*githubSubscription)
	for _, path := range paths {
		sub := items[path]
		if sub != nil && sub.Repository != "" && githubRepository(sub.Repository, true) == sub.Repository {
			valid[path] = sub
		}
	}
	return valid
}

// Under ProjectStore.Mu, capture the notification setting when a poll starts.
// A toggle invalidates pending deliveries and clicks without losing inbox data.
func (sub *githubSubscription) notificationContext(parent context.Context) context.Context {
	if sub.notificationCtx == nil || sub.notificationCtx.Err() != nil {
		sub.notificationCtx, sub.cancelNotifications = context.WithCancel(parent)
	}
	return sub.notificationCtx
}

func (sub *githubSubscription) stopNotifications() {
	if sub.cancelNotifications != nil {
		sub.cancelNotifications()
		sub.notificationCtx, sub.cancelNotifications = nil, nil
	}
	sub.notificationProblem = ""
}

func (sub *githubSubscription) stop() {
	if sub == nil {
		return
	}
	sub.stopNotifications()
	if sub.cancel != nil {
		sub.cancel()
	}
}
func (p *ProjectStore) signalGitHub() {
	select {
	case p.githubWake <- struct{}{}:
	default:
	}
}

func (s *AppService) ListGitHubProjects() []GitHubProject {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	rows := []GitHubProject{}
	for _, path := range p.Paths {
		sub := p.github[path]
		if sub == nil {
			continue
		}
		row := sub.snapshot
		row.Path, row.Repository, row.Notifications = path, sub.Repository, sub.Notifications
		row.NotificationProblem = sub.notificationProblem
		row.Syncing = sub.cancel != nil || sub.next.IsZero()
		if !sub.next.IsZero() {
			row.NextSync = sub.next.UnixMilli()
		}
		row.Pulls = slices.Clone(row.Pulls)
		for i, item := range row.Pulls {
			receipt := sub.Seen[item.Number]
			row.Pulls[i].Merging = p.githubMerging[githubPullKey{strings.ToLower(sub.Repository), item.Number}]
			row.Pulls[i].Unread = receipt.Unread
			row.Pulls[i].ActivityAt = receipt.ActivityAt
		}
		rows = append(rows, row)
	}
	return rows
}

var errGitHubChanged = errors.New("项目的 GitHub 关联已变化，请刷新后重试")
var errGitHubSave = errors.New("无法保存 GitHub 设置，请检查配置目录权限")

// An empty repository disconnects this project without touching gh or Git.
func (s *AppService) SetGitHubProject(ctx context.Context, path, previous, repository string, notifications bool) error {
	p := s.Projects
	p.Mu.Lock()
	known := slices.Contains(p.Paths, path)
	p.Mu.Unlock()
	if !known {
		return errGitHubChanged
	}
	if repository != "" {
		repository = githubRepository(repository, true)
		if repository == "" {
			return errors.New("请输入 owner/repo 或 GitHub 仓库地址")
		}
		if !strings.HasPrefix(repository, "github.com/") && previous != repository && !matchesGitHubRemote(githubRemotes(ctx, path), repository) {
			return errors.New("企业版仓库需匹配项目远端，并在 GitHub CLI 中登录对应主机")
		}
	}
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if !slices.Contains(p.Paths, path) {
		return errGitHubChanged
	}
	old := p.github[path]
	if old == nil && previous != "" || old != nil && old.Repository != previous {
		return errGitHubChanged
	}
	if p.github == nil {
		p.github = map[string]*githubSubscription{}
	}
	var priorNotify bool
	switch {
	case repository == "":
		delete(p.github, path)
	case old != nil && strings.EqualFold(previous, repository):
		priorNotify = old.Notifications
		old.Notifications = notifications
	default:
		p.github[path] = &githubSubscription{Repository: repository, Notifications: notifications}
	}
	if p.SaveSelection(p.Paths, p.Current) != nil {
		if old == nil {
			delete(p.github, path)
		} else {
			if p.github[path] == old {
				old.Notifications = priorNotify
			}
			p.github[path] = old
		}
		return errGitHubSave
	}
	if p.github[path] != old {
		old.stop()
	} else if old != nil && priorNotify != notifications {
		old.stopNotifications()
	}
	p.signalGitHub()
	return nil
}

func matchesGitHubRemote(remotes []GitHubRemote, repo string) bool {
	return slices.ContainsFunc(remotes, func(remote GitHubRemote) bool { return strings.EqualFold(repo, remote.Repository) })
}

func (s *AppService) RefreshGitHubProject(path string) error {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	sub := p.github[path]
	if sub == nil || !slices.Contains(p.Paths, path) {
		return errGitHubChanged
	}
	if sub.cancel == nil {
		sub.next = time.Time{}
		p.signalGitHub()
	}
	return nil
}

// A late click or a bulk selection must not consume a newer update.
func (s *AppService) MarkGitHubPulls(targets []GitHubReadTarget, read bool) error {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if len(targets) > MaxRecentProjects*githubLimit {
		return errors.New("选择的 PR 过多")
	}
	previous := map[*githubSubscription]map[int]githubReceipt{}
	for _, target := range targets {
		sub := p.github[target.Path]
		if sub == nil || sub.Repository != target.Repository {
			continue
		}
		receipt, ok := sub.Seen[target.Number]
		if !ok || receipt.Version != target.Version || receipt.Unread != read {
			continue
		}
		if _, exists := previous[sub]; !exists {
			previous[sub] = maps.Clone(sub.Seen)
		}
		receipt.Unread = !read
		if !read && receipt.ActivityAt == 0 {
			receipt.ActivityAt = time.Now().UnixMilli()
		}
		sub.Seen[target.Number] = receipt
	}
	if len(previous) == 0 {
		return nil
	}
	if p.SaveSelection(p.Paths, p.Current) != nil {
		for sub, seen := range previous {
			sub.Seen = seen
		}
		return errGitHubSave
	}
	p.signalGitHub()
	return nil
}

// A nil map means the first successful read, including a legitimately empty
// repository. Restarting the app must keep the distinction between {} and null.
func (sub *githubSubscription) apply(page githubPage, now time.Time) (changed bool, updates int) {
	// Even a refresh started after a successful merge can hit a stale replica.
	// Only the same immutable PR can inherit its terminal state. Use the new
	// page's fields, not the old account's title, branches or review details.
	merged := map[int]*GitHubPullRequest{}
	for i := range sub.snapshot.Pulls {
		row := &sub.snapshot.Pulls[i]
		if row.State == "merged" && row.nodeID != "" {
			merged[row.Number] = row
		}
	}
	rows := slices.Clone(page.rows)
	seen := map[int]githubReceipt{}
	var latest int64
	for i, row := range rows {
		receipt := sub.Seen[row.Number]
		if prior := merged[row.Number]; prior != nil && prior.nodeID == row.nodeID && (row.State != "merged" || row.UpdatedAt < prior.UpdatedAt) {
			row.State, row.Requested, row.UpdatedAt = "merged", false, prior.UpdatedAt
			row.Version = row.version(page.viewer)
			receipt.Version = row.Version
			rows[i] = row
		}
		latest = max(latest, row.UpdatedAt)
		if receipt.Version != row.Version {
			// Signing in adds review and CI fields to an existing public PR. A
			// newly visible older PR can also fill a vacated open-list slot.
			changedAccess := strings.HasPrefix(row.Version, receipt.Version+"/") || strings.HasPrefix(receipt.Version, row.Version+"/")
			backfill := receipt.Version == "" && row.UpdatedAt < sub.LatestUpdate
			if sub.Seen != nil && !changedAccess && !backfill {
				receipt.Unread = true
				receipt.ActivityAt = now.UnixMilli()
				updates++
			}
			receipt.Version = row.Version
		}
		seen[row.Number] = receipt
	}
	changed = sub.Seen == nil || !maps.Equal(seen, sub.Seen)
	sub.LatestUpdate = latest
	sub.Seen = seen
	sub.snapshot = GitHubProject{Pulls: rows, Viewer: page.viewer, More: page.more, SyncedAt: now.UnixMilli()}
	return changed, updates
}

// Run once per desktop process (even when a WebView is hidden). No Git/gh
// processes or network traffic for projects the user hasn't connected.
func (p *ProjectStore) startGitHub(window *mygo.Window, read func(context.Context, string, string) (githubPage, error)) func() {
	ctx, cancel := context.WithCancel(context.Background())
	wake := make(chan struct{}, 1)
	p.Mu.Lock()
	p.githubWake = wake
	p.Mu.Unlock()
	var workers sync.WaitGroup
	done := make(chan struct{})
	go func() {
		defer close(done)
		changed := false
		for ctx.Err() == nil {
			p.Mu.Lock()
			now := time.Now()
			var next time.Time
			active := 0
			for _, sub := range p.github {
				if sub.cancel != nil {
					active++
				}
			}
			for _, path := range p.Paths {
				sub := p.github[path]
				if sub == nil || sub.cancel != nil || active >= 3 {
					continue
				}
				if now.Before(sub.next) {
					if next.IsZero() || sub.next.Before(next) {
						next = sub.next
					}
					continue
				}
				task, stop := context.WithTimeout(ctx, 24*time.Second)
				notifyCtx := sub.notificationContext(ctx)
				sub.cancel = stop
				active++
				changed = true
				workers.Go(func() {
					defer stop()
					page, err := read(task, path, sub.Repository)
					if ctx.Err() != nil {
						return
					}
					updates := p.finishGitHub(path, sub, page, err, time.Now())
					if updates > 0 {
						p.notifyGitHub(notifyCtx, window, path, sub, updates)
					}
				})
			}
			p.Mu.Unlock()
			if changed {
				_ = GitHubInboxChanged.Broadcast(true)
				changed = false
			}
			// Every completion wakes the scheduler. Stay asleep with no active
			// subscriptions, or while every slot is busy.
			var due <-chan time.Time
			if !next.IsZero() && active < 3 {
				due = time.After(time.Until(next))
			}
			select {
			case <-ctx.Done():
				return
			case <-due:
			case <-wake:
				changed = true
			}
		}
	}()
	return func() {
		cancel()
		<-done
		workers.Wait()
		p.Mu.Lock()
		p.githubWake = nil
		for _, sub := range p.github {
			sub.cancel = nil
		}
		p.Mu.Unlock()
	}
}

func (s *AppService) readGitHubProject(ctx context.Context, path, repo string) (githubPage, error) {
	if !ValidDirectory(path) {
		return githubPage{}, errors.New("项目目录已不可用，请重新选择项目")
	}
	remotes := githubRemotes(ctx, path)
	if !strings.HasPrefix(repo, "github.com/") && !matchesGitHubRemote(remotes, repo) {
		return githubPage{}, errGitHubEnterprise
	}
	page, err := s.githubReads.do(ctx, strings.ToLower(repo), func(task context.Context) (githubPage, error) { return fetchGitHubPulls(task, repo) })
	if err == nil {
		page.rows = slices.Clone(page.rows)
		githubMatchBranches(ctx, path, repo, remotes, page.rows)
	}
	return page, err
}

func (p *ProjectStore) finishGitHub(path string, sub *githubSubscription, page githubPage, err error, now time.Time) int {
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if p.github[path] != sub || !slices.Contains(p.Paths, path) {
		return 0
	}
	defer p.signalGitHub()
	sub.cancel = nil
	if sub.refreshPending {
		// This read started before a merge. Discard it and request a fresh page.
		sub.refreshPending = false
		sub.next = time.Time{}
		return 0
	}
	if err != nil {
		sub.next = now.Add(5 * time.Minute)
		if errors.Is(err, errGitHubRate) {
			sub.next = now.Add(15 * time.Minute)
			if page.retry.After(now) {
				sub.next = page.retry.Add(time.Second)
			}
		}
		if errors.Is(err, errGitHubLogin) || errors.Is(err, errGitHubAccess) || errors.Is(err, errGitHubEnterprise) {
			sub.snapshot = GitHubProject{}
		}
		if errors.Is(err, context.DeadlineExceeded) {
			err = errors.New("GitHub 同步超时，请稍后重试")
		}
		sub.snapshot.Problem = err.Error()
		return 0
	}
	sub.next = now.Add(2 * time.Minute)
	if page.viewer == "" {
		// Large repositories can require two REST calls per cycle. Leave
		// headroom in the anonymous per-IP budget for manual reads.
		budget := 90 * time.Second
		if page.more {
			budget *= 2
		}
		sub.next = now.Add(max(5*time.Minute, time.Duration(len(p.github))*budget))
	}
	changed, updates := sub.apply(page, now)
	if changed || sub.dirty {
		sub.dirty = p.SaveSelection(p.Paths, p.Current) != nil
		if sub.dirty {
			sub.snapshot.Problem = "未能保存 PR 已读状态，重启后可能再次提醒"
		}
	}
	if sub.Notifications {
		return updates
	}
	return 0
}

// A closed primary window must not silence notifications in other local
// workbenches. Standalone plugin and remote windows are not in WindowPaths.
func (p *ProjectStore) githubWindow(primary *mygo.Window, path string) *mygo.Window {
	if primary == nil {
		return nil
	}
	var selected *mygo.Window
	if !primary.IsDestroyed() {
		selected = primary
	}
	for _, window := range mygo.Windows() {
		if window.IsDestroyed() {
			continue
		}
		id := window.ID()
		p.Mu.Lock()
		project, local := p.WindowPaths[id]
		p.Mu.Unlock()
		if local && project == path {
			return window
		}
		if local && selected == nil {
			selected = window
		}
	}
	return selected
}

// Disconnecting and reconnecting the same repository creates a new subscription.
// Neither an old notification nor its delivery result belongs to the new one.
func (p *ProjectStore) githubNotificationsEnabled(ctx context.Context, path string, sub *githubSubscription) bool {
	p.Mu.Lock()
	defer p.Mu.Unlock()
	return ctx.Err() == nil && sub != nil && p.github[path] == sub && sub.Notifications && slices.Contains(p.Paths, path)
}

func (p *ProjectStore) githubNotification(ctx context.Context, primary *mygo.Window, path string, sub *githubSubscription, updates int) (mygo.NotificationOptions, func()) {
	options := mygo.NotificationOptions{
		ID:    "github-" + ProjectFingerprint(path),
		Title: filepath.Base(path),
		Body:  fmt.Sprintf("GitHub 有 %d 个 PR 更新", updates),
	}
	return options, func() {
		w := p.githubWindow(primary, path)
		if w == nil || !p.githubNotificationsEnabled(ctx, path, sub) {
			return
		}
		w.Show()
		if w.IsMinimized() {
			w.Restore()
		}
		w.Focus()
		_ = GitHubInboxClicked.Emit(w, path)
	}
}

func (p *ProjectStore) notifyGitHub(ctx context.Context, w *mygo.Window, path string, sub *githubSubscription, updates int) {
	if !p.githubNotificationsEnabled(ctx, path, sub) || p.githubWindow(w, path) == nil || mygo.FocusedWindow() != nil {
		return
	}
	problem := ""
	if !mygo.NotificationsSupported() {
		problem = "当前系统不支持桌面通知，PR 更新仍会显示在「活动」里。"
	} else {
		options, click := p.githubNotification(ctx, w, path, sub, updates)
		note := mygo.NewNotification(options)
		note.OnClick(click)
		if err := note.ShowContext(ctx); err != nil && ctx.Err() == nil {
			problem = "未能发送桌面通知，请检查系统是否允许 Work 发送通知。"
		}
	}
	p.recordGitHubNotification(ctx, path, sub, problem)
}

func (p *ProjectStore) recordGitHubNotification(ctx context.Context, path string, sub *githubSubscription, problem string) {
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if ctx.Err() == nil && p.github[path] == sub && sub.Notifications && sub.notificationProblem != problem {
		sub.notificationProblem = problem
		p.signalGitHub()
	}
}
