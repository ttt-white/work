package backend

import (
	"context"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"time"
)

type remoteOwnerKey struct{}
type remoteWorkspace struct {
	id            int
	desktop       *remoteWorkspace
	ctx           context.Context
	cancel        context.CancelFunc
	mu            sync.Mutex
	launch        sync.Mutex
	terminals     map[string]*PTYSession
	turns         map[string]*remoteTurn
	deliveries    map[string]*remoteTurn
	continuations map[string]*remoteTurn // local desktop receivers only; never a remote catalogue
	chatSequence  uint64
	taskRevision  uint64
	taskChanged   chan struct{}
}
type remoteRouter struct {
	app     *AppService
	mu      sync.Mutex
	next    int
	owners  map[string]*remoteWorkspace
	methods map[string]any
}

var errRemoteUnsupported = errors.New("远程窗口不支持此操作，请在主机上进行")

// Network callers receive this context only after peer authentication. A
// remote WebView must use its pinned host and cannot operate the client's data.
func (s *AppService) workspaceServiceContext(ctx context.Context) bool {
	if w, ok := ctx.Value(remoteOwnerKey{}).(*remoteWorkspace); ok {
		return w.ctx.Err() == nil && workspaceWindowID(ctx) == w.id
	}
	return workspaceWindowID(ctx) >= 0 && (s.remote == nil || s.remote.window(ctx) == "")
}

