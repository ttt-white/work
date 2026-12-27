package backend

import (
	"errors"
	"fmt"
	"runtime"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

type CommitMessageRecipe struct {
	Agent     string `json:"agent"`
	AgentArgs string `json:"agentArgs"`
	Prompt    string `json:"prompt"`
}

func validateCommitTemplate(template string) error {
	if strings.TrimSpace(template) == "" || strings.ContainsRune(template, 0) {
		return errors.New("请输入提示词模板")
	}
	if len(template) > 16000 || strings.Count(template, "{basePrompt}")+strings.Count(template, "{stagedPatch}") > 4 || strings.Count(template, "{stagedFiles}") > 32 {
		return errors.New("提示词模板过长")
	}
	return nil
}

// Match Orca's argument grouping. Only group quotes and escapes, never invoke a
// shell, resolve $variables, expand globs or substitute data from a repository.
func SplitCommitArguments(input string, escape bool) ([]string, error) {
	if len(input) > 8192 || strings.ContainsRune(input, 0) || !utf8.ValidString(input) {
		return nil, errors.New("CLI 参数过长或包含无效字符")
	}
	var tokens []string
	var word strings.Builder
	var quote rune
	started := false
	flush := func() {
		if started {
			tokens = append(tokens, word.String())
			word.Reset()
			started = false
		}
	}
	for len(input) > 0 {
		r, n := utf8.DecodeRuneInString(input)
		input = input[n:]
		switch {
		case escape && quote != '\'' && r == '\\' && len(input) > 0:
			r, n = utf8.DecodeRuneInString(input)
			input = input[n:]
			word.WriteRune(r)
		case quote != 0:
			if r == quote {
				quote = 0
			} else {
				word.WriteRune(r)
			}
		case r == '\'' || r == '"':
			quote = r
		case unicode.IsSpace(r):
			flush()
			continue
		default:
			word.WriteRune(r)
		}
		started = true
	}
	if quote != 0 {
		return nil, errors.New("CLI 参数中的引号未闭合")
	}
	flush()
	return tokens, nil
}

// Recipes can override model and inference parameters. Session, workspace,
// output, plug-in and tool permissions are controlled by the background run.
func commitExtraArgs(agent, raw string) (args []string, hasModel, hasEffort bool, err error) {
	tokens, err := SplitCommitArguments(raw, runtime.GOOS != "windows")
	if err != nil {
		return nil, false, false, err
	}
	for len(tokens) > 0 {
		word := tokens[0]
		tokens = tokens[1:]
		flag, value, inline := strings.Cut(word, "=")
		if agent == "codex" && len(flag) > 2 && (strings.HasPrefix(flag, "-c") || strings.HasPrefix(flag, "-m")) {
			// Attached short options such as -cmodel_reasoning_effort=high
			// contain a second option boundary before the equals sign.
			flag, value, inline = word[:2], word[2:], true
		}
		if !inline {
			if len(tokens) == 0 || strings.HasPrefix(tokens[0], "-") {
				return nil, false, false, errors.New("请检查 CLI 参数及其值")
			}
			value, tokens = tokens[0], tokens[1:]
		}
		if strings.TrimSpace(value) == "" || strings.HasPrefix(value, "-") {
			return nil, false, false, errors.New("请检查 CLI 参数及其值")
		}
		model, effort := false, false
		switch {
		case flag == "--model" || agent == "codex" && flag == "-m":
			model = true
		case agent == "pi" && flag == "--thinking", agent == "claude" && flag == "--effort":
			effort = true
		case agent == "pi" && (flag == "--provider" || flag == "--models"):
		case agent == "claude" && (flag == "--fallback-model" || flag == "--max-budget-usd" || flag == "--max-turns"):
		case (agent == "pi" || agent == "claude") && (flag == "--append-system-prompt" || flag == "--system-prompt"):
		case agent == "codex" && (flag == "-c" || flag == "--config"):
			key, v, ok := strings.Cut(value, "=")
			if !ok || strings.TrimSpace(v) == "" {
				return nil, false, false, errors.New("请使用 key=value 格式填写 Codex 配置")
			}
			switch strings.TrimSpace(key) {
			case "model":
				model = true
			case "model_reasoning_effort":
				effort = true
			case "model_reasoning_summary", "model_verbosity", "service_tier", "model_context_window", "model_auto_compact_token_limit", "personality":
			default:
				return nil, false, false, errors.New("此 Codex 配置不适用于生成提交信息")
			}
		default:
			return nil, false, false, fmt.Errorf("此智能体不支持用于生成提交信息的 CLI 参数 %q", clippedCommitText(flag, 64))
		}
		// The first explicit singleton wins, including aliases and key=value.
		if model && hasModel || effort && hasEffort {
			continue
		}
		hasModel = hasModel || model
		hasEffort = hasEffort || effort
		args = append(args, flag, value)
	}
	return args, hasModel, hasEffort, nil
}

func CommitAgentArgs(s *AppService, recipe CommitMessageRecipe) ([]string, error) {
	extra, hasModel, hasEffort, err := commitExtraArgs(recipe.Agent, recipe.AgentArgs)
	if err != nil {
		return nil, err
	}
	var args []string
	var defaultModel string
	switch recipe.Agent {
	case "pi":
		args = []string{"--print", "--no-session", "--no-tools", "--no-extensions", "--no-skills", "--no-context-files", "--mode", "text"}
	case "claude":
		args = []string{"-p", "--no-session-persistence", "--output-format", "text", "--tools", "", "--strict-mcp-config", "--setting-sources", "user", "--settings", `{"disableAllHooks":true}`}
		defaultModel = "sonnet"
	case "codex":
		args = []string{"exec", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", "-c", "features.plugins=false", "-c", "features.apps=false", "-c", "mcp_servers={}"}
		defaultModel = "gpt-5.6-terra"
	default:
		return nil, errors.New("未找到可生成提交信息的智能体")
	}
	if s.Models == nil {
		return nil, errors.New("未找到可生成提交信息的智能体")
	}
	s.Models.mu.RLock()
	defer s.Models.mu.RUnlock()
	var selected Model
	for _, m := range s.Models.Models {
		if m.Agent != recipe.Agent {
			continue
		}
		if m.Value == defaultModel {
			selected = m
			break
		}
		if selected.Value == "" || m.Default {
			selected = m
		}
	}
	if selected.Value == "" {
		return nil, errors.New("当前智能体不可用，请刷新智能体列表后重试")
	}
	// Pi's config default can change independently of the chat model picker.
	if !hasModel && recipe.Agent != "pi" {
		if selected.Value != "default" {
			args = append(args, "--model", selected.Value)
		}
		if !hasEffort && slices.Contains(selected.Efforts, "low") {
			if recipe.Agent == "claude" {
				args = append(args, "--effort", "low")
			} else {
				args = append(args, "-c", "model_reasoning_effort=low")
			}
		}
	}
	return append(args, extra...), nil
}

// ValidateCommitMessageRecipe checks what will run before a preset is saved.
// It does not start a CLI or read the staging area.
func (s *AppService) ValidateCommitMessageRecipe(recipe CommitMessageRecipe) error {
	if err := validateCommitTemplate(recipe.Prompt); err != nil {
		return err
	}
	_, err := CommitAgentArgs(s, recipe)
	return err
}
