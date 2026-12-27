package backend

import (
	"bytes"
	"encoding/base64"
	"testing"
	"time"
)

func TestScrollbackWrapReplayAndOffsets(t *testing.T) {
	p := &PTYSession{Done: make(chan struct{})}
	var want []byte
	for i, n := range []int{0, 7, 8192, maxPtyScrollback - 10, 123456, 200000, maxPtyScrollback + 7, 12, 8123} {
		data := bytes.Repeat([]byte{byte(i)}, n)
		p.appendAndBroadcast(data)
		want = append(want, data...)
		if !bytes.Equal(p.ScrollbackLocked(), want[max(0, len(want)-maxPtyScrollback):]) || int(p.outputOffset) != len(want) {
			t.Fatal(i)
		}
	}
	if p.pendingBytes != 0 || p.outputTimer != nil {
		t.Fatal("work with no subscribers")
	}
	p.finish()
	w := &remoteWorkspace{terminals: map[string]*PTYSession{"t": p}}
	var got []byte
	after := uint64(0)
	for {
		chunk, err := w.terminalOutput(t.Context(), "t", after)
		if err != nil || chunk.Gap != (after == 0) {
			t.Fatal(err, chunk.Gap)
		}
		data, err := base64.StdEncoding.DecodeString(chunk.Data)
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, data...)
		after = chunk.Next
		if chunk.Done {
			break
		}
	}
	if int(after) != len(want) || !bytes.Equal(got, want[len(want)-maxPtyScrollback:]) {
		t.Fatal("remote gap")
	}
}
func TestPTYBatchBoundary(t *testing.T) {
	p := &PTYSession{Done: make(chan struct{})}
	_, _, a, _ := p.Subscribe()
	p.appendAndBroadcast([]byte("one"))
	_, initial, b, _ := p.Subscribe()
	if initial != base64.StdEncoding.EncodeToString([]byte("one")) {
		t.Fatal(initial)
	}
	p.appendAndBroadcast([]byte("two"))
	p.appendAndBroadcast([]byte("three"))
	p.finish()
	drain := func(ch chan string) string {
		var s string
		for chunk := range ch {
			v, err := base64.StdEncoding.DecodeString(chunk)
			if err != nil {
				t.Fatal(err)
			}
			s += string(v)
		}
		return s
	}
	if drain(a) != "onetwothree" || drain(b) != "twothree" {
		t.Fatal("replay overlaps live stream")
	}
	p = &PTYSession{Done: make(chan struct{})}
	_, _, ch, _ := p.Subscribe()
	p.appendAndBroadcast([]byte("last"))
	select {
	case <-ch:
	case <-time.After(time.Second):
		t.Fatal("missing timer flush")
	}
	p.finish()
}
func BenchmarkTerminalScrollback(b *testing.B) {
	buf := make([]byte, 8192)
	p := new(PTYSession)
	p.appendAndBroadcast(make([]byte, maxPtyScrollback))
	b.SetBytes(10 << 20)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		for range 1280 {
			p.appendAndBroadcast(buf)
		}
	}
}
func BenchmarkTerminalFourStreams(b *testing.B) {
	buf := make([]byte, 8192)
	b.SetBytes(4 * 10 << 20)
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		done := make(chan struct{}, 4)
		for range 4 {
			go func() {
				p := &PTYSession{Done: make(chan struct{})}
				_, _, ch, _ := p.Subscribe()
				go func() {
					for range ch {
					}
					done <- struct{}{}
				}()
				for range 1280 {
					p.appendAndBroadcast(buf)
				}
				p.finish()
			}()
		}
		for range 4 {
			<-done
		}
	}
}

