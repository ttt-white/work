package remote

import (
	"context"
	"errors"
	"syscall/js"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

func (r Route) socket(ctx context.Context, role, id, token, ticket string) (*websocket.Conn, error) {
	location := js.Global().Get("location")
	if err := r.mobileRoute(location.Get("origin").String()); err != nil {
		return nil, err
	}
	if role != "join" || ticket != "" || !validID(id) || !validID(token) {
		return nil, errDenied
	}
	attempt, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(attempt, "wss://"+location.Get("host").String()+MobilePath, nil)
	if err != nil {
		return nil, errors.New("无法连接手机接入服务，请检查网络或稍后重试")
	}
	c.SetReadLimit(512)
	var reply mobileReply
	if wsjson.Write(attempt, c, mobileJoin{ID: id, Token: token, Pin: r.Pin}) == nil && wsjson.Read(attempt, c, &reply) == nil {
		switch reply.Status {
		case "ready":
			c.SetReadLimit(maxFrame)
			return c, nil
		case "denied":
			err = errUnregistered
		case "pin":
			err = errPin
		}
	}
	go c.Close(websocket.StatusNormalClosure, "")
	if err == nil {
		err = errors.New("中继暂不可用，请稍后重试")
	}
	return nil, err
}

// Browser WebSockets only allow close code 1000 or 3000–4999. Avoid
// blocking reconnection while a backgrounded tab waits for a close handshake.
func (c *relaySocket) Close() error { go c.Conn.Close(); return nil }
