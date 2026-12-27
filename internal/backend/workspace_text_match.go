package backend

import (
	"errors"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// Options affect file contents only. File names and history remain literal searches.
type WorkspaceTextOptions struct {
	Explorer       bool   `json:"explorer,omitempty"`
	CaseSensitive  bool   `json:"caseSensitive"`
	WholeWord      bool   `json:"wholeWord"`
	UseRegex       bool   `json:"useRegex"`
	IncludePattern string `json:"includePattern"`
	ExcludePattern string `json:"excludePattern"`
}

type workspaceTextMatcher struct {
	text             *regexp.Regexp
	include, exclude *searchGlobs
	wholeWord        bool
}

func compileWorkspaceText(query string, options WorkspaceTextOptions) (workspaceTextMatcher, error) {
	var matcher workspaceTextMatcher
	if _, err := validateSearchQuery(query); err != nil {
		return matcher, err
	}
	pattern := strings.TrimSpace(query)
	if !options.UseRegex {
		pattern = regexp.QuoteMeta(pattern)
	}
	if !options.CaseSensitive {
		pattern = "(?i)" + pattern
	}
	var err error
	if matcher.text, err = regexp.Compile(pattern); err != nil {
		return matcher, errors.New("正则表达式无效")
	}
	matcher.wholeWord = options.WholeWord
	if matcher.include, err = searchPathPattern(options.IncludePattern); err != nil {
		return matcher, err
	}
	matcher.exclude, err = searchPathPattern(options.ExcludePattern)
	return matcher, err
}

// Commas inside a brace group, a character class or a literal folder name
// belong to the same rule. Keep escapes until the glob is compiled.
func splitSearchGlobs(value string) []string {
	var items []string
	start, depth, bracket := 0, 0, -1
	escaped := false
	for i, ch := range value {
		if escaped {
			escaped = false
			continue
		}
		if bracket >= 0 {
			if ch == ']' && i > bracket {
				bracket = -1
			}
			continue
		}
		switch ch {
		case '\\':
			escaped = true
		case '[':
			bracket = i + 1
			if bracket < len(value) && (value[bracket] == '!' || value[bracket] == '^') {
				bracket++
			}
		case '{':
			depth++
		case '}':
			depth = max(depth-1, 0)
		case ',':
			if depth == 0 {
				items = append(items, value[start:i])
				start = i + 1
			}
		}
	}
	return append(items, value[start:])
}

type globRule struct {
	pattern  *regexp.Regexp
	negative bool
}
type searchGlobs struct {
	rules    []globRule
	positive bool
}

// The last matching rule wins. Negative-only filters begin with all files.
func (g *searchGlobs) MatchString(path string) bool {
	composed := norm.NFC.String(path)
	for i := len(g.rules) - 1; i >= 0; i-- {
		rule := g.rules[i]
		if rule.pattern.MatchString(path) || composed != path && rule.pattern.MatchString(composed) {
			return !rule.negative
		}
	}
	return !g.positive
}

func searchPathPattern(value string) (*searchGlobs, error) {
	if !utf8.ValidString(value) || len(value) > MaxSearchQueryBytes {
		return nil, errors.New("文件筛选条件过长")
	}
	var filters searchGlobs
	for _, raw := range splitSearchGlobs(value) {
		item := strings.TrimSpace(raw)
		if item == "" {
			continue
		}
		negative := strings.HasPrefix(item, "!")
		if negative {
			item = item[1:]
		} else {
			filters.positive = true
		}
		if !strings.Contains(item, "[") {
			item = norm.NFC.String(item)
		}
		pattern, err := compileSearchGlob(item)
		if err != nil {
			return nil, errors.New("文件筛选条件无效，请检查括号和范围")
		}
		filters.rules = append(filters.rules, globRule{pattern, negative})
	}
	if len(filters.rules) == 0 {
		return nil, nil
	}
	return &filters, nil
}

func compileSearchGlob(item string) (*regexp.Regexp, error) {
	var b strings.Builder
	b.WriteString("(?s)^")
	rooted := strings.HasPrefix(item, "/") || strings.HasPrefix(item, "./")
	for strings.HasPrefix(item, "./") {
		item = strings.TrimLeft(item[2:], "/")
	}
	directory := strings.HasSuffix(item, "/")
	item = strings.Trim(item, "/")
	if item == "" {
		return regexp.Compile("^$")
	}
	if !rooted && !strings.Contains(item, "/") {
		b.WriteString("(?:.*/)?")
	}
	depth := 0
	for len(item) > 0 {
		switch {
		case item[0] == '\\' && len(item) > 1:
			_, width := utf8.DecodeRuneInString(item[1:])
			b.WriteString(regexp.QuoteMeta(item[1 : 1+width]))
			item = item[1+width:]
		case strings.HasPrefix(item, "**/"):
			b.WriteString("(?:.*/)?")
			item = item[3:]
		case strings.HasPrefix(item, "**"):
			b.WriteString(".*")
			item = item[2:]
		case item[0] == '*':
			b.WriteString("[^/]*")
			item = item[1:]
		case item[0] == '?':
			b.WriteString("[^/]")
			item = item[1:]
		case item[0] == '{':
			depth++
			b.WriteString("(?:")
			item = item[1:]
		case item[0] == '}' && depth > 0:
			depth--
			b.WriteByte(')')
			item = item[1:]
		case item[0] == ',' && depth > 0:
			b.WriteByte('|')
			item = item[1:]
		case item[0] == '[':
			b.WriteByte('[')
			item = item[1:]
			if strings.HasPrefix(item, "!") || strings.HasPrefix(item, "^") {
				b.WriteString("^/")
				item = item[1:]
			}
			if strings.HasPrefix(item, "]") {
				b.WriteString("\\]")
				item = item[1:]
			}
			stop := strings.IndexByte(item, ']')
			if stop < 0 || strings.Contains(item[:stop], "/") {
				return nil, errors.New("无效的字符组")
			}
			b.WriteString(strings.ReplaceAll(item[:stop], "\\", "\\\\"))
			b.WriteByte(']')
			item = item[stop+1:]
		default:
			_, width := utf8.DecodeRuneInString(item)
			b.WriteString(regexp.QuoteMeta(item[:width]))
			item = item[width:]
		}
	}
	if directory {
		b.WriteString("/.*$")
	} else {
		b.WriteString("(?:/.*)?$")
	}
	return regexp.Compile(b.String())
}

func (m workspaceTextMatcher) accepts(path string) bool {
	return (m.include == nil || m.include.MatchString(path)) && (m.exclude == nil || !m.exclude.MatchString(path))
}

func searchWord(r rune) bool {
	return r == '_' || unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsMark(r)
}

func (m workspaceTextMatcher) acceptsMatch(line string, start, end int) bool {
	if start == end {
		return false
	}
	if !m.wholeWord {
		return true
	}
	before, _ := utf8.DecodeLastRuneInString(line[:start])
	after, _ := utf8.DecodeRuneInString(line[end:])
	return !searchWord(before) && !searchWord(after)
}

// Go matches byte ranges; the workspace textarea and JS strings use UTF-16.
func searchUnits(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

// Keep the hit in view even on very long lines. Avoid allocating the entire
// prefix for each match, and don't split a Unicode code point at either edge.
func hitPreview(text string, start, end, limit int) (preview string, offset, length int) {
	left := start
	for i := 0; i < 12 && left > 0; i++ {
		_, n := utf8.DecodeLastRuneInString(text[:left])
		left -= n
	}
	prefix := strings.TrimLeftFunc(text[left:start], unicode.IsSpace)
	if left > 0 {
		prefix = "…" + prefix
	}
	body := truncateSearchText(text[start:], limit-utf8.RuneCountInString(prefix))
	visibleEnd := min(end, start+len(body))
	if len(body) < len(text)-start {
		body += "…"
	}
	return prefix + body, searchUnits(prefix), searchUnits(text[start:visibleEnd])
}

func truncateSearchText(text string, maxRunes int) string {
	for i := range text {
		if maxRunes == 0 {
			return text[:i]
		}
		maxRunes--
	}
	return text
}
