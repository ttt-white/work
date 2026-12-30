// Package pluginmcp forwards one live Work conversation's MCP requests.
package pluginmcp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"time"
)

func Forward(ctx context.Context, endpoint, token string, request []byte) (json.RawMessage, error) {
	target, err := url.Parse(endpoint)
	if err != nil || target.Scheme != "http" || target.Hostname() != "127.0.0.1" || target.Port() == "" || target.User != nil || target.Path != "/mcp" || target.RawQuery != "" || target.Fragment != "" || token == "" {
		return nil, errors.New("本轮没有有效的插件 MCP 连接")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(request))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	client := http.Client{Timeout: 55 * time.Second, Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(req)
	if err != nil {
		return nil, errors.New("插件 MCP 连接已结束")
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, (512<<10)+1))
	if err != nil || response.StatusCode != http.StatusOK || len(data) > 512<<10 || !json.Valid(data) {
		return nil, errors.New("插件 MCP 请求失败或功能已关闭")
	}
	return data, nil
}

func CLI(ctx context.Context, args []string, input io.Reader, stdout, stderr io.Writer) int {
	if len(args) != 1 || args[0] != "--stdio" {
		fmt.Fprintln(stderr, "用法：work plugin-mcp --stdio")
		return 1
	}
	endpoint, token := os.Getenv("WORK_PLUGIN_MCP_ENDPOINT"), os.Getenv("WORK_PLUGIN_MCP_TOKEN")
	scanner := bufio.NewScanner(input)
	scanner.Buffer(nil, 128<<10)
	enc := json.NewEncoder(stdout)
	for scanner.Scan() {
		var envelope struct{ ID json.RawMessage }
		if json.Unmarshal(scanner.Bytes(), &envelope) == nil && len(envelope.ID) == 0 {
			continue
		}
		data, err := Forward(ctx, endpoint, token, scanner.Bytes())
		if err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
		if enc.Encode(data) != nil {
			return 1
		}
	}
	if scanner.Err() != nil {
		return 1
	}
	return 0
}
