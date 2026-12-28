package backend

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

type GitGraphStep struct {
	Hash    string `json:"hash"`
	Action  string `json:"action"`
	Message string `json:"message"`
}
type GitGraphAction struct {
	Action     string          `json:"action"`
	Head       string          `json:"head"`
	Branch     string          `json:"branch"`
	Detached   bool            `json:"detached"`
	Hash       string          `json:"hash"`
	Name       string          `json:"name"`
	Ref        string          `json:"ref"`
	Message    string          `json:"message"`
	Repository string          `json:"repository"`
	Branches   []GitHistoryRef `json:"branches,omitempty"`
	Steps      []GitGraphStep  `json:"steps"`
}
type GitGraphPreview struct {
	Token    string   `json:"token"`
	Summary  string   `json:"summary"`
	Details  []string `json:"details"`
	Recovery string   `json:"recovery"`
}
type graphPlan struct {
	path, identity, remote string
	request                GitGraphAction
	preview                GitGraphPreview
	created                time.Time
}

var errGraphChanged = errors.New("工作树、分支、提交或操作对象已变化，请重新预览")

func (s *AppService) PreviewGitGraphAction(ctx context.Context, path string, req GitGraphAction) (GitGraphPreview, error) {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	id := workspaceWindowID(ctx)
	delete(p.graphPlans, id)
	if len(req.Branches) > 100 || (req.Action == "branches-delete" || isRemoteDeletion(req.Action)) != (len(req.Branches) > 0) {
		return GitGraphPreview{}, errors.New("请选择 1 至 100 个分支")
	}
	req.Branches = slices.Clone(req.Branches)
	if len(req.Steps) > 50 || len(req.Message) > 65536 || len(req.Ref)+len(req.Name)+len(req.Action)+len(req.Repository) > 16384 || strings.ContainsRune(req.Message, 0) {
		return GitGraphPreview{}, errors.New("操作内容过长或无效")
	}
	n := 0
	for _, step := range req.Steps {
		n += len(step.Message)
		if n > 1<<20 || !validHistoryObject(step.Hash) || strings.ContainsRune(step.Message, 0) || len(step.Action) > 32 {
			return GitGraphPreview{}, errors.New("提交步骤过长或无效")
		}
	}
	req.Steps = slices.Clone(req.Steps)
	plan := graphPlan{path: path, request: req, created: time.Now(), preview: GitGraphPreview{Token: rand.Text(), Details: []string{}}}
	if err := p.prepareGraphPlan(ctx, &plan); err != nil {
		return GitGraphPreview{}, err
	}
	if p.graphPlans == nil {
		p.graphPlans = map[int]graphPlan{}
	}
	for key, prior := range p.graphPlans {
		if time.Since(prior.created) > 5*time.Minute {
			delete(p.graphPlans, key)
		}
	}
	if len(p.graphPlans) >= 64 {
		return GitGraphPreview{}, errors.New("待确认的操作过多，请稍后再试")
	}
	p.graphPlans[id] = plan
	return plan.preview, nil
}

