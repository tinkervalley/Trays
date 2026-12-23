#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/scripts"
cp scripts/* "$work/scripts/"
plutil -lint scripts/*.plist
sh -n scripts/postinstall
for arch in arm64 amd64; do
    CGO_ENABLED=1 GOOS=darwin GOARCH=$arch MACOSX_DEPLOYMENT_TARGET=13.0 go build -trimpath -buildvcs=false -ldflags="-s -w" -o "$work/$arch" . &
    if [ "$arch" = arm64 ]; then arm=$!; else intel=$!; fi
done
wait "$arm"
wait "$intel"
bin="$work/scripts/trays-agent"
lipo -create "$work/arm64" "$work/amd64" -output "$bin"
codesign --force --sign "${APP_IDENTITY:--}" --options runtime "$bin"
codesign --verify --all-architectures "$bin"
set --
if [ -n "${INSTALLER_IDENTITY:-}" ]; then set -- --sign "$INSTALLER_IDENTITY"; fi
pkgbuild --nopayload --identifier com.tinkervalley.trays --version "$(cat VERSION)" --scripts "$work/scripts" "$@" "$work/Trays.pkg"
pkgutil --expand-full "$work/Trays.pkg" "$work/expanded"
cmp "$bin" "$work/expanded/Scripts/trays-agent"
cp "$work/Trays.pkg" Trays.pkg
