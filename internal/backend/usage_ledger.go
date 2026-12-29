package backend

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"
)

type UsagePrice struct {
	Input  float64 `json:"input"`
	Output float64 `json:"output"`
	Cache  float64 `json:"cache"`
}
type UsageRecord struct {
	ID      string      `json:"id"`
	At      int64       `json:"at"`
	Agent   string      `json:"agent"`
	Model   string      `json:"model"`
	Project string      `json:"project"`
	Task    string      `json:"task"`
	Run     string      `json:"run"`
	Total   int         `json:"total"`
	Input   int         `json:"input"`
	Output  int         `json:"output"`
	Cache   int         `json:"cache"`
	Price   *UsagePrice `json:"price,omitempty"`
}
type UsageLedger struct {
	Version  int                   `json:"version"`
	Revision int                   `json:"revision"`
	Prices   map[string]UsagePrice `json:"prices"`
	Budgets  map[string]float64    `json:"budgets"`
	Records  []UsageRecord         `json:"records"`
	Warning  string                `json:"warning,omitempty"`
}
type usageStore struct {
	mu      sync.Mutex
	warning string
}
type usageKey struct{}
type usageRunKey struct{}
type usageCapture struct {
	startedAt                          int64
	id, agent, model, project, session string
	sequence                           int
	receipts                           map[string]usageReceipt
	codexTotal                         int
	byModel                            map[string]UsageRecord
}

func captureUsage(ctx context.Context, model string, total int, input, output, cache *int, add bool) {
	c, _ := ctx.Value(usageKey{}).(*usageCapture)
	if c == nil {
		return
	}
	r := UsageRecord{Model: model, Total: total, Input: -1, Output: -1, Cache: -1}
	if input != nil && *input >= 0 {
		r.Input = *input
	}
	if output != nil && *output >= 0 {
		r.Output = *output
	}
	if cache != nil && *cache >= 0 {
		r.Cache = *cache
	}
	if total <= 0 {
		r.Total = -1
		if min(r.Input, r.Output, r.Cache) >= 0 {
			r.Total = r.Input + r.Output + r.Cache
		}
	}
	if prior, ok := c.byModel[model]; ok && add {
		sum := func(x, y int) int {
			if min(x, y) < 0 {
				return -1
			}
			return x + y
		}
		r.Input = sum(prior.Input, r.Input)
		r.Output = sum(prior.Output, r.Output)
		r.Cache = sum(prior.Cache, r.Cache)
		r.Total = sum(prior.Total, r.Total)
	}
	c.byModel[model] = r
}
func (s *AppService) readLedger() (UsageLedger, error) {
	l := UsageLedger{Version: 1, Prices: map[string]UsagePrice{}, Budgets: map[string]float64{}, Records: []UsageRecord{}}
	if s.Projects == nil || s.Projects.File == "" {
		return l, errors.New("用量存储不可用")
	}
	data, err := os.ReadFile(filepath.Join(filepath.Dir(s.Projects.File), "usage-v1.json"))
	if os.IsNotExist(err) {
		return l, nil
	}
	if err != nil || json.Unmarshal(data, &l) != nil || l.Version != 1 || l.Prices == nil || l.Budgets == nil || l.Records == nil {
		return UsageLedger{}, errors.New("用量记录无法读取，已保留原文件")
	}
	return l, nil
}
func (s *AppService) writeLedger(l UsageLedger) error {
	data, err := json.Marshal(l)
	if err != nil {
		return err
	}
	return writeAppSettings(filepath.Join(filepath.Dir(s.Projects.File), "usage-v1.json"), data)
}
func (s *AppService) ReadUsage() (UsageLedger, error) {
	s.ledger.mu.Lock()
	defer s.ledger.mu.Unlock()
	l, err := s.readLedger()
	l.Warning = s.ledger.warning
	return l, err
}
func (s *AppService) SetUsagePolicy(revision int, model string, price UsagePrice, project string, budget float64) error {
	if min(price.Input, price.Cache, price.Output, budget) < 0 || max(price.Input, price.Cache, price.Output, budget) > 1e9 || len(model) > 512 || len(project) > 8192 {
		return errors.New("请输入有效单价和预算")
	}
	s.ledger.mu.Lock()
	defer s.ledger.mu.Unlock()
	l, err := s.readLedger()
	if err != nil {
		return err
	}
	if revision != l.Revision {
		return errors.New("设置已更新，请刷新后重试")
	}
	if model != "" {
		l.Prices[model] = price
	}
	if project != "" {
		l.Budgets[project] = budget
	}
	l.Revision++
	return s.writeLedger(l)
}
func (s *AppService) recordUsage(rows []UsageRecord) {
	if s.Projects == nil || s.Projects.File == "" {
		return
	}
	s.ledger.mu.Lock()
	defer s.ledger.mu.Unlock()
	l, err := s.readLedger()
	if err != nil {
		s.ledger.warning = err.Error()
		return
	}
	seen := map[string]bool{}
	for _, r := range l.Records {
		seen[r.ID] = true
	}
	for _, r := range rows {
		if seen[r.ID] {
			continue
		}
		seen[r.ID] = true
		if price, ok := l.Prices[r.Model]; ok {
			r.Price = &price
		}
		l.Records = append(l.Records, r)
	}
	if s.writeLedger(l) != nil {
		s.ledger.warning = "有用量未能保存，请检查存储空间"
	}
}
func (s *AppService) meter(ctx context.Context, req TurnRequest, target *automationTarget) (context.Context, func()) {
	id := rand.Text()
	project := req.Path
	if target != nil {
		project = target.project
	}
	if turn, ok := ctx.Value(executionTurnKey{}).(executionTurn); ok && turn.chatRoot != "" {
		project = ""
	}
	run, _ := ctx.Value(usageRunKey{}).(string)
	c := &usageCapture{startedAt: time.Now().UnixMilli(), id: id, agent: req.Agent, model: req.Model, project: project, byModel: map[string]UsageRecord{}, receipts: map[string]usageReceipt{}}
	if session := workerSessionOf(ctx); session != nil {
		c.session = session.id
	}
	var once sync.Once
	return context.WithValue(ctx, usageKey{}, c), func() {
		once.Do(func() {
			if len(c.byModel) == 0 {
				c.byModel[req.Model] = UsageRecord{Model: req.Model, Total: -1, Input: -1, Output: -1, Cache: -1}
			}
			var records []UsageRecord
			for _, r := range c.byModel {
				r.ID = id + ":" + r.Model
				r.At = time.Now().UnixMilli()
				r.Project = project
				r.Task = req.TabID
				r.Agent = req.Agent
				r.Run = run
				records = append(records, r)
			}
			s.recordUsage(records)
			s.commitUsageDetails(ctx, c, records)
		})
	}
}

