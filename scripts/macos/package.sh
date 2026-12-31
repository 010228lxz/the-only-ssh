#!/bin/bash
# Run after building the tagged app with the public key and both Mac targets.
set -euo pipefail
cd "$(dirname "$0")/../.."
app=${1:?Pass the universal .app path}
out=${2:?Pass the output directory}
version=$(node -p "require('./package.json').version")
name="TheOnlySSH_${version}_universal.dmg"
binary="$app/Contents/MacOS/the-only-ssh"
test "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" = "$version"
archs=$(lipo -archs "$binary")
for arch in arm64 x86_64; do grep -qw "$arch" <<<"$archs"; done
codesign --verify --deep --strict --verbose=2 "$app"
test -f "$app/Contents/Resources/icon.icns"
mkdir -p "$out"
test ! -e "$out/$name"
dmgbuild -s scripts/macos/layout.py -D "app=$app" "The Only SSH Beta" "$out/$name"
hdiutil verify "$out/$name"
mount=$(mktemp -d)
hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount" "$out/$name"
trap 'hdiutil detach "$mount"' EXIT
test "$(readlink "$mount/Applications")" = /Applications
test -s "$mount/.background.tiff"
test -s "$mount/.DS_Store"
codesign --verify --deep --strict --verbose=2 "$mount/The Only SSH.app"
cmp "$binary" "$mount/The Only SSH.app/Contents/MacOS/the-only-ssh"
(cd "$out" && shasum -a 256 "$name" > SHA256SUMS)
