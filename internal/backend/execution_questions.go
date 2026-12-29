package backend

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf16"
)

type ExecutionCardSpec struct {
	Kind      string   `json:"kind"`
	Title     string   `json:"title"`
	Options   []string `json:"options,omitempty"`
	Multiple  bool     `json:"multiple,omitempty"`
	AllowText bool     `json:"allowText,omitempty"`
	Skippable bool     `json:"skippable,omitempty"`
	People    []string `json:"people,omitempty"`
	Fields    []string `json:"fields,omitempty"`
	AllowEdit bool     `json:"allowEdit,omitempty"`
	Anonymous bool     `json:"anonymous,omitempty"`
	Deadline  int64    `json:"deadline,omitempty"`
}

type ExecutionAnswer struct {
	Person   string   `json:"person"`
	Proxy    bool     `json:"proxy,omitempty"`
	Selected []string `json:"selected,omitempty"`
	Text     string   `json:"text,omitempty"`
	Values   []string `json:"values,omitempty"`
	At       int64    `json:"at"`
}

var errCardStale = errors.New("这张卡片已更新或关闭，请查看最新消息")

func validCardText(s string, limit int) bool {
	return strings.TrimSpace(s) != "" && !strings.ContainsRune(s, 0) && len(utf16.Encode([]rune(s))) <= limit
}

func cardLabels(items []string, maxCount, limit int) error {
	if len(items) > maxCount {
		return fmt.Errorf("最多允许 %d 项", maxCount)
	}
	for i, s := range items {
		s = strings.TrimSpace(s)
		if !validCardText(s, limit) || strings.ContainsAny(s, "\r\n") || slices.Contains(items[:i], s) {
			return errors.New("选项、姓名或字段不能为空、重复或过长")
		}
		items[i] = s
	}
	return nil
}

func (s *ExecutionCardSpec) validate() error {
	s.Title = strings.TrimSpace(s.Title)
	if !slices.Contains([]string{"question", "form", "collect", "follow"}, s.Kind) || !validCardText(s.Title, 240) {
		return errors.New("请填写有效的卡片类型和标题")
	}
	if err := cardLabels(s.Options, 12, 120); err != nil {
		return err
	}
	if err := cardLabels(s.Fields, 8, 120); err != nil {
		return err
	}
	if err := cardLabels(s.People, 32, 40); err != nil {
		return err
	}
	if slices.Contains(s.People, "anyone") {
		if len(s.People) > 1 {
			return errors.New("不限定答复人时请勿同时指定姓名")
		}
		s.People = nil
	}
	if s.Kind == "follow" {
		*s = ExecutionCardSpec{Kind: s.Kind, Title: s.Title, People: s.People}
		return nil
	}
	if s.Kind != "collect" {
		s.Anonymous = false
		s.AllowEdit = false
		s.Deadline = 0
	}
	if s.Kind == "question" {
		s.Fields = nil
	}
	if len(s.Options) == 0 && len(s.Fields) == 0 {
		s.AllowText = true
	}
	if len(s.Options) < 2 {
		s.Multiple = false
	}
	if s.Deadline != 0 && s.Deadline <= time.Now().UnixMilli() {
		return errors.New("截止时间需要晚于现在")
	}

	return nil
}

func (s ExecutionCardSpec) answer(in ExecutionAnswer, skip bool) (ExecutionAnswer, error) {
	in.At = time.Now().UnixMilli()
	in.Text = strings.TrimSpace(in.Text)
	in.Person = strings.TrimSpace(in.Person)
	if in.Person == "" {
		in.Person = "我"
	}
	if len(s.People) > 0 && !slices.Contains(s.People, in.Person) || !validCardText(in.Person, 40) || strings.ContainsAny(in.Person, "\r\n") || in.Person != "我" && !in.Proxy {
		return in, errors.New("请核对答复人，代为填写时需先确认署名")
	}
	if len(s.People) == 0 && s.Kind != "collect" && in.Person != "我" {
		return in, errors.New("请由发起人本人作答")
	}
	in.Proxy = in.Person != "我"
	if skip {
		if !s.Skippable || s.Kind == "collect" {
			return in, errors.New("当前问题不能跳过")
		}
		return ExecutionAnswer{Person: in.Person, Proxy: in.Proxy, At: in.At}, nil
	}
	if len(in.Selected) > len(s.Options) || !s.Multiple && len(in.Selected) > 1 || len(in.Values) != len(s.Fields) {
		return in, errors.New("请核对所选项和必填字段")
	}
	for i, v := range in.Selected {
		if !slices.Contains(s.Options, v) || slices.Contains(in.Selected[:i], v) {
			return in, errors.New("选项不存在或重复")
		}
	}
	for i, v := range in.Values {
		if !validCardText(v, 500) {
			return in, errors.New("请填写每个问题，每项最多 500 字")
		}
		in.Values[i] = strings.TrimSpace(v)
	}
	if in.Text != "" && (!s.AllowText || !validCardText(in.Text, 950)) {
		return in, errors.New("当前卡片不允许补充文字或已超出 950 字")
	}
	if len(in.Selected) == 0 && in.Text == "" && (len(s.Options) > 0 || len(s.Fields) == 0) {
		return in, errors.New("请选择选项或填写回答")
	}
	return in, nil
}

func (a ExecutionAnswer) describe(s ExecutionCardSpec) string {
	var lines []string
	if len(a.Selected) > 0 {
		lines = append(lines, strings.Join(a.Selected, "、"))
	}
	for i, v := range a.Values {
		lines = append(lines, s.Fields[i]+" · "+v)
	}
	if a.Text != "" {
		lines = append(lines, a.Text)
	}
	text := strings.Join(lines, "\n")
	if a.Proxy && !s.Anonymous {
		text = "我代「" + a.Person + "」填写 · " + text
	}
	return text
}

// Each action re-reads the local card and binds it to the original topic,
// speaker and revision. A dialog from another window cannot win twice.
