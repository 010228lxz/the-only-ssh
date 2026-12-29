#!/usr/bin/env bash
# Set or bump the app version in every file that carries it.
# Usage: scripts/bump-version.sh [patch|minor|major|X.Y.Z]   (default: patch)
set -euo pipefail
cd "$(dirname "$0")/.."

bump="${1:-patch}"
current=$(node -p "require('./package.json').version")

if [[ "$bump" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  new="$bump"
else
  IFS=. read -r maj min pat <<<"$current"
  case "$bump" in
    patch) pat=$((pat + 1)) ;;
    minor) min=$((min + 1)); pat=0 ;;
    major) maj=$((maj + 1)); min=0; pat=0 ;;
    *) echo "Unknown bump: $bump (use patch|minor|major|X.Y.Z)" >&2; exit 1 ;;
  esac
  new="$maj.$min.$pat"
fi

if [[ "$new" == "$current" ]]; then
  echo "Version already $current"
  exit 0
fi

CUR="$current" NEW="$new" node - <<'EOF'
const fs = require("fs");
const { CUR, NEW } = process.env;
const edit = (file, fn) => fs.writeFileSync(file, fn(fs.readFileSync(file, "utf8")));
const replaceFirst = (s, from, to) => {
  if (!s.includes(from)) throw new Error(`pattern not found: ${from}`);
  return s.replace(from, to);
};
edit("package.json", (s) => replaceFirst(s, `"version":"${CUR}"`, `"version":"${NEW}"`));
edit("package-lock.json", (s) => {
  const j = JSON.parse(s);
  j.version = NEW;
  j.packages[""].version = NEW;
  return JSON.stringify(j, null, 2) + "\n";
});
edit("src-tauri/tauri.conf.json", (s) => replaceFirst(s, `"version": "${CUR}"`, `"version": "${NEW}"`));
edit("src-tauri/Cargo.toml", (s) => replaceFirst(s, `version = "${CUR}"`, `version = "${NEW}"`));
edit("src-tauri/Cargo.lock", (s) =>
  replaceFirst(s, `name = "the-only-ssh"\nversion = "${CUR}"`, `name = "the-only-ssh"\nversion = "${NEW}"`));
EOF

echo "Bumped $current -> $new"
