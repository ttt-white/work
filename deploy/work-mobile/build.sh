#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
pnpm build:mobile
out=build/mobile
for arch in amd64 arm64; do
    CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath -buildvcs=false -ldflags='-s -w' -o "$out/work-mobile-linux-$arch" ./cmd/work-mobile
done
node scripts/compress-mobile.mjs
# Include only explicit runtime files and configuration. Never package local secrets.
COPYFILE_DISABLE=1 tar --no-xattrs -czf "$out/work-mobile-linux.tar.gz" -C "$PWD/$out" site work-mobile-linux-amd64 work-mobile-linux-arm64 -C "$PWD/deploy/work-mobile" work-mobile.service work-mobile-renew.service work-mobile-renew.timer reload-nginx acme.conf nginx.conf.example publish-site.sh README.md
(cd "$out" && if command -v sha256sum >/dev/null 2>&1; then
    sha256sum work-mobile-linux.tar.gz > work-mobile-linux.tar.gz.sha256
else
    shasum -a 256 work-mobile-linux.tar.gz > work-mobile-linux.tar.gz.sha256
fi)
