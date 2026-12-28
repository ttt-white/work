package backend

import "testing"

func TestGeneratedCommitTitles(t *testing.T) {
	for _, kind := range []string{"feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore", "revert"} {
		text := kind + ": 更新示例"
		if got, err := formatGeneratedGitText(text, "提交信息"); err != nil || got != text {
			t.Errorf("%q became %q, %v", text, got, err)
		}
	}
	for input, want := range map[string]string{
		"docs: API: 补充调用示例":              "docs: API: 补充调用示例",
		"FEAT:支持导出":                      "feat: 支持导出",
		"Fix( Git ) ：  修复刷新\n\n原因：分支已切换": "fix(Git): 修复刷新\n\n原因：分支已切换",
		"docs(工作区): 补充说明":                "docs(工作区): 补充说明",
	} {
		if got, err := formatGeneratedGitText(input, "提交信息"); err != nil || got != want {
			t.Errorf("%q became %q, %v", input, got, err)
		}
	}
	for _, input := range []string{
		"修复刷新", "update: 更新示例", "fix: feat: 修复刷新", "fix(): 修复刷新", "fix( ): 修复刷新",
		"fix: \n\n保留正文", "fix(工作区) : Fix status", "feat(scope)!: 移除旧版支持",
	} {
		if got, err := formatGeneratedGitText(input, "提交信息"); err == nil || got != "" {
			t.Errorf("accepted %q as %q", input, got)
		}
	}
}
