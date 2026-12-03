#!/usr/bin/env bash
# Starts the Settle server image under the homelab web-app chart's constraints
# (user 1000, read-only root filesystem, 16 MiB /tmp, no capabilities, no
# DATABASE_URL) and checks that it serves every file of the release ZIP with the
# right type, falls back to index.html for application routes, 404s for missing
# build output and answers /api/health.
# Usage: container/server/smoke-test.sh IMAGE RELEASE.zip VERSION
set -euo pipefail
image=${1:?image}
zip=${2:?release zip}
version=${3:?version}
name=settle-server-smoke-$$
work=$(mktemp -d)
# shellcheck disable=SC2317,SC2329  # runs through the EXIT trap
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT

unzip -q "$zip" -d "$work/site"
docker run -d --name "$name" -p 127.0.0.1:18081:8080 \
  --user 1000:1000 --read-only --tmpfs /tmp:size=16m,mode=1777 \
  --cap-drop ALL --security-opt no-new-privileges "$image" >/dev/null
base=http://127.0.0.1:18081
for _ in $(seq 30); do
  curl -fs -o /dev/null "$base/api/health" && break
  sleep 1
done
fail=0
expect() { # url status [content-type-prefix]
  local code type
  read -r code type < <(curl -s -o /dev/null -w '%{http_code} %{content_type}\n' "$base$1")
  if [[ $code != "$2" || ( -n ${3:-} && $type != "$3"* ) ]]; then
    echo "FAIL $1: got $code $type, want $2 ${3:-}"; fail=1
  fi
}

# The expected Content-Type of each extension the build produces. An extension
# not listed fails, so a new build output type is a deliberate edit here and not
# a silent application/octet-stream.
declare -A types=(
  [html]=text/html [js]=text/javascript [mjs]=text/javascript [css]=text/css
  [json]=application/json [webmanifest]=application/manifest+json
  [wasm]=application/wasm [onnx]=application/octet-stream
  [png]=image/png [svg]=image/svg+xml [ico]=image/x-icon [jpg]=image/jpeg
  [jpeg]=image/jpeg [webp]=image/webp [woff]=font/woff [woff2]=font/woff2
  [ttf]=font/ttf [pfb]=application/octet-stream [none]=application/octet-stream
  [txt]=text/plain [md]=text/plain [map]=application/json
)

# Every file in the release is served byte for byte, with the expected type.
count=0
while IFS= read -r -d '' file; do
  rel=${file#"$work/site/"}
  fname=${rel##*/}
  ext=none # a file with no extension is served as application/octet-stream
  [[ $fname == *.* ]] && ext=${fname##*.}
  want_type=${types[$ext]:-}
  if [[ -z $want_type ]]; then
    echo "FAIL /$rel: extension '$ext' is not in the expected-types list"; fail=1
  else
    got_type=$(curl -s -o /dev/null -w '%{content_type}' "$base/$rel")
    if [[ $got_type != "$want_type"* ]]; then
      echo "FAIL /$rel: type $got_type, want $want_type"; fail=1
    fi
  fi
  got=$(curl -s "$base/$rel" | sha256sum | cut -d' ' -f1)
  want=$(sha256sum "$file" | cut -d' ' -f1)
  if [[ $got != "$want" ]]; then echo "FAIL /$rel differs from the release"; fail=1; fi
  count=$((count + 1))
done < <(find "$work/site" -type f -print0)
echo "checked $count release files"

# Application routes fall back to index.html; index.html is the build's own,
# with its Content-Security-Policy meta tag in place.
expect / 200 text/html
expect /bills/some/deep/route 200 text/html
grep -q 'http-equiv="Content-Security-Policy"' "$work/site/index.html"
curl -s "$base/" | cmp - "$work/site/index.html"
curl -s "$base/bills/some/deep/route" | cmp - "$work/site/index.html"

# Missing build output is a real 404, never HTML.
for path in /assets/does-not-exist.js /vendor/does-not-exist.wasm /icons/does-not-exist.png; do
  expect "$path" 404
  if curl -s "$base$path" | grep -qi '<html'; then echo "FAIL $path: HTML body"; fail=1; fi
done

# Caching and security headers.
asset=$(cd "$work/site" && find assets -type f | head -n 1)
if [[ -n $asset ]]; then
  curl -sI "$base/$asset" | grep -qi '^cache-control: public, max-age=31536000, immutable' \
    || { echo "FAIL /$asset: not immutable"; fail=1; }
fi
curl -sI "$base/" | grep -qi '^cache-control: no-cache' || { echo "FAIL /: not no-cache"; fail=1; }
headers=$(curl -sI "$base/")
for h in 'x-content-type-options: nosniff' 'referrer-policy: no-referrer' 'x-frame-options: DENY'; do
  grep -qi "^$h" <<<"$headers" || { echo "FAIL /: missing $h"; fail=1; }
done
etag=$(grep -i '^etag:' <<<"$headers" | cut -d' ' -f2- | tr -d '\r')
if [[ -z $etag ]]; then
  echo "FAIL /: no ETag"; fail=1
else
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "If-None-Match: $etag" "$base/")
  [[ $code == 304 ]] || { echo "FAIL /: If-None-Match got $code, want 304"; fail=1; }
fi

# The API.
body=$(curl -s "$base/api/health")
want="{\"status\":\"ok\",\"version\":\"$version\"}"
[[ $body == "$want" ]] || { echo "FAIL /api/health: got $body, want $want"; fail=1; }
expect /api/health 200 application/json
expect /api/nope 404 application/json
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$base/")
[[ $code == 405 ]] || { echo "FAIL POST /: got $code, want 405"; fail=1; }

# Path traversal never returns a file from outside the site.
if curl -s --path-as-is "$base/../etc/passwd" | grep -q '^root:'; then
  echo "FAIL /../etc/passwd returned the file"; fail=1
fi

# The server started cleanly (a write outside /tmp, which the read-only root
# refuses, or a failed import of shared/ shows up as an error), and is running.
logs=$(docker logs "$name" 2>&1)
grep -q 'listening' <<<"$logs" || { echo "FAIL: no listening line in the log"; fail=1; }
if grep -q '"level":"error"' <<<"$logs"; then echo "FAIL: error in the log"; echo "$logs"; fail=1; fi
[[ $(docker inspect -f '{{.State.Running}}' "$name") == true ]] || { echo "FAIL: container not running"; fail=1; }
exit $fail
