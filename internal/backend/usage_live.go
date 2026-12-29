package backend

import (
	"context"
	"sort"
	"strconv"
	"time"
)

// Native request IDs are shared with the history importer. Turn summaries
// without IDs remain separate when persisted history may contain the same work.
func captureUsageSession(ctx context.Context, session string) {
	if c, _ := ctx.Value(usageKey{}).(*usageCapture); c != nil && session != "" {
		c.session = session
	}
}
func captureUsageReceipt(ctx context.Context, r usageReceipt, request string, persistent bool) {
	c, _ := ctx.Value(usageKey{}).(*usageCapture)
	if c == nil {
		return
	}
	r.Started = c.startedAt
	r.Agent = c.agent
	r.Origin = "work"
	r.Project = c.project
	if r.Model == "" {
		r.Model = c.model
	}
	if r.At <= 0 {
		r.At = time.Now().UnixMilli()
	}
	if r.Session == "" {
		r.Session = c.session
	}
	if request == "" {
		c.sequence++
		request = "work:" + c.id + ":" + strconv.Itoa(c.sequence)
		r.Summary = persistent && r.Session != ""
	}
	r, ok := finishUsageReceipt(r, request)
	if !ok {
		return
	}
	if prior, exists := c.receipts[r.Key]; exists {
		r = mergeUsageReceipt(prior, r)
	}
	c.receipts[r.Key] = r
}
func captureUsageFrame(ctx context.Context, row map[string]any) {
	c, _ := ctx.Value(usageKey{}).(*usageCapture)
	if c == nil {
		return
	}
	state := usageParseState{Session: c.session, Model: c.model, Project: c.project}
	if r, ok := parseUsageRow(c.agent, row, &state); ok {
		c.session = state.Session
		r.Started = c.startedAt
		r.Origin = "work"
		r.Project = c.project
		if r.At <= 0 {
			r.At = time.Now().UnixMilli()
		}
		if prior, exists := c.receipts[r.Key]; exists {
			r = mergeUsageReceipt(prior, r)
		}
		c.receipts[r.Key] = r
	}
}
func usagePointer(p *int) int64 {
	if p == nil || *p < 0 {
		return -1
	}
	return int64(*p)
}
func captureUsageAggregate(ctx context.Context, model string, total int, input, output, read, write *int) {
	c, _ := ctx.Value(usageKey{}).(*usageCapture)
	if c == nil {
		return
	}
	r := newUsageReceipt(c.agent, usageParseState{Model: model, Session: c.session}, time.Now().UnixMilli())
	r.Total = int64(total)
	if total <= 0 {
		r.Total = -1
	}
	r.Input = usagePointer(input)
	r.Output = usagePointer(output)
	r.CacheRead = usagePointer(read)
	r.CacheWrite = usagePointer(write)
	r.Requests = -1
	r.Summary = true
	// ACP reports a prompt aggregate, which may span several model requests.
	captureUsageReceipt(ctx, r, "aggregate:"+c.id+":"+model, true)

}
func (s *AppService) commitUsageDetails(ctx context.Context, c *usageCapture, records []UsageRecord) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	rows := make([]usageReceipt, 0, len(c.receipts))
	covered := map[string]bool{}
	for _, r := range c.receipts {
		r.Legacy = c.id + ":" + r.Model
		if len(records) == 1 {
			r.Legacy = records[0].ID
			covered[records[0].Model] = true
		}
		rows = append(rows, r)
		covered[r.Model] = true
	}
	for _, record := range records {
		if covered[record.Model] {
			continue
		}
		r := newUsageReceipt(c.agent, usageParseState{Model: record.Model, Project: c.project, Session: c.session}, record.At)
		r.Key = "work:" + record.ID
		r.Legacy = record.ID
		r.Origin = "work"
		r.Requests = -1
		r.Total = int64(record.Total)
		r.Input = int64(record.Input)
		r.Output = int64(record.Output)
		r.Prompt = usageSum(int64(record.Input), int64(record.Cache))
		// Old combined cache counters cannot be separated into read and write.
		r.Summary = true
		r.Started = c.startedAt
		rows = append(rows, r)
	}
	if err := s.saveUsageReceipts(ctx, "work:"+c.id, rows, false, nil); err != nil {
		s.ledger.mu.Lock()
		s.ledger.warning = "部分请求明细未能保存；原有 Work 账本仍可查看"
		s.ledger.mu.Unlock()
	}
	_ = UsageChanged.Broadcast(true)
}

// Only the interval executed by Work is attributed to Work. Earlier requests
// in a resumed CLI session remain local. Native requests replace a summary
// when their totals reconcile; a partial overlap is kept separately.
func reconcileUsageReceipts(rows []usageReceipt) []usageReceipt {
	bySession := map[string][]int{}
	for i, r := range rows {
		if r.Imported && r.Session != "" {
			bySession[r.Agent+"\x00"+r.Session] = append(bySession[r.Agent+"\x00"+r.Session], i)
		}
	}
	for _, indices := range bySession {
		sort.Slice(indices, func(i, j int) bool { return rows[indices[i]].At < rows[indices[j]].At })
	}
	for i, r := range rows {
		if r.Origin != "work" || r.Imported || r.Session == "" || r.Started <= 0 {
			continue
		}
		imported := []int{}
		total := int64(0)
		indices := bySession[r.Agent+"\x00"+r.Session]
		from := sort.Search(len(indices), func(k int) bool { return rows[indices[k]].At >= r.Started })
		for _, j := range indices[from:] {
			native := rows[j]
			if native.At > r.At {
				break
			}
			rows[j].Origin = "work"
			imported = append(imported, j)
			total = usageSum(total, native.Total)
		}
		if r.Summary && len(imported) > 0 {
			if total >= 0 && (r.Total < 0 || total == r.Total) {
				rows[i].Reconciled = true
			} else {
				rows[i].Unverified = true
			}
		}
	}
	return rows
}
