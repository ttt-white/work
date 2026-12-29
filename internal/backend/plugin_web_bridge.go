package backend

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strings"
	"time"
)

const trialCapability = "testing:trial"

// The runner domain is fixed by Work. Trial plugins have no recorder,
// schedule, account, arbitrary file, or desktop control methods.
var webMethods = []string{
	"testing.trial.status", "testing.assets.list", "testing.assets.save", "testing.models.select",
	"testing.reports.list", "testing.runs.preview", "testing.runs.start", "testing.runs.get", "testing.runs.stop",
	"testing.replay.list", "testing.replay.image", "testing.replay.openVideo", "testing.drafts.generated", "testing.drafts.importSelection",
	"testing.runtime.status", "testing.runtime.ensure", "testing.runtime.progress", "testing.runtime.cancel",
}

func webMethodsFor(surface string, i PluginInstall) []string {
	if !i.has(trialCapability) || i.has(desktopTestCapability) || i.Current.Manifest.Execution != "sandboxed-ui" {
		return nil
	}
	if surface == "panels" {
		return []string{"testing.trial.status", "testing.runs.get", "testing.runs.stop"}
	}
	if surface != "leftSidebar" {
		return nil
	}
	if !i.has("chat:read") {
		return slices.DeleteFunc(slices.Clone(webMethods), func(m string) bool { return m == "testing.drafts.importSelection" })
	}
	return slices.Clone(webMethods)
}

type webOwner struct {
	key, hash, area, entry, frame, scope string
	project                              pluginScope
	version                              uint64
}

func webScope(key string, i PluginInstall, project pluginScope) string {
	src := i.Current.Source
	src.Commit = ""
	data, _ := json.Marshal([]any{project.identity, project.path, key, src})
	return webDigest(data)
}
func (s *PluginService) webOwnerLocked(instance string, f pluginFrame, i PluginInstall) (webOwner, error) {
	if s.webTests == nil || s.closed || f.react || f.storageField != "" || !isPanelSurface(f.surface) || !i.featureEnabled(f.surface, f.entry) || s.scope(f.scope.window) != f.scope || !i.granted(f.scope, trialCapability) {
		return webOwner{}, errors.New("请在页面顶部统一允许全部 Work 项目使用网页试跑。")
	}
	return webOwner{f.key, f.hash, f.surface, f.entry, instance, webScope(f.key, i, f.scope), f.scope, s.revisions[f.key]}, nil
}
func (s *PluginService) webValidLocked(o webOwner) bool {
	f, ok := s.frames[o.frame]
	if !ok || s.closed || f.key != o.key || f.hash != o.hash || f.scope != o.project {
		return false
	}
	i, err := s.currentLocked(o.key, o.hash, true)
	if err != nil {
		return false
	}
	current, e := s.webOwnerLocked(o.frame, f, i)
	return e == nil && current == o
}

type webReview struct {
	Title  string `json:"title"`
	Detail string `json:"detail"`
	Form   string `json:"form"`
}
type webTicket struct {
	owner   webOwner
	packet  webEnvelope
	form    string
	expires time.Time
}

