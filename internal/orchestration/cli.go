package orchestration

import (
	"context"
	"crypto/rand"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"ttjl/work/internal/appinfo"
)

//go:embed orchestration.md
var Guide string

//go:embed references/*.md
var references embed.FS

const booleans = "json full help early ready brief inject dry-run return-preamble preamble interrupt wait unread peek all format pending-questions tasks messages keep-open takeover-legacy removed allow-edits review-edits ask-permission reset-breaker include-remote"

func usage(w io.Writer, name string) {
	fmt.Fprintln(w, "work orchestration <命令> [--environment local] [--json] [--full] [--run <id>] [--retry-request <id>]")
	if spec, ok := Commands[name]; ok {
		fmt.Fprint(w, name)
		for _, key := range strings.Fields(spec) {
			fmt.Fprintf(w, " [--%s", key)
			if !slices.Contains(strings.Fields(booleans), key) {
				fmt.Fprint(w, " <value>")
			}
			fmt.Fprint(w, "]")
		}
		fmt.Fprintln(w)
	} else {
		fmt.Fprintln(w, strings.Join(slices.Sorted(maps.Keys(Commands)), "  "))
	}
	fmt.Fprintln(w, "协调者用法见 work skills get orchestration --reference coordinator-loop")
	fmt.Fprintln(w, "使用 --spec-file、--body-file、--note-file 读取文件。路径 - 表示标准输入。")
	fmt.Fprintln(w, "work orchestration run-create --objective '检查变更'\nwork orchestration worker-start --agent pi --worktree current --spec '检查变更'\nwork orchestration check --wait --timeout-ms 60000 --json")
}
func readText(input io.Reader, file string) (string, error) {
	if file != "-" {
		f, err := os.Open(file)
		if err != nil {
			return "", err
		}
		defer f.Close()
		input = f
	}
	data, err := io.ReadAll(io.LimitReader(input, (512<<10)+1))
	if err != nil {
		return "", err
	}
	if len(data) > 512<<10 || !utf8.Valid(data) {
		return "", errors.New("文件必须为 512 KiB 以内的 UTF-8 文本")
	}
	return string(data), nil
}
func parse(args []string, input io.Reader) (Command, bool, error) {
	cwd, _ := os.Getwd()
	c := Command{Name: args[0], ID: "req_" + rand.Text(), Args: map[string]string{}, Cwd: cwd, Capability: os.Getenv("WORK_ORCHESTRATION_CAPABILITY"), Terminal: os.Getenv("WORK_ORCHESTRATION_TERMINAL")}
	isJSON := false
	for i := 1; i < len(args); i++ {
		key, value, assigned := strings.Cut(args[i], "=")
		if !strings.HasPrefix(key, "--") {
			return c, isJSON, fmt.Errorf("无效参数 %q", key)
		}
		key = key[2:]
		if slices.Contains(strings.Fields(booleans), key) {
			if assigned {
				return c, isJSON, fmt.Errorf("--%s 无需值", key)
			}
			value = "true"
		} else if !assigned {
			if i+1 == len(args) || strings.HasPrefix(args[i+1], "--") {
				return c, isJSON, fmt.Errorf("请填写 --%s 的值", key)
			}
			i++
			value = args[i]
		}
		switch key {
		case "json":
			isJSON = true
			continue
		case "retry-request":
			c.ID = value
			continue
		case "dispatch-capability":
			if c.Capability != "" || c.Terminal != "" || value == "" {
				return c, isJSON, errors.New("不能替换调用身份")
			}
			c.Capability = value
			continue
		case "spec-file", "body-file", "note-file":
			var err error
			value, err = readText(input, value)
			if err != nil {
				return c, isJSON, err
			}
			key = strings.TrimSuffix(key, "-file")
		}
		if c.Has(key) {
			return c, isJSON, fmt.Errorf("--%s 重复", key)
		}
		c.Args[key] = value
	}
	return c, isJSON, c.Validate()
}
func CLI(ctx context.Context, args []string, input io.Reader, stdout, stderr io.Writer) int {
	if len(args) > 0 && args[0] == "skills" {
		if slices.Equal(args, []string{"skills", "get", "orchestration"}) {
			fmt.Fprint(stdout, Guide)
			return 0
		}
		if len(args) == 5 && slices.Equal(args[:4], []string{"skills", "get", "orchestration", "--reference"}) && !strings.ContainsAny(args[4], "/\\.") {
			if data, err := references.ReadFile("references/" + args[4] + ".md"); err == nil {
				_, _ = stdout.Write(data)
				return 0
			}
		}
		fmt.Fprintln(stderr, "请使用 work skills get orchestration [--reference coordinator-loop|parallel-start|messaging-and-gates|recovery-and-cleanup] 读取随包编排指南")
		return 2
	}
	if len(args) > 0 && args[0] == "orchestration" {
		args = args[1:]
		if slices.Equal(args, []string{"--stdio"}) {
			return serveTool(ctx, input, stdout, stderr)
		}
		if slices.Equal(args, []string{"--tool"}) {
			return runTool(ctx, input, stdout, stderr)
		}
	} else if len(args) > 0 && args[0] != "--help" {
		fmt.Fprintln(stderr, "error: 请使用 work orchestration --help")
		return 2
	}
	if len(args) == 0 || slices.Contains(args, "--help") || slices.Contains(args, "-h") {
		name := ""
		if len(args) > 0 {
			name = args[0]
		}
		usage(stdout, name)
		return 0
	}
	c, isJSON, err := parse(args, input)
	if err != nil {
		fmt.Fprintln(stderr, "error: invalid_arguments:", err)
		return 2
	}
	root := os.Getenv("WORK_ORCHESTRATION_PROFILE")
	if root == "" {
		dir, err := appinfo.ConfigDir()
		if err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
		root = filepath.Join(dir, "orchestration")
	}
	wait := c.Has("wait") || c.Has("resume")
	timeout := c.Int("timeout-ms", 60000)
	if wait {
		timeout = c.Int("timeout-ms", 600000)
	}
	life, cancel := context.WithTimeout(ctx, time.Duration(timeout+5000)*time.Millisecond)
	defer cancel()
	var heartbeats chan struct{}
	if wait {
		heartbeats = make(chan struct{})
		go func() {
			defer close(heartbeats)
			tick := time.NewTicker(15 * time.Second)
			defer tick.Stop()
			for {
				select {
				case <-life.Done():
					return
				case <-tick.C:
					fmt.Fprintln(stderr, `{"_keepalive":true,"_heartbeat":true,"waiting":true}`)
				}
			}
		}()
	}
	reply, err := Call(life, root, c)
	cancel()
	if wait {
		<-heartbeats
	}
	if err != nil {
		fmt.Fprintf(stderr, "error: connection: %v (重放 --retry-request %s)\n", err, c.ID)
		return 1
	}
	if !reply.OK {
		fmt.Fprintf(stderr, "error: %s: %s (request %s)\n", reply.Code, reply.Error, c.ID)
		return 1
	}
	if isJSON {
		enc := json.NewEncoder(stdout)
		if c.Has("full") {
			enc.SetIndent("", "  ")
		}
		err = enc.Encode(reply)
	} else {
		var value any
		err = json.Unmarshal(reply.Result, &value)
		if err == nil {
			printReceipt(stdout, value, "")
			if !c.ReadOnly() {
				fmt.Fprintln(stdout, "requestId", c.ID)
			}
		}
	}
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return 0
}
func printReceipt(w io.Writer, value any, indent string) {
	switch v := value.(type) {
	case map[string]any:
		for _, k := range slices.Sorted(maps.Keys(v)) {
			switch val := v[k].(type) {
			case []any, map[string]any:
				fmt.Fprintln(w, indent+k)
				printReceipt(w, val, indent+"  ")
			default:
				if val != nil && val != "" {
					fmt.Fprintln(w, indent+k, val)
				}
			}
		}
	case []any:
		for i, row := range v {
			if i > 0 {
				fmt.Fprintln(w)
			}
			printReceipt(w, row, indent)
		}
	default:
		fmt.Fprintln(w, indent, v)
	}
}
