package backend

import (
	"net/url"
	"regexp"
	"strings"
)

var executionLinkPattern = regexp.MustCompile("https?://[^[:space:]<>\\[\\]\\(\\)]+")

func executionSourceLinks(text string) map[string]bool {
	links := map[string]bool{}
	for _, raw := range executionLinkPattern.FindAllString(text, -1) {
		raw = strings.TrimRight(raw, ".。,，;；！、）\"'")
		if u, e := url.Parse(raw); e == nil && u.Hostname() != "" && u.User == nil {
			links[raw] = true
		}
	}
	return links
}

func (r *OrchestrationRun) executionChecksWeb(i int) bool {
	return r.Execution != nil && i >= 0 && i < len(r.Execution.Web) && r.Execution.Web[i]
}
func (r *OrchestrationRun) executionReport(i int, out WorkerMessage) WorkerMessage {
	if !r.executionChecksWeb(i) {
		return out
	}
	if out.Outcome != "succeeded" {
		out.Body = executionLinkPattern.ReplaceAllString(out.Body, "[来源链接未核实]")
		return out
	}
	d := r.dispatch(r.Workers[i].DispatchID)
	if d == nil || !d.ExecutionWebSuccess || len(executionSourceLinks(out.Body)) == 0 {
		out.Outcome, out.Body = "failed", "未检测到成功的联网检索及可核对来源，请核实工具后重试。"
	}
	return out
}
func executionShortText(s string, n int) string { return workerText(s, n) }
