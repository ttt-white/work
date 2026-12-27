package backend

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"io/fs"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/protocol"
)

// Tickets refer only to data validated by the existing editor/image readers.
// The endpoint never accepts a file path. A single fetch makes a Blob in the
// owning view, so media playback and seeking need no long-lived Go buffer.
const previewPrefix = "/_work-preview/"
const previewTTL = 15 * time.Second
const previewBudget = 32 << 20

type previewTicket struct {
	window  int
	mime    string
	data    []byte
	expires time.Time
	timer   *time.Timer
}
type previewTransfers struct {
	enabled bool
	mu      sync.Mutex
	pending map[string]*previewTicket
	bytes   int
}
type previewTarget struct {
	pool   *previewTransfers
	window int
}
type previewKey struct{}

func (p *previewTransfers) remove(name string, t *previewTicket) {
	t.timer.Stop()
	p.bytes -= len(t.data)
	delete(p.pending, name)
}
func (p *previewTransfers) closeWindow(id int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for key, t := range p.pending {
		if t.window == id {
			p.remove(key, t)
		}
	}
}
func (p *previewTransfers) issue(window int, mime string, data []byte) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.pending) >= 64 || len(data) > editorMediaLimit || p.bytes+len(data) > previewBudget {
		return ""
	}
	if p.pending == nil {
		p.pending = map[string]*previewTicket{}
	}
	var nonce [24]byte
	rand.Read(nonce[:])
	name := previewPrefix + hex.EncodeToString(nonce[:])
	ticket := &previewTicket{window: window, mime: mime, data: data, expires: time.Now().Add(previewTTL)}
	p.pending[name] = ticket
	p.bytes += len(data)
	ticket.timer = time.AfterFunc(previewTTL, func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		if t := p.pending[name]; t != nil {
			p.remove(name, t)
		}
	})
	return name
}
func (p *previewTransfers) serve(w http.ResponseWriter, r *http.Request, window int) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	if r.Method != http.MethodGet || r.URL.RawQuery != "" {
		http.NotFound(w, r)
		return
	}
	p.mu.Lock()
	ticket := p.pending[r.URL.Path]
	if ticket == nil || ticket.window != window || !time.Now().Before(ticket.expires) {
		p.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	p.remove(r.URL.Path, ticket)
	p.mu.Unlock()
	w.Header().Set("Content-Type", ticket.mime)
	w.Header().Set("Content-Length", strconv.Itoa(len(ticket.data)))
	_, _ = w.Write(ticket.data)
}

// Register before any windows exist. Keep the framework's routing, MIME and
// Range support for every other resource, including workers and PDF fonts.
func RegisterPreviews(s *AppService, ui fs.FS) error {
	files := protocol.FileServer(ui)
	err := protocol.HandleFunc("mygo", func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, previewPrefix) {
			files.ServeHTTP(w, r)
			return
		}
		window := mygo.CallerWindow(r.Context())
		if window == nil || (s.remote != nil && s.remote.window(r.Context()) != "") {
			http.NotFound(w, r)
			return
		}
		s.previews.serve(w, r, window.ID())
	})
	s.previews.enabled = err == nil
	return err
}
func (s *AppService) previewContext(ctx context.Context) (context.Context, error) {
	if _, remote := ctx.Value(remoteWindowKey{}).(int); remote || (s.remote != nil && s.remote.window(ctx) != "") {
		return nil, errRemoteUnsupported
	}
	if window := mygo.CallerWindow(ctx); window != nil && s.previews.enabled {
		return context.WithValue(ctx, previewKey{}, previewTarget{&s.previews, window.ID()}), nil
	}
	return ctx, nil
}

func (s *AppService) ReadEditorPreview(ctx context.Context, projectPath, relativePath, knownVersion string) (WorkspaceDocument, error) {
	target, err := s.previewContext(ctx)
	if err != nil {
		return WorkspaceDocument{}, err
	}
	return s.ReadEditorDocument(target, projectPath, relativePath, knownVersion)
}
func (s *AppService) ReadInlineImage(ctx context.Context, projectPath, source string) (string, error) {
	target, err := s.previewContext(ctx)
	if err != nil {
		return "", err
	}
	return s.ReadTranscriptImage(target, projectPath, source)
}

func previewContent(ctx context.Context, mime string, data []byte) string {
	if target, ok := ctx.Value(previewKey{}).(previewTarget); ok && ctx.Err() == nil {
		if token := target.pool.issue(target.window, mime, data); token != "" {
			return token
		}
	}
	// Mobile, remote, drag attachments and old clients keep their data URL format.
	var output strings.Builder
	output.Grow(13 + len(mime) + base64.StdEncoding.EncodedLen(len(data)))
	output.WriteString("data:")
	output.WriteString(mime)
	output.WriteString(";base64,")
	encoder := base64.NewEncoder(base64.StdEncoding, &output)
	_, _ = encoder.Write(data)
	_ = encoder.Close()
	return output.String()
}
