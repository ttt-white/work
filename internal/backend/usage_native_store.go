package backend

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo/plugins/sqlite"
)

func readOpenCodeUsageProjects(paths []string) map[string]string {
	projects := map[string]string{}
	roots := map[string]bool{}
	for _, path := range paths {
		if before, _, ok := strings.Cut(filepath.ToSlash(path), "/storage/message/"); ok {
			roots[filepath.FromSlash(before+"/storage/session")] = true
		}
	}
	for root := range roots {
		_ = filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
			if err != nil || d.IsDir() || d.Type()&os.ModeSymlink != 0 || filepath.Ext(path) != ".json" {
				return nil
			}
			st, err := d.Info()
			if err != nil || st.Size() > 1<<20 {
				return nil
			}
			raw, err := os.ReadFile(path)
			if err != nil {
				return nil
			}
			var row map[string]any
			if json.Unmarshal(raw, &row) == nil {
				if id := usageString(row, "id"); id != "" {
					projects[id] = usageString(row, "directory")
				}
			}
			return nil
		})
	}
	return projects
}

// Source databases are always opened read-only. In particular, querying usage
// never upgrades a provider schema or checkpoints its active WAL.
func readUsageDatabase(ctx context.Context, agent, path string) ([]usageReceipt, error) {
	db, err := sqlite.Open(ctx, path, sqlite.OpenOptions{ReadOnly: true, BusyTimeout: 150 * time.Millisecond})
	if err != nil {
		return nil, err
	}
	defer db.Close()
	receipts := []usageReceipt{}
	switch agent {
	case "opencode":
		projects := map[string]string{}
		sessions, e := db.Query(ctx, "SELECT id,directory FROM session")
		if e != nil {
			return nil, errors.New("OpenCode 数据库格式暂不支持")
		}
		for _, row := range sessions.Values {
			id, _ := row[0].(string)
			dir, _ := row[1].(string)
			projects[id] = dir
		}
		rows, e := db.Query(ctx, "SELECT id,session_id,time_created,data FROM message")
		if e != nil {
			return nil, errors.New("OpenCode 消息格式暂不支持")
		}
		for _, values := range rows.Values {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			var row map[string]any
			if json.Unmarshal(usageBytes(values[3]), &row) != nil {
				continue
			}
			id, _ := values[0].(string)
			session, _ := values[1].(string)
			row["id"] = id
			row["sessionID"] = session
			state := usageParseState{Session: session, Project: projects[session]}
			if r, ok := parseUsageRow(agent, row, &state); ok {
				if r.At == 0 {
					r.At = usageSQLNumber(values[2])
				}
				receipts = append(receipts, r)
			}
		}
	case "dsh":
		rows, e := db.Query(ctx, "SELECT session_id,seq,time,model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens FROM session_llm_calls")
		if e != nil {
			return nil, errors.New("DSH 数据库缺少可读取的请求用量视图")
		}
		for _, row := range rows.Values {
			session, _ := row[0].(string)
			model, _ := row[3].(string)
			r := newUsageReceipt(agent, usageParseState{Session: session, Model: model}, usageSQLNumber(row[2]))
			r.Input = usageSQLNumber(row[4])
			r.Output = usageSQLNumber(row[5])
			r.CacheRead = usageSQLNumber(row[6])
			r.CacheWrite = usageSQLNumber(row[7])
			if r, ok := finishUsageReceipt(r, "event:"+strconv.FormatInt(usageSQLNumber(row[1]), 10)); ok {
				receipts = append(receipts, r)
			}
		}
	default:
		return nil, errors.New("当前历史数据库格式暂不支持")
	}
	return receipts, nil
}
func usageSQLNumber(v any) int64 {
	if n, ok := v.(int64); ok && n >= 0 && n <= 9e15 {
		return n
	}
	return -1
}
