package backend

import (
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo"
)

func TestMacApplicationMenuExposesWorkbenchCommands(t *testing.T) {
	menu := macApplicationMenu()
	var headings []string
	var commands []string
	var collect func([]*mygo.MenuItem)
	collect = func(items []*mygo.MenuItem) {
		for _, item := range items {
			if command, ok := strings.CutPrefix(item.ID, "workbench:"); ok {
				commands = append(commands, command)
				if item.Click == nil || item.Label == "" {
					t.Errorf("incomplete workbench command %q", command)
				}
				if item.Accelerator != "" {
					t.Errorf("workbench command %q overrides user shortcut with %q", command, item.Accelerator)
				}
				// A menu may be chosen without a foreground app window.
				if item.Click != nil {
					item.Click(item, nil)
				}
			}
			collect(item.Submenu)
		}
	}
	for _, item := range menu.Items() {
		if item.Role != "" {
			headings = append(headings, string(item.Role))
		} else {
			headings = append(headings, item.Label)
		}
	}
	collect(menu.Items())
	if want := []string{
		string(mygo.RoleAppMenu), string(mygo.RoleFileMenu), string(mygo.RoleEditMenu),
		string(mygo.RoleViewMenu), "工作区", "窗格", string(mygo.RoleWindowMenu), string(mygo.RoleHelp),
	}; !slices.Equal(headings, want) {
		t.Errorf("menu headings = %v, want %v", headings, want)
	}
	if want := []string{
		"open-settings", "new-agent", "new-tab", "new-markdown", "open-markdown", "quick-open",
		"save", "close-tab", "close-editors", "show-workspaces", "toggle-left", "toggle-right",
		"show-files", "show-search", "show-search-panel", "show-changes", "show-history",
		"create", "previous", "next", "workspace-board", "split-right", "split-down",
		"previous-pane", "next-pane", "expand-pane", "open-shortcuts",
	}; !slices.Equal(commands, want) {
		t.Errorf("workbench commands = %v, want %v", commands, want)
	}
}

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
