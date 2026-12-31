// Package protocol owns the executable contract shared by every plugin surface.
package protocol

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"strings"
)

//go:embed version.json
var versionJSON string

//go:embed host.js
var hostJS string

var version = func() (v struct{ Protocol, Major, Minor, Patch int }) {
	v.Protocol, v.Major, v.Minor, v.Patch = -1, -1, -1, -1
	if err := json.Unmarshal([]byte(versionJSON), &v); err != nil || v.Protocol < 0 || v.Major < 0 || v.Minor < 0 || v.Patch < 0 {
		panic("invalid embedded plugin protocol")
	}
	return v
}()

func Number() int { return version.Protocol }

// Matches requires an explicit value: zero is the first protocol, not a default.
func Matches(value *int) bool { return value != nil && *value == Number() }
func Engine() string          { return fmt.Sprintf("%d.%d.%d", version.Major, version.Minor, version.Patch) }

// Bootstrap runs before any plugin source. The same module is imported by React
// and embedded as a classic script in isolated editors and opaque iframes.
func Bootstrap(script string) string {
	return strings.NewReplacer("/*__HOST__*/", strings.TrimPrefix(hostJS, "export "), "/*__API__*/", versionJSON).Replace(script)
}
