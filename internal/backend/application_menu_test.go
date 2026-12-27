package backend

import (
	"testing"

	"github.com/egoist/mygo"
)

func TestMacApplicationMenuLeavesShortcutsToWorkbench(t *testing.T) {
	roles := make(map[mygo.MenuRole]*mygo.MenuItem)
	var collect func([]*mygo.MenuItem)
	collect = func(items []*mygo.MenuItem) {
		for _, item := range items {
			roles[item.Role] = item
			collect(item.Submenu)
		}
	}
	collect(macApplicationMenu().Items())
	for _, role := range []mygo.MenuRole{
		mygo.RoleReload, mygo.RoleForceReload, mygo.RoleToggleDevTools,
		mygo.RoleZoomIn, mygo.RoleZoomOut, mygo.RoleResetZoom,
	} {
		if item := roles[role]; item != nil {
			t.Errorf("unexpected WebView command %s (%s)", role, item.Accelerator)
		}
	}
	if item := roles[mygo.RoleClose]; item == nil || item.Accelerator != "" {
		t.Error("Close Window must remain available without taking Cmd+W from the active tab")
	}
	for _, role := range []mygo.MenuRole{mygo.RoleUndo, mygo.RoleCut, mygo.RoleCopy, mygo.RolePaste, mygo.RoleSelectAll} {
		if item := roles[role]; item == nil || item.Accelerator == "" {
			t.Errorf("missing native editing shortcut for %s", role)
		}
	}
}
