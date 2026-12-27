package backend

import (
	"context"
	"errors"
	"net"
	"slices"
	"strconv"
	"strings"

	"github.com/egoist/mygo"
)

// TerminalPort is a local listener owned by an embedded terminal in the caller's window.
type TerminalPort struct {
	Workspace string `json:"workspace"`
	Port      int    `json:"port"`
	URL       string `json:"url"`
}

// Only loopback and wildcard binds have an unambiguous local browser address.
func ParseTerminalPort(address, family, workspace string) (TerminalPort, bool) {
	host, rawPort, err := net.SplitHostPort(address)
	if err != nil {
		return TerminalPort{}, false
	}
	port, err := strconv.ParseUint(rawPort, 10, 16)
	if err != nil || port == 0 {
		return TerminalPort{}, false
	}
	switch host {
	case "*":
		if family == "IPv6" {
			host = "::1"
		} else {
			host = "127.0.0.1"
		}
	case "0.0.0.0":
		host = "127.0.0.1"
	case "::":
		host = "::1"
	case "127.0.0.1", "::1":
	default:
		return TerminalPort{}, false
	}
	return TerminalPort{Workspace: workspace, Port: int(port), URL: "http://" + net.JoinHostPort(host, strconv.Itoa(int(port)))}, true
}

// TerminalPorts only inspects this window's PTYs. It never connects to a listener.
func (s *AppService) TerminalPorts(ctx context.Context) []TerminalPort {
	ports := []TerminalPort{}
	if s.Terminals == nil {
		return ports
	}
	window := workspaceWindowID(ctx)
	s.Terminals.Mu.Lock()
	var owned []*PTYSession
	for _, sess := range s.Terminals.Sessions {
		if sess.WindowID == window && sess.Workspace != "" {
			owned = append(owned, sess)
		}
	}
	s.Terminals.Mu.Unlock()
	if len(owned) == 0 {
		return ports
	}
	found := terminalListeners(ctx, owned)
	s.Terminals.Mu.Lock()
	for session, listeners := range found {
		if s.Terminals.Sessions[session.ID] == session {
			ports = append(ports, listeners...)
		}
	}
	s.Terminals.Mu.Unlock()
	slices.SortFunc(ports, func(a, b TerminalPort) int {
		if a.Workspace != b.Workspace {
			return strings.Compare(a.Workspace, b.Workspace)
		}
		if a.Port != b.Port {
			return a.Port - b.Port
		}
		return strings.Compare(a.URL, b.URL)
	})
	return slices.Compact(ports)
}

// OpenTerminalPort rechecks ownership and uses the locally derived URL.
func (s *AppService) OpenTerminalPort(ctx context.Context, port TerminalPort) error {
	for _, listener := range s.TerminalPorts(ctx) {
		if listener == port {
			return mygo.Shell.OpenExternal(listener.URL)
		}
	}
	return errors.New("终端端口已不可用")
}
