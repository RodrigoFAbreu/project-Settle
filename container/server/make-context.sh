#!/usr/bin/env bash
# Assembles the Docker build context for the Settle server image: the release
# ZIP (as settle.zip), server/package.json, the non-test sources of server/src
# and shared/src, and the Dockerfile. The image needs files from two places in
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

mkdir -p "$dir/server/src" "$dir/shared/src"
cp "$zip" "$dir/settle.zip"
cp "$root/server/package.json" "$dir/server/package.json"
for pair in server shared; do
  for file in "$root/$pair/src/"*.ts; do
    case $file in *.test.ts) continue ;; esac
    cp "$file" "$dir/$pair/src/"
  done
done
cp "$root/container/server/Dockerfile" "$dir/Dockerfile"
chmod -R a+rX "$dir"
