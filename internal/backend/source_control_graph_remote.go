package backend

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

const deleteRemoteBranches = "remote-branches-delete"
const forceDeleteRemoteBranches = "remote-branches-force-delete"

func isRemoteDeletion(action string) bool {
	return action == deleteRemoteBranches || action == forceDeleteRemoteBranches
}

func prepareRemoteDeletion(ctx context.Context, path string, req GitGraphAction) (string, string, error) {
	raw, err := Git(ctx, path, "remote")
	if err != nil {
		return "", "", errRemoteChanged
	}
	targets := remotePlan{remotes: strings.Split(raw, "\n")}
	config, id, err := gitRemoteConfig(ctx, path, req.Branch)
	if err != nil {
		return "", "", err
	}
	remote := ""
	wanted := map[string]string{}
	for _, ref := range req.Branches {
		r, name := remoteBranchParts(ref.ID, targets.remotes)
		if len(ref.ID) > 1024 || !validHistoryRef("refs/heads/"+name) || !validHistoryRef(ref.ID) || !targets.safeTarget(r, name) || ref.Name != historyRefName(ref.ID) || !validHistoryObject(ref.Revision) || wanted[ref.ID] != "" {
			return "", "", errors.New("请选择有效且不重复的远程分支")
		}
		if remote != "" && r != remote {
			return "", "", errors.New("请按远程仓库分别删除分支")
		}
		remote = r
		if name == "main" || name == "master" || !req.Detached && (name == req.Branch || config["branch."+req.Branch+".remote"] == r && config["branch."+req.Branch+".merge"] == "refs/heads/"+name) {
			return "", "", fmt.Errorf("不能删除主分支或当前分支的远程目标 %s", ref.Name)
		}
		wanted[ref.ID] = ref.Revision
	}
	// Do not guess a destination for custom ref mappings or fan-out pushes.
	fetch, e := Git(ctx, path, "config", "--get-all", "remote."+remote+".fetch")
	url, e1 := Git(ctx, path, "remote", "get-url", "--all", "--", remote)
	push, e2 := Git(ctx, path, "remote", "get-url", "--push", "--all", "--", remote)
	if e != nil || e1 != nil || e2 != nil || url == "" || url != push || strings.ContainsAny(url, "\r\n") || configEnabled(config["remote."+remote+".mirror"]) || strings.TrimPrefix(fetch, "+") != "refs/heads/*:refs/remotes/"+remote+"/*" {
		return "", "", errors.New("远程地址或跟踪映射不明确，无法安全删除")
	}
	// Force only relaxes ancestry. Both modes pin the full tracking ref and object ID.
	args := []string{"for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)%00%(objecttype)"}
	if req.Action != forceDeleteRemoteBranches {
		args = append(args, "--merged="+req.Head)
	}
	refs, err := gitBounded(ctx, path, 16<<20, append(args, "refs/remotes/"+remote+"/")...)
	if err != nil {
		return "", "", errors.New("无法检查远程分支合并状态")
	}
	for line := range strings.SplitSeq(refs, "\n") {
		fields := strings.Split(line, "\x00")
		if len(fields) == 4 && fields[3] == "commit" && fields[2] == "" && wanted[fields[0]] == fields[1] {
			delete(wanted, fields[0])
		}
	}
	for _, ref := range req.Branches {
		if wanted[ref.ID] != "" {
			if req.Action != forceDeleteRemoteBranches {
				if tip, e := Git(ctx, path, "show-ref", "--verify", "--hash", ref.ID); e == nil && tip == ref.Revision {
					return "", "", fmt.Errorf("%s 尚未合入当前 HEAD", ref.Name)
				}
			}
			return "", "", fmt.Errorf("%s 跟踪分支已变化或不可用，请抓取后重新选择", ref.Name)
		}
	}
	return remote, id, nil
}

func (p *ProjectStore) deleteRemoteBranches(ctx context.Context, plan graphPlan) (GitActionResult, error) {
	req, path, remote := plan.request, plan.path, plan.remote
	args := []string{"ls-remote", "--symref", "--", remote, "HEAD"}
	push := []string{"push", "--no-follow-tags", "--recurse-submodules=no"}
	if len(req.Branches) > 1 {
		push = append(push, "--atomic")
	}
	var specs []string
	for _, ref := range req.Branches {
		dest := "refs/heads/" + strings.TrimPrefix(ref.Name, remote+"/")
		args = append(args, dest)
		push = append(push, "--force-with-lease="+dest+":"+ref.Revision)
		specs = append(specs, ":"+dest)
	}
	advertised, err := gitBounded(ctx, path, 4<<20, args...)
	if err != nil {
		return GitActionResult{}, errors.New("无法读取远程分支，请检查连接及权限")
	}
	tips := map[string]string{}
	for line := range strings.SplitSeq(advertised, "\n") {
		value, key, ok := strings.Cut(line, "\t")
		if ok && key == "HEAD" && strings.HasPrefix(value, "ref: refs/heads/") {
			tips["default"] = strings.TrimPrefix(value, "ref: ")
		}
		if ok && validHistoryObject(value) {
			tips[key] = value
		}
	}
	if tips["default"] == "" {
		return GitActionResult{}, errors.New("无法确认服务器默认分支，已取消删除")
	}
	for i, ref := range req.Branches {
		dest := specs[i][1:]
		if dest == tips["default"] {
			return GitActionResult{}, fmt.Errorf("不能删除远程默认分支 %s", ref.Name)
		}
		if tips[dest] != ref.Revision {
			return GitActionResult{}, fmt.Errorf("远程分支 %s 已变化或不存在，请抓取后重试", ref.Name)
		}
	}
	// Recheck local state after the network round trip. Each lease also guards
	// against a concurrent push between ls-remote and the server's ref update.
	p.Mu.Lock()
	p.remotePath = ""
	err = p.checkGraphPlan(ctx, plan)
	p.remotePath = path
	p.Mu.Unlock()
	if err != nil {
		return GitActionResult{}, err
	}
	push = append(push, "--", remote)
	if err = remoteCommand(ctx, path, append(push, specs...)...); err != nil {
		if len(req.Branches) > 1 {
			return GitActionResult{}, errors.New("远程批量删除未确认，请抓取后检查分支状态、权限及服务器的原子推送支持")
		}
		return GitActionResult{}, errors.New("远程删除未确认，请抓取后检查分支状态及删除权限")
	}
	p.Mu.Lock()
	defer p.Mu.Unlock()
	return GitActionResult{Workspace: p.snapshot(ctx), Outcome: "landed", Message: "已完成 · " + plan.preview.Summary}, nil
}
