package plugins

import (
	"strings"
	"testing"
)

func chatTree(view, engine, execution, caps string) *Tree {
	return &Tree{Files: map[string][]byte{
		"work-plugin.json": []byte(strings.NewReplacer("ENGINE", engine, "EXEC", execution, "CAPS", caps).Replace(
			`{"manifestVersion":0,"pluginApi":0,"id":"chat-provider","name":"聊天","version":"1.0.0","engines":{"work":"ENGINE"},"execution":"EXEC","main":"worker.mjs","capabilities":CAPS,"contributes":{"panels":[{"id":"chat","title":"聊天","entry":"chat.json","frame":"declarative"},{"id":"tools","title":"资料","entry":"tools.html"}]}}`)),
		"chat.json": []byte(view), "worker.mjs": []byte("export function activate(){}"), "tools.html": []byte("<main>tools</main>"),
	}}
}
func TestDeclarativeChatTemplate(t *testing.T) {
	const view = `{"view":"chat","extends":"work.workspace.chat@0","provider":"knowledge","title":"知识库","tools":"tools"}`
	const caps = `["storage:own","agent:launch"]`
	m, err := Parse(chatTree(view, ">=0.1.0", "trusted-worker", caps), "local")
	if err != nil || len(m.Problems) != 0 || m.DeclarativeChat("chat.json") != "knowledge" {
		t.Fatal(m, err)
	}
	if key, _ := m.DeclarativeStorage("chat.json"); key != "" {
		t.Fatal("chat gained arbitrary storage access")
	}
	for name, bad := range map[string]*Tree{
		"unsupported host":         chatTree(view, ">=1.0.0", "trusted-worker", caps),
		"untrusted":                chatTree(view, ">=0.1.0", "sandboxed-ui", caps),
		"missing model capability": chatTree(view, ">=0.1.0", "trusted-worker", `["storage:own"]`),
		"unknown template":         chatTree(strings.Replace(view, "chat@0", "chat@2", 1), ">=0.1.0", "trusted-worker", caps),
		"storage escape":           chatTree(strings.Replace(view, `"tools":"tools"`, `"field":"private"`, 1), ">=0.1.0", "trusted-worker", caps),
		"method escape":            chatTree(strings.Replace(view, "knowledge", "kb.prepare", 1), ">=0.1.0", "trusted-worker", caps),
		"missing tool":             chatTree(strings.Replace(view, `"tools":"tools"`, `"tools":"missing"`, 1), ">=0.1.0", "trusted-worker", caps),
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := Parse(bad, "local"); err == nil {
				t.Fatal("accepted invalid declaration")
			}
		})
	}
}
