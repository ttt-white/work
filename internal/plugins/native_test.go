package plugins

import (
	"debug/macho"
	"encoding/binary"
	"strings"
	"testing"
)

func TestNativePackageBoundary(t *testing.T) {
	const manifest = `{"manifestVersion":0,"pluginApi":0,"engines":{"work":">=0.1.0"},"id":"remote","name":"Remote","version":"0.1.0",
 "execution":"trusted-native","capabilities":["native:view"],
 "contributes":{"panels":[{"id":"screen","title":"Screen","frame":"native","entry":"native.json","defaultEnabled":false}]},
 "leftSidebar":[{"panel":"screen","title":"Screen"}]}`
	const runtime = `{"protocolVersion":0,"platform":"darwin","arch":"arm64","executable":"runtime/darwin-arm64/Screen","resources":"resources"}`
	const exe = "runtime/darwin-arm64/Screen"
	binaryHeader := make([]byte, 32)
	binary.LittleEndian.PutUint32(binaryHeader, macho.Magic64)
	binary.LittleEndian.PutUint32(binaryHeader[4:], uint32(macho.CpuArm64))
	binary.LittleEndian.PutUint32(binaryHeader[12:], uint32(macho.TypeExec))
	tree := &Tree{Files: map[string][]byte{"work-plugin.json": []byte(manifest), nativeEntry: []byte(runtime), exe: binaryHeader, "resources/palette": []byte("palette"), "page.html": []byte("<div></div>")}}
	if m, err := Parse(tree, ""); err != nil || len(m.Problems) > 0 {
		t.Fatal(m.Problems, err)
	}
	for label, change := range map[string][3]string{
		"wrong execution":   {"work-plugin.json", "trusted-native", "trusted-ui"},
		"no authorization":  {"work-plugin.json", `"native:view"`, ""},
		"wrong entitlement": {"work-plugin.json", `"native:view"`, `"native:view","agent:launch"`},
		"sidebar panel":     {"work-plugin.json", "false", "true"},
		"web page override": {"work-plugin.json", `"panel":"screen"`, `"panel":"screen","frame":"iframe","entry":"page.html"`},
		"missing protocol":  {nativeEntry, `"protocolVersion":0,`, ""},
		"null protocol":     {nativeEntry, `"protocolVersion":0`, `"protocolVersion":null`},
		"unexpected args":   {nativeEntry, `"arch":"arm64"`, `"arch":"arm64","args":["open"]`},
		"wrong cpu":         {nativeEntry, `"arch":"arm64"`, `"arch":"x64"`},
		"relative escape":   {nativeEntry, exe, "../Screen"},
		"wrong binary":      {exe, string(binaryHeader), "#!/bin/sh"},
	} {
		t.Run(label, func(t *testing.T) {
			file, from, to := change[0], change[1], change[2]
			saved := tree.Files[file]
			defer func() { tree.Files[file] = saved }()
			tree.Files[file] = []byte(strings.Replace(string(saved), from, to, 1))
			if _, err := Parse(tree, ""); err == nil {
				t.Fatal("accepted invalid package")
			}
		})
	}
}
