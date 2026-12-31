// Package nativeview embeds a remote GPU surface into a MyGo desktop window.
// Callers must validate the executable and authorize the plugin before opening.
package nativeview

import (
	"io"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

type Event struct {
	Kind    string
	Message string
	PID     int32
	Width   int32
	Height  int32
}

// Bounds uses logical points from the top left of the window content.
type Bounds struct {
	X, Y, Width, Height float64
}

//mygo:mainthread
type Session interface {
	io.Closer
	Layout(win *mygo.Window, rect ui.Rect, visible bool, focus bool)
	Occlude(rects []Bounds)
	InsertText(text string)
}

//mygo:native
//mygo:mainthread
type ViewHost interface {
	Open(win *mygo.Window, rect ui.Rect, executable string, directory string, onEvent func(Event)) (Session, error)
}