func (s *PluginService) webDispatch(ctx context.Context, o webOwner, p webEnvelope) (any, error) {
	valid := func() bool { s.mu.Lock(); defer s.mu.Unlock(); return ctx.Err() == nil && s.webValidLocked(o) }
	raw, err := s.webTests.request(ctx, p, valid)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if ctx.Err() != nil || !s.webValidLocked(o) {
		return nil, errPluginChanged
	}
	var value struct {
		Approval *webReview `json:"approval"`
	}
	if json.Unmarshal(raw, &value) == nil && value.Approval != nil {
		if p.Approved || o.area != "leftSidebar" || (value.Approval.Form == "model" && p.Method != "testing.models.select") || !slices.Contains([]string{"", "model", "offline"}, value.Approval.Form) {
			return nil, errPluginChanged
		}
		// One outstanding one-use review per frame. Neither the request body nor
		// ticket is ever sent to the opaque-origin sandbox.
		for k, v := range s.webReviews {
			if v.owner.frame == o.frame || time.Now().After(v.expires) {
				delete(s.webReviews, k)
			}
		}
		id := rand.Text()
		form := value.Approval.Form
		if form == "offline" {
			if p.Method != "testing.runtime.ensure" {
				return nil, errPluginChanged
			}
			p.provision = form
			form = ""
			value.Approval.Form = ""
		}
		s.webReviews[id] = webTicket{o, p, form, time.Now().Add(3 * time.Minute)}
		return map[string]any{"webTicket": id, "review": value.Approval}, nil
	}
	if p.Method == "testing.replay.openVideo" {
		var link string
		var options struct{ OffsetMS int64 }
		if json.Unmarshal(raw, &link) != nil || json.Unmarshal(p.Params, &options) != nil {
			return nil, errPluginChanged
		}
		u, err := url.Parse(link)
		if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.Port() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || !strings.Contains(u.Path, "/video/") {
			return nil, errors.New("录屏附件无效")
		}
		return map[string]any{"webMedia": link, "offsetMs": min(max(options.OffsetMS, 0), int64(24*time.Hour/time.Millisecond))}, nil
	}
	if p.Method == "testing.assets.list" {
		// Return only the fields consumed by the test assistant. Secrets, endpoint
		// addresses and all unrelated project settings stay in the Work service.
		var library struct {
			Revision  string          `json:"revision"`
			Selected  string          `json:"selected"`
			Cases     json.RawMessage `json:"cases"`
			Providers []struct {
				ID     string `json:"id"`
				Models []struct {
					ID string `json:"id"`
				} `json:"models"`
			} `json:"providers"`
		}
		if json.Unmarshal(raw, &library) != nil || library.Revision == "" {
			return nil, errPluginChanged
		}
		return library, nil
	}
	if p.Method == "testing.models.select" {
		return true, nil
	}
	if p.Method == "testing.runs.start" || p.Method == "testing.runs.stop" {
		for id, f := range s.frames {
			if id != o.frame && f.key == o.key && f.hash == o.hash && f.scope.path == o.project.path && f.scope.identity == o.project.identity && isPanelSurface(f.surface) {
				s.sendFrameLocked(id, "testing.runs.changed", struct{}{})
			}
		}
	}
	return raw, nil
}

// Called exclusively by FrameCall in the trusted renderer. The private method
// is absent from both availableMethods and the sandbox dispatch table.
func (s *PluginService) resolveWebReview(ctx context.Context, scope pluginScope, ref PluginRef, instance, surface, raw string) (any, error) {
	var answer struct {
		Ticket  string
		Allow   bool
		Private json.RawMessage
	}
	if len(raw) > 65536 || json.Unmarshal([]byte(raw), &answer) != nil || surface != "leftSidebar" {
		return nil, errPluginChanged
	}
	s.mu.Lock()
	v, ok := s.webReviews[answer.Ticket]
	if !ok || v.owner.project != scope || v.owner.key != ref.Key || v.owner.hash != ref.Hash || v.owner.frame != instance || !s.webValidLocked(v.owner) {
		s.mu.Unlock()
		return nil, errPluginChanged
	}
	delete(s.webReviews, answer.Ticket)
	s.mu.Unlock()
	if !answer.Allow {
		return nil, errors.New("已取消本次审阅")
	}
	if time.Now().After(v.expires) {
		return nil, errPluginExpired
	}
	p := v.packet
	p.Approved = true
	if v.form != "" {
		if len(answer.Private) == 0 || answer.Private[0] != '{' {
			return nil, errors.New("请补齐 Work 审阅表单")
		}
		p.Private = string(answer.Private)
	} else if len(answer.Private) > 0 {
		return nil, errPluginChanged
	}
	return s.webDispatch(ctx, v.owner, p)
}
func (s *PluginService) webDetachLocked(id string) {
	if s.webTests == nil || s.closed {
		return
	}
	for ticket, v := range s.webReviews {
		if v.owner.frame == id {
			delete(s.webReviews, ticket)
		}
	}
	if o, ok := s.webOwners[id]; ok {
		delete(s.webOwners, id)
		s.wg.Go(func() {
			_, _ = s.webTests.call(s.ctx, webEnvelope{Scope: o.scope, Frame: id, Method: "internal.detach"}, func() bool { return true }, false)
		})
	}
}
func (s *PluginService) webRevokeLocked(key string) {
	if s.webTests == nil || s.closed {
		return
	}
	i, exists := s.db.Installed[key]
	for scope, o := range s.webProjects {
		if o.key != key {
			continue
		}
		if exists && i.Enabled && i.Current.Manifest.Hash == o.hash && i.granted(o.project, trialCapability) {
			continue
		}
		delete(s.webProjects, scope)
		s.wg.Go(func() {
			_, _ = s.webTests.call(s.ctx, webEnvelope{Scope: scope, Frame: o.frame, Method: "internal.revoke"}, func() bool { return true }, false)
		})
	}
	for k, ticket := range s.webReviews {
		if ticket.owner.key == key {
			delete(s.webReviews, k)
		}
	}
}
