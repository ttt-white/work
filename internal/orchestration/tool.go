package orchestration

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
)

// Provider tools share the terminal CLI parser, IPC and receipt path. Never
// evaluate shell text or read local files on behalf of a tool call.
func callTool(ctx context.Context, params json.RawMessage) (string, error) {
	if !hasToolIdentity() {
		return "", errors.New("本轮没有编排身份，请通过 Work 启动")
	}
	var in struct{ Args []string }
	if len(params) > 512<<10 || json.Unmarshal(params, &in) != nil || len(in.Args) < 1 || len(in.Args) > 96 {
		return "", errors.New("请用 args 传入编排子命令和参数")
	}
	if _, ok := Commands[in.Args[0]]; !ok {
		return "", errors.New("请选择 work orchestration 的子命令")
	}
	for _, arg := range in.Args[1:] {
		k, _, _ := strings.Cut(arg, "=")
		if slices.Contains([]string{"--from", "--dispatch-capability", "--spec-file", "--note-file", "--body-file", "--wait", "--resume"}, k) {
			return "", fmt.Errorf("编排工具不支持 %s，请直接传入正文并等待事件通知", k)
		}
	}
	args := append([]string{"orchestration"}, in.Args...)
	if !slices.Contains(args, "--json") {
		args = append(args, "--json")
	}
	var out, failed bytes.Buffer
	if CLI(ctx, args, bytes.NewReader(nil), &out, &failed) != 0 {
		return "", errors.New(strings.TrimSpace(failed.String()))
	}
	if out.Len() > 256<<10 {
		return "", errors.New("回执过长，请用较小的 --limit 分页读取，已提交的操作不要重复执行")
	}
	return strings.TrimSpace(out.String()), nil
}
func hasToolIdentity() bool {
	return os.Getenv("WORK_ORCHESTRATION_CAPABILITY") != "" && os.Getenv("WORK_ORCHESTRATION_PROFILE") != ""
}

// Pi's explicit extension uses stdin so the arguments never enter process listings.
func runTool(ctx context.Context, input io.Reader, stdout, stderr io.Writer) int {
	data, err := io.ReadAll(io.LimitReader(input, (512<<10)+1))
	if err == nil {
		var result string
		result, err = callTool(ctx, data)
		if err == nil {
			fmt.Fprintln(stdout, result)
			return 0
		}
	}
	fmt.Fprintln(stderr, err)
	return 1
}

type object = map[string]any

func toolDefinition() object {
	return object{"name": "orchestration", "description": "执行本轮 Work 编排命令。args 从子命令开始，例如 [\"task-list\",\"--ready\",\"--brief\"]。协调者用 worker-start --task 派发，reply 答复，send 追加指令。工作者只能操作自己的派发。禁止传入 Shell 文本。", "inputSchema": object{"type": "object", "properties": object{"args": object{"type": "array", "items": object{"type": "string"}, "minItems": 1}}, "required": []string{"args"}, "additionalProperties": false}}
}

// The CLI speaks MCP over stdio for providers without an extension API.
// Notifications have no replies. A failed call leaves the session available.
func serveTool(ctx context.Context, input io.Reader, stdout, stderr io.Writer) int {
	if !hasToolIdentity() {
		fmt.Fprintln(stderr, "本轮没有编排身份")
		return 1
	}
	lines := bufio.NewScanner(input)
	lines.Buffer(nil, 1<<20)
	enc := json.NewEncoder(stdout)
	for lines.Scan() {
		var msg struct {
			ID     json.RawMessage
			Method string
			Params struct {
				ProtocolVersion, Name string
				Arguments             json.RawMessage
			}
		}
		response := object{"jsonrpc": "2.0"}
		if json.Unmarshal(lines.Bytes(), &msg) != nil {
			response["id"] = nil
			response["error"] = object{"code": -32700, "message": "无效的 JSON 请求"}
		} else if len(msg.ID) == 0 {
			continue
		} else {
			response["id"] = msg.ID
			switch msg.Method {
			case "initialize":
				version := msg.Params.ProtocolVersion
				if !slices.Contains([]string{"2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"}, version) {
					version = "2025-11-25"
				}
				response["result"] = object{"protocolVersion": version, "capabilities": object{"tools": object{}}, "serverInfo": object{"name": "work-orchestration", "version": "1.0.0"}}
			case "ping":
				response["result"] = object{}
			case "tools/list":
				response["result"] = object{"tools": []object{toolDefinition()}}
			case "tools/call":
				if msg.Params.Name != "orchestration" {
					response["error"] = object{"code": -32602, "message": "未知工具"}
					break
				}
				text, err := callTool(ctx, msg.Params.Arguments)
				if err != nil {
					text = err.Error()
				}
				response["result"] = object{"isError": err != nil, "content": []object{{"type": "text", "text": text}}}
			default:
				response["error"] = object{"code": -32601, "message": "未知方法"}
			}
		}
		if ctx.Err() != nil || enc.Encode(response) != nil {
			return 1
		}
	}
	if lines.Err() != nil {
		fmt.Fprintln(stderr, "读取编排工具请求失败")
		return 1
	}
	return 0
}
