# Publish the Settle server image: execution plan (Revision 1)

Pull request title: `build: publish the Settle server image`

- **Work item:** `ss-05-server-image` (product, two checkpoints).
- **Plan revision:** 1.
- **Base commit:** `4197d0e1977e846009e3381b4aeddade99d9b8d9` (`main`).
- **Backlog page:** `docs/items/ss-05-server-image.md`.
- **Registry:** `docs/ai-workflow/registry/ss-05-server-image-registry.json`
- **Requirement mapping:** `docs/ai-workflow/requirements/ss-05-server-image-mapping.json`
- **Artifact declarations:** `docs/ai-workflow/registry/ss-05-server-image-artifacts.json`

## Checkpoints

| id | name | depends_on | complexity | session_target |
| --- | --- | --- | --- | --- |
| CP1 | the server serves the built site | - | 2 | 1 |
| CP2 | the image, its smoke test and its publication | CP1 | 2 | 1 |

## Goal

ADR 0007 (decision 3) has one image serve the built site and the API on one
origin, so the app's same-origin Content-Security-Policy stays unchanged.
Build that image: `ghcr.io/rodrigofabreu/settle-server` (linux/arm64). It
holds the release ZIP's site and the server, runs on one port, and is
published beside the static `settle` image with `latest` promoted the same
way.

**What the user sees:** a second image appears with each release. Nothing in
the app, the release ZIP or the static image changes; nothing deploys the new
image yet (`ss-14`).

**What does not change:** `app/`, `shared/`, the release scripts, the static
image (`container/Dockerfile`, `container/nginx.conf`, `container/smoke-test.sh`
and its tags) and the behaviour of the `settle` jobs in
`build-and-publish.yml`.

## Decisions

**The Node server serves the site itself.** The one new mechanism is a small
static-file handler in `server/` (standard library, no dependency). The other
way, nginx in front of Node, means two processes in one container and a
supervisor. The handler reproduces `container/nginx.conf`'s behaviour for the
site; nothing else about the server changes.

**Serving is off unless `SITE_DIR` is set.** `SITE_DIR` names the directory of
the built site. Unset or empty, the server behaves exactly as `ss-04` left it
(every non-API path is the fixed JSON 404), so the existing tests and a
developer's `npm start` are unchanged. When set, start-up fails with a
`ConfigError` naming `SITE_DIR` unless `index.html` is in it. The image sets
`SITE_DIR=/app/site`.

**Routing.** In this order:

1. A route that matches the path and method (`GET /api/health`) answers as
   today.
2. Any other path equal to `/api` or under `/api/` keeps the existing fixed
   JSON answers: 405 with `Allow` for a known path, otherwise 404
   `{"error":"not_found"}`. It never reaches the site, so a mistyped API call
   is a JSON 404, never `index.html`.
3. Otherwise, with a site: `GET` and `HEAD` go to the site handler, and any
   other method answers 405 with `Allow: GET, HEAD` and a fixed body.
4. Otherwise (no site): the fixed JSON 404.

**The site handler follows `nginx.conf`.**

- *Files.* The path is percent-decoded and checked against the site root. A
  path with a NUL, an invalid escape or a `..` segment is a 404, never a
  fallback and never a file outside the root. A path that names a regular file
  is served from it, with `Content-Length`, and `HEAD` sends the headers only.
- *SPA fallback.* A path that is not a regular file, outside `/assets/`,
  `/vendor/` and `/icons/`, answers `index.html` with 200 (nginx's
  `try_files $uri /index.html`). Under those three prefixes a missing path,
  or a directory, is a real 404 with a fixed plain body, never HTML: a worker
  or WASM loader must not receive HTML.
- *Types.* A table by extension: nginx's defaults for the types the build
  produces, plus the five `nginx.conf` adds (`mjs` as `text/javascript`,
  `webmanifest` as `application/manifest+json`, `onnx` as
  `application/octet-stream`, `ttf` as `font/ttf`, `md` as `text/plain`),
  with `application/octet-stream` for an unknown extension, as nginx's
  `default_type`. Text types carry no charset, as nginx's `mime.types` gives
  none.
