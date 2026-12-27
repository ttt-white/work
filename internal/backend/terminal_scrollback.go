package backend

import (
	"encoding/base64"
	"strings"
	"time"
)

// The ring grows only until its first wrap; short-lived shells don't reserve
// 256 KiB up front. All access is under PTYSession.Mu.
type terminalScrollback struct {
	data []byte
	head int // oldest retained byte
}

func (b *terminalScrollback) write(data []byte) {
	if len(data) >= maxPtyScrollback {
		b.head = 0
		if cap(b.data) < maxPtyScrollback {
			b.data = make([]byte, maxPtyScrollback)
		}
		b.data = b.data[:maxPtyScrollback]
		copy(b.data, data[len(data)-maxPtyScrollback:])
		return
	}
	if len(b.data) < maxPtyScrollback {
		n := min(len(data), maxPtyScrollback-len(b.data))
		if len(b.data)+n > cap(b.data) {
			next := make([]byte, len(b.data), min(maxPtyScrollback, max(4096, cap(b.data)*2, len(b.data)+n)))
			copy(next, b.data)
			b.data = next
		}
		b.data = append(b.data, data[:n]...)
		data = data[n:]
	}
	if len(data) > 0 {
		n := copy(b.data[b.head:], data)
		copy(b.data, data[n:])
		b.head = (b.head + len(data)) % maxPtyScrollback
	}
}

// Return a contiguous view whenever possible. A view is valid only while locked.
func (b *terminalScrollback) span(start, end int) []byte {
	if start == end {
		return nil
	}
	pos := (start + b.head) % len(b.data)
	size := end - start
	if pos+size <= len(b.data) {
		return b.data[pos : pos+size]
	}
	dst := make([]byte, size)
	n := copy(dst, b.data[pos:])
	copy(dst[n:], b.data)
	return dst
}

// Encode straight into the final immutable string. A single encoder spans
// both halves of the ring so padding is only applied at the end.
func (b *terminalScrollback) encode(start int) string {
	size := len(b.data) - start
	if size == 0 {
		return ""
	}
	pos := (b.head + start) % len(b.data)
	if pos+size <= len(b.data) {
		return encodeTerminalBytes(b.data[pos : pos+size])
	}
	var out strings.Builder
	out.Grow(base64.StdEncoding.EncodedLen(size))
	encoder := base64.NewEncoder(base64.StdEncoding, &out)
	n := min(size, len(b.data)-pos)
	// strings.Builder writes never return an error.
	_, _ = encoder.Write(b.data[pos : pos+n])
	if n < size {
		_, _ = encoder.Write(b.data[:size-n])
	}
	_ = encoder.Close()
	return out.String()
}

// A contiguous batch is the common case. Encode full triples in blocks so
// the only heap allocation for larger batches is the final immutable string.
func encodeTerminalBytes(data []byte) string {
	if len(data) < 1024 {
		return base64.StdEncoding.EncodeToString(data)
	}
	var buf [8192]byte
	var out strings.Builder
	out.Grow(base64.StdEncoding.EncodedLen(len(data)))
	for len(data) != 0 {
		n := min(len(data), len(buf)/4*3)
		out.Write(base64.StdEncoding.AppendEncode(buf[:0], data[:n]))
		data = data[n:]
	}
	return out.String()
}

func (p *PTYSession) ScrollbackLocked() []byte { return p.scrollback.span(0, len(p.scrollback.data)) }

func (p *PTYSession) appendAndBroadcast(chunk []byte) {
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if p.Closed || len(chunk) == 0 {
		return
	}
	p.outputOffset += uint64(len(chunk))
	p.scrollback.write(chunk)
	if p.outputReady != nil {
		close(p.outputReady)
		p.outputReady = nil
	}
	if len(p.listeners) == 0 {
		return
	}
	p.pendingBytes += len(chunk)
	if p.pendingBytes >= 32<<10 {
		p.flushOutputLocked()
		return
	}
	if p.outputTimer == nil {
		p.outputTimer = time.AfterFunc(4*time.Millisecond, func() {
			p.Mu.Lock()
			defer p.Mu.Unlock()
			p.outputTimer = nil
			p.flushOutputLocked()
		})
	}
}

const terminalQueueSize = 128

type terminalSubscriber struct {
	ch     chan string
	next   uint64 // First byte not yet queued for this subscriber.
	strict bool   // A handoff must stop on any gap, never use a synthetic screen.
}

// Flush at subscription boundaries so the initial replay and live stream do
// not overlap. A slow WebView must never block the PTY or remote readers.
func (p *PTYSession) flushOutputLocked() {
	p.pendingBytes = 0
	end := len(p.scrollback.data)
	first := p.outputOffset - uint64(end)
	var encoded string
	var start uint64
	for id, sub := range p.listeners {
		if sub.next == p.outputOffset {
			continue
		}
		gap := sub.next < first
		if gap && sub.strict {
			close(sub.ch)
			delete(p.listeners, id)
			continue
		}
		// Only this function enqueues, always with Mu held. Consumers can
		// only increase free space between this check and the two sends.
		needed := 1
		if gap {
			needed++
		}
		if !p.Closed && len(sub.ch)+needed > terminalQueueSize {
			// Output can stop while a WebView catches up. One timer per PTY
			// retries the unsent suffix independently of the normal 4 ms batch.
			if p.retryTimer == nil {
				p.retryTimer = time.AfterFunc(40*time.Millisecond, func() {
					p.Mu.Lock()
					defer p.Mu.Unlock()
					p.retryTimer = nil
					p.flushOutputLocked()
				})
			}
			continue
		}
		if gap {
			sub.ch <- missingTerminalOutput()
			sub.next = first
		}
		if encoded == "" || start != sub.next {
			start = sub.next
			encoded = p.scrollback.encode(int(start - first))
		}
		sub.ch <- encoded
		sub.next = p.outputOffset
	}
}
