package backend

import (
	"bytes"
	"strings"
	"unicode/utf8"
)

// OSC 9;9;"path" is a directory hint from a Windows shell prompt. ConPTY
// may split at any byte, even within the introducer or a UTF-8 character.
// Never buffer arbitrary scrollback or interpret text as a shell command.
type directoryReport struct{ pending []byte }

func (r *directoryReport) read(chunk []byte) string {
	const marker = "\x1b]9;9;"
	if len(r.pending) > 0 {
		chunk = append(r.pending, chunk...)
		r.pending = nil
	}
	var latest string
	for len(chunk) > 0 {
		i := bytes.IndexByte(chunk, 0x1b)
		if i < 0 {
			break
		}
		chunk = chunk[i:]
		if len(chunk) < len(marker) && strings.HasPrefix(marker, string(chunk)) {
			r.pending = bytes.Clone(chunk)
			break
		}
		if !bytes.HasPrefix(chunk, []byte(marker)) {
			chunk = chunk[1:]
			continue
		}
		body := chunk[len(marker):]
		end := bytes.IndexAny(body, "\a\x1b")
		if end < 0 || (body[end] == 0x1b && end+1 == len(body)) {
			if len(chunk) <= 128<<10 {
				r.pending = bytes.Clone(chunk)
			}
			break
		}
		chunk = body[end:]
		if chunk[0] == '\a' {
			chunk = chunk[1:]
		} else if chunk[1] == '\\' {
			chunk = chunk[2:]
		} else {
			continue
		}
		path := bytes.Trim(body[:end], `"`)
		if len(path) > 0 && len(path) <= 128<<10 && utf8.Valid(path) && bytes.IndexAny(path, "\r\n\x00") < 0 {
			latest = string(path)
		}
	}
	return latest
}