- *Headers on every site response* (200, 304 and 404): `X-Content-Type-Options:
  nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`. The API's
  responses are left as they are. `Cache-Control` is `public, max-age=31536000,
  immutable` under `/assets/` (Vite hashes those names) and `no-cache`
  elsewhere, including the fallback `index.html`. A 404 carries the same
  headers as other responses under its prefix.
- *Revalidation.* A strong `ETag` from the file's size and modification time,
  and `304` for a matching `If-None-Match`, so `no-cache` revalidates cheaply,
  as nginx does.
- *The Content-Security-Policy* is the `<meta>` tag in `index.html`
  (`app/cspMeta.ts`); the handler sends `index.html` byte for byte and adds
  no CSP header.
- *Logging.* The site is one route named `site` to the logger, so a log line
  has the method, the status, the duration and `route: site`, and never a
  path or query (the `ss-04` privacy rule, enforced by test, now covers the
  site paths). A client that hangs up mid-file is not logged as a failure.

**Deliberately not done:** compression and `Range` requests. nginx gzips text
and WASM; this server does not. The deployment is a private network, the
saving is small there, and compression is a second mechanism. It is recorded
in `server/README.md` as a known difference from the static image, to be
decided when a deployment shows it matters.

**The image.** `container/server/Dockerfile`, built from a context that
`container/server/make-context.sh` assembles (the release ZIP as `settle.zip`,
`server/package.json`, the non-test files of `server/src/` and
`shared/src/`, and the Dockerfile), because the image needs files from two
places and the ZIP, which is not in the repository. One script builds that
context for both the pull-request job and the release job, so they cannot
differ.

- A first stage unpacks the ZIP on the build platform with the same checks as
  `container/Dockerfile` (index, notices, licences, both models, the ONNX
  Runtime WASM), so an ARM64 build needs no emulation.
