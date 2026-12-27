//go:build !darwin && !linux && !windows

package backend

import "context"

func terminalListeners(context.Context, []*PTYSession) map[*PTYSession][]TerminalPort { return nil }