func newRemoteRouter(s *AppService) *remoteRouter {
	acceptance := NewAcceptanceService(s)
	// Only these bound method values are callable across the network. In
	// particular, there is no generic method lookup, Secret access, local file
	// chooser, arbitrary window navigation or configuration of remote sharing.
	return &remoteRouter{app: s, next: -2, owners: map[string]*remoteWorkspace{}, methods: map[string]any{
		"workspace": s.Workspace, "workspaceDetails": s.WorkspaceDetails, "selectWorkspace": s.SelectWorkspace, "selectWorkspaceAtRef": s.SelectWorkspaceAtRef,
		"listWorktrees": s.ListWorktrees, "selectWorktree": s.SelectWorktree, "selectWorktreeAtBranch": s.SelectWorktreeAtBranch,
		"createWorkspaceWorktree": s.CreateWorkspaceWorktree, "createWorktree": s.CreateWorktree, "moveWorktrees": s.MoveWorktrees, "removeWorktree": s.RemoveWorktree,
		"workspaceColumns": s.WorkspaceColumns, "updateWorkspaceColumns": s.UpdateWorkspaceColumns, "preflightWorktrees": s.PreflightWorktrees, "inspectWorkspaceSpace": s.InspectWorkspaceSpace,
		"suggestWorktreeBranch": s.SuggestWorktreeBranch, "renameGeneratedBranch": s.RenameGeneratedBranch,
		"readEditorDocument": s.ReadEditorDocument, "readFile": s.ReadFile, "writeFile": s.WriteFile, "saveWorkspaceText": s.SaveWorkspaceText,
		"saveEditorText": s.SaveEditorText, "recoverEditorCopy": s.RecoverEditorCopy, "readRecoverySource": s.ReadRecoverySource,
		"readWorkspaceDragImage": s.ReadWorkspaceDragImage, "readWorkspaceDiff": s.ReadWorkspaceDiff, "listWorkspaceDirectory": s.ListWorkspaceDirectory,
		"listExplorerFiles": s.ListExplorerFiles, "filterExplorerFiles": s.FilterExplorerFiles, "editWorkspaceItem": s.EditWorkspaceItem,
		"saveWorkspaceDraftBeforeTrash": s.SaveWorkspaceDraftBeforeTrash, "searchWorkspaceText": s.SearchWorkspaceText, "searchWorkspaceContent": s.SearchWorkspaceContent,
		"reviewWorkspaceFolder": s.ReviewWorkspaceFolder, "addWorkspaceFolder": s.AddWorkspaceFolder, "resolveWorkspaceLink": s.ResolveWorkspaceLink, "listLinkedWorkspaceDirectory": s.ListLinkedWorkspaceDirectory,
		"markdownTemplates": s.MarkdownTemplates, "createMarkdown": s.CreateMarkdown, "finishBlankMarkdown": s.FinishBlankMarkdown,
		"readTranscriptImage": s.ReadTranscriptImage, "resolveConversationItem": s.ResolveConversationItem, "listConversationDirectory": s.ListConversationDirectory, "readConversationFile": s.ReadConversationFile,
		"switchBranch": s.SwitchBranch, "stageChange": s.StageChange, "stageAllChanges": s.StageAllChanges, "stageSelectedChanges": s.StageSelectedChanges,
		"reviewGitChanges": s.ReviewGitChanges, "applyGitChanges": s.ApplyGitChanges, "applyCommitAction": s.ApplyCommitAction, "commitChanges": s.CommitChanges,
		"commitFiles": s.CommitFiles, "checkGitRecovery": s.CheckGitRecovery, "recoverGitOperation": s.RecoverGitOperation, "fetchGitRefs": s.FetchGitRefs,
		"generateCommitMessage": s.GenerateCommitMessage, "validateCommitMessageRecipe": s.ValidateCommitMessageRecipe,
		"gitStashes": s.GitStashes, "gitReflog": s.GitReflog, "gitBisectStatus": s.GitBisectStatus, "gitTagDetails": s.GitTagDetails, "gitRebaseRange": s.GitRebaseRange,
		"previewGitGraphAction": s.PreviewGitGraphAction, "applyGitGraphAction": s.ApplyGitGraphAction,
		"searchGitHistory": s.SearchGitHistory, "locateGitCommit": s.LocateGitCommit, "compareGitCommits": s.CompareGitCommits, "readComparedFileDiff": s.ReadComparedFileDiff,
		"gitFileHistory": s.GitFileHistory, "gitCommitReferences": s.GitCommitReferences, "gitGraphSync": s.GitGraphSync,
		"gitHistory": s.GitHistory, "gitHistoryRefs": s.GitHistoryRefs, "gitRemoteStatus": s.GitRemoteStatus, "runGitRemote": s.RunGitRemote,
		"sourceControlComparison": s.SourceControlComparison, "sourceControlHistory": s.SourceControlHistory, "readRevisionDiff": s.ReadRevisionDiff,
		"readEditorBlame": s.ReadEditorBlame, "readEditorBase": s.ReadEditorBase, "readBranchDiff": s.ReadBranchDiff, "readCommitDiff": s.ReadCommitDiff, "readCommitFileDiff": s.ReadCommitFileDiff,
		"checkAgentCLIs": s.CheckAgentCLIs,
		"catalog":        s.Catalog, "slashCommands": s.SlashCommands, "mcpServers": s.McpServers, "sessionDetail": s.SessionDetail, "sessionHistory": s.SessionHistory, "sessionHistoryDepth": s.SessionHistoryDepth,
		"sessionProjectFolders": s.SessionProjectFolders, "sessionProjectGroups": s.SessionProjectGroups, "searchSessionContent": s.SearchSessionContent, "readSessionLog": s.ReadSessionLog,
		"terminalWrite": s.TerminalWrite, "terminalResize": s.TerminalResize, "terminalClose": s.TerminalClose, "terminalHasWork": s.TerminalHasWork,
		"terminalPorts": s.TerminalPorts, "workspacePorts": s.WorkspacePorts, "resolveTerminalFiles": s.ResolveTerminalFiles, "continueInTerminal": s.ContinueInTerminal,
		"desktopResources": s.DesktopResources, "endResourceSessions": s.EndResourceSessions, "resolveTurnApproval": s.ResolveTurnApproval,
		"notebookEnvironments": s.NotebookEnvironments, "startNotebookKernel": s.StartNotebookKernel, "runNotebookCell": s.RunNotebookCell, "interruptNotebookCell": s.InterruptNotebookCell, "stopNotebookKernel": s.StopNotebookKernel,
		"readOrchestrationSetup": s.ReadOrchestrationSetup, "listOrchestrations": s.ListOrchestrations, "readOrchestration": s.ReadOrchestration,
		"planOrchestration": s.PlanOrchestration, "startOrchestration": s.StartOrchestration, "cancelOrchestration": s.CancelOrchestration,
		"deleteOrchestration": s.DeleteOrchestration, "answerWorker": s.AnswerWorker, "setWorkerDisposition": s.SetWorkerDisposition,
		"saveOrchestrationPreferences": s.SaveOrchestrationPreferences, "installOrchestrationSkill": s.InstallOrchestrationSkill, "installWorkerGuide": s.InstallWorkerGuide,
		"orchestrationUpdates": s.OrchestrationUpdates, "orchestrationEvents": s.OrchestrationEvents, "resolveOrchestrationTask": s.ResolveOrchestrationTask,
		"guideOrchestration": s.GuideOrchestration, "sendOrchestrationMessage": s.SendOrchestrationMessage, "resolveOrchestrationGate": s.ResolveOrchestrationGate,
		"editOrchestrationTask": s.EditOrchestrationTask, "retryOrchestrationTask": s.RetryOrchestrationTask, "holdOrchestrationTask": s.HoldOrchestrationTask,
		"observeOrchestrationTerminal": s.ObserveOrchestrationTerminal, "sendOrchestrationKey": s.SendOrchestrationKey,
		"previewAutomationSchedule": s.PreviewAutomationSchedule, "previewAutomationSetup": s.PreviewAutomationSetup,
		"saveAutomation": s.SaveAutomation, "setAutomationEnabled": s.SetAutomationEnabled,
		"deleteAutomation": s.DeleteAutomation, "runAutomation": s.RunAutomation, "cancelAutomationRun": s.CancelAutomationRun,
		"claimAutomationTerminal": s.ClaimAutomationTerminal, "writeAutomationTerminal": s.WriteAutomationTerminal, "advanceAutomationTerminal": s.AdvanceAutomationTerminal,
		"acceptance.read": acceptance.Read, "acceptance.delivery": acceptance.Delivery, "acceptance.inbox": acceptance.Inbox,
		"acceptance.start": acceptance.Start, "acceptance.stop": acceptance.Stop, "acceptance.decide": acceptance.Decide, "acceptance.crossReview": acceptance.CrossReview,
		"readUsage": s.ReadUsage, "readUsageStats": s.ReadUsageStats, "refreshUsageSources": s.RefreshUsageSources, "automationMetrics": s.AutomationMetrics, "listAutomations": s.ListAutomations, "readAutomationRun": s.ReadAutomationRun,
	}}
}
func (r *remoteRouter) owner(request context.Context, peer string) *remoteWorkspace {
	r.mu.Lock()
	defer r.mu.Unlock()
	if request.Err() != nil {
		return nil
	}
	r.app.ensureRemoteControl(peer)
	if old := r.owners[peer]; old != nil {
		return old
	}
	id := r.next
	r.next--
	ctx, cancel := context.WithCancel(context.WithValue(context.Background(), remoteWindowKey{}, id))
	w := &remoteWorkspace{id: id, desktop: &r.app.desktopChats, ctx: ctx, cancel: cancel, terminals: map[string]*PTYSession{}, turns: map[string]*remoteTurn{}}
	r.owners[peer] = w
	p := r.app.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if p.WindowPaths == nil {
		p.WindowPaths = map[int]string{}
	}
	p.WindowPaths[id] = p.Current
	return w
}
func (r *remoteRouter) Detach(peer string) {
	r.app.mobile.mu.Lock()
	delete(r.app.mobile.grants, peer)
	delete(r.app.mobile.chatGrants, peer)
	r.app.mobile.mu.Unlock()
	r.mu.Lock()
	w := r.owners[peer]
	delete(r.owners, peer)
	r.mu.Unlock()
	if w == nil {
		return
	}
	w.cancel()
	ShutdownWindowSessions(r.app, w.id)
	p := r.app.Projects
	p.Mu.Lock()
	delete(p.WindowPaths, w.id)
	delete(p.selectionRevision, w.id)
	delete(p.pickers, w.id)
	p.Mu.Unlock()
}
func (r *remoteRouter) Handle(ctx context.Context, peer, method string, body json.RawMessage) (any, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	w := r.owner(ctx, peer)
	if w == nil {
		return nil, ctx.Err()
	}
	ctx, stop := context.WithCancel(context.WithValue(context.WithValue(ctx, remoteWindowKey{}, w.id), remoteOwnerKey{}, w))
	defer stop()
	unregister := context.AfterFunc(w.ctx, stop)
	defer unregister()
	var fn any
	switch method {
	case "browseDirectory":
		fn = browseRemoteDirectory
	case "addProject":
		fn = func(ctx context.Context, path string) (Workspace, error) {
			path = strings.TrimSpace(path)
			if !filepath.IsAbs(path) || !ValidDirectory(path) {
				return Workspace{}, errors.New("请填写远程账户可访问的目录绝对路径")
			}
			real, err := CanonicalPath(path)
			if err != nil {
				return Workspace{}, errors.New("远程账户无法访问此目录")
			}
			dir, err := os.Open(real)
			if err != nil {
				return Workspace{}, fmt.Errorf("远程账户无法读取此目录：%w", err)
			}
			_ = dir.Close()
			return r.app.Projects.registerProjects(ctx, []string{real})
		}
	case "terminalStart":
		fn = func(ctx context.Context, req TerminalStartRequest) (TerminalStartResult, error) {
			w.launch.Lock()
			defer w.launch.Unlock()
			p := r.app.Projects
			p.Mu.Lock()
			path := p.activePath(ctx)
			valid := path != "" && slices.Contains(p.Paths, path) && (req.WorkspacePath == "" || req.WorkspacePath == path)
			p.Mu.Unlock()
			if !valid {
				return TerminalStartResult{}, errWorkspaceChanged
			}
			req.WorkspacePath = path
			if !w.canStartTerminal() {
				return TerminalStartResult{}, errors.New("远程终端数量已达上限，请先关闭闲置终端")
			}
			return r.app.TerminalStart(ctx, req)
		}
	case "terminalOutput":
		fn = w.terminalOutput
	case "tasks":
		fn = w.tasks
	case "desktopChats":
		fn = func(path string) (desktopChatList, error) {
			return r.app.listDesktopChats(w, peer, path)
		}
	case "readDesktopTurn":
		fn = func(ctx context.Context, path, id string, after uint64) (remoteBatch, error) {
			return r.app.readDesktopTurn(ctx, w, peer, path, id, after)
		}
	case "controlDesktopTurn":
		fn = func(path, id, grant, action, approval string) error {
			return r.app.controlDesktopTurn(w, peer, path, id, grant, action, approval)
		}
	case "mobileSessionHistory":
		fn = func(ctx context.Context, path string, depth int) (mobileSessionList, error) {
			return r.mobileSessionHistory(ctx, w, path, depth)
		}
	case "mobileSessionDetail":
		fn = func(ctx context.Context, path string, ref mobileSessionRef) (mobileTranscript, error) {
			return r.mobileSessionDetail(ctx, w, path, ref)
		}
	case "mobileRuns":
		fn = func(project, id, receipt string) (Frame, error) {
			return r.app.mobileRuns(w, peer, project, id, receipt)
		}
	case "mobileAction":
		fn = func(op mobileOperation) error { return r.app.mobileAction(w, peer, op) }
	case "watchTaskStates":
		fn = w.watchTaskStates
	case "readTaskChanges":
		fn = w.readTaskChanges
	case "startTurn":
		fn = func(id string, req remoteChatRequest) error { return r.startChat(w, id, req) }
	case "startDiscussion":
		fn = func(id string, discussion OrchestrationDiscussion) error {
			c := discussion.Config
			req := TurnRequest{Path: c.WorkspacePath, Agent: c.Coordinator.Agent, Model: c.Coordinator.Model, Prompt: discussion.Message, Plan: true}
			return w.startBufferedTurn(id, req, false, func(ctx context.Context, send func(TurnUpdate) error) (TurnResult, error) {
				return StreamOrchestrationDiscussion(r.app, ctx, discussion, send)
			}, r.app)
		}
	case "startOrchestration":
		fn = func(ctx context.Context, req OrchestrationRequest) (OrchestrationRun, error) {
			run, err := r.app.StartOrchestration(ctx, req)
			if err == nil {
				r.app.orchestration.mu.Lock()
				if live := r.app.orchestration.live[run.ID]; live != nil {
					stop := context.AfterFunc(w.ctx, func() { _ = r.app.CancelOrchestration(run.ID, "") })
					context.AfterFunc(live.ctx, func() { stop() })
				}
				r.app.orchestration.mu.Unlock()
			}
			return run, err
		}
	case "readAutomationTerminal":
		fn = func(ctx context.Context, id, delivery string, after uint64) (remoteBatch, error) {
			return w.readAutomationTerminal(ctx, r.app, id, delivery, after)
		}
	case "stopAutomationTerminal":
		fn = w.stopAutomationTerminal
	case "adoptAutomationTerminal":
		fn = func(ctx context.Context, id string) (TerminalStartResult, error) {
			return w.adoptTerminal(r.app, func() (TerminalStartResult, error) { return r.app.AdoptAutomationTerminal(ctx, id) })
		}
	case "adoptOrchestrationTerminal":
		fn = func(ctx context.Context, id, worker string) (TerminalStartResult, error) {
			return w.adoptTerminal(r.app, func() (TerminalStartResult, error) { return r.app.AdoptOrchestrationTerminal(ctx, id, worker) })
		}
	case "readTurn":
		fn = w.readTurn
	case "stopTurn":
		fn = w.stopTurn
	case "directoryChanges":
		fn = r.app.remoteDirectoryChanges
	default:
		fn = r.methods[method]
	}
	if fn == nil {
		return nil, errRemoteUnsupported
	}
	if method == "terminalWrite" || method == "terminalResize" {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
	}
	return invokeRemote(ctx, fn, body)
}

