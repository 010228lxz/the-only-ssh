#!/usr/bin/env bash
# Bump the version everywhere and build the macOS .app + .dmg.
# Usage: scripts/release-mac.sh [patch|minor|major|X.Y.Z|--current] [--target <triple>]
set -euo pipefail
cd "$(dirname "$0")/.."

bump="${1:-patch}"
shift || true
target_args=()
if [[ "${1:-}" == "--target" ]]; then
  target_args=(--target "${2:?missing target triple}")
fi

current=$(node -p "require('./package.json').version")

if [[ "$bump" == "--current" ]]; then
  new="$current"
elif [[ "$bump" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  new="$bump"
else
  IFS=. read -r maj min pat <<<"$current"
  case "$bump" in
    patch) pat=$((pat + 1)) ;;
    minor) min=$((min + 1)); pat=0 ;;
    major) maj=$((maj + 1)); min=0; pat=0 ;;
    *) echo "Unknown bump: $bump" >&2; exit 1 ;;
  esac
  new="$maj.$min.$pat"
fi

scripts/bump-version.sh "$new"

npm ci --include=optional
npm run tauri build -- "${target_args[@]}" --bundles app,dmg

if [[ ${#target_args[@]} -gt 0 ]]; then
  bundle="src-tauri/target/${target_args[1]}/release/bundle"
else
  bundle="src-tauri/target/release/bundle"
fi

# Remove spaces from DMG names so signed release URLs match.
for f in "$bundle"/dmg/*.dmg; do
  [[ "$f" == *" "* ]] && mv "$f" "${f// /}"
done

echo "Version $new built:"
ls -1 "$bundle"/dmg/*.dmg
echo "$bundle/macos/The Only SSH.app"
