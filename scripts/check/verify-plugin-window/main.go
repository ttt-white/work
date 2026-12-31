// Opt-in native WebView integration test. All windows are hidden and ephemeral.
package main

import (
	"context"
	"fmt"
	"os"
	"time"

	_ "ttjl/work/internal/noninteractive"
	"ttjl/work/internal/pluginwindow"

	"github.com/egoist/mygo"
)

func main() {
	m, err := pluginwindow.Register()
	if err != nil {
		panic(err)
	}
	result := make(chan error, 1)
	mygo.App.OnWindowAllClosed(func() {})
	mygo.App.WhenReady(func() {
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
			defer cancel()
			err := verify(ctx, m)
			result <- err
			mygo.App.Quit()
		}()
	})
	if err = mygo.App.Run(); err != nil {
		panic(err)
	}
	select {
	case err = <-result:
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		fmt.Println("Isolation OK")
	default:
		os.Exit(1)
	}
}

func verify(ctx context.Context, m *pluginwindow.Manager) error {
	if err := m.Verify(ctx); err != nil {
		return err
	}
	fmt.Println("Verified native window, restricted RPC, network policy, modules, worker, 8193-byte POST and ephemeral storage")
	test := pluginwindow.Options{Title: "Work · Test", Entry: "index.html", FileType: "txt", Data: []byte("sample"), Files: map[string][]byte{"index.html": []byte("<!doctype html><div id='editor'></div>")}}
	e, err := m.Open(ctx, test)
	if err != nil {
		return err
	}
	defer e.Destroy()
	result, err := e.Window().Page().EvalContext(ctx, `(async()=>{const s=await work.document.session();if(s.value!=='sample')return false;s.change('edited');await window.__workFlush();return (await work.document.get()).content.text==='edited'})()`)
	if err != nil || result != true || !e.Dirty() {
		return fmt.Errorf("editor buffer test %v %v", result, err)
	}
	fmt.Println("Verified edit, flush and dirty state")
	return nil
}
