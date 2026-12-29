package backend

import (
	"context"
	"github.com/egoist/mygo"
	"sync"
)

var UsageChanged = mygo.NewEvent[bool]("usage-changed")

// Counts use -1 only inside a receipt. Public totals carry field coverage so
// an unreported bucket is never confused with a measured zero.
type usageReceipt struct {
	Started    int64  `json:"started,omitempty"`
	Summary    bool   `json:"summary,omitempty"`
	Reconciled bool   `json:"-"`
	Key        string `json:"key"`
	At         int64  `json:"at"`
	Agent      string `json:"agent"`
	Model      string `json:"model"`
	Project    string `json:"project"`
	Origin     string `json:"origin"`
	Session    string `json:"session"`
	Legacy     string `json:"legacy,omitempty"`
	Unverified bool   `json:"unverified,omitempty"`
	Imported   bool   `json:"imported,omitempty"`
	Total      int64  `json:"total"`
	Input      int64  `json:"input"`
	Prompt     int64  `json:"prompt"`
	Output     int64  `json:"output"`
	CacheRead  int64  `json:"cacheRead"`
	CacheWrite int64  `json:"cacheWrite"`
	Requests   int64  `json:"requests"`
}

type UsageQuery struct {
	Period  string `json:"period"`
	Start   string `json:"start"`
	End     string `json:"end"`
	Agent   string `json:"agent"`
	Model   string `json:"model"`
	Project string `json:"project"`
	Source  string `json:"source"`
	Group   string `json:"group"`
}

type UsageTotals struct {
	Total        int64          `json:"total"`
	Input        int64          `json:"input"`
	Uncached     int64          `json:"uncached"`
	Output       int64          `json:"output"`
	CacheRead    int64          `json:"cacheRead"`
	CacheWrite   int64          `json:"cacheWrite"`
	Requests     int64          `json:"requests"`
	Records      int            `json:"records"`
	Known        map[string]int `json:"known"`
	CacheRecords int            `json:"cacheRecords"`
	CacheHitRate float64        `json:"cacheHitRate"`
	cacheInput   int64
	cacheHits    int64
}

type UsageGroup struct {
	Key    string      `json:"key"`
	Totals UsageTotals `json:"totals"`
	Share  float64     `json:"share"`
}
type UsageBucket struct {
	Date   string           `json:"date"`
	Values map[string]int64 `json:"values"`
	Total  int64            `json:"total"`
}
type UsageSource struct {
	Agent     string `json:"agent"`
	Label     string `json:"label"`
	Status    string `json:"status"`
	Detail    string `json:"detail"`
	Files     int    `json:"files"`
	Records   int    `json:"records"`
	UpdatedAt int64  `json:"updatedAt"`
}
type UsageScanStatus struct {
	Scanning  bool   `json:"scanning"`
	UpdatedAt int64  `json:"updatedAt"`
	Error     string `json:"error"`
}
type UsageSnapshot struct {
	Totals   UsageTotals     `json:"totals"`
	Legacy   UsageTotals     `json:"legacy"`
	Groups   []UsageGroup    `json:"groups"`
	Series   []UsageBucket   `json:"series"`
	Sources  []UsageSource   `json:"sources"`
	Scan     UsageScanStatus `json:"scan"`
	Agents   []string        `json:"agents"`
	Models   []string        `json:"models"`
	Projects []string        `json:"projects"`
	Start    string          `json:"start"`
	End      string          `json:"end"`
	Grain    string          `json:"grain"`
	Timezone string          `json:"timezone"`
	Undated  int             `json:"undated"`
	Warning  string          `json:"warning"`
}
type usageStatsState struct {
	queryMu        sync.Mutex
	revision       uint64
	cached         bool
	cachedReceipts []usageReceipt
	cachedSources  []UsageSource
	mu             sync.Mutex
	scan           UsageScanStatus
	cancel         context.CancelFunc
}
