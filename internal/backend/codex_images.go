package backend

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"io"
)

const (
	maxSessionImageData = 24 << 20
	// Up to six 8 MiB images, twice (response_item and event_msg), plus
	// non-image context. Keep the usual 512 KiB limit on the preview text.
	maxCodexPreviewWire = 2*6*((maxTurnImageBytes+2)/3*4) + 2*maxSessionReadBytes
)

// The CLI echoes large data URLs in stream notifications and again in its
// journal. Keep the JSON structure but discard redundant image bytes before
// the line scanner allocates a buffer. Only the detail view consumes image_url.
// Never shorten a user's text, even if it contains a quoted data URL.
type codexImageReader struct {
	r         *bufio.Scanner
	left      []byte
	key, next string
	budget    int
}

func CodexImageStream(src io.Reader, budget int) io.Reader {
	// A live server can wait for our next request immediately after a newline.
	// Emit that newline before attempting to read even one byte of the next RPC.
	scanner := bufio.NewScanner(src)
	const chunk = 64 << 10
	scanner.Buffer(make([]byte, chunk), chunk)
	scanner.Split(func(data []byte, atEOF bool) (int, []byte, error) {
		if pos := bytes.IndexAny(data, "\"\n"); pos >= 0 {
			return pos + 1, data[:pos+1], nil
		}
		if len(data) > 0 && (atEOF || len(data) >= chunk) {
			return len(data), data, nil
		}
		return 0, nil, nil
	})
	return &codexImageReader{r: scanner, budget: budget}
}

func (r *codexImageReader) part() ([]byte, error) {
	if !r.r.Scan() {
		if err := r.r.Err(); err != nil {
			return nil, err
		}
		return nil, io.EOF
	}
	data := r.r.Bytes()
	if last := data[len(data)-1]; last != '"' && last != '\n' {
		return data, bufio.ErrBufferFull
	}
	return data, nil
}

func (r *codexImageReader) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if len(r.left) > 0 {
		n := copy(p, r.left)
		r.left = r.left[n:]
		return n, nil
	}
	for {
		part, err := r.part()
		if len(part) == 0 {
			return 0, err
		}
		field := r.next
		r.next = ""
		if r.key != "" && part[len(part)-1] == '"' && bytes.Equal(bytes.TrimSpace(part[:len(part)-1]), []byte(":")) {
			r.next = r.key
		}
		r.key = ""
		if bytes.Equal(part, []byte(`url"`)) {
			r.key = "url"
		} else if bytes.Equal(part, []byte(`image_url"`)) {
			r.key = "image_url"
		}
		if field != "" && bytes.HasPrefix(part, []byte("data:image/")) && bytes.Contains(part[:min(48, len(part))], []byte(";base64,")) {
			// An oversized data URL can cross any number of reader boundaries.
			// Keep complete URLs only. Do not consume a subsequent line on malformed input.
			limit := 0
			if field == "image_url" && r.budget > 0 {
				limit = min(r.budget+48, base64.StdEncoding.EncodedLen(maxTurnImageBytes)+48)
			}
			var kept []byte
			for {
				if pos := bytes.IndexByte(part, '\n'); pos >= 0 {
					part = part[pos:]
					break
				}
				if len(kept)+len(part) > limit {
					limit = 0
					kept = nil
				} else if err == bufio.ErrBufferFull || kept != nil {
					kept = append(kept, part...)
				}
				if err != bufio.ErrBufferFull {
					if err != nil {
						return 0, err
					}
					if limit == 0 {
						part = []byte{'"'}
					} else {
						if kept != nil {
							part = kept
						}
						r.budget -= len(part) - bytes.IndexByte(part, ',') - 2
					}
					break
				}
				part, err = r.part()
			}
		}
		n := copy(p, part)
		r.left = part[n:]
		if n > 0 {
			return n, nil
		}
	}
}
