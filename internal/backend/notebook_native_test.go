//go:build roadmap_native && !plugin_native

package backend

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// Exercise the trust dialog, real ipykernel and editor save through Work's UI.
func TestNotebookNative(t *testing.T) {
	python := os.Getenv("WORK_TEST_NOTEBOOK_PYTHON")
	if python == "" || os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("set WORK_TEST_NOTEBOOK_PYTHON and WORK_AUDIT_DIST")
	}
	if !filepath.IsAbs(python) {
		t.Fatal("expected absolute interpreter path")
	}
	if _, err := os.Stat(python); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", filepath.Dir(python)+string(os.PathListSeparator)+os.Getenv("PATH"))
	for _, key := range []string{"IPYTHONDIR", "JUPYTER_CONFIG_DIR", "JUPYTER_DATA_DIR", "JUPYTER_RUNTIME_DIR"} {
		t.Setenv(key, t.TempDir())
	}
	file := filepath.Join(nativeRoadmap.Projects.Current, "probe.ipynb")
	const initial = `{"nbformat":4,"nbformat_minor":5,"metadata":{"kernelspec":{"language":"python"}},"cells":[
 {"cell_type":"code","id":"alpha","metadata":{},"execution_count":null,"outputs":[],"source":["counter = globals().get('counter', 0) + 1\n","print('alpha:', counter)"]},
 {"cell_type":"markdown","id":"note","metadata":{},"source":["skip markdown"]},
 {"cell_type":"code","id":"beta","metadata":{},"execution_count":null,"outputs":[],"source":["print('beta:', counter * 21)"]}]}`
	if err := os.WriteFile(file, []byte(initial), 0600); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Remove(file) })
	var starts, runs atomic.Int32
	w, run := offlineWorkWindow(t, func(call mygo.CallInfo) bool {
		switch call.Method {
		case "AppService.StreamWorkspaceDirectory", "AppService.ListWorkspaceDirectory",
			"AppService.ReadEditorPreview", "AppService.ReadEditorDocument", "AppService.ReadRecoverySource",
			"AppService.SaveEditorText", "AppService.NotebookEnvironments", "AppService.StopNotebookKernel":
			return true
		case "AppService.StartNotebookKernel":
			starts.Add(1)
			// Never run another Python installation if PATH discovery changes.
			return filepath.Dir(call.Args[2].(string)) == filepath.Dir(python) && call.Args[3] == true
		case "AppService.RunNotebookCell":
			runs.Add(1)
			return true
		}
		return false
	})
	id := w.ID()
	t.Cleanup(func() { nativeRoadmap.notebooks.closeWindow(id) })
	const selectors = `
 const item=()=>document.querySelector('[data-tree-file="probe.ipynb"]');
 const first=()=>$('[data-cell-index="0"] [aria-label="运行单元格"]');
 const all=()=>$('[aria-label="运行全部单元格"]');
 const output=i=>$('[data-cell-index="'+i+'"] [data-cell-output]')?.textContent.trim();
 const button=name=>[...document.querySelectorAll('[role="dialog"] button:not(:disabled)')].find(b=>b.textContent.trim()===name);
 const ready=()=>$('[aria-label="选择内核"]')?.textContent.includes('内核就绪');
 const save=()=>$('[aria-label="保存笔记本"]');
 `
	run(selectors + `
 const toggle=await wait(()=>$('[data-left-view="files"]'));
 if(!$('[role="tree"][aria-label="工作区文件"]')?.getClientRects().length)toggle.click();
 (await wait(item)).click();(await wait(first)).click();
 await wait(()=>button('信任并运行') && $('[role="dialog"]').textContent.includes('probe.ipynb'));
 button('取消').click();await wait(()=>!$('[role="dialog"]'));`)
	if starts.Load() != 0 || runs.Load() != 0 {
		t.Fatal("execution before trust")
	}
	run(selectors + `
 first().click();(await wait(()=>button('信任并运行'))).click();
 await wait(()=>ready() && output(0)==='alpha: 1',58000);
 if(output(2))throw Error('unexpected second output');`)
	if starts.Load() != 1 || runs.Load() != 1 {
		t.Fatal("single run did not start one kernel and one cell")
	}
	run(selectors + `
 all().click();await wait(()=>ready() && output(0)==='alpha: 2' && output(2)==='beta: 42');
 save().click();await wait(()=>save()?.disabled);`)
	if starts.Load() != 1 || runs.Load() != 3 {
		t.Fatal("run all must reuse the kernel and skip markdown")
	}
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var book struct {
		Cells []struct {
			Count   int `json:"execution_count"`
			Outputs []struct{ Text string }
		}
	}
	if err = json.Unmarshal(data, &book); err != nil {
		t.Fatal(err)
	}
	c := book.Cells
	if len(c) != 3 || c[0].Count != 2 || c[2].Count != 3 || len(c[1].Outputs) != 0 || len(c[0].Outputs) != 1 || len(c[2].Outputs) != 1 || c[0].Outputs[0].Text != "alpha: 2\n" || c[2].Outputs[0].Text != "beta: 42\n" {
		t.Fatalf("unexpected saved book: %s", data)
	}
	pool := &nativeRoadmap.notebooks
	pool.Lock()
	var kernel *notebookKernel
	for _, k := range pool.sessions {
		if k.window == id {
			kernel = k
		}
	}
	pool.Unlock()
	if kernel == nil {
		t.Fatal("active kernel missing")
	}
	run(`const picker=$('[aria-label="选择内核"]');
 picker.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
 (await wait(()=>[...document.querySelectorAll('[role="menuitem"]')].find(b=>b.textContent.trim()==='关闭内核'))).click();`)
	select {
	case <-kernel.done:
	case <-time.After(8 * time.Second):
		t.Fatal("kernel remained after close")
	}
}
