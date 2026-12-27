package orchestration

import "encoding/json"

type Record struct {
	ID, Request, Kind string
	Snapshot          []byte
	Imported          bool
}
type Event struct {
	Sequence int64  `json:"sequence"`
	RunID    string `json:"runId"`
	Kind     string `json:"kind"`
	At       int64  `json:"at"`
}
type Receipt struct {
	ID          string          `json:"requestId"`
	Fingerprint string          `json:"-"`
	Owner       string          `json:"-"`
	RunID       string          `json:"runId,omitempty"`
	Status      string          `json:"status"`
	Result      json.RawMessage `json:"result,omitempty"`
}
type Mailbox struct {
	Owner string
	Data  []byte
}
type Change struct {
	Mailbox       *Mailbox
	ClearMail     bool
	Records       []Record
	Delete        []string
	Receipt       *Receipt
	Settled       *Receipt
	Bind, Current string
	KeepBindings  bool
}
