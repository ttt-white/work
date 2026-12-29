package backend

import (
	"context"
	"errors"
	"github.com/egoist/mygo"
)

// ExecutionService is deliberately not bound to MyGo. Plugin dispatch creates
// a service with an authenticated owner; neither a frame nor a worker may
// choose another plugin's identity.
type ExecutionService struct {
	app       *AppService
	pluginKey string
}
type executionCallerKey struct{}
type executionCaller struct {
	key    string
	window int
	native *mygo.Window
}

func executionWindow(ctx context.Context) *mygo.Window {
	if c, ok := ctx.Value(executionCallerKey{}).(executionCaller); ok {
		return c.native
	}
	return mygo.CallerWindow(ctx)
}
func (b *ExecutionService) local(ctx context.Context) error {
	c, ok := ctx.Value(executionCallerKey{}).(executionCaller)
	if !ok || c.key != b.pluginKey || b.pluginKey == "" {
		return errors.New("执行来源无效")
	}
	return ctx.Err()
}
