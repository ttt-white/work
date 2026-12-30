package backend

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWindowCloseSettingsLoad(t *testing.T) {
	for _, tc := range []struct{ name, saved, want string }{
		{"new profile", "", "quit"},
		{"background", `{"mode":"background","revision":42}`, "background"},
		{"quit", `{"mode":"quit"}`, "quit"},
		{"invalid mode", `{"mode":"invalid"}`, "quit"},
		{"corrupt file", "{", "quit"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			if tc.saved != "" {
				if err := os.WriteFile(filepath.Join(dir, "window-close.json"), []byte(tc.saved), 0600); err != nil {
					t.Fatal(err)
				}
			}
			s := &AppService{Projects: &ProjectStore{File: filepath.Join(dir, "projects.json")}}
			s.loadWindowCloseSettings()
			if s.windowClose.Mode != tc.want || s.windowClose.Revision != 0 {
				t.Fatalf("loaded %+v", s.windowClose)
			}
		})
	}
}

func TestWindowCloseDetectsRunningWork(t *testing.T) {
	tests := []struct {
		name  string
		setup func(*AppService)
		want  bool
	}{
		{"idle", func(*AppService) {}, false},
		{"chat in another window", func(s *AppService) { s.activity.turns = map[string]*ActiveTurn{"chat": {windowID: 12}} }, true},
		{"background automation", func(s *AppService) { s.automations.live = map[string]*automationExecution{"run": {}} }, true},
		{"background orchestration", func(s *AppService) {
			s.orchestration.live = map[string]*orchestrationExecution{"run": {}}
			s.orchestration.runs = map[string]*OrchestrationRun{"run": {}}
		}, true},
		{"completed orchestration", func(s *AppService) {
			s.orchestration.live = map[string]*orchestrationExecution{"run": {}}
			s.orchestration.runs = map[string]*OrchestrationRun{"run": {CompletedAt: 1}}
		}, false},
		{"cancelled orchestration", func(s *AppService) {
			s.orchestration.live = map[string]*orchestrationExecution{"run": {cancelled: true}}
			s.orchestration.runs = map[string]*OrchestrationRun{"run": {}}
		}, false},
		{"running notebook", func(s *AppService) {
			kernel := &notebookKernel{}
			kernel.busy.Store(true)
			s.notebooks.sessions = map[string]*notebookKernel{"kernel": kernel}
		}, true},
		{"idle notebook", func(s *AppService) { s.notebooks.sessions = map[string]*notebookKernel{"kernel": {}} }, false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			s := &AppService{}
			tc.setup(s)
			if got := s.hasRunningWork(); got != tc.want {
				t.Fatalf("hasRunningWork = %v, want %v", got, tc.want)
			}
		})
	}
}
