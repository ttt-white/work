package plugins

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/mod/semver"
	"ttjl/work/internal/plugins/protocol"
)

const Official = "https://github.com/stablyai/orca-plugins.git"
const Community = "https://github.com/stablyai/orca-community-plugins.git"
const IsolationRequired = "需要独立隔离窗口，当前平台尚未通过隔离验证"

// Match the old GitHub presets across HTTPS, SSH and optional .git suffixes.
// This only identifies legacy update sources, never a trusted publisher.
func IsOrcaCatalog(raw string) bool {
	if raw == "" {
		return false
	}
	u, err := repository(strings.TrimRight(raw, "/"))
	if err != nil || !strings.EqualFold(u.Hostname(), "github.com") {
		return false
	}
	path := strings.TrimSuffix(strings.ToLower(u.Path), ".git")
	return path == "/stablyai/orca-plugins" || path == "/stablyai/orca-community-plugins"
}

type Source struct {
	Kind    string `json:"kind"`
	URL     string `json:"url"`
	Ref     string `json:"ref"`
	Path    string `json:"path"`
	Commit  string `json:"commit"`
	Catalog string `json:"catalog"`
}

func (s Source) Same(other Source) bool { s.Commit = ""; other.Commit = ""; return s == other }

type Release struct {
	Manifest Manifest `json:"manifest"`
	Source   Source   `json:"source"`
}
type catalogFile struct {
	Name           string
	CatalogVersion *int
	Plugins        []struct {
		ID, Description string
		Categories      []string
		Source          Source
		Releases        []json.RawMessage
	}
}
type catalogVersion struct {
	PluginAPI                                                           *int
	Version, Commit, ContentHash, Execution, MinimumWork, Name, License string
	UpdatedAt, Changelog                                                string
	FileTypes                                                           []string
	ThemePreview                                                        []ThemePreview
	RequiresIsolation                                                   bool
	Contributes                                                         []CatalogContribution
	Capabilities                                                        []string
	Images                                                              struct {
		Cover       *Image
		Screenshots []Image
	}
}

// Display-only catalog data never supplies executable contributions or permissions.
type CatalogListing struct {
	Name         string                `json:"name"`
	Categories   []string              `json:"categories"`
	FileTypes    []string              `json:"fileTypes"`
	Contributes  []CatalogContribution `json:"contributes"`
	ThemePreview []ThemePreview        `json:"themePreview"`
	UpdatedAt    string                `json:"updatedAt"`
	ReleaseNotes string                `json:"releaseNotes"`
	AddedAt      int64                 `json:"addedAt"`
}
type CatalogContribution struct {
	Kind   string `json:"kind"`
	Name   string `json:"name"`
	Detail string `json:"detail"`
	Icon   string `json:"icon,omitempty"`
}
type ThemePreview struct {
	Label      string `json:"label"`
	Base       string `json:"base"`
	Background string `json:"background"`
	Foreground string `json:"foreground"`
	Accent     string `json:"accent"`
	Surface    string `json:"surface"`
}

