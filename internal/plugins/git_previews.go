package plugins

import (
	"bytes"
	"context"
	"strconv"
	"strings"
)

// SSH and self-hosted Git catalogs have no raw-file endpoint. Reuse the pinned
// temporary repository while it is open. Only read regular blobs listed by
// the catalog, bounded in both size and number. Previews are optional.
func cacheGitPreviews(ctx context.Context, dir, commit, root string, releases []Release) {
	byPath := map[string]Image{}
	for _, r := range releases {
		for _, img := range r.Manifest.Images {
			if safePath(img.Path) && digestPattern.MatchString(img.SHA256) {
				byPath[img.Path] = img
			}
		}
	}
	if len(byPath) == 0 {
		return
	}
	listing, err := gitOutput(ctx, dir, 4<<20, "", "ls-tree", "-r", "-z", "-l", commit)
	if err != nil {
		return
	}
	var names strings.Builder
	var images []Image
	seen := map[string]bool{}
	total := 0
	for line := range bytes.SplitSeq(listing, []byte{0}) {
		header, name, ok := strings.Cut(string(line), "\t")
		img, exists := byPath[name]
		if !ok || !exists || seen[img.SHA256] {
			continue
		}
		fields := strings.Fields(header)
		if len(fields) != 4 || fields[1] != "blob" || (fields[0] != "100644" && fields[0] != "100755") || !commitPattern.MatchString(fields[2]) {
			continue
		}
		n, err := strconv.Atoi(fields[3])
		if err != nil || n <= 0 || n > maxPreviewSize || total+n > maxPreviewCache {
			continue
		}
		seen[img.SHA256] = true
		if readPreview(root, img) != nil {
			continue
		}
		names.WriteString(fields[2] + "\n")
		images = append(images, img)
		total += n
		if len(images) >= 256 {
			break
		}
	}
	if len(images) == 0 {
		return
	}
	raw, err := gitOutput(ctx, dir, total+len(images)*100, names.String(), "cat-file", "--batch")
	if err != nil {
		return
	}
	for _, img := range images {
		if ctx.Err() != nil {
			return
		}
		header, body, ok := bytes.Cut(raw, []byte{'\n'})
		fields := strings.Fields(string(header))
		if !ok || len(fields) != 3 || fields[1] != "blob" {
			return
		}
		n, err := strconv.Atoi(fields[2])
		if err != nil || n <= 0 || n > maxPreviewSize || n >= len(body) || body[n] != '\n' {
			return
		}
		b := body[:n]
		raw = body[n+1:]
		if matchesImage(b, img) {
			if _, err = imageURL(img.Path, b, false); err == nil {
				cachePreview(root, img.SHA256, b)
			}
		}
	}
}
