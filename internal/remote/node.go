package remote

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"maps"
	"net"
	"os"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
)

// Storage must restrict credentials to the local user. nil data means first
// use. An unreadable or corrupt file must never regenerate identity.
type Storage interface {
	Load() ([]byte, error)
	Save([]byte) error
}
type Handler interface {
	Handle(context.Context, string, string, json.RawMessage) (any, error)
	Detach(string)
}
type Device struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	OS   string `json:"os"`
}
type Settings struct {
	Enabled bool   `json:"enabled"`
	Name    string `json:"name"`
	Mode    string `json:"mode"`
	Port    int    `json:"port"`
	Relay   string `json:"relay"`
	Pin     string `json:"pin"`
}
type Host struct {
	Generation uint64 `json:"generation"`
	Device     Device `json:"device"`
	Connected  bool   `json:"connected"`
	Via        string `json:"via"`
	Latency    int64  `json:"latency"`
	Error      string `json:"error"`
}
type Approval struct {
	Device  Device `json:"device"`
	Expires int64  `json:"expires"`
}

// PairingLink binds a local dialog to the exact link it issued. Revisions
// are local to this node and are not part of the signed link or stored profile.
type PairingLink struct {
	Link     string `json:"link"`
	Expires  int64  `json:"expires"`
	Revision uint64 `json:"revision"`
	Device   Device `json:"device"`
}
type Status struct {
	Self            Device     `json:"self"`
	Settings        Settings   `json:"settings"`
	HasToken        bool       `json:"hasToken"`
	RelayOnline     bool       `json:"relayOnline"`
	Warning         string     `json:"warning"`
	Addresses       []string   `json:"addresses"`
	Hosts           []Host     `json:"hosts"`
	Authorized      []Approval `json:"authorized"`
	Pending         *Approval  `json:"pending,omitempty"`
	InviteExpires   int64      `json:"inviteExpires"`
	RequestExpires  int64      `json:"requestExpires"`
	InviteRevision  uint64     `json:"inviteRevision"`
	RequestRevision uint64     `json:"requestRevision"`
}
type credential struct {
	Device  Device
	Proof   string
	Route   Route
	Expires int64
}
type savedState struct {
	Seed       []byte
	Settings   Settings
	Token      string
	Hosts      map[string]credential
	Authorized map[string]credential
	Used       map[string]int64
	Request    *pairing
}
type client struct {
	generation uint64
	status     Host
	link, bulk *connection
	stop       context.CancelFunc
	wake       chan struct{}
	bulkMu     sync.Mutex
}
type sharing struct {
	ctx                      context.Context
	stop                     context.CancelFunc
	update                   chan struct{}
	route                    Route
	token                    string
	listener                 net.Listener
	online                   bool
	lanWarning, relayWarning string
}

func (h *sharing) warning() string {
	if h.lanWarning == "" {
		return h.relayWarning
	}
	if h.relayWarning == "" {
		return h.lanWarning
	}
	return h.lanWarning + " · " + h.relayWarning
}

type confirmation struct {
	approval Approval
	answer   chan bool
}

type peerSession struct {
	peer string
	stop context.CancelFunc
}
type Node struct {
	mu              sync.Mutex
	ctx             context.Context
	cancel          context.CancelFunc
	store           Storage
	handler         Handler
	state           savedState
	identity        identity
	share           *sharing
	invite          *pairing
	inviteRevision  uint64
	requestRevision uint64
	pending         *confirmation
	clients         map[string]*client
	sessions        map[net.Conn]peerSession
	slots           chan struct{}
	changed         chan struct{}
	seen            replayCache
}

func initialState() savedState {
	name, _ := os.Hostname()
	if runtime.GOOS == "js" {
		name = "手机浏览器"
	}
	if !validName(name) {
		name = "Work"
	}
	state := savedState{
		Settings:   Settings{Name: name, Mode: "lan", Port: 48438},
		Hosts:      map[string]credential{},
		Authorized: map[string]credential{},
		Used:       map[string]int64{},
		Seed:       make([]byte, ed25519.SeedSize),
	}
	rand.Read(state.Seed)
	return state
}

func New(store Storage, handler Handler) (*Node, error) {
	return newNode(store, handler, nil, "")
}

// NewHost publishes the initial identity and validated host configuration
// together. A failed first configure must not leave a default identity on disk.
func NewHost(store Storage, handler Handler, settings Settings, token string) (*Node, error) {
	return newNode(store, handler, &settings, token)
}