- The final stage is `node:24-alpine3.22` (the app's Node major, `app/.nvmrc`),
  with the server at `/app/server/` and `shared/` at `/app/shared/`, so the
  server's relative imports of `../../shared/src/` resolve as they do in the
  repository, and the site at `/app/site/`. There is no `npm install`: the
  server has no runtime dependency.
- `/app/package.json` holds `{"type":"module"}`, so Node reads both the
  server's and `shared/`'s `.ts` files as modules, since `shared/` has no
  package file of its own. A build step asserts `/app/package.json` exists (`test -f`) and
  imports a `shared/` module with Node, so a mistake here fails the build, not
  the first request that needs `shared/`.
- It runs as `node` (1000:1000) with `PORT=8080`, `SITE_DIR=/app/site` and
  `SETTLE_VERSION` from a build argument, and does not set `DATABASE_URL`
  (there is no database yet). Everything is read-only; the server writes
  nothing, so only `/tmp` is writable, as the homelab `web-app` chart
  mounts it. The labels are those of the static image, with the title
  `Settle server`.

**Publication.** `build-and-publish.yml` gains a `server-image` job and a
`server-latest` job next to `image` and `latest`. `server-image` needs
`release` and repeats `image`'s steps with `IMAGE` set to
`ghcr.io/rodrigofabreu/settle-server`: check the tag; download the ZIP and check it
against the release's digest; refuse to overwrite a published version; build
from `make-context.sh`; smoke-test; push a plain manifest tagged `X.Y.Z` and
the commit SHA. `server-latest` calls the same `promote-image.yml` for
`settle-server`. The two images are independent: neither job waits for the
other, so a failure in one never blocks the other.

A published version cannot be rebuilt, so a failed run could not be retried
for one image without failing the other at "refuse to overwrite". The
workflow therefore gains an input `images` (`all`, the default, `settle` or
`settle-server`) on both triggers. `image` and `latest` run unless it is
`settle-server`; the new jobs run unless it is `settle`. With the default,
`image` and `latest` behave exactly as today.

**Running it.** The first release after this merge is the first real run of the
new jobs; nothing here can exercise a push to the registry or the promotion
before then. The pull request proves everything up to the push: the image
builds and passes the smoke test on a native ARM64 runner, from the same
steps the release job uses.

<!-- CP1 -->
## CP1: the server serves the built site

**Files:**
`server/src/config.ts`,
`server/src/config.test.ts`,
`server/src/site.ts`,
`server/src/site.test.ts`,
`server/src/handler.ts`,
`server/src/handler.test.ts`,
`server/src/server.ts`,
`server/src/server.test.ts`,
`server/src/main.test.ts`,
`server/README.md`

`config.ts` reads `SITE_DIR` (an unset or empty value is unset) into
`Config.siteDir`. `site.ts` is `createSiteHandler(root)`: it returns the
`GET`/`HEAD` handler described above, and an async check that `index.html` is in
`root`, which `startServer` runs before it listens and turns into the
`ConfigError` naming `SITE_DIR`. `handler.ts` takes an optional site handler
and routes as decided; `server.ts` builds it from `config.siteDir`.
`README.md` documents `SITE_DIR` and the known difference from the static
image (no compression, no `Range`).

**Tests** (Vitest, real sockets on port 0, a temporary site directory):

- `config.test.ts`: `SITE_DIR` read, unset and empty.
- `site.test.ts`, with a temporary directory holding `index.html`, a hashed
  file under `assets/`, a `vendor/` WASM and `.mjs`, an `.onnx`, a
  `manifest.webmanifest`, a `.ttf`, a `.md` and a file with an unknown
  extension: each file's bytes, `Content-Type` and `Content-Length`; `/`
  and an unknown route `/bills/some/deep/route` answer the `index.html` bytes
  with 200, `text/html` and `Cache-Control: no-cache`; a missing file and a
  directory under `/assets/`, `/vendor/` and `/icons/` answer 404 with a
  non-HTML type and no `index.html` bytes; the three security headers on a
  200, a 304 and a 404; `immutable` only under `/assets/`; `ETag`, `304` for a
  matching `If-None-Match` and 200 for a stale one; `HEAD` has the headers of
  its `GET` and no body; `POST /` is 405 with `Allow: GET, HEAD`; `/..%2f`,
  `/%2e%2e/x`, `/a/../../x`, a NUL (`%00`) and `/%E0%A4%A` (invalid escape)
  never return a file from outside the root (the test puts a marker file
  beside the root) and answer 404; a symlink inside the root pointing outside
  it is not followed (404). `index.html` is served byte for byte.
- `handler.test.ts`: `/api/health` is unchanged with a site; `/api/nope` and
  `/api` answer the JSON 404 and `POST /api/health` the 405 with `Allow: GET`,
  none of them `index.html`; without a site, `/` is still the JSON 404.
  **The privacy rule** is extended: requests to site paths whose path and
  query carry `SECRET-MARKER-123` (a file hit, a fallback and a 404) leave the
  marker in no log line, and each logs `route: site`.
- `server.test.ts`: `startServer` with a `siteDir` serves `index.html` and the
  health route over one port; with a directory without `index.html` it rejects
  with a `ConfigError` that names `SITE_DIR`; a client that closes the
  connection mid-file does not log a failure.
- `main.test.ts`: `node src/main.ts` with `SITE_DIR` set and `PORT=0` serves
  `/` and `/api/health` and exits 0 on `SIGTERM`; with `SITE_DIR` naming a
  directory without `index.html` it exits 1 and names `SITE_DIR`.

Then, from `server/` after `npm ci`: `typecheck`, `lint`, `format:check` and
`npm test` pass. A `console.log(req.url)` added to `site.ts` makes the privacy
test fail, and is then reverted.

**Migration:** none; there is no stored data.
<!-- /CP1 -->

<!-- CP2 -->
## CP2: the image, its smoke test and its publication

**Files:**
`container/server/Dockerfile`,
`container/server/make-context.sh`,
`container/server/smoke-test.sh`,
`.github/workflows/tests.yml`,
`.github/workflows/build-and-publish.yml`,
`container/README.md`

`make-context.sh CONTEXT_DIR RELEASE.zip` creates `CONTEXT_DIR` (refusing a
non-empty one) with the context described above and `chmod -R a+rX`. The
`Dockerfile` is as decided.

`smoke-test.sh IMAGE RELEASE.zip VERSION` is `container/smoke-test.sh`'s
counterpart, run under the same constraints: `--user 1000:1000 --read-only
--tmpfs /tmp:size=16m,mode=1777 --cap-drop ALL --security-opt
no-new-privileges`, with no `DATABASE_URL`, on port 18081. It checks:

- every file of the release ZIP is served byte for byte, and every file's
  `Content-Type` equals an expected value from a list in the script, which
  fails on an extension it does not list (so a new build output type is a
  deliberate edit, not a silent `application/octet-stream`);
- `/` and a deep route answer `index.html` with 200, and `/` is `index.html`
  byte for byte, with its Content-Security-Policy meta tag in place;
- a missing `/assets/`, `/vendor/` and `/icons/` file is 404, not HTML;
- `Cache-Control` is immutable under `/assets/` and `no-cache` elsewhere, the
  three security headers are present, and `If-None-Match` with the `ETag` gets
  304;
- `/api/health` is 200 JSON with `{"status":"ok","version":"<VERSION>"}`, an
  unknown `/api/` path is a JSON 404, and `POST /` is 405;
- a request with `--path-as-is` to `/../etc/passwd` does not return the
  file's content;
- the server logs a `listening` line and no error line, so a write outside
  `/tmp` (which the read-only root would refuse) or a failed import of
  `shared/` shows up, and the container is still running at the end.

`tests.yml`'s `image` job also builds the server image: after the existing
steps it runs `make-context.sh` with the CI ZIP, `docker buildx build
--platform linux/arm64 --load --build-arg SETTLE_VERSION=0.0.0-ci`, then
`smoke-test.sh`; its `shellcheck` step also covers `container/server/*.sh`,
and the header comment names the server image. `build-and-publish.yml` is
changed as decided: the `images` input, `server-image` and `server-latest`,
with `image` and `latest` unchanged except for the added condition on
`inputs.images`; its header comment names the new image and the input.
`container/README.md` gains a short "Server image" section: what it is, the
tags, the constraints, how it is built and tested, the retry input, and that
the package must be made readable (or granted) like `settle`.

**Tests:** `shellcheck` passes on the three scripts and the two workflow files
parse as YAML. The two workflow files are
protected by exact path in `implementation_stage.protected_paths` of the
artifact declarations (the `.github/` prefix stays excluded, and exact paths are
checked first): `classify_path_implementation_stage` returns `protected` for both,
and `.github/workflows/ci.yml` stays `excluded`, so a change to either workflow
changes the implementation review content. With Docker and a built release ZIP available, the image is
built, `smoke-test.sh` passes, and each of three deliberate breaks is tried
alone and reverted: dropping a release file from the image fails the byte
check; serving the fallback `index.html` for a missing `/assets/` file fails
the 404 check; a missing `/app/package.json` fails the image build's own
explicit `test -f /app/package.json` step (Node 24 can detect module syntax
without the file, so the `shared/` import alone would not fail). Where
Docker is not available the job's sandbox says so and the `Image` job of the
pull request is the evidence: it builds and smoke-tests the image on ARM64.
The static image's jobs and files are not edited: `git diff` shows no change
to `container/Dockerfile`, `container/nginx.conf` or `container/smoke-test.sh`.

**Migration:** none; there is no stored data.
<!-- /CP2 -->

## Out of scope

A database or `DATABASE_URL`'s use, authentication, compression, `Range`
requests, a ledger route, changes to the static image or its tags, changes to
`app/`, `shared/` or the release scripts, the deployment in the homelab
(`ss-14`), and the package's visibility on the registry (a setting on GitHub,
noted in `container/README.md`).

## Pull request

`build: publish the Settle server image`. It is not a feature or a fix in the
released site, so the release is a patch one; each release from then on also
publishes `ghcr.io/rodrigofabreu/settle-server`.
