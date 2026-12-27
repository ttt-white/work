package remote

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/coder/websocket/wsjson"
)

// ProvisionRelay initializes a new host only. Verify an empty registration
// against the pinned relay before creating any permanent credentials. The
// temporary random ID cannot receive connections and is not the device ID.
func ProvisionRelay(ctx context.Context, store Storage, server, pin, token string) error {
	route := normalizeRoute(server, pin)
	if err := route.validate(); err != nil {
		return err
	}
	if route.Pin == "" {
		return errors.New("首次命令行配置需要提供服务器的 SHA-256 证书指纹")
	}
	token = strings.TrimSpace(token)
	if !validRelayToken(token) {
		return errors.New("请通过标准输入提供中继密钥，长度为 32 到 512 个字符")
	}
	probe, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	c, err := route.socket(probe, "register", randomID(), token, "")
	if err != nil {
		return err
	}
	defer c.CloseNow()
	var reply notice
	if sendRegistration(probe, c, nil) != nil || wsjson.Read(probe, c, &reply) != nil || !reply.Ready {
		return errors.New("中继没有确认注册，配置未保存")
	}
	raw, err := store.Load()
	if err != nil {
		return err
	}
	if raw != nil {
		return errors.New("已有远程配置，请在设置中修改")
	}
	state := initialState()
	state.Settings.Enabled, state.Settings.Mode = true, "relay"
	state.Settings.Relay, state.Settings.Pin = route.Relay, route.Pin
	state.Token = token
	data, err := json.Marshal(state)
	if err != nil {
		return err
	}
	return store.Save(data)
}
