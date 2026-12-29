package backend

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sort"
	"time"
)

func emptyUsageTotals() UsageTotals { return UsageTotals{Known: map[string]int{}, CacheHitRate: -1} }
func (t *UsageTotals) add(r usageReceipt) {
	t.Records++
	fields := []struct {
		key    string
		value  int64
		target *int64
	}{
		{"total", r.Total, &t.Total}, {"input", r.Prompt, &t.Input}, {"uncached", r.Input, &t.Uncached}, {"output", r.Output, &t.Output},
		{"cacheRead", r.CacheRead, &t.CacheRead}, {"cacheWrite", r.CacheWrite, &t.CacheWrite}, {"requests", r.Requests, &t.Requests},
	}
	for _, f := range fields {
		if f.value >= 0 {
			*f.target += f.value
			t.Known[f.key]++
		}
	}
	if r.Prompt > 0 && r.CacheRead >= 0 && r.CacheRead <= r.Prompt {
		t.CacheRecords++
		t.cacheInput += r.Prompt
		t.cacheHits += r.CacheRead
	}
	if t.cacheInput > 0 {
		t.CacheHitRate = float64(t.cacheHits) / float64(t.cacheInput) * 100
	}
}
func usageQueryRange(q UsageQuery, now time.Time) (time.Time, time.Time, error) {
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	end := today.AddDate(0, 0, 1)
	switch q.Period {
	case "today":
		return today, end, nil
	case "", "7":
		return today.AddDate(0, 0, -6), end, nil
	case "30":
		return today.AddDate(0, 0, -29), end, nil
	case "90":
		return today.AddDate(0, 0, -89), end, nil
	case "all":
		return time.Time{}, end, nil
	case "custom":
		start, e1 := time.ParseInLocation("2006-01-02", q.Start, now.Location())
		last, e2 := time.ParseInLocation("2006-01-02", q.End, now.Location())
		if e1 != nil || e2 != nil || last.Before(start) || start.Year() < 1970 || last.Year() > 9998 {
			return time.Time{}, time.Time{}, errors.New("请选择有效的开始和结束日期")
		}
		return start, last.AddDate(0, 0, 1), nil
	}
	return time.Time{}, time.Time{}, errors.New("统计周期无效")
}
func usageGroupKey(r usageReceipt, field string) string {
	switch field {
	case "model":
		return r.Model
	case "project":
		return r.Project
	case "source":
		return r.Origin
	default:
		return r.Agent
	}
}
func usageBucketStart(t time.Time, grain string) time.Time {
	t = time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, t.Location())
	if grain == "month" {
		return time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, t.Location())
	}
	if grain == "week" {
		return t.AddDate(0, 0, -(int(t.Weekday())+6)%7)
	}
	return t
}
func usageBucketNext(t time.Time, grain string) time.Time {
	switch grain {
	case "month":
		return t.AddDate(0, 1, 0)
	case "week":
		return t.AddDate(0, 0, 7)
	default:
		return t.AddDate(0, 0, 1)
	}
}
func usageMatches(r usageReceipt, q UsageQuery) bool {
	return (q.Agent == "" || r.Agent == q.Agent) && (q.Model == "" || r.Model == q.Model) && (q.Project == "" || r.Project == q.Project) && (q.Source == "" || r.Origin == q.Source)
}
func usageTokenParts(r usageReceipt) map[string]int64 {
	return map[string]int64{"uncached": r.Input, "output": r.Output, "cacheRead": r.CacheRead, "cacheWrite": r.CacheWrite}
}

