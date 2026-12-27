package orchestration

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// No TCP fallback. A per-start credential and a local user-only transport
// isolate profiles. Capabilities are bound to a dispatch or a coordinator turn.
type Command struct {
	Name       string            `json:"name"`
	ID         string            `json:"requestId"`
	Args       map[string]string `json:"args"`
	Cwd        string            `json:"cwd"`
	Capability string            `json:"capability,omitempty"`
	Terminal   string            `json:"terminal,omitempty"`
}
type Response struct {
	OK        bool            `json:"ok"`
	Result    json.RawMessage `json:"result,omitempty"`
	Code      string          `json:"code,omitempty"`
	Error     string          `json:"error,omitempty"`
	RequestID string          `json:"requestId,omitempty"`
}
type endpoint struct{ Address, Token string }
type envelope struct {
	Token   string
	Request Command
}
type Handler func(context.Context, Command) (json.RawMessage, error)

func Serve(ctx context.Context, root string, handle Handler) (func(), error) {
	listener, cleanup, err := listenLocal()
	if err != nil {
		return nil, err
	}
	ep := endpoint{listener.Addr().String(), rand.Text() + rand.Text()}
	file := filepath.Join(root, "endpoint.json")
	data, _ := json.Marshal(ep)
	tmp, err := os.CreateTemp(root, ".endpoint-*")
	if err == nil {
		_, err = tmp.Write(data)
		err = errors.Join(err, tmp.Close())
		if err == nil {
			err = os.Rename(tmp.Name(), file)
		}
		if err != nil {
			os.Remove(tmp.Name())
		}
	}
	if err != nil {
		listener.Close()
		cleanup()
		return nil, err
	}
	life, cancel := context.WithCancel(ctx)
	var wg sync.WaitGroup
	wg.Go(func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			wg.Go(func() {
				defer conn.Close()
				stop := context.AfterFunc(life, func() { conn.Close() })
				defer stop()
				_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
				var e envelope
				if err := json.NewDecoder(io.LimitReader(conn, 2<<20)).Decode(&e); err != nil || subtle.ConstantTimeCompare([]byte(ep.Token), []byte(e.Token)) != 1 {
					return
				}
				_ = conn.SetReadDeadline(time.Time{})
				requestCtx, done := context.WithCancel(life)
				defer done()
				watchDone := make(chan struct{})
				go func() {
					defer close(watchDone)
					// Encode appends a newline which may arrive after Decode returns.
					// Each connection serves one request. Only EOF or a read error
					// signals that the client has gone away.
					_, _ = io.Copy(io.Discard, conn)
					done()
				}()
				defer func() { conn.Close(); <-watchDone }()
				result, err := handle(requestCtx, e.Request)
				reply := Response{OK: err == nil, Result: result, RequestID: e.Request.ID}
				if err != nil {
					reply.Code = "orchestration_error"
					reply.Error = err.Error()
					reply.Result = nil
				}
				_ = conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
				_ = json.NewEncoder(conn).Encode(reply)
			})
		}
	})
	stop := sync.OnceFunc(func() { cancel(); listener.Close(); wg.Wait(); os.Remove(file); cleanup() })
	return stop, nil
}
func Call(ctx context.Context, root string, req Command) (Response, error) {
	var reply Response
	var ep endpoint
	data, err := os.ReadFile(filepath.Join(root, "endpoint.json"))
	if err != nil || json.Unmarshal(data, &ep) != nil || ep.Token == "" || ep.Address == "" {
		return reply, errors.New("找不到本机 Work 服务，请先打开 Work 桌面应用")
	}
	conn, err := dialLocal(ctx, ep.Address)
	if err != nil {
		return reply, fmt.Errorf("无法连接本机 Work 服务，请确认桌面应用正在运行：%w", err)
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}
	if err := json.NewEncoder(conn).Encode(envelope{ep.Token, req}); err != nil {
		return reply, err
	}
	if err := json.NewDecoder(io.LimitReader(conn, 64<<20)).Decode(&reply); err != nil {
		return reply, err
	}
	return reply, nil
}
