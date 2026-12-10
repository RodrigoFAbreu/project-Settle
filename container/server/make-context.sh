#!/usr/bin/env bash
# Assembles the Docker build context for the Settle server image: the release
# ZIP (as settle.zip), server/package.json and package-lock.json, the non-test
# sources of server/src, server/src/db and shared/src, and the Dockerfile. The image needs files from two places in
# the repository plus the release ZIP, which is not in it; the pull-request job
# and the release job both build their context with this script, so they cannot
# differ.
# Usage: container/server/make-context.sh CONTEXT_DIR RELEASE.zip
set -euo pipefail
dir=${1:?context directory}
zip=${2:?release zip}
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)

if [[ -e $dir ]] && [[ -n $(ls -A "$dir") ]]; then
  echo "make-context: $dir is not empty" >&2
  exit 1
fi
[[ -f $zip ]] || { echo "make-context: $zip is not a file" >&2; exit 1; }

mkdir -p "$dir/server/src/db" "$dir/shared/src"
cp "$zip" "$dir/settle.zip"
cp "$root/server/package.json" "$root/server/package-lock.json" "$dir/server/"
for sub in server/src server/src/db shared/src; do
  for file in "$root/$sub/"*.ts; do
    case $file in *.test.ts | */testDatabase.ts) continue ;; esac
    cp "$file" "$dir/$sub/"
  done
done
cp "$root/container/server/Dockerfile" "$dir/Dockerfile"
chmod -R a+rX "$dir"
