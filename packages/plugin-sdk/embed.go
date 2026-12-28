// Package pluginsdk contains the public, offline Work plugin development kit.
package pluginsdk

import (
	"archive/zip"
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"sync"
	"time"
)

// Allowlist both the editable sources and the offline panel. Never include
// unrelated hidden files, dependency directories or a local developer's dist/.
//
//go:embed AGENTS.md README.md package.json pnpm-lock.yaml tsconfig.json components.json build.mjs styles.mjs check-ui.mjs ui-build.json
//go:embed .agents/skills/work-plugin-ui/SKILL.md .agents/skills/work-plugin-ui/agents/openai.yaml
//go:embed src/work-plugin.json src/panel.html src/panel.css src/panel.js src/sdk.ts
//go:embed src/page.html src/page.js src/page.css src/notebook.react.mjs ui/page.tsx ui/notebook.react.tsx ui/use-note.ts
//go:embed src/THIRD-PARTY.md src/SHADCN-LICENSE.md src/GEIST-LICENSE.txt
//go:embed tests/ui.test.mjs ui/panel.tsx ui/env.d.ts ui/theme.css ui/lib/class-names.ts
//go:embed ui/components/ui/alert.tsx ui/components/ui/badge.tsx ui/components/ui/button.tsx ui/components/ui/card.tsx
//go:embed ui/components/ui/checkbox.tsx ui/components/ui/dialog.tsx ui/components/ui/dropdown-menu.tsx ui/components/ui/empty.tsx
//go:embed ui/components/ui/field.tsx ui/components/ui/input.tsx ui/components/ui/label.tsx ui/components/ui/popover.tsx
//go:embed ui/components/ui/scroll-area.tsx ui/components/ui/select.tsx ui/components/ui/separator.tsx ui/components/ui/sheet.tsx
//go:embed ui/components/ui/skeleton.tsx ui/components/ui/spinner.tsx ui/components/ui/switch.tsx ui/components/ui/textarea.tsx
//go:embed ui/components/ui/tooltip.tsx ui/components/ui/use-ime-text-field.ts
var files embed.FS

func Development() fs.FS { return files }

func Source() (fs.FS, error) {
	return fs.Sub(files, "src")
}

var metadata = sync.OnceValue(func() (pkg struct{ Name, Version string }) {
	data, _ := files.ReadFile("package.json")
	if json.Unmarshal(data, &pkg) != nil {
		return struct{ Name, Version string }{}
	}
	return pkg
})

func Filename() string {
	pkg := metadata()
	if pkg.Name == "" || pkg.Version == "" {
		return ""
	}
	return pkg.Name + "-" + pkg.Version + ".zip"
}

// Archive is shared by the native save dialog and the release command.
func Archive() (string, []byte, error) {
	name := Filename()
	if name == "" {
		return "", nil, errors.New("插件公共包版本信息无效")
	}
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	err := fs.WalkDir(files, ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		data, err := files.ReadFile(path)
		if err != nil {
			return err
		}
		// A stable timestamp keeps downloads reproducible on every machine.
		w, err := z.CreateHeader(&zip.FileHeader{
			Name: metadata().Name + "/" + path, Method: zip.Deflate,
			Modified: time.Date(1980, 1, 1, 0, 0, 0, 0, time.UTC),
		})
		if err != nil {
			return err
		}
		_, err = w.Write(data)
		return err
	})
	if err != nil {
		return "", nil, err
	}
	if err := z.Close(); err != nil {
		return "", nil, err
	}
	return name, buf.Bytes(), nil
}