func ValidateCatalog(url, ref string) error {
	if IsOrcaCatalog(url) {
		return errors.New("请使用包含 work-catalog.json 的 Work 插件目录")
	}
	return (Source{Kind: "catalog", URL: url, Ref: ref}).validateGit()
}
func ParseCatalog(data []byte, url, ref string) ([]Release, error) {
	var file catalogFile
	if ValidateCatalog(url, ref) != nil || len(data) > 8<<20 || !utf8.Valid(data) || json.Unmarshal(data, &file) != nil || !protocol.Matches(file.CatalogVersion) || file.Plugins == nil || len(file.Plugins) > 2000 {
		return nil, fmt.Errorf("需要有效的 work-catalog.json v%d 目录", protocol.Number())
	}
	out := []Release{}
	seen := map[string]bool{}
	for _, p := range file.Plugins {
		s := p.Source
		s.Catalog = url
		if !validKey(p.ID) || s.Kind != "git" || s.validateGit() != nil || !strings.HasPrefix(p.ID, s.Owner()+".") || strings.HasPrefix(p.ID, "work.") || strings.HasPrefix(p.ID, "chat.") {
			continue
		}
		if reserved(p.ID) {
			continue
		}
		s.Kind = "catalog"
		start, added := len(out), int64(0)
		categories := []string{}
		for _, category := range p.Categories[:min(32, len(p.Categories))] {
			if validID(category) && category != "official" {
				add(&categories, category)
			}
		}
		for _, row := range p.Releases[:min(len(p.Releases), 32)] {
			var r catalogVersion
			if json.Unmarshal(row, &r) != nil {
				continue
			}
			if _, known := profiles[r.Execution]; !known || !validVersion(r.Version) || !commitPattern.MatchString(r.Commit) || !digestPattern.MatchString(r.ContentHash) || !protocol.Matches(r.PluginAPI) || seen[p.ID+"@"+r.Version] {
				continue
			}
			if r.Name == "" {
				r.Name = p.ID
			}
			if !validTitle(r.Name) {
				continue
			}
			m := Manifest{Key: p.ID, Name: r.Name, Hash: r.ContentHash, Description: p.Description, Version: r.Version, Engine: ">=" + r.MinimumWork, Execution: r.Execution, License: r.License, Kinds: []string{}, Items: []Contribution{}, Problems: []string{}, Images: []Image{}, Tasks: []TaskCommand{}, Capabilities: append([]string{}, r.Capabilities...)}
			m.PluginAPI = *r.PluginAPI
			if m.CheckRuntime() != nil || len(r.Contributes) > 512 || len(r.ThemePreview) > 64 || len(r.FileTypes) > 256 || len(p.Description) > 16384 {
				continue
			}
			if utf8.RuneCountInString(r.Changelog) > 2000 {
				r.Changelog = ""
			}
			listing := &CatalogListing{Categories: categories, FileTypes: append([]string{}, r.FileTypes...), Contributes: append([]CatalogContribution{}, r.Contributes...), ThemePreview: append([]ThemePreview{}, r.ThemePreview...), UpdatedAt: r.UpdatedAt, ReleaseNotes: r.Changelog}
			if validTitle(file.Name) {
				listing.Name = file.Name
			}
			m.Listing = listing
			date, err := time.Parse(time.RFC3339, r.UpdatedAt)
			if err != nil {
				date, err = time.Parse(time.DateOnly, r.UpdatedAt)
			}
			if err == nil && date.UnixMilli() > 0 && (added == 0 || date.UnixMilli() < added) {
				added = date.UnixMilli()
			}
			for i, c := range r.Contributes {
				if c.Kind == "previewProviders" && r.Execution != "sandboxed-ui" {
					add(&m.Problems, previewSandboxRequired)
				}
				// Catalogs can name a bundled panel icon, never a URL or file.
				if c.Kind != "panels" || !validID(c.Icon) {
					listing.Contributes[i].Icon = ""
				}
				// These top-level manifest entries may also appear in catalog summaries.
				if slices.Contains([]string{"leftSidebar", "automationActions", "queries", "botQueries", "mcpServers"}, c.Kind) {
					add(&m.Kinds, c.Kind)
				} else {
					m.addKind(c.Kind)
				}
			}
			if r.Execution == "trusted-worker" {
				m.addKind("worker")
			}
			if r.RequiresIsolation {
				m.RequiresIsolation = true
				add(&m.Problems, IsolationRequired)
			}
			if r.Images.Cover != nil && safePath(r.Images.Cover.Path) && digestPattern.MatchString(r.Images.Cover.SHA256) {
				m.HasCover = true
				r.Images.Screenshots = append([]Image{*r.Images.Cover}, r.Images.Screenshots...)
			}
			for _, img := range r.Images.Screenshots {
				if safePath(img.Path) && digestPattern.MatchString(img.SHA256) && len(m.Images) < 12 {
					m.Images = append(m.Images, img)
				}
			}
			seen[p.ID+"@"+r.Version] = true
			s.Commit = r.Commit
			out = append(out, Release{m, s})
		}
		for _, row := range out[start:] {
			row.Manifest.Listing.AddedAt = added
		}
	}
	if len(out) == 0 && len(file.Plugins) > 0 {
		return nil, fmt.Errorf("目录中没有可校验的发布版本：%w", ErrUnsupportedManifest)
	}
	return out, nil
}
func reserved(key string) bool {
	owner, id, _ := strings.Cut(key, ".")
	return strings.HasPrefix(owner, "orca") || strings.HasPrefix(id, "orca-") || slices.Contains([]string{"work", "chat", "stablyai", "official", "anthropic", "openai", "github"}, owner)
}
func (r Release) NewerThan(old Release) bool {
	if old.Manifest.Key != r.Manifest.Key || r.Manifest.Hash == old.Manifest.Hash || len(r.Manifest.Problems) > 0 {
		return false
	}
	if !r.Source.Same(old.Source) {
		return false
	}
	return r.Source.Kind != "catalog" || semver.Compare("v"+r.Manifest.Version, "v"+old.Manifest.Version) > 0
}

