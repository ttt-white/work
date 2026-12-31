//go:build !work_sdk_archive || work_sdk_source

package pluginsdk

import (
	"archive/zip"
	"bytes"
	"compress/flate"
	"embed"
	"io"
	"io/fs"
	"time"
)

// Allowlist both the editable sources and the offline panel. Never include
// unrelated hidden files, dependency directories or a local developer's dist/.
//
//go:embed AGENTS.md README.md LICENSE package.json pnpm-lock.yaml tsconfig.json components.json build.mjs styles.mjs check-ui.mjs ui-build.json
//go:embed .agents/skills/work-plugin-ui/SKILL.md .agents/skills/work-plugin-ui/agents/openai.yaml
//go:embed src/work-plugin.json src/panel.html src/panel.css src/panel.js src/sdk.ts
//go:embed src/note.json src/page.html src/page.js src/page.css src/notebook.react.mjs ui/page.tsx ui/notebook.react.tsx ui/use-note.ts
//go:embed src/THIRD-PARTY.md src/SHADCN-LICENSE.md src/GEIST-LICENSE.txt
//go:embed tests/ui.test.mjs ui/panel.tsx ui/env.d.ts ui/theme.css ui/lib/class-names.ts
//go:embed ui/components/ui/alert.tsx ui/components/ui/badge.tsx ui/components/ui/button.tsx ui/components/ui/card.tsx
//go:embed ui/components/ui/checkbox.tsx ui/components/ui/dialog.tsx ui/components/ui/dropdown-menu.tsx ui/components/ui/empty.tsx
//go:embed ui/components/ui/field.tsx ui/components/ui/input.tsx ui/components/ui/label.tsx ui/components/ui/popover.tsx
//go:embed ui/components/ui/scroll-area.tsx ui/components/ui/select.tsx ui/components/ui/separator.tsx ui/components/ui/sheet.tsx
//go:embed ui/components/ui/skeleton.tsx ui/components/ui/spinner.tsx ui/components/ui/switch.tsx ui/components/ui/textarea.tsx
//go:embed ui/components/ui/tooltip.tsx ui/components/ui/use-ime-text-field.ts ui/components/ui/work-model-picker.tsx
//go:embed check-work-ui.mjs
//go:embed ui/components/ui/action-popover-anchor.ts
//go:embed ui/components/ui/action-popover.tsx
//go:embed ui/components/ui/button-base.tsx
//go:embed ui/components/ui/class-names.ts
//go:embed ui/components/ui/floating-layer.ts
//go:embed ui/components/ui/tooltip-base.tsx
//go:embed ui/work-ui.css
//go:embed work-ui.json
//go:embed ui/work-ui-interactions.css
//go:embed ui/components/ui/page-state.tsx
//go:embed examples/mcp/README.md examples/mcp/work-plugin.json examples/mcp/notes.json examples/mcp/worker.mjs tests/mcp.test.mjs
//go:embed native/Wire.swift native/include/transport.h native/transport.c native/sdk.ts native/build.mjs
var sourceFiles embed.FS

func development() fs.FS { return sourceFiles }

func archive() ([]byte, error) {
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	z.RegisterCompressor(zip.Deflate, func(w io.Writer) (io.WriteCloser, error) {
		return flate.NewWriter(w, flate.BestCompression)
	})
	err := fs.WalkDir(sourceFiles, ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		data, err := sourceFiles.ReadFile(path)
		if err != nil {
			return err
		}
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
		return nil, err
	}
	if err := z.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
