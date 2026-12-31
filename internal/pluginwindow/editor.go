package pluginwindow

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/egoist/mygo"
	"golang.org/x/time/rate"
	"ttjl/work/internal/plugins/protocol"
)

//go:embed bridge/document.js.txt
var sessionScript string

//go:embed bridge/isolated.js.txt
var isolatedScript string

// Options describes a single approved document. The only route that can
// commit a write is a native dialog followed by Save, which rechecks the
// owning window, project, plugin version and original file fingerprint.
type Options struct {
	Title, Name, Entry, FileType string
	Data                         []byte
	Binary, ReadOnly             bool
	Files                        map[string][]byte
	Save                         func([]byte) error
}
type Editor struct {
	surface          *surface
	options          Options
	mu               sync.Mutex
	draft, base      []byte
	detachedDirty    bool
	busy, closing    atomic.Bool
	retiring, sealed atomic.Bool
	closeMu          sync.Mutex
	limits           *rate.Limiter
}

func (e *Editor) Window() *mygo.Window    { return e.surface.window }
func (e *Editor) Closed() <-chan struct{} { return e.surface.closed }
func (e *Editor) Dirty() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.sealed.Load() {
		return e.detachedDirty
	}
	return !bytes.Equal(e.draft, e.base)
}
func (e *Editor) Destroy() { e.Window().Destroy() }
func (e *Editor) refreshTitle() {
	dirty := e.Dirty()
	title := e.options.Title
	if dirty {
		title = "● " + title
	}
	if e.options.ReadOnly {
		title += " · 只读"
	} else {
		title += " · ⌘/Ctrl+S 保存"
	}
	e.Window().SetTitle(title)
	e.Window().SetDocumentEdited(dirty)
}
func (m *Manager) Open(ctx context.Context, o Options) (*Editor, error) {
	if err := m.Verify(ctx); err != nil {
		return nil, err
	}
	entry := o.Files[o.Entry]
	if len(entry) == 0 || !strings.HasSuffix(o.Entry, ".html") {
		return nil, errors.New("缺少隔离编辑器入口")
	}
	base := path.Dir(o.Entry)
	files := map[string][]byte{}
	for name, b := range o.Files {
		if base == "." || strings.HasPrefix(name, base+"/") {
			files[name] = b
		}
	}
	files["__work/bridge.js"] = []byte(strings.Replace(protocol.Bootstrap(isolatedScript), "/*__DOCUMENT__*/", sessionScript, 1))
	files[o.Entry] = append([]byte(`<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off"><script src="/__work/bridge.js"></script>`), entry...)
	e := &Editor{options: o, base: o.Data, draft: o.Data, limits: rate.NewLimiter(25, 60)}
	// The surface and the working buffer own these bytes from now on. Avoid
	// retaining the rest of the package and the original document in Options.
	e.options.Files = nil
	e.options.Data = nil
	e.surface = &surface{entry: o.Entry, files: files, handle: e.handle}
	w, err := m.load(ctx, e.surface, o.Title)
	if err != nil {
		return nil, err
	}
	w.OnClosed(func() { e.detach(true) })
	ready, err := w.Page().EvalContext(ctx, "window.__workReady")
	if err != nil || ready != true {
		w.Destroy()
		return nil, fmt.Errorf("隔离文档加载失败 %v", err)
	}
	e.refreshTitle()
	if !o.ReadOnly {
		m.mu.Lock()
		e.surface.closeEditor = e.requestClose
		m.mu.Unlock()
		w.OnClose(func(event *mygo.CloseEvent) {
			event.PreventDefault()
			e.requestClose(event.Quitting)
		})
	}
	return e, nil
}
func (e *Editor) requestClose(quitting bool) {
	if !e.closing.CompareAndSwap(false, true) {
		return
	}
	go func() {
		defer e.closing.Store(false)
		e.closeMu.Lock()
		defer e.closeMu.Unlock()
		if e.Window().IsDestroyed() {
			return
		}
		if e.confirmClose() {
			e.Destroy()
			if quitting {
				mygo.App.Quit()
			}
		}
	}()
}
func (e *Editor) handle(w http.ResponseWriter, r *http.Request) bool {
	if e.sealed.Load() {
		http.Error(w, "编辑器已断开", http.StatusGone)
		return true
	}
	if !strings.HasPrefix(r.URL.Path, "/__work/") || r.URL.Path == "/__work/bridge.js" {
		return false
	}
	if !e.limits.Allow() {
		http.Error(w, "请求过快", http.StatusTooManyRequests)
		return true
	}
	e.mu.Lock()
	o := e.options
	e.mu.Unlock()
	switch {
	case r.Method == "GET" && r.URL.Path == "/__work/document":
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"bytes": o.Binary, "readOnly": o.ReadOnly, "fileType": o.FileType})
	case r.Method == "GET" && r.URL.Path == "/__work/content":
		e.mu.Lock()
		if e.sealed.Load() {
			e.mu.Unlock()
			http.Error(w, "编辑器已断开", http.StatusGone)
			return true
		}
		data := e.draft
		e.mu.Unlock()
		w.Header().Set("Content-Type", "application/octet-stream")
		_, _ = w.Write(data)
	case r.Method == "POST" && r.URL.Path == "/__work/edit" && !o.ReadOnly:
		limit := int64(2 << 20)
		if o.Binary {
			limit = 8 << 20
		}
		b, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
		if err != nil || int64(len(b)) > limit || !o.Binary && (!utf8.Valid(b) || bytes.IndexByte(b, 0) >= 0) {
			http.Error(w, "内容过大或格式无效", http.StatusBadRequest)
			return true
		}
		e.mu.Lock()
		if e.sealed.Load() {
			e.mu.Unlock()
			http.Error(w, "编辑器已断开", http.StatusGone)
			return true
		}
		e.draft = b
		e.mu.Unlock()
		e.refreshTitle()
		w.WriteHeader(http.StatusNoContent)
	case r.Method == "POST" && r.URL.Path == "/__work/save" && !o.ReadOnly && o.Save != nil && !e.retiring.Load():
		if !e.save(false) {
			http.Error(w, "保存已取消", http.StatusConflict)
			return true
		}
		w.WriteHeader(http.StatusNoContent)
	default:
		http.NotFound(w, r)
	}
	return true
}
func (e *Editor) flush() bool {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	flushed, err := e.Window().Page().EvalContext(ctx, "window.__workFlush()")
	return err == nil && flushed == true
}
func (e *Editor) confirmClose() bool {
	if e.sealed.Load() {
		return e.confirmDetached()
	}
	if !e.flush() {
		response, err := mygo.Dialog.Message(mygo.MessageOptions{Parent: e.Window(), Type: mygo.MessageWarning, Title: e.options.Title, Message: "无法读取编辑缓冲区，仍要放弃修改并关闭？", Buttons: []string{"继续编辑", "放弃并关闭"}, DestructiveButtons: []int{1}})
		return err == nil && response.Button == 1
	}
	return !e.Dirty() || e.save(true)
}
func (e *Editor) save(closing bool) bool {
	if !e.busy.CompareAndSwap(false, true) {
		return false
	}
	defer e.busy.Store(false)
	if !e.Dirty() {
		return true
	}
	e.mu.Lock()
	data := e.draft
	e.mu.Unlock()
	buttons := []string{"取消", "保存"}
	var destructive []int
	if closing {
		buttons = append(buttons, "放弃并关闭")
		destructive = []int{2}
	}
	response, err := mygo.Dialog.Message(mygo.MessageOptions{Parent: e.Window(), Type: mygo.MessageQuestion, Title: e.options.Title, Message: "允许插件保存这个文件？", Detail: fmt.Sprintf("%s\n%d 字节", e.options.Name, len(data)), Buttons: buttons, DestructiveButtons: destructive})
	if err != nil || e.Window().IsDestroyed() {
		return false
	}
	if closing && response.Button == 2 {
		return true
	}
	e.mu.Lock()
	save := e.options.Save
	e.mu.Unlock()
	if response.Button != 1 || save == nil || e.retiring.Load() {
		return false
	}
	if err = save(data); err != nil {
		_, _ = mygo.Dialog.Message(mygo.MessageOptions{Parent: e.Window(), Type: mygo.MessageError, Title: e.options.Title, Message: "未保存，编辑内容仍在窗口中", Detail: err.Error()})
		return false
	}
	e.mu.Lock()
	if e.sealed.Load() {
		e.mu.Unlock()
		return false
	}
	e.base = data
	e.mu.Unlock()
	e.refreshTitle()
	return !e.Dirty()
}