func readPTYChunk(t *testing.T, chunk string) []byte {
	t.Helper()
	b, err := base64.StdEncoding.DecodeString(chunk)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestPTYSlowSubscriberExit(t *testing.T) {
	p := &PTYSession{Done: make(chan struct{})}
	_, _, slow, _ := p.Subscribe()
	_, _, fast, _ := p.Subscribe()
	buf := bytes.Repeat([]byte("x"), 32<<10)
	for range terminalQueueSize {
		p.appendAndBroadcast(buf)
		if b := readPTYChunk(t, <-fast); !bytes.Equal(b, buf) {
			t.Fatal("fast listener fell behind")
		}
	}
	tail := []byte("最后一行 END\n")
	p.appendAndBroadcast(tail[:1])
	p.appendAndBroadcast(tail[1:])
	p.finish()
	for _, ch := range []chan string{fast, slow} {
		if ch == slow {
			for range terminalQueueSize {
				if !bytes.Equal(readPTYChunk(t, <-ch), buf) {
					t.Fatal("slow queue changed")
				}
			}
		}
		var got []byte
		for chunk := range ch {
			got = append(got, readPTYChunk(t, chunk)...)
		}
		if !bytes.Equal(got, tail) {
			t.Fatal(string(got))
		}
	}
	if len(p.listeners) > 0 || p.retryTimer != nil || p.outputTimer != nil {
		t.Fatal("subscriber leak")
	}
}

func TestPTYSlowSubscriberCatchesUpWithoutMoreOutput(t *testing.T) {
	p := &PTYSession{Done: make(chan struct{})}
	defer p.finish()
	id, _, slow, _ := p.Subscribe()
	buf := bytes.Repeat([]byte("X"), 32<<10)
	for range terminalQueueSize {
		p.appendAndBroadcast(buf)
	}
	p.appendAndBroadcast([]byte("catch up"))
	p.Mu.Lock()
	p.flushOutputLocked()
	p.Mu.Unlock()
	for range terminalQueueSize {
		<-slow
	}
	select {
	case b := <-slow:
		if string(readPTYChunk(t, b)) != "catch up" {
			t.Fatal("bad replay")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no replay")
	}
	p.Unsubscribe(id)
	if _, open := <-slow; open {
		t.Fatal("duplicate after unsubscribe")
	}
	p.appendAndBroadcast([]byte("more"))
	_, initial, ch, closed, origin := p.subscribeWithOrigin(true)
	if closed || origin != p.outputOffset-maxPtyScrollback || !bytes.HasSuffix(readPTYChunk(t, initial), []byte("catch upmore")) {
		t.Fatal("wrong reattach origin")
	}
	p.finish()
	if _, open := <-ch; open {
		t.Fatal("overlapping replay")
	}
}

func TestPTYSlowSubscriberGap(t *testing.T) {
	p := &PTYSession{Done: make(chan struct{})}
	_, _, slow, _ := p.Subscribe()
	_, _, automation, _, _ := p.subscribeWithOrigin(true)
	buf := bytes.Repeat([]byte("x"), 32<<10)
	for range terminalQueueSize {
		p.appendAndBroadcast(buf)
	}
	p.appendAndBroadcast(bytes.Repeat([]byte("Y"), maxPtyScrollback+8))
	p.appendAndBroadcast([]byte("END\n"))
	p.finish()
	for range terminalQueueSize {
		<-slow
		<-automation
	}
	if _, ok := <-automation; ok {
		t.Fatal("handed synthetic or incomplete frame to automation")
	}
	if notice := <-slow; notice != missingTerminalOutput() {
		t.Fatal("missing gap notice")
	}
	tail := readPTYChunk(t, <-slow)
	if len(tail) != maxPtyScrollback || !bytes.HasSuffix(tail, []byte("END\n")) {
		t.Fatal("lost tail")
	}
	if _, ok := <-slow; ok {
		t.Fatal("duplicate tail")
	}
}

func TestTerminalEncodingAcrossRingBoundary(t *testing.T) {
	var ring terminalScrollback
	if ring.encode(0) != "" {
		t.Fatal("non-empty initial snapshot")
	}
	all := bytes.Repeat([]byte("终端输出 🙂 / UTF-8 bytes "), maxPtyScrollback/12)
	ring.write(all[:maxPtyScrollback])
	for offset := 1; offset <= 11; offset++ {
		ring.write(all[maxPtyScrollback+offset-1 : maxPtyScrollback+offset])
		for _, length := range []int{0, 1, 2, 3, 4, 7, 13, 255, 1023, 1024, 32768, maxPtyScrollback - 1, maxPtyScrollback} {
			start := maxPtyScrollback - length
			if got, want := ring.encode(start), base64.StdEncoding.EncodeToString(all[offset+start:offset+maxPtyScrollback]); got != want {
				t.Fatalf("offset=%d length=%d", offset, length)
			}
		}
	}
}

func TestTerminalBatchEncoding(t *testing.T) {
	data := bytes.Repeat([]byte("\x00shell\x1b[31m终端\x1b[0m\n"), 15000)
	for _, n := range []int{0, 1, 1023, 1024, 6143, 6144, 6145, 32 << 10, maxPtyScrollback} {
		if got := encodeTerminalBytes(data[:n]); got != base64.StdEncoding.EncodeToString(data[:n]) {
			t.Fatalf("unexpected Base64 padding for %d bytes", n)
		}
	}
}
