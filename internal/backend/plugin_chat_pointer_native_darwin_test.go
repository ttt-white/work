//go:build roadmap_native && !plugin_native

package backend

import (
	"testing"

	"github.com/ebitengine/purego/objc"
	"github.com/egoist/mygo"
)

func init() {
	clickNativeDraftPage = clickSandboxButton
}

// Send a private AppKit click to this test's WKWebView only. No system
// mouse events, global cursor movement or simulated JS user activation.
func clickSandboxButton(t *testing.T, w *mygo.Window) {
	t.Helper()
	raw, err := w.Page().EvalContext(t.Context(), `(()=>{
 const frame=document.querySelector('#plugin-page iframe');
 const {x,y,width,height}=frame.getBoundingClientRect(),cx=x+width/2,cy=y+height/2;
 if(document.elementFromPoint(cx,cy)!==frame)return null;
 return [cx,cy,innerHeight];})()`)
	coords, ok := raw.([]any)
	if err != nil || !ok || len(coords) != 3 {
		t.Fatalf("cannot locate the testing frame: %v %v", raw, err)
	}
	window, view := objc.ID(w.NativeHandle()), objc.ID(w.Page().NativeHandle())
	if window == 0 || view == 0 {
		t.Fatal("no native test window")
	}
	mygo.RunOnMain(func() {
		type point struct{ X, Y float64 }
		at := point{coords[0].(float64), coords[1].(float64)}
		if !objc.Send[bool](view, objc.RegisterName("isFlipped")) {
			at.Y = coords[2].(float64) - at.Y
		}
		pos := objc.Send[point](view, objc.RegisterName("convertPoint:toView:"), at, objc.ID(0))
		info := objc.ID(objc.GetClass("NSProcessInfo")).Send(objc.RegisterName("processInfo"))
		n := window.Send(objc.RegisterName("windowNumber"))
		mouse := objc.RegisterName("mouseEventWithType:location:modifierFlags:timestamp:windowNumber:context:eventNumber:clickCount:pressure:")
		for _, kind := range []uintptr{1, 2} {
			now := objc.Send[float64](info, objc.RegisterName("systemUptime"))
			event := objc.ID(objc.GetClass("NSEvent")).Send(mouse, kind, pos, uintptr(0), now, n, objc.ID(0), int64(kind), int64(1), float32(1))
			window.Send(objc.RegisterName("sendEvent:"), event)
		}
	})
}
