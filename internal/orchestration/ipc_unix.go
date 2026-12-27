//go:build !windows

package orchestration

import (
	"context"
	"net"
	"os"
	"path/filepath"
)

func listenLocal() (net.Listener, func(), error) {
	// Keep sockaddr_un short even for sandboxed macOS config directories.
	dir, err := os.MkdirTemp("/tmp", "work-orchestration-")
	if err != nil {
		return nil, nil, err
	}
	cleanup := func() { _ = os.Remove(dir) }
	path := filepath.Join(dir, "owner.sock")
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		cleanup()
		return nil, nil, err
	}
	if err = os.Chmod(path, 0600); err != nil {
		ln.Close()
		cleanup()
		return nil, nil, err
	}
	return ln, cleanup, nil
}
func dialLocal(ctx context.Context, path string) (net.Conn, error) {
	d := net.Dialer{}
	// Use the Unix-only entry point so the standalone CLI does not link
	// hostname resolution or IP dialing. Keep the caller's cancellation.
	conn, err := d.DialUnix(ctx, "unix", nil, &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return nil, err
	}
	return conn, nil
}
