package resources

import _ "embed"

//go:embed icon.png
var Icon []byte

// TrayIcon is a monochrome alpha mask for the macOS menu bar.
//
//go:embed tray.png
var TrayIcon []byte