// Codex reports a thread-wide counter alongside the last request.
// Use it only as a watermark so resumed threads don't rebill previous turns.
func captureCodexUsage(ctx context.Context, model string, event codexEvent) {
	c, _ := ctx.Value(usageKey{}).(*usageCapture)
	if c == nil {
		return
	}
	total := event.TokenUsage.Total.TotalTokens
	if total > 0 && total <= c.codexTotal {
		return
	}
	u := event.TokenUsage.Last
	var input *int
	if u.InputTokens != nil && u.CachedInputTokens != nil && *u.InputTokens >= *u.CachedInputTokens && *u.CachedInputTokens >= 0 {
		v := *u.InputTokens - *u.CachedInputTokens
		input = &v
	}
	captureUsage(ctx, model, u.TotalTokens, input, u.OutputTokens, u.CachedInputTokens, total > 0)
	c.codexTotal = total
	captureUsageSession(ctx, event.ThreadID)
	r := newUsageReceipt(c.agent, usageParseState{Session: c.session, Model: model, Turn: event.TurnID}, time.Now().UnixMilli())
	r.Prompt = usagePointer(u.InputTokens)
	r.Output = usagePointer(u.OutputTokens)
	r.CacheRead = usagePointer(u.CachedInputTokens)
	r.Total = int64(u.TotalTokens)
	if r.Total <= 0 {
		r.Total = -1
	}
	request := ""
	if total > 0 && event.TurnID != "" && c.session != "" {
		request = "counter:" + event.TurnID + ":" + strconv.Itoa(total)
	} else {
		r.Requests = -1
	}
	captureUsageReceipt(ctx, r, request, true)
}
