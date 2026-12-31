#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
out=deploy/work-relay
for arch in amd64 arm64; do
  mkdir -p "$out/bin/$arch"
  CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath -ldflags='-s -w' -o "$out/bin/$arch/work-relay" ./cmd/work-relay
done
mkdir -p build/remote
COPYFILE_DISABLE=1 tar -C "$out" -czf build/remote/work-relay-linux.tar.gz README.md LICENSE Caddyfile Dockerfile .dockerignore compose.yaml work-relay.service nginx.conf.example bin/amd64/work-relay bin/arm64/work-relay
