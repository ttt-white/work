//go:build roadmap_native && !plugin_native

package backend

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo"
	"ttjl/work/internal/plugins"
)

func TestRailNativeReveal(t *testing.T) {
	w, run := offlineWorkWindow(t, func(mygo.CallInfo) bool { return false })
	w.Show()
	run(`const rail=()=> $('nav[aria-label="应用导航"]');
 await wait(()=>rail()?.dataset.workNavigation==='docked');
 const menu=await wait(()=>$('[data-app-rail-item="customize"]'));
 menu.focus();menu.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse',cancelable:true}));
 (await wait(()=>[...document.querySelectorAll('[role=menuitemcheckbox]')].find(b=>b.textContent.includes('自动隐藏导航栏')))).click();
 document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 await wait(()=>rail()?.dataset.workNavigation==='floating');
 await wait(()=>menu.dataset.state!=='open');
 await new Promise(r=>setTimeout(r,150));document.activeElement.blur();
 rail().dispatchEvent(new PointerEvent('pointerleave'));
 await wait(()=>$('[data-app-rail-auto-hide=hidden]')&&rail().getBoundingClientRect().right<=0);
 const lip=$('[data-app-rail-edge-lip]');
 lip.dispatchEvent(new PointerEvent('pointerover',{bubbles:true,buttons:1}));
 await new Promise(r=>setTimeout(r,180));
 if(!$('[data-app-rail-auto-hide=hidden]'))throw Error('drag revealed rail');
 lip.dispatchEvent(new PointerEvent('pointerover',{bubbles:true,buttons:0}));
 await wait(()=>$('[data-app-rail-auto-hide=peeking]')&&Math.abs(rail().getBoundingClientRect().left-6)<1);
 const handle=$('[data-app-rail-hide-handle]');
 if(handle.getAttribute('aria-label')!=='保持导航栏展开')throw Error('pin control missing');
 handle.click();
 await wait(()=>rail().dataset.workNavigation==='docked'&&!$('[data-app-rail-edge-lip]'));
 $('[data-app-rail-item=account]').click();await wait(()=>$('[data-settings-nav=appearance]'));`)
}

func TestAppearanceNativeUndo(t *testing.T) {
	s := nativeRoadmap.plugins
	s.mu.Lock()
	err := s.openLocked()
	auto := s.db.AutoCheck
	s.db.AutoCheck = false
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.mu.Lock(); s.db.AutoCheck = auto; s.mu.Unlock() })
	font, err := os.ReadFile("../../homepage/work-display.woff2")
	if err != nil {
		t.Fatal(err)
	}
	install := func(id, color string) {
		dir := themeFixture(t)
		manifest, err := os.ReadFile(filepath.Join(dir, "work-plugin.json"))
		if err != nil {
			t.Fatal(err)
		}
		content := strings.NewReplacer("test-theme", id, "Demo", id, `"themes":`, `"iconThemes":[{"id":"files","title":"Files","path":"icons.json"}],"fonts":[{"family":"WorkTest","faces":[{"path":"test.woff2"}]}],"themes":`).Replace(string(manifest))
		for file, data := range map[string]string{"work-plugin.json": content, "test.woff2": string(font), "theme.json": `{"base":"dark","tokens":{"--background":"` + color + `"}}`, "icons.json": `{"schemaVersion":1,"icons":{"file":"file.svg"}}`, "file.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><path d="M0 0h10v10H0Z"/></svg>`} {
			if err := os.WriteFile(filepath.Join(dir, file), []byte(data), 0600); err != nil {
				t.Fatal(err)
			}
		}
		m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir}).Manifest
		t.Cleanup(func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			if err := s.manageLocked(m.Key, m.Hash, "uninstall"); err != nil {
				t.Error(err)
			}
		})
	}
	install("first-palette", "#162738")
	install("second-palette", "#231425")
	_, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool {
		switch c.Method {
		case "PluginService.List", "PluginService.Select", "PluginService.SelectAppearance", "PluginService.Asset":
			return true
		}
		return false
	})
	run(`(await wait(()=>$('[data-app-rail-item=plugins]'))).click();
 const use=async id=>(await wait(()=>$('[data-plugin-key="local.'+id+'"] [aria-label^="使用 "]'))).click();
 const palette=color=>wait(()=>[document.documentElement,$('.app-layout')].every(e=>e.style.getPropertyValue('--background')===color));
 const state=()=>mygo.call('PluginService.List');
 const verify=async id=>{const selected=(await state()).selected;for(const [kind,suffix] of Object.entries({themes:'dark',terminalThemes:'dark',iconThemes:'files'}))if(selected[kind]!=='local.'+id+'/'+suffix)throw Error(JSON.stringify(selected))};
 await use('first-palette');await palette('#162738');await verify('first-palette');
 await use('second-palette');await palette('#231425');await verify('second-palette');
 (await wait(()=>$('[data-toast-undo]'))).click();await palette('#162738');await verify('first-palette');
 const select=async label=>(await wait(()=>[...document.querySelectorAll('[data-plugin-details] section div')].reverse().find(d=>d.innerText.includes('WorkTest')&&d.querySelector('button')?.innerText.trim()===label)?.querySelector('button'))).click();
 const registered=()=>[...document.fonts].some(f=>f.family.includes('WorkTest')&&f.status==='loaded');
 const mono=()=>[document.documentElement,$('.app-layout')].map(e=>e.style.getPropertyValue('--font-mono'));
 await select('应用');await wait(()=>registered()&&mono().every(v=>v.includes('WorkTest')));
 await select('恢复默认');await wait(()=>!registered()&&mono().every(v=>!v.includes('WorkTest')));`)
}
