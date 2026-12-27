package backend

import (
	"context"
	"errors"
	"maps"
	"regexp"
	"slices"
	"strings"
	"unicode/utf16"
)

// Column IDs, unlike their labels, are stable across edits and other windows.
type WorkspaceColumn struct {
	ID    WorkspaceStatus `json:"id"`
	Label string          `json:"label"`
	Color string          `json:"color"`
	Icon  string          `json:"icon"`
}

var defaultColumns = []WorkspaceColumn{
	{WorkspaceStatusTodo, "待处理", "neutral", "circle"},
	{WorkspaceStatusInProgress, "进行中", "conductor-progress", "conductor-progress"},
	{WorkspaceStatusInReview, "评审中", "conductor-review", "conductor-review"},
	{WorkspaceStatusCompleted, "已完成", "conductor-done", "conductor-done"},
}

var columnID = regexp.MustCompile(`^(todo|in-progress|in-review|completed|status-[0-9]{1,16}(-[0-9]{1,16})?)$`)
var columnColors = strings.Fields("neutral blue sky violet amber emerald rose zinc conductor-done conductor-review conductor-progress")
var columnIcons = strings.Fields("circle circle-dot circle-progress circle-dashed circle-ellipsis git-pull-request timer flag circle-alert circle-pause circle-play circle-check ban conductor-done conductor-review conductor-progress")

func validColumns(columns []WorkspaceColumn) bool {
	if len(columns) == 0 || len(columns) > 100 {
		return false
	}
	seen := make(map[WorkspaceStatus]bool, len(columns))
	for _, col := range columns {
		if !columnID.MatchString(string(col.ID)) || seen[col.ID] || col.Label == "" || len(col.Label) > 128 || len(utf16.Encode([]rune(col.Label))) > 32 || strings.Join(strings.Fields(col.Label), " ") != col.Label || !slices.Contains(columnColors, col.Color) || !slices.Contains(columnIcons, col.Icon) {
			return false
		}
		seen[col.ID] = true
	}
	return true
}

func hasColumn(columns []WorkspaceColumn, id WorkspaceStatus) bool {
	return slices.ContainsFunc(columns, func(column WorkspaceColumn) bool { return column.ID == id })
}

// Called under the project lock; never mutate the returned slice in place.
func (p *ProjectStore) columns() []WorkspaceColumn {
	if len(p.workspaceColumns) == 0 {
		return defaultColumns
	}
	return p.workspaceColumns
}

func (p *ProjectStore) initialStatus() WorkspaceStatus {
	if hasColumn(p.columns(), p.defaultStatus) {
		return p.defaultStatus
	}
	if hasColumn(p.columns(), WorkspaceStatusInProgress) {
		return WorkspaceStatusInProgress
	}
	return p.columns()[0].ID
}

func (s *AppService) WorkspaceColumns() []WorkspaceColumn {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	return slices.Clone(p.columns())
}

// UpdateWorkspaceColumns migrates all affected cards (including filtered and
// closed repositories) in the same atomic save as the column definitions.
func (s *AppService) UpdateWorkspaceColumns(ctx context.Context, previous, next []WorkspaceColumn) error {
	if !validColumns(next) {
		return errors.New("请保留 1 至 100 个有效状态，名称最多 32 个字符")
	}
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if !slices.Equal(previous, p.columns()) {
		return errors.New("看板状态已变化，请刷新后重试")
	}
	if slices.Equal(previous, next) {
		return nil
	}
	oldColumns, oldStatuses, oldDefault := p.workspaceColumns, p.WorktreeStatuses, p.defaultStatus
	initial := p.initialStatus()
	statuses := maps.Clone(oldStatuses)
	for i, col := range previous {
		if hasColumn(next, col.ID) {
			continue
		}
		fallback := next[min(i, len(next)-1)].ID
		if initial == col.ID {
			initial = fallback
		}
		for id, status := range statuses {
			if status == col.ID {
				statuses[id] = fallback
			}
		}
	}
	p.workspaceColumns, p.WorktreeStatuses, p.defaultStatus = slices.Clone(next), statuses, initial
	if err := p.SaveSelection(p.Paths, p.Current); err != nil {
		p.workspaceColumns, p.WorktreeStatuses, p.defaultStatus = oldColumns, oldStatuses, oldDefault
		return errors.New("无法保存看板状态，请检查配置目录权限")
	}
	return nil
}
