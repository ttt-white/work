// Package hostcontrol is the local-only management protocol shared by the
// lightweight CLI and the headless host. It must not import the desktop backend.
package hostcontrol

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"sync"
	"time"

	"ttjl/work/internal/remote"
)

var ErrStopped = errors.New("Windows 后台主机未运行，请执行 work host start；如启动失败，请查看 work host logs")

type Command struct {
	Operation string          `json:"operation"`
	Settings  remote.Settings `json:"settings"`
	Token     string          `json:"token,omitempty"`
	Link      string          `json:"link,omitempty"`
	ID        string          `json:"id,omitempty"`
}
type Diagnostic struct {
	Name      string `json:"name"`
	Available bool   `json:"available"`
}
type Result struct {
	Running        bool           `json:"running"`
	Version        string         `json:"version,omitempty"`
	Configured     bool           `json:"configured"`
	Status         *remote.Status `json:"status,omitempty"`
	Grant          string         `json:"grant,omitempty"`
	Diagnostics    []Diagnostic   `json:"diagnostics,omitempty"`
	Autostart      bool           `json:"autostart"`
	AutostartError string         `json:"autostartError,omitempty"`
}
type response struct {
	Result Result `json:"result"`
	Error  string `json:"error,omitempty"`
}

// Setup contains public configuration and an existing request, never a relay key.
type Setup struct {
	Settings remote.Settings `json:"settings"`
	Request  string          `json:"request"`
}

func ProfileDir() (string, error) {
	base, err := os.UserConfigDir()
	return filepath.Join(base, "com.ttjl.work-host"), err
}
func InstallDir() (string, error) {
	base := os.Getenv("LOCALAPPDATA")
	if base == "" || !filepath.IsAbs(base) {
		return "", errors.New("无法访问 LOCALAPPDATA")
	}
	return filepath.Join(base, "Programs", "WorkHost"), nil
}

// Listen is also the single-instance lock: Windows uses a fixed user SID pipe
// with FILE_FLAG_FIRST_PIPE_INSTANCE. There is no network or desktop RPC fallback.
func Listen() (net.Listener, error) { return listenLocal() }

// Serve uses one bounded request per connection. Shutdown waits for handlers,
// so the caller may safely close the remote node after Serve returns.
func Serve(ctx context.Context, listener net.Listener, handle func(context.Context, Command) (Result, error)) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var wg sync.WaitGroup
	stop := context.AfterFunc(ctx, func() { _ = listener.Close() })
	defer stop()
	defer wg.Wait()
	defer listener.Close()
	for {
		conn, err := listener.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		wg.Go(func() {
			defer conn.Close()
			closeOnCancel := context.AfterFunc(ctx, func() { _ = conn.Close() })
			defer closeOnCancel()
			_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
			var command Command
			d := json.NewDecoder(io.LimitReader(conn, 64<<10))
			d.DisallowUnknownFields()
			if d.Decode(&command) != nil {
				return
			}
			result, err := handle(ctx, command)
			r := response{Result: result}
			if err != nil {
				r.Error = err.Error()
			}
			_ = json.NewEncoder(conn).Encode(r)
			if command.Operation == "stop" && err == nil {
				cancel()
			}
		})
	}
}
func Call(ctx context.Context, command Command) (Result, error) {
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	conn, err := dialLocal(ctx)
	if err != nil {
		// Only a missing pipe permits start to launch another host. A busy
		// pipe, denied access or an interrupted probe says nothing about it.
		if ctx.Err() != nil {
			return Result{}, ctx.Err()
		}
		if errors.Is(err, ErrStopped) {
			return Result{}, ErrStopped
		}
		return Result{}, fmt.Errorf("无法连接 Windows 后台主机：%w", err)
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	// The context already bounds the exchange. Closing a stalled pipe can
	// return a transport-specific error; the caller needs the cause to retry.
	transportError := func(err error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return err
	}
	if err := json.NewEncoder(conn).Encode(command); err != nil {
		return Result{}, transportError(err)
	}
	var reply response
	if err := json.NewDecoder(io.LimitReader(conn, 1<<20)).Decode(&reply); err != nil {
		return Result{}, transportError(err)
	}
	if reply.Error != "" {
		return reply.Result, errors.New(reply.Error)
	}
	return reply.Result, nil
}