// Decode against the exact signature, reject missing and extra arguments,
// and preserve the desktop binding's empty-array and empty-map conventions.
func invokeRemote(ctx context.Context, fn any, raw json.RawMessage) (any, error) {
	var args []json.RawMessage
	invalid := errors.New("远程参数不匹配，请检查两端 Work 版本")
	if json.Unmarshal(raw, &args) != nil {
		return nil, invalid
	}
	v := reflect.ValueOf(fn)
	typ := v.Type()
	in := make([]reflect.Value, typ.NumIn())
	offset := 0
	if len(in) > 0 && typ.In(0) == reflect.TypeFor[context.Context]() {
		in[0] = reflect.ValueOf(ctx)
		offset = 1
	}
	if len(in)-offset != len(args) {
		return nil, invalid
	}
	for i, raw := range args {
		target := reflect.New(typ.In(i + offset))
		if json.Unmarshal(raw, target.Interface()) != nil {
			return nil, invalid
		}
		in[i+offset] = target.Elem()
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	out := v.Call(in)
	if last := len(out) - 1; last >= 0 && typ.Out(last) == reflect.TypeFor[error]() {
		if !out[last].IsNil() {
			return nil, out[last].Interface().(error)
		}
		out = out[:last]
	}
	if len(out) == 0 {
		return nil, nil
	}
	value := out[0].Interface()
	data, err := jsonv2.Marshal(value)
	return json.RawMessage(data), err
}
