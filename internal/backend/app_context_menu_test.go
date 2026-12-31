package backend

import (
	"testing"

	"github.com/egoist/mygo"
)

func TestFilterWebViewMenu(t *testing.T) {
	page := &mygo.ContextMenuEvent{Menu: mygo.NewMenu([]*mygo.MenuItem{
		{ID: mygo.ContextMenuReload}, mygo.Separator(), {ID: mygo.ContextMenuInspect},
	})}
	filterWebViewMenu(page)
	if !page.DefaultPrevented() {
		t.Fatal("the page should not show a WebView menu")
	}

	field := &mygo.ContextMenuEvent{Editable: true, Menu: mygo.NewMenu([]*mygo.MenuItem{
		{ID: mygo.ContextMenuBack}, {ID: mygo.ContextMenuForward}, {ID: mygo.ContextMenuStop},
		{ID: mygo.ContextMenuCut}, {ID: mygo.ContextMenuCopy}, {ID: mygo.ContextMenuPaste},
		{ID: mygo.ContextMenuReload}, {ID: mygo.ContextMenuInspect},
	})}
	filterWebViewMenu(field)
	if field.DefaultPrevented() {
		t.Fatal("the text editing menu should still open")
	}
	items := field.Menu.Items()
	if len(items) != 3 || items[0].ID != mygo.ContextMenuCut || items[1].ID != mygo.ContextMenuCopy || items[2].ID != mygo.ContextMenuPaste {
		t.Fatalf("unexpected text editing menu: %+v", items)
	}
}
