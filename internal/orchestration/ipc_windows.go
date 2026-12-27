//go:build windows

package orchestration

import (
	"context"
	"crypto/rand"
	"errors"
	"net"
	"strings"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

const pipePrefix = `\\.\pipe\work-orchestration-`

func listenLocal() (net.Listener, func(), error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, nil, err
	}
	ln, err := winio.ListenPipe(pipePrefix+rand.Text(), &winio.PipeConfig{SecurityDescriptor: "D:P(A;;GA;;;" + user.User.Sid.String() + ")"})
	return ln, func() {}, err
}
func dialLocal(ctx context.Context, path string) (net.Conn, error) {
	if !strings.HasPrefix(path, pipePrefix) {
		return nil, errors.New("仅支持本机管道")
	}
	return winio.DialPipeContext(ctx, path)
}
