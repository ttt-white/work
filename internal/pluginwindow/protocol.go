// Package pluginwindow owns the untrusted WebViews used by isolated editors.
// Requests are routed by the native page, never by a renderer-supplied path
// to the host file system. Every instance has an ephemeral session.
package pluginwindow

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/protocol"
)

const scheme = "workplugin"
const contentRules = `[
 {"trigger":{"url-filter":".*"},"action":{"type":"block"}},
 {"trigger":{"url-filter":"^workplugin://[a-z0-9-]+/"},"action":{"type":"ignore-previous-rules"}},
 {"trigger":{"url-filter":"^http://[a-z0-9-]+[.]workplugin[.]localhost/"},"action":{"type":"ignore-previous-rules"}},
 {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},
 {"trigger":{"url-filter":"^blob:"},"action":{"type":"ignore-previous-rules"}}
]`
const policy = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; media-src 'self' data: blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

var errClosed = errors.New("插件窗口已经关闭")
var mimeByExtension = map[string]string{
	".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".wasm": "application/wasm",
	".woff": "font/woff", ".woff2": "font/woff2", ".png": "image/png", ".jpeg": "image/jpeg", ".jpg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml",
}

type Manager struct {
	mu       sync.Mutex
	pages    map[*mygo.Page]*surface
	setup    sync.Mutex
	rules    *mygo.ContentRules
	verified bool
}

func Register() (*Manager, error) {
	m := &Manager{pages: map[*mygo.Page]*surface{}}
	if err := protocol.HandleFunc(scheme, m.serve); err != nil {
		return nil, err
	}
	mygo.App.OnBeforeQuit(m.beforeQuit)
	return m, nil
}

// The workbench close protocol needs a trusted renderer. Standalone editors
// must complete their own flush and native dialog before that protocol runs,
// even if a debounce means the page has not yet reported a dirty buffer.
func (m *Manager) beforeQuit(event *mygo.QuitEvent) {
	if event.SessionEnding || event.DefaultPrevented() {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.pages {
		if s.closeEditor != nil && !s.window.IsDestroyed() {
			event.PreventDefault()
			s.closeEditor(true)
			return
		}
	}
}

type surface struct {
	window      *mygo.Window
	host, entry string
	filesMu     sync.RWMutex
	files       map[string][]byte
	handle      func(http.ResponseWriter, *http.Request) bool
	closed      chan struct{}
	closeEditor func(bool)
}

func (s *surface) asset(name string) ([]byte, bool) {
	s.filesMu.RLock()
	defer s.filesMu.RUnlock()
	b, ok := s.files[name]
	return b, ok
}

func (s *surface) releaseAssets() {
	s.filesMu.Lock()
	s.files = nil
	s.filesMu.Unlock()
}

func (m *Manager) serve(w http.ResponseWriter, r *http.Request) {
	page := mygo.CallerPage(r.Context())
	m.mu.Lock()
	s := m.pages[page]
	m.mu.Unlock()
	if s == nil || s.window != mygo.CallerWindow(r.Context()) || s.window.IsDestroyed() || r.URL.Scheme != scheme || r.URL.Host != s.host || r.URL.User != nil || r.URL.RawQuery != "" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Content-Security-Policy", policy)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=(), clipboard-read=(), clipboard-write=()")
	if s.handle != nil && s.handle(w, r) {
		return
	}
	name := strings.TrimPrefix(r.URL.Path, "/")
	if !fs.ValidPath(name) || r.Method != http.MethodGet {
		http.NotFound(w, r)
		return
	}
	mime := mimeByExtension[strings.ToLower(path.Ext(name))]
	if name == s.entry {
		mime = "text/html; charset=utf-8"
	}
	b, ok := s.asset(name)
	if !ok || mime == "" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", mime)
	_, _ = w.Write(b)
}
func (m *Manager) load(ctx context.Context, s *surface, title string) (*mygo.Window, error) {
	if s.host == "" {
		s.host = "p" + strings.ToLower(rand.Text())
	}
	session := mygo.NewEphemeralSession()
	if !session.IsEphemeral() || m.rules == nil {
		return nil, errors.New("当前系统无法建立临时会话或内容拦截规则")
	}
	w := mygo.NewWindow(mygo.WindowOptions{Title: title, Width: 1090, Height: 760, Hidden: true, Page: mygo.PageOptions{Untrusted: true, Session: session, ContentRules: []*mygo.ContentRules{m.rules}, DevTools: mygo.DevToolsDisabled, BackgroundThrottling: mygo.ThrottlingOff}})
	if w.IsDestroyed() {
		return nil, errClosed
	}
	p := w.Page()
	s.window = w
	s.closed = make(chan struct{})
	m.mu.Lock()
	m.pages[p] = s
	m.mu.Unlock()
	w.OnClosed(func() { m.mu.Lock(); delete(m.pages, p); m.mu.Unlock(); close(s.closed) })
	p.OnWillNavigate(func(e *mygo.NavigateEvent) { e.PreventDefault() })
	p.OnPageTitleUpdated(func(e *mygo.TitleEvent) { e.PreventDefault() })
	p.OnContextMenu(func(e *mygo.ContextMenuEvent) { e.PreventDefault() })
	p.SetPermissionHandler(func(mygo.PermissionRequest) bool { return false })
	p.SetWindowOpenHandler(func(mygo.WindowOpenRequest) *mygo.WindowOptions { return nil })
	p.OnRenderProcessGone(func(string) { w.Destroy() })
	done := make(chan error, 1)
	deliver := func(err error) {
		select {
		case done <- err:
		default:
		}
	}
	p.OnDidFinishLoad(func() { deliver(nil) })
	p.OnDidFailLoad(func(e *mygo.LoadError) { deliver(fmt.Errorf("插件页面加载失败 %v", e)) })
	if err := p.LoadURL(scheme + "://" + s.host + "/" + s.entry); err != nil {
		w.Destroy()
		return nil, err
	}
	var err error
	select {
	case <-ctx.Done():
		err = ctx.Err()
	case err = <-done:
	case <-s.closed:
		err = errClosed
	case <-time.After(15 * time.Second):
		err = errors.New("加载插件窗口超时")
	}
	if err != nil {
		w.Destroy()
		return nil, err
	}
	return w, nil
}