func newNode(store Storage, handler Handler, initial *Settings, token string) (*Node, error) {
	raw, err := store.Load()
	if err != nil {
		return nil, err
	}
	var state savedState
	if raw == nil {
		state = initialState()
	} else if initial != nil {
		return nil, errors.New("主机配置已更改，请重新启动后台主机")
	} else if json.Unmarshal(raw, &state) != nil || state.Hosts == nil || state.Authorized == nil || state.Used == nil {
		return nil, errors.New("远程配置已损坏，已停止共享")
	}
	if runtime.GOOS == "js" && (initial != nil || state.Settings.Enabled || state.Token != "" || len(state.Authorized) != 0) {
		return nil, errors.New("浏览器只支持客户端身份")
	}
	id, err := newIdentity(state.Seed)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	n := &Node{ctx: ctx, cancel: cancel, store: store, handler: handler, state: state, identity: id, slots: make(chan struct{}, 24), clients: map[string]*client{}, sessions: map[net.Conn]peerSession{}, changed: make(chan struct{})}
	if state.Request != nil {
		n.requestRevision = 1
	}
	if initial != nil {
		if err := n.Configure(*initial, token); err != nil {
			cancel()
			return nil, err
		}
		return n, nil
	}
	if raw == nil {
		if err = n.save(state); err != nil {
			cancel()
			return nil, err
		}
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	// Browser identities are client-only. Keep host listeners and RPC serving out of WASM.
	if runtime.GOOS != "js" && state.Settings.Enabled {
		n.startHost()
	}
	for _, host := range state.Hosts {
		n.startClient(host, nil)
	}
	return n, nil
}
func (n *Node) save(next savedState) error {
	if n.ctx.Err() != nil {
		return ErrOffline
	}
	raw, err := json.Marshal(next)
	if err != nil {
		return err
	}
	if err = n.store.Save(raw); err != nil {
		return err
	}
	n.state = next
	return nil
}
func (n *Node) self() Device { return Device{n.identity.id, n.state.Settings.Name, runtime.GOOS} }
func (n *Node) notify()      { close(n.changed); n.changed = make(chan struct{}) }

// WatchChanges wakes a local UI after a connection or pairing transition.
// No device details cross this notification. Each caller reads its own view.
func (n *Node) WatchChanges(wake func()) {
	for {
		n.mu.Lock()
		ch := n.changed
		n.mu.Unlock()
		if n.ctx.Err() != nil {
			return
		}
		wake()
		select {
		case <-n.ctx.Done():
			return
		case <-ch:
		}
	}
}
func (n *Node) refresh() {
	if n.share != nil {
		select {
		case n.share.update <- struct{}{}:
		default:
		}
	}
}
func (n *Node) Close() {
	n.mu.Lock()
	if n.ctx.Err() != nil {
		n.mu.Unlock()
		return
	}
	n.cancel()
	n.stopHost()
	peers := slices.Collect(maps.Keys(n.state.Authorized))
	for _, c := range n.clients {
		c.stop()
	}
	n.notify()
	n.mu.Unlock()
	for _, peer := range peers {
		n.handler.Detach(peer)
	}
}
func (n *Node) Status() Status {
	n.mu.Lock()
	defer n.mu.Unlock()
	now := time.Now().Unix()
	s := Status{Self: n.self(), Settings: n.state.Settings, HasToken: n.state.Token != "", Hosts: []Host{}, Authorized: []Approval{}, Addresses: []string{}}
	if h := n.share; h != nil {
		s.RelayOnline = h.online
		s.Warning = h.warning()
		s.Addresses = append(s.Addresses, h.route.LAN...)
	}
	for _, c := range n.clients {
		s.Hosts = append(s.Hosts, c.status)
	}
	for _, a := range n.state.Authorized {
		if a.Expires == 0 || a.Expires > now {
			s.Authorized = append(s.Authorized, Approval{Device: a.Device, Expires: a.Expires})
		}
	}
	slices.SortFunc(s.Hosts, func(a, b Host) int { return strings.Compare(a.Device.ID, b.Device.ID) })
	slices.SortFunc(s.Authorized, func(a, b Approval) int { return strings.Compare(a.Device.ID, b.Device.ID) })
	if n.pending != nil {
		s.Pending = &n.pending.approval
	}
	if n.invite != nil && n.invite.Expires > now {
		s.InviteExpires = n.invite.Expires
		s.InviteRevision = n.inviteRevision
	}
	if r := n.state.Request; r != nil && r.Expires > now {
		s.RequestExpires = r.Expires
		s.RequestRevision = n.requestRevision
	}
	return s
}
func (n *Node) Configure(s Settings, token string) error {
	var detached []string
	n.mu.Lock()
	defer func() {
		n.mu.Unlock()
		for _, id := range detached {
			n.handler.Detach(id)
		}
	}()
	previous := n.state.Settings
	oldToken := n.state.Token
	next := n.state
	if !validName(s.Name) || (s.Mode != "lan" && s.Mode != "relay" && s.Mode != "auto") || s.Port < 1024 || s.Port > 65535 {
		return errors.New("请检查设备名称、连接方式和局域网端口")
	}
	if token != "" {
		next.Token = strings.TrimSpace(token)
	}
	route := normalizeRoute(s.Relay, s.Pin)
	s.Relay = route.Relay
	s.Pin = route.Pin
	if (s.Relay != next.Settings.Relay || s.Pin != next.Settings.Pin) && token == "" {
		next.Token = ""
	}
	if s.Enabled && s.Mode != "lan" {
		if err := route.validate(); err != nil {
			return err
		}
		if !validRelayToken(next.Token) {
			return errors.New("请填写中继服务器密钥，至少 32 个字符")
		}
	}
	next.Settings = s
	if err := n.save(next); err != nil {
		return err
	}
	// Display changes never interrupt active terminals or AI. Even changing
	// transports just drops the sockets, like an ordinary network outage.
	retry := previous == s && n.share != nil && n.share.warning() != ""
	previous.Name = s.Name
	if s.Mode == "relay" {
		// A saved LAN port is unused until a LAN-capable mode is selected.
		previous.Port = s.Port
	}
	if previous == s && oldToken == next.Token && !retry {
		return nil
	}
	if previous.Enabled && !s.Enabled {
		detached = slices.Collect(maps.Keys(n.state.Authorized))
	}
	n.stopHost()
	if s.Enabled {
		n.startHost()
	}
	return nil
}
func (n *Node) Invite() (string, error) {
	issued, err := n.IssueInvite()
	return issued.Link, err
}
func (n *Node) IssueInvite() (PairingLink, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.share == nil {
		return PairingLink{}, errors.New("请先开启共享")
	}
	if err := n.share.route.validate(); err != nil {
		return PairingLink{}, err
	}
	n.clearInvite()
	n.invite = &pairing{Kind: "invite", Device: n.self(), Route: n.share.route, Proof: randomID(), Nonce: randomID(), Expires: time.Now().Add(inviteTTL).Unix()}
	n.inviteRevision++
	n.refresh()
	n.notify()
	return n.issued(n.invite, n.inviteRevision), nil
}
func (n *Node) Request() (string, error) {
	issued, err := n.IssueRequest()
	return issued.Link, err
}
func (n *Node) IssueRequest() (PairingLink, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	next := n.state
	next.Request = &pairing{Kind: "request", Device: n.self(), Nonce: randomID(), Expires: time.Now().Add(requestTTL).Unix()}
	if err := n.save(next); err != nil {
		return PairingLink{}, err
	}
	n.requestRevision++
	n.notify()
	return n.issued(next.Request, n.requestRevision), nil
}
func (n *Node) issued(p *pairing, revision uint64) PairingLink {
	return PairingLink{Link: n.identity.sign(*p), Device: p.Device, Expires: p.Expires, Revision: revision}
}
func Inspect(link string) (Approval, error) {
	p, err := parseLink(link, time.Now())
	if err != nil {
		return Approval{}, err
	}
	if p.Kind != "request" {
		return Approval{}, errors.New("请导入家里电脑生成的申请")
	}
	return Approval{p.Device, p.Expires}, nil
}
func (n *Node) Grant(link string) (string, error) {
	p, err := parseLink(link, time.Now())
	if err != nil {
		return "", err
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if p.Kind != "request" || p.Device.ID == n.identity.id || n.share == nil {
		return "", errors.New("请在共享主机上导入另一台设备的申请")
	}
	if err = n.share.route.validate(); err != nil {
		return "", err
	}
	if _, ok := n.state.Used[p.Nonce]; ok {
		return "", errors.New("申请已使用，请重新生成")
	}
	proof := randomID()
	if err = n.authorize(credential{Device: p.Device, Proof: proof, Expires: p.Expires}, p.Nonce); err != nil {
		return "", err
	}
	return n.identity.sign(pairing{Kind: "grant", Device: n.self(), For: p.Device.ID, Nonce: p.Nonce, Expires: p.Expires, Route: n.share.route, Proof: proof}), nil
}
func (n *Node) authorize(c credential, nonce string) error {
	next := n.state
	next.Authorized = maps.Clone(next.Authorized)
	next.Used = maps.Clone(next.Used)
	now := time.Now().Unix()
	for k, until := range next.Used {
		if until <= now {
			delete(next.Used, k)
		}
	}
	for k, a := range next.Authorized {
		if a.Expires != 0 && a.Expires <= now {
			delete(next.Authorized, k)
		}
	}
	if nonce != "" {
		next.Used[nonce] = c.Expires
	}
	next.Authorized[c.Device.ID] = c
	if len(next.Authorized) >= maxGrants || len(next.Used) > 1024 {
		return errors.New("授权设备或待处理申请过多")
	}
	if err := n.save(next); err != nil {
		return err
	}
	n.refresh()
	return nil
}
func (n *Node) clearInvite() {
	changed := n.invite != nil || n.pending != nil
	n.invite = nil
	if n.pending != nil {
		select {
		case n.pending.answer <- false:
		default:
		}
		n.pending = nil
	}
	if changed {
		n.notify()
	}
	n.refresh()
}
func (n *Node) Decide(id string, accept bool) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.pending == nil || n.pending.approval.Device.ID != id {
		return errExpired
	}
	select {
	case n.pending.answer <- accept:
		return nil
	default:
		return errExpired
	}
}
func (n *Node) CancelPair(kind string) error {
	return n.cancelPair(kind, nil)
}

// CancelPairAt checks and revokes under one lock. Two windows can issue
// different links with an identical expiration timestamp.
func (n *Node) CancelPairAt(kind string, revision uint64) error {
	return n.cancelPair(kind, &revision)
}

func (n *Node) cancelPair(kind string, revision *uint64) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	switch kind {
	case "request":
		if revision != nil && (n.state.Request == nil || *revision != n.requestRevision) {
			return errExpired
		}
		next := n.state
		next.Request = nil
		if err := n.save(next); err != nil {
			return err
		}
		n.notify()
		return nil
	case "invite":
		if revision != nil && (n.invite == nil || *revision != n.inviteRevision) {
			return errExpired
		}
		n.clearInvite()
		return nil
	}
	return errLink
}
func (n *Node) Revoke(id string) error {
	n.mu.Lock()
	next := n.state
	next.Authorized = maps.Clone(next.Authorized)
	delete(next.Authorized, id)
	if err := n.save(next); err != nil {
		n.mu.Unlock()
		return err
	}
	if n.pending != nil && n.pending.approval.Device.ID == id {
		n.clearInvite()
	}
	for conn, session := range n.sessions {
		if session.peer == id {
			session.stop()
			_ = conn.Close()
		}
	}
	n.refresh()
	n.mu.Unlock()
	n.handler.Detach(id)
	return nil
}
func (n *Node) Forget(id string) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	next := n.state
	next.Hosts = maps.Clone(next.Hosts)
	delete(next.Hosts, id)
	if err := n.save(next); err != nil {
		return err
	}
	if c := n.clients[id]; c != nil {
		c.stop()
		delete(n.clients, id)
		n.notify()
	}
	return nil
}
func (n *Node) Pair(ctx context.Context, name, link string) (string, error) {
	p, err := parseLink(link, time.Now())
	if err != nil {
		return "", err
	}
	if p.Kind == "request" {
		return "", invalidLink("这是异地申请，不能直接添加主机。请将申请带到共享主机的「导入申请」，再带回生成的授权添加主机")
	}
	if p.Device.ID == n.identity.id {
		return "", invalidLink("这是本机生成的链接，请粘贴另一台电脑生成的配对链接或授权")
	}
	if name = strings.TrimSpace(name); name != "" {
		if !validName(name) {
			return "", errors.New("服务器名称过长或包含无效字符，请修改后重试")
		}
		p.Device.Name = name
	}
	n.mu.Lock()
	request := n.state.Request
	self := n.self()
	n.mu.Unlock()
	if p.Kind == "grant" && (request == nil || p.For != self.ID || request.Nonce != p.Nonce || request.Expires <= time.Now().Unix()) {
		return "", errors.New("授权与本机申请不匹配，或申请已撤销")
	}
	host := credential{Device: p.Device, Proof: p.Proof, Route: p.Route}
	if p.Kind == "invite" {
		pairCtx, cancel := context.WithDeadline(ctx, time.Unix(p.Expires, 0))
		defer cancel()
		conn, proof, e := n.connect(pairCtx, host, self, true)
		if e != nil {
			return "", e
		}
		conn.close()
		host.Proof = proof
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	next := n.state
	if p.Kind == "grant" {
		if next.Request != request || request.Expires <= time.Now().Unix() {
			return "", errExpired
		}
		next.Request = nil
	}
	next.Hosts = maps.Clone(next.Hosts)
	next.Hosts[host.Device.ID] = host
	if len(next.Hosts) > 32 {
		return "", errors.New("已达到远程主机数量上限")
	}
	if err = n.save(next); err != nil {
		return "", err
	}
	n.startClient(host, nil)
	return host.Device.ID, nil
}
