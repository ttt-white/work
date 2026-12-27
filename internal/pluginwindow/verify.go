package pluginwindow

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

// Verify is fail-closed. Only host-owned, in-memory probe files are loaded
// until the engine has demonstrated the isolation primitives we depend on.
func (m *Manager) Verify(ctx context.Context) error {
	m.setup.Lock()
	defer m.setup.Unlock()
	if m.verified {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 22*time.Second)
	defer cancel()
	var err error
	m.rules, err = mygo.CompileContentRules("work-plugin-offline-v1", contentRules)
	if err != nil {
		return err
	}
	host := "verify" + strings.ToLower(rand.Text())
	probe := func() *surface {
		return &surface{host: host, entry: "index.html", files: map[string][]byte{
			"index.html": []byte(`<!doctype html><meta charset="UTF-8"><script type="module" src="./check.js"></script>`),
			"check.js":   []byte(`globalThis.moduleReady=true;`),
			"worker.js":  []byte(`self.onmessage=({data})=>postMessage(data);`),
		}, handle: func(w http.ResponseWriter, r *http.Request) bool {
			if r.URL.Path != "/test-bytes" || r.Method != "POST" {
				return false
			}
			w.Header().Set("Content-Type", "application/octet-stream")
			_, _ = io.Copy(w, io.LimitReader(r.Body, 16384))
			return true
		}}
	}
	first, err := m.load(ctx, probe(), "Work · 验证编辑器会话")
	if err != nil {
		return err
	}
	defer first.Destroy()
	v, err := first.Page().EvalContext(ctx, `(async()=>{
  if(!window.moduleReady)return 'module';
  if(window.mygo?.call){
   try{await window.mygo.call('mygo:window.GetTitle');return 'rpc allowed'}catch(e){if(!String(e).toLowerCase().includes('untrusted'))return 'rpc: '+e}
  }
  if(window.open('about:blank'))return 'popup';
  try{localStorage.setItem('session-marker','first')}catch{}
  const input=new Uint8Array(8193);input[1]=253;input[8192]=34;
  const response=await fetch('/test-bytes',{method:'POST',body:input});
  const result=new Uint8Array(await response.arrayBuffer());
  if(!response.ok||result.length!==input.length||result[1]!==253||result[8192]!==34)return 'bytes '+response.status+' '+result.length;
  let violation=false;
  document.addEventListener('securitypolicyviolation',e=>{if(e.effectiveDirective==='connect-src')violation=true});
  try{await fetch('https://127.0.0.1:1/blocked');return 'network'}catch{}
  const w=new Worker('./worker.js');
  const reply=await new Promise(resolve=>{w.onmessage=e=>resolve(e.data);w.onerror=()=>resolve('worker error');w.postMessage(71);setTimeout(()=>resolve('timeout'),3500)});
  w.terminate();if(reply!==71)return 'worker '+reply;
  await new Promise(resolve=>setTimeout(resolve,40));
  if(!violation)return 'content policy';
  return 'ok';
 })()`)
	if err != nil {
		return err
	}
	if v != "ok" {
		return fmt.Errorf("隔离检查未通过 %v", v)
	}
	second, err := m.load(ctx, probe(), "Work · 验证独立会话")
	if err != nil {
		return err
	}
	defer second.Destroy()
	v, err = second.Page().EvalContext(ctx, `(()=>{try{return !localStorage.getItem('session-marker')}catch{return true}})()`)
	if err != nil {
		return err
	}
	if v != true {
		return errors.New("临时 WebView 会话未隔离")
	}
	m.verified = true
	return nil
}
