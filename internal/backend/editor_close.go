package backend

import (
	"context"
	"errors"

	"github.com/egoist/mygo"
)

// The renderer owns the buffers. No filenames or document contents cross
// windows, and only the window that was asked can complete a request.
type EditorCloseRequest struct {
	ID       int  `json:"id"`
	Quitting bool `json:"quitting"`
}

var EditorCloseRequested = mygo.NewEvent[EditorCloseRequest]("editor-close-requested")
var EditorQuitCanceled = mygo.NewEvent[bool]("editor-quit-canceled")

// All access runs on MyGo's main thread. MyGo normally closes each window
// before asking the next. Check every edited window before quitting instead,
// so cancelling the last dialog keeps even the first window's drafts intact.
type editorCloseState struct {
	next         int
	pending      *mygo.Window
	request      EditorCloseRequest
	accepted     map[*mygo.Window]bool
	checkWork    map[*mygo.Window]bool
	windows      map[*mygo.Window]bool
	closeWindow  func(*mygo.Window)
	confirmQuit  func() bool
	checkingQuit bool
	quitReady    bool
}

func (c *editorCloseState) cancel() {
	c.quitReady = false
	for w := range c.accepted {
		_ = EditorQuitCanceled.Emit(w, true)
	}
	clear(c.accepted)
}

func (c *editorCloseState) ask(w *mygo.Window, quitting bool) {
	if c.pending != nil {
		c.pending.Show()
		c.pending.Focus()
		_ = EditorCloseRequested.Emit(c.pending, c.request)
		return
	}
	c.next++
	c.request = EditorCloseRequest{ID: c.next, Quitting: quitting}
	w.Show()
	w.Focus()
	if EditorCloseRequested.Emit(w, c.request) == nil {
		c.pending = w
	} else {
		c.cancel()
	}
}

func (c *editorCloseState) beforeQuit(event *mygo.QuitEvent) {
	if event.SessionEnding || event.DefaultPrevented() {
		return
	}
	if c.checkingQuit {
		event.PreventDefault()
		return
	}
	if c.pending != nil {
		event.PreventDefault()
		c.pending.Focus()
		return
	}
	for _, w := range mygo.Windows() {
		if w.IsDocumentEdited() && !c.accepted[w] {
			event.PreventDefault()
			c.ask(w, true)
			return
		}
	}
	if c.confirmQuit != nil && !c.quitReady {
		event.PreventDefault()
		if !c.checkingQuit {
			c.checkingQuit = true
			go func() {
				confirmed := c.confirmQuit()
				mygo.RunOnMain(func() {
					c.checkingQuit = false
					if confirmed {
						c.quitReady = true
						mygo.App.Quit()
					} else {
						c.cancel()
					}
				})
			}()
		}
		return
	}
	clear(c.accepted)
	c.quitReady = false
}

func (c *editorCloseState) watch(w *mygo.Window) {
	if c.windows == nil {
		c.windows = make(map[*mygo.Window]bool)
	}
	c.windows[w] = true
	w.OnClose(func(event *mygo.CloseEvent) {
		if event.Quitting || event.DefaultPrevented() {
			return
		}
		if c.closeWindow != nil {
			event.PreventDefault()
			if c.pending != nil {
				c.pending.Show()
				c.pending.Focus()
				return
			}
			if !c.checkingQuit {
				c.closeWindow(w)
			}
			return
		}
		if c.pending != nil || w.IsDocumentEdited() || c.checkWork[w] {
			event.PreventDefault()
			c.ask(w, false)
		}
	})
	reset := func() {
		delete(c.accepted, w)
		delete(c.checkWork, w)
		if c.pending == w {
			c.pending = nil
			c.cancel()
		}
	}
	w.OnClosed(func() {
		delete(c.windows, w)
		reset()
	})
	w.Page().OnDOMReady(func() {
		// A reloaded page cannot answer an earlier page's dialog.
		reset()
		w.SetDocumentEdited(false)
	})
}

// SetWindowCloseState keeps only two renderer flags in the main process.
// Application quit checks running work independently of tab-close preferences.
func (s *AppService) SetWindowCloseState(ctx context.Context, edited, checkWork bool) {
	w := mygo.CallerWindow(ctx)
	if w == nil {
		return
	}
	mygo.RunOnMain(func() {
		if w.IsDestroyed() {
			return
		}
		if s.editorClose.checkWork == nil {
			s.editorClose.checkWork = make(map[*mygo.Window]bool)
		}
		s.editorClose.checkWork[w] = checkWork
		if s.editorClose.accepted[w] {
			delete(s.editorClose.accepted, w)
			_ = EditorQuitCanceled.Emit(w, true)
		}
		w.SetDocumentEdited(edited)
	})
}

func (s *AppService) ResolveEditorClose(ctx context.Context, id int, confirmed bool) error {
	w := mygo.CallerWindow(ctx)
	c := &s.editorClose
	err := errors.New("窗口关闭请求已过期")
	if w == nil {
		return err
	}
	mygo.RunOnMain(func() {
		if c.pending != w || c.request.ID != id || w.IsDestroyed() {
			return
		}
		c.pending = nil
		err = nil
		if !confirmed {
			c.cancel()
			return
		}
		if c.request.Quitting {
			if c.accepted == nil {
				c.accepted = make(map[*mygo.Window]bool)
			}
			c.accepted[w] = true
			mygo.App.Quit()
			return
		}
		w.SetDocumentEdited(false)
		delete(c.checkWork, w)
		w.Close()
	})
	return err
}