func (p *ProjectStore) prepareGraphPlan(ctx context.Context, plan *graphPlan) error {
	path, req, view := plan.path, plan.request, &plan.preview
	if err := p.checkOperation(ctx, path); err != nil {
		return err
	}
	if !validHistoryObject(req.Head) || req.Branch == "" {
		return errGraphChanged
	}
	if op, err := ReadGitOperation(ctx, path); err != nil {
		return err
	} else if op != nil {
		return errors.New("请先完成或中止正在进行的 Git 操作")
	}
	dir, err := Git(ctx, path, "rev-parse", "--absolute-git-dir")
	if err != nil {
		return errGraphChanged
	}
	before, err := Git(ctx, path, "rev-parse", "--verify", "HEAD")
	branch, detached := CurrentBranch(ctx, path)
	if err != nil || before != req.Head || branch != req.Branch || detached != req.Detached {
		return errGraphChanged
	}
	head, err := os.Lstat(filepath.Join(dir, "HEAD"))
	if err != nil || !head.Mode().IsRegular() {
		return errGraphChanged
	}
	digest := sha256.New()
	fmt.Fprintln(digest, dir, branch, before, versionWithID(head, pathFileID(head, dir, "HEAD")), p.selectionRevision[workspaceWindowID(ctx)])
	bisect, err := graphBisectStatus(ctx, path)
	if err != nil {
		return err
	}
	if bisect.Active && (!strings.HasPrefix(req.Action, "bisect-") || req.Action == "bisect-start" || bisect.Current == "") {
		return errors.New("请先结束正在进行的二分定位")
	}
	fmt.Fprintln(digest, bisect.Current, bisect.Log)
	if req.Hash != "" {
		if err := commitObject(ctx, path, req.Hash); err != nil {
			return err
		}
	}
	if req.Hash == "" && req.Action != "stash-push" && req.Action != "pick-many" && req.Action != "branches-delete" && !isRemoteDeletion(req.Action) {
		return errors.New("请选择一个提交")
	}
	clean := false
	if req.Action == "rebase" || req.Action == "rebase-edit" || req.Action == "merge" || req.Action == "pick-many" {
		if detached {
			return errors.New("请先切换到本地分支")
		}
		clean = true
		view.Recovery = "work-recovery/" + before[:8] + "-" + strings.ToLower(view.Token[:8])
	}
	validateBranch := func() error {
		if req.Name == "@" || !validHistoryRef("refs/heads/"+req.Name) || validateWorktreeBranch(ctx, path, req.Name) != nil {
			return errors.New("新分支名无效")
		}
		if _, err := Git(ctx, path, "show-ref", "--verify", "--quiet", "refs/heads/"+req.Name); err == nil {
			return errors.New("分支已存在")
		}
		return nil
	}
	if req.Action == "branch-rename" || req.Action == "branch-delete" || req.Action == "merge" || req.Action == "rebase" {
		if !validHistoryRef(req.Ref) || strings.HasPrefix(req.Ref, "refs/tags/") || strings.HasPrefix(historyRefName(req.Ref), "-") || historyRefName(req.Ref) == "HEAD" {
			return errors.New("请指定有效分支")
		}
		if hash, err := graphRevision(ctx, path, req.Ref); err != nil || hash != req.Hash {
			return errGraphChanged
		}
		if _, err := Git(ctx, path, "symbolic-ref", "--quiet", req.Ref); err == nil {
			return errors.New("不支持符号引用")
		}
		if strings.HasPrefix(req.Action, "branch-") && !strings.HasPrefix(req.Ref, "refs/heads/") {
			return errors.New("只能管理本地分支")
		}
		if req.Action != "branch-rename" && req.Ref == "refs/heads/"+branch {
			return errors.New("请选择当前分支以外的分支")
		}
	}
	switch req.Action {
	case "tag":
		if strings.HasPrefix(req.Name, "-") || !validHistoryRef("refs/tags/"+req.Name) {
			return errors.New("标签名称无效")
		}
		if _, err := Git(ctx, path, "show-ref", "--verify", "--quiet", "refs/tags/"+req.Name); err == nil {
			return errors.New("此标签已存在")
		}
		view.Summary = "创建轻量标签 " + req.Name
		if strings.TrimSpace(req.Message) != "" {
			view.Summary = "创建附注标签 " + req.Name
			view.Details = append(view.Details, req.Message)
		}
	case "worktree":
		if err := validateBranch(); err != nil {
			return err
		}
		repo, err := gitCommonDir(ctx, req.Repository)
		here, err2 := gitCommonDir(ctx, path)
		if err != nil || err2 != nil || repo != here || !slices.Contains(p.Paths, req.Repository) {
			return errors.New("请从当前仓库创建工作树")
		}
		view.Summary = "从指定提交创建工作树和分支 " + req.Name
		view.Details = append(view.Details, req.Repository)
	case "recover-branch":
		if err := validateBranch(); err != nil {
			return err
		}
		view.Summary = "创建恢复分支 " + req.Name + "，保留当前检出状态"
	case "branch-rename":
		if err := validateBranch(); err != nil {
			return err
		}
		view.Summary = "重命名分支 " + historyRefName(req.Ref) + " → " + req.Name
	case deleteRemoteBranches, forceDeleteRemoteBranches:
		remote, configID, err := prepareRemoteDeletion(ctx, path, req)
		if err != nil {
			return err
		}
		fmt.Fprintln(digest, remote, configID)
		plan.remote = remote
		verb := "删除"
		if req.Action == forceDeleteRemoteBranches {
			verb = "强制删除"
		}
		view.Summary = fmt.Sprintf("从远程仓库 %s %s %d 个分支", remote, verb, len(req.Branches))
		for _, ref := range req.Branches {
			view.Details = append(view.Details, ref.Name+" · "+ref.Revision[:8])
		}
	case "branch-delete", "branches-delete":
		if err := prepareBranchDeletion(ctx, path, req, view); err != nil {
			return err
		}
	case "merge":
		view.Summary = "将 " + historyRefName(req.Ref) + " 合并到 " + branch
	case "rebase":
		view.Summary = "将 " + branch + " 变基到 " + historyRefName(req.Ref)
	case "pick-many", "rebase-edit":
		if len(req.Steps) == 0 {
			return errors.New("请先选择提交")
		}
		allowed := map[string]bool{}
		if req.Action == "rebase-edit" {
			original, err := graphRebaseRange(ctx, path, before, req.Hash)
			if err != nil {
				return err
			}
			for _, step := range original {
				allowed[step.Hash] = true
			}
			if len(original) != len(req.Steps) {
				return errors.New("变基范围已变化或缺少提交")
			}
			view.Summary = "交互式变基，将按以下顺序重写当前分支"
		} else {
			view.Summary = "按以下顺序拣选到 " + branch
		}
		seen := map[string]bool{}
		for i, step := range req.Steps {
			if seen[step.Hash] || req.Action == "rebase-edit" && !allowed[step.Hash] {
				return errors.New("提交重复或超出变基范围")
			}
			seen[step.Hash] = true
			fields, err := gitBounded(ctx, path, 1<<20, "show", "-s", "--no-show-signature", "--format=%P%x00%s", step.Hash, "--")
			parents, subject, ok := strings.Cut(fields, "\x00")
			if err != nil || !ok || strings.Contains(parents, " ") || commitObject(ctx, path, step.Hash) != nil {
				return errors.New("请选择非合并提交")
			}
			label := "保留"
			if req.Action == "pick-many" {
				label = "拣选"
			}
			if step.Action != "pick" {
				if req.Action != "rebase-edit" {
					return errors.New("拣选步骤无效")
				}
				switch step.Action {
				case "squash":
					if i == 0 {
						return errors.New("首个提交不能合并到上一条")
					}
					label = "合入上一条"
				case "reword":
					if strings.TrimSpace(step.Message) == "" {
						return errors.New("提交信息不能为空")
					}
					label = "改写信息"
					subject = step.Message
				default:
					return errors.New("不支持的变基操作")
				}
			}
			view.Details = append(view.Details, fmt.Sprintf("%d. %s %s %s", i+1, label, step.Hash[:8], strings.TrimSpace(subject)))
		}
	case "stash-push":
		changes, err := WorkspaceChanges(ctx, path)
		if err != nil {
			return err
		}
		w := Workspace{Path: path, Changes: changes, Branch: branch, Detached: detached}
		workspaceReview(ctx, &w)
		for _, change := range w.Changes {
			if change.Status == "untracked" {
				continue
			}
			if change.ReviewVersion == "" {
				return errReviewChanged
			}
			fmt.Fprintln(digest, change.ReviewVersion)
			view.Details = append(view.Details, change.Path)
		}
		if len(view.Details) == 0 {
			return errors.New("没有可储藏的已跟踪文件更改")
		}
		view.Summary = "储藏已跟踪文件的暂存和工作区更改，保留未跟踪文件"
		if req.Message != "" {
			view.Details = append(view.Details, req.Message)
		}
	case "stash-apply", "stash-drop":
		n, err := strconv.Atoi(strings.TrimSuffix(strings.TrimPrefix(req.Ref, "stash@{"), "}"))
		if err != nil || n < 0 || n > 1000000 || req.Ref != "stash@{"+strconv.Itoa(n)+"}" {
			return errors.New("储藏引用无效")
		}
		if id, err := Git(ctx, path, "rev-parse", "--verify", req.Ref); err != nil || id != req.Hash {
			return errGraphChanged
		}
		clean = req.Action == "stash-apply"
		if clean {
			view.Summary = "应用 " + req.Ref + " 并保留原储藏"
		} else {
			view.Summary = "删除储藏 " + req.Ref + "，此操作无法直接撤销"
		}
	case "bisect-start":
		if req.Hash == before {
			return errors.New("正常和异常提交不能相同")
		}
		if _, err := Git(ctx, path, "merge-base", "--is-ancestor", req.Hash, before); err != nil {
			return errors.New("请选择当前 HEAD 的祖先作为正常提交")
		}
		view.Summary = "以 HEAD 为异常提交、所选提交为正常提交开始二分定位，保持工作区不变"
	case "bisect-good", "bisect-bad", "bisect-skip", "bisect-reset":
		if !bisect.Active || bisect.Current != req.Hash || bisect.FirstBad != "" && req.Action != "bisect-reset" {
			return errGraphChanged
		}
		view.Summary = map[string]string{"bisect-good": "标记为正常", "bisect-bad": "标记为异常", "bisect-skip": "跳过本次检查", "bisect-reset": "结束二分定位"}[req.Action]
	default:
		return errors.New("不支持的图谱操作")
	}
	if clean {
		if status, err := Git(ctx, path, "status", "--porcelain", "--untracked-files=normal"); err != nil || status != "" {
			return errors.New("请先提交或储藏更改，确保工作区干净")
		}
	}
	if strings.HasPrefix(req.Action, "stash-") {
		tip, _ := Git(ctx, path, "rev-parse", "--verify", "refs/stash")
		fmt.Fprintln(digest, tip)
	}
	plan.identity = fmt.Sprintf("%x", digest.Sum(nil))
	return ctx.Err()
}