// A catalog install always uses the host's cached pin. A free-form Git install
// resolves its ref exactly once, before the review dialog is shown.
func Inspect(ctx context.Context, s Source, pin *Release) (Release, *Tree, error) {
	var t *Tree
	var err error
	var owner string
	switch s.Kind {
	case "folder", "development":
		if !filepath.IsAbs(s.Path) {
			return Release{}, nil, errors.New("请选择本机插件目录")
		}
		s = Source{Kind: s.Kind, Path: filepath.Clean(s.Path)}
		owner = "local"
		t, err = ReadTree(s.Path, s.Kind == "development")
	case "git", "catalog":
		if s.Kind == "catalog" && (pin == nil || pin.Source != s) || s.Kind == "git" && s.Catalog != "" {
			return Release{}, nil, errors.New("未找到对应的目录版本")
		}
		t, s.Commit, err = gitTree(ctx, s)
		owner = s.Owner()
	default:
		return Release{}, nil, errors.New("插件来源无效")
	}
	if err != nil {
		return Release{}, nil, err
	}
	m, err := Parse(t, owner)
	if err != nil {
		return Release{}, nil, err
	}
	if (s.Kind == "git" || s.Kind == "catalog") && reserved(m.Key) {
		return Release{}, nil, errors.New("不能从外部来源安装使用保留标识的插件")
	}
	if pin != nil && (pin.Manifest.Key != m.Key || pin.Manifest.Hash != m.Hash || pin.Manifest.Version != m.Version || pin.Manifest.Execution != m.Execution) {
		return Release{}, nil, fmt.Errorf("%s 的插件标识、版本、执行类型或内容哈希与发布记录不符", pin.Manifest.Key)
	}
	return Release{m, s}, t, nil
}

// Validate a saved install from its own bytes. Persisted metadata never
// authorizes capabilities or supplies file paths on its own.
func (r Release) Verify(root string) (Release, *Tree, error) {
	if !digestPattern.MatchString(r.Manifest.Hash) || !validKey(r.Manifest.Key) {
		return Release{}, nil, errors.New("插件版本记录无效")
	}
	t, err := ReadTree(filepath.Join(root, r.Manifest.Hash), false)
	if err != nil {
		return Release{}, nil, err
	}
	if _, old := t.Files["orca-plugin.json"]; old {
		return Release{}, nil, ErrUnsupportedManifest
	}
	if t.Hash != r.Manifest.Hash {
		return Release{}, nil, errors.New("插件文件已更改，内容哈希校验失败")
	}
	owner, _, _ := strings.Cut(r.Manifest.Key, ".")
	m, err := Parse(t, owner)
	if err != nil {
		return Release{}, nil, err
	}
	if m.Key != r.Manifest.Key || m.Version != r.Manifest.Version {
		return Release{}, nil, errors.New("插件身份或版本不匹配")
	}
	return Release{m, r.Source}, t, nil
}