func buildUsageSnapshot(receipts, legacy []usageReceipt, q UsageQuery, now time.Time) (UsageSnapshot, error) {
	snapshot := UsageSnapshot{Totals: emptyUsageTotals(), Legacy: emptyUsageTotals(), Groups: []UsageGroup{}, Series: []UsageBucket{}, Sources: []UsageSource{}, Agents: []string{}, Models: []string{}, Projects: []string{}, Grain: "day", Timezone: now.Location().String()}
	start, end, err := usageQueryRange(q, now)
	if err != nil {
		return snapshot, err
	}
	if !slices.Contains([]string{"", "agent", "model", "project", "source", "tokenType"}, q.Group) {
		return snapshot, errors.New("用量分组无效")
	}
	if !slices.Contains([]string{"", "work", "local"}, q.Source) {
		return snapshot, errors.New("用量来源无效")
	}
	for _, s := range []string{q.Agent, q.Model, q.Project} {
		if len(s) > 8192 {
			return snapshot, errors.New("用量筛选无效")
		}
	}
	agents, models, projects := map[string]bool{}, map[string]bool{}, map[string]bool{}
	for _, rows := range [][]usageReceipt{receipts, legacy} {
		for _, r := range rows {
			if r.Agent != "" {
				agents[r.Agent] = true
			}
			if r.Model != "" {
				models[r.Model] = true
			}
			if r.Project != "" {
				projects[r.Project] = true
			}
		}
	}
	for key := range agents {
		snapshot.Agents = append(snapshot.Agents, key)
	}
	for key := range models {
		snapshot.Models = append(snapshot.Models, key)
	}
	for key := range projects {
		snapshot.Projects = append(snapshot.Projects, key)
	}
	sort.Strings(snapshot.Agents)
	sort.Strings(snapshot.Models)
	sort.Strings(snapshot.Projects)
	selected := []usageReceipt{}
	for _, r := range receipts {
		if r.Reconciled {
			continue
		}
		if !usageMatches(r, q) {
			continue
		}
		if r.At <= 0 {
			snapshot.Undated++
			if q.Period != "all" {
				continue
			}
		}
		if r.At > 0 && ((!start.IsZero() && r.At < start.UnixMilli()) || r.At >= end.UnixMilli()) {
			continue
		}
		if r.Unverified {
			snapshot.Legacy.add(r)
			continue
		}
		snapshot.Totals.add(r)
		selected = append(selected, r)
	}
	for _, r := range legacy {
		if usageMatches(r, q) && (r.At <= 0 && q.Period == "all" || r.At > 0 && (start.IsZero() || r.At >= start.UnixMilli()) && r.At < end.UnixMilli()) {
			snapshot.Legacy.add(r)
		}
	}
	if start.IsZero() {
		start = time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
		for _, r := range selected {
			if r.At > 0 {
				date := time.UnixMilli(r.At).In(now.Location())
				if date.Before(start) {
					start = usageBucketStart(date, "day")
				}
			}
		}
	}
	days := int(end.Sub(start).Hours() / 24)
	if days > 366 {
		snapshot.Grain = "month"
	} else if days > 90 {
		snapshot.Grain = "week"
	}
	snapshot.Start = start.Format("2006-01-02")
	snapshot.End = end.AddDate(0, 0, -1).Format("2006-01-02")
	grouped := map[string]*UsageTotals{}
	daily := map[string]*UsageBucket{}
	for date := usageBucketStart(start, snapshot.Grain); date.Before(end); date = usageBucketNext(date, snapshot.Grain) {
		key := date.Format("2006-01-02")
		snapshot.Series = append(snapshot.Series, UsageBucket{Date: key, Values: map[string]int64{}})
	}
	for i := range snapshot.Series {
		daily[snapshot.Series[i].Date] = &snapshot.Series[i]
	}
	for _, r := range selected {
		values := map[string]int64{usageGroupKey(r, q.Group): r.Total}
		if q.Group == "tokenType" {
			values = usageTokenParts(r)
		}
		for key, value := range values {
			if q.Group == "tokenType" && value < 0 {
				continue
			}
			g := grouped[key]
			if g == nil {
				v := emptyUsageTotals()
				g = &v
				grouped[key] = g
			}
			if q.Group == "tokenType" {
				part := newUsageReceipt(r.Agent, usageParseState{Model: r.Model, Project: r.Project, Session: r.Session}, r.At)
				part.Requests = -1
				part.Total = value
				g.add(part)
			} else {
				g.add(r)
			}
			if r.At > 0 && value >= 0 {
				date := usageBucketStart(time.UnixMilli(r.At).In(now.Location()), snapshot.Grain).Format("2006-01-02")
				if bucket := daily[date]; bucket != nil {
					bucket.Values[key] += value
					bucket.Total += value
				}
			}
		}
	}
	for key, totals := range grouped {
		share := float64(0)
		if snapshot.Totals.Total > 0 {
			share = float64(totals.Total) / float64(snapshot.Totals.Total) * 100
		}
		snapshot.Groups = append(snapshot.Groups, UsageGroup{Key: key, Totals: *totals, Share: share})
	}
	sort.Slice(snapshot.Groups, func(i, j int) bool {
		a, b := snapshot.Groups[i], snapshot.Groups[j]
		if a.Totals.Total == b.Totals.Total {
			return a.Key < b.Key
		}
		return a.Totals.Total > b.Totals.Total
	})
	return snapshot, nil
}

func (s *AppService) ReadUsageStats(ctx context.Context, q UsageQuery) (UsageSnapshot, error) {
	receipts, sources, err := s.cachedUsageReceipts(ctx)
	if err != nil {
		return UsageSnapshot{}, fmt.Errorf("读取用量失败：%w", err)
	}
	linked := map[string]bool{}
	for _, r := range receipts {
		if r.Legacy != "" {
			linked[r.Legacy] = true
		}
	}
	ledger, err := s.ReadUsage()
	legacy := []usageReceipt{}
	if err == nil {
		for _, row := range ledger.Records {
			if linked[row.ID] {
				continue
			}
			r := newUsageReceipt(row.Agent, usageParseState{Model: row.Model, Project: row.Project}, row.At)
			r.Key = "legacy:" + row.ID
			r.Origin = "work"
			r.Total = int64(row.Total)
			r.Input = int64(row.Input)
			r.Prompt = usageSum(int64(row.Input), int64(row.Cache))
			r.Output = int64(row.Output)
			r.Requests = -1
			r.Unverified = true
			legacy = append(legacy, r)
		}
	}
	snapshot, queryErr := buildUsageSnapshot(receipts, legacy, q, time.Now())
	if queryErr != nil {
		return snapshot, queryErr
	}
	snapshot.Sources = sources
	if len(sources) == 0 {
		for _, spec := range agentSpecs {
			snapshot.Sources = append(snapshot.Sources, UsageSource{Agent: spec.ID, Label: spec.Label, Status: "pending", Detail: "等待首次扫描"})
		}
	}
	s.usage.mu.Lock()
	snapshot.Scan = s.usage.scan
	s.usage.mu.Unlock()
	if err != nil {
		snapshot.Warning = err.Error()
	} else {
		snapshot.Warning = ledger.Warning
	}
	return snapshot, nil
}
