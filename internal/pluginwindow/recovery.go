package pluginwindow

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/egoist/mygo"
)

// A detached editor keeps only the last draft for the native recovery dialog.
// A window close also drops that copy, including a zero-byte unsaved change.
func (e *Editor) detach(closed bool) {
	e.retiring.Store(true)
	e.mu.Lock()
	if !e.sealed.Load() {
		e.sealed.Store(true)
		e.detachedDirty = !bytes.Equal(e.draft, e.base)
		e.options.Save = nil
		e.base = nil
	}
	if closed {
		e.draft = nil
		e.detachedDirty = false
	}
	e.mu.Unlock()
	e.surface.releaseAssets()
}

// Retire ends a plugin session when the owner closes, the project changes or
// an update invalidates the plugin. A final flush can only update memory.
// Once detached the document can never be saved to its previous destination.
func (e *Editor) Retire() {
	if !e.retiring.CompareAndSwap(false, true) {
		return
	}
	e.closeMu.Lock()
	defer e.closeMu.Unlock()
	if e.Window().IsDestroyed() {
		e.detach(true)
		return
	}
	if e.options.ReadOnly {
		e.detach(true)
		e.Destroy()
		return
	}
	flushed := e.flush()
	e.detach(false)
	if e.Window().IsDestroyed() {
		return
	}
	if flushed && !e.Dirty() {
		e.Destroy()
		return
	}
	// Unload all package scripts, including any child workers, before allowing
	// the host-owned recovery dialog to outlive the original project.
	e.Window().Page().LoadHTML(`<!doctype html><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><h2>插件编辑已结束</h2><p>窗口、项目或插件已更改。关闭此窗口时可另存最后收到的草稿副本。原文件未改动。</p>`, "about:blank")
	e.Window().SetTitle("未保存的草稿 · " + e.options.Title)
	if e.confirmDetached() {
		e.Destroy()
	}
}

func (e *Editor) confirmDetached() bool {
	msg, err := mygo.Dialog.Message(mygo.MessageOptions{Parent: e.Window(), Type: mygo.MessageWarning, Title: e.options.Title, Message: "插件已断开，是否另存最后收到的草稿？", Detail: "原文件不会被覆盖。取消会将草稿暂存在当前窗口，关闭时可再次另存。", Buttons: []string{"取消", "另存副本", "放弃并关闭"}, DestructiveButtons: []int{2}})
	if err != nil || msg.Button != 1 {
		return err == nil && msg.Button == 2
	}
	e.mu.Lock()
	data := e.draft
	e.mu.Unlock()
	ok, err := ExportDraft(e.Window(), e.options.Title, data)
	if err != nil {
		_, _ = mygo.Dialog.Message(mygo.MessageOptions{Parent: e.Window(), Type: mygo.MessageError, Title: e.options.Title, Message: "未保存草稿，请选择新的文件名", Detail: err.Error()})
	}
	return ok
}

// ExportDraft always requires a native file picker. Only new files may be
// created and no destination is returned to the untrusted document.
func ExportDraft(w *mygo.Window, name string, data []byte) (bool, error) {
	if w == nil || w.IsDestroyed() {
		return false, errClosed
	}
	name, _, _ = strings.Cut(name, " · ")
	name = filepath.Base(strings.ReplaceAll(name, "\\", "/"))
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || strings.ContainsRune(`<>:"/\|?*`, r) {
			return '-'
		}
		return r
	}, name)
	name = strings.Trim(name, ". ")
	if runes := []rune(name); len(runes) > 96 {
		name = string(runes[:96])
	}
	dst, err := mygo.Dialog.Save(mygo.SaveDialogOptions{Parent: w, Title: "另存插件草稿副本", DefaultPath: "草稿-" + name, ButtonLabel: "另存新文件", Message: "将当前草稿保存到一个新文件。已有文件不会被覆盖。"})
	if err != nil || dst == "" {
		return false, err
	}
	if w.IsDestroyed() {
		return false, errClosed
	}
	err = writeCopy(dst, data)
	if errors.Is(err, os.ErrExist) {
		return false, errors.New("该文件已存在，请选择一个新文件名")
	}
	return err == nil, err
}

func writeCopy(dst string, data []byte) error {
	f, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		_ = os.Remove(dst)
	}
	return err
}
