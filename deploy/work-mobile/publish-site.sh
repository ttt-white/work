#!/bin/sh
# Run from an unpacked, verified Linux release. Switch static files only.
set -eu
cd "$(dirname "$0")"
root=/srv/work-mobile
stamp=$(date -u +%Y%m%dT%H%M%SZ)
release="$root/releases/$stamp"
origin=$(sed -n 's/^WORK_MOBILE_ORIGIN=//p' /etc/work-mobile/gateway.env)
host=$(printf '%s' "$origin" | sed -n 's|^https://\([A-Za-z0-9.-]*\):9443$|\1|p')
test -n "$host"
test -f site/index.html
test -d site/assets
test -z "$(find site -type l -print -quit)"
install -d -m 0755 "$root/releases"
previous=$(readlink "$root/current" || true)
case "$previous" in ''|releases/*) ;; *) echo 'Unexpected current symlink' >&2; exit 1 ;; esac
mkdir -m 0755 "$release" "$release/mobile" "$release/mobile/assets"
install -m 0644 site/index.html "$release/mobile/index.html"
install -m 0644 site/assets/* "$release/mobile/assets/"
# Keep only the previous version's original Vite assets for open tabs lazily
# loading the QR scanner or Markdown preview. Avoid accumulating older builds.
(cd site/assets && find . -maxdepth 1 -type f -printf '%f\n' | sort) > "$release/assets.list"
if test -n "$previous"; then
    prior="$root/$previous"
    if ! test -f "$prior/assets.list"; then
        (cd "$prior/mobile/assets" && find . -maxdepth 1 -type f -printf '%f\n' | sort) > "$release/previous.list"
    else
        cp "$prior/assets.list" "$release/previous.list"
    fi
    while IFS= read -r name; do
        case "$name" in ''|.*|*[!a-zA-Z0-9_.-]*) exit 1 ;; esac
        if ! test -e "$release/mobile/assets/$name"; then
            ln "$prior/mobile/assets/$name" "$release/mobile/assets/$name"
        fi
    done < "$release/previous.list"
fi
switch_site() {
    ln -s "$1" "$root/.next-$$"
    mv -Tf "$root/.next-$$" "$root/current"
}
check_site() {
    curl -fsS --noproxy '*' --max-time 10 --resolve "$host:9443:127.0.0.1" "$origin/mobile/" -o "$release/check.html" &&
    cmp -s site/index.html "$release/check.html" &&
    curl -fsS --noproxy '*' --max-time 10 --resolve "$host:9443:127.0.0.1" "$origin/mobile/healthz" -o /dev/null
}
switch_site "releases/$stamp"
if ! check_site; then
    if test -n "$previous"; then switch_site "$previous"; else unlink "$root/current"; fi
    echo 'HTTPS check failed. Reverted the site switch.' >&2
    exit 1
fi
rm -f "$release/check.html"
printf 'Current %s\nPrevious %s\n' "releases/$stamp" "$previous"
