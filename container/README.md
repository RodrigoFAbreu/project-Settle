# Container image

Settle is a static site (React/Vite, no backend, no database). The release ZIP
(`settle-vX.Y.Z.zip`, built by `build-and-publish.yml`) is the only input. This directory
packages it into an unprivileged nginx image that the homelab runs.

|       |                                                                                                 |
| ----- | ----------------------------------------------------------------------------------------------- |
| Image | `ghcr.io/rodrigofabreu/settle` (`linux/arm64`)                                                  |
| Tags  | `X.Y.Z` (immutable), the source commit SHA, and `latest` (the newest completed release)         |
| Port  | 8080, user 101, read-only root filesystem, writes only to `/tmp`                                |
| Files | `Dockerfile`, `nginx.conf`, `smoke-test.sh`; workflow `.github/workflows/build-and-publish.yml` |

## How a release becomes an image

0. On every PR, the `image` job of `tests.yml` (part of `ci.yml`) builds the image from that
   commit's own app build and runs `smoke-test.sh`, so a change here is
   checked before it merges.
1. A PR merges to `main`; `ci.yml` re-runs CI on the merged commit and then
   calls `build-and-publish.yml`, whose `release` job publishes `vX.Y.Z` with
   `settle-vX.Y.Z.zip`.
2. Its `image` job packages that tag. A release created by `GITHUB_TOKEN`
   cannot trigger other workflows, so it runs in the same workflow.
3. `image` downloads the ZIP, checks it against the SHA-256 digest GitHub
   records for the release asset, refuses to overwrite an existing `X.Y.Z` tag,
   builds the image on a native ARM64 runner and runs `smoke-test.sh` on it.
4. It then pushes `X.Y.Z` and the commit SHA as one plain manifest, and the
   shared `promote-image.yml` (RodrigoFAbreu/action-workflows) copies that
   digest to `latest`.
5. In the homelab, Argo CD Image Updater follows the digest behind `latest` and
   Argo rolls the Deployment (homelab-gitops, `namespaces/apps/settle`).

To package an existing release, or to retry after a failure, run **Build and publish** from
the Actions tab with the tag (for example `v0.7.0`). A version already
published cannot be rebuilt; a change to `container/` ships as the next release
(use a `build:` PR title).

## What the image guarantees

- It contains exactly the release ZIP: models, OCR/PDF/HEIC/QR WASM and
  workers, fonts, `THIRD_PARTY_NOTICES.md` and `vendor/licenses/`. The build
  fails if the notices, licences, models or ONNX Runtime WASM are missing, and
  `smoke-test.sh` compares every served file byte for byte with the ZIP.
- Unknown application paths return `index.html` (SPA fallback); missing files
  under `/assets/`, `/vendor/` and `/icons/` return a real 404, never HTML.
- WASM, ES modules (`.mjs`), the web manifest and the ONNX models get correct
  types. `/assets/*` is immutable-cached; everything else revalidates.
- The Content-Security-Policy is the `<meta>` tag upstream builds into
  `index.html` (`app/cspMeta.ts`). nginx neither adds nor changes it, and adds
  only `nosniff`, `no-referrer` and `X-Frame-Options: DENY`.

## Running locally

```sh
gh release download v0.7.0 --pattern 'settle-v0.7.0.zip' --output container/settle.zip
docker build -t settle container
container/smoke-test.sh settle container/settle.zip
docker run --rm -p 8080:8080 --read-only --tmpfs /tmp settle
```

(`container/settle.zip` is git-ignored.)

## Server image

`ghcr.io/rodrigofabreu/settle-server` (linux/arm64) is the Settle server
(`server/`) with the release's site: one process, one port (8080), the site and
`/api` on one origin, so the app's same-origin Content-Security-Policy stays
unchanged. Nothing deploys it yet (`ss-14`).

- **Tags.** `X.Y.Z` and the commit SHA, pushed as one plain manifest by the
  `server-image` job of `build-and-publish.yml`; `server-latest` promotes it to
  `latest` through the same `promote-image.yml` as `settle`.
- **Constraints.** It runs as `node` (1000:1000) with a read-only root, only
  `/tmp` writable, and `PORT=8080`, `SITE_DIR=/app/site` and `SETTLE_VERSION`
  set. It sets no `DATABASE_URL`: the deployer supplies it (`ss-14`), and
  without it the server runs without `/api/v1`. It carries
  `src/db/migrate-cli.ts`, so `node src/db/migrate-cli.ts` migrates.
- **Build.** `container/server/make-context.sh CONTEXT_DIR RELEASE.zip`
  assembles the build context (the ZIP, `server/package.json` and
  `package-lock.json`, the non-test files of `server/src/`, `server/src/db/`
  and `shared/src/`, and the Dockerfile); the pull request job and the release
  job both use it. The server's one runtime dependency is `pg`, installed with
  `npm ci --omit=dev --ignore-scripts`.
- **Test.** `container/server/smoke-test.sh IMAGE RELEASE.zip VERSION` is the
  counterpart of `smoke-test.sh`, on port 18081. The `image` job of `tests.yml`
  builds and runs it on every pull request.
- **Retry.** The `images` input of **Build and publish** (`all`, `settle` or
  `settle-server`) rebuilds one image: a published version cannot be rebuilt, so
  retrying `all` would fail the image that already succeeded. The two images
  are independent; neither job waits for the other.
- **Registry access.** Like `settle`: make the package readable (or grant the
  pulling account read access) once it exists.
- **Known difference.** No compression and no `Range` requests (`server/README.md`).

## Registry access

The workflow publishes with the repository's `GITHUB_TOKEN`. The package must
be readable by whoever pulls it: make `ghcr.io/rodrigofabreu/settle` public (the
repository is public, and the image holds only the public release), or grant
the pulling account read access.

## Upgrading

Re-check upstream requirements at each upgrade: a release that adds a backend,
database, upload storage or new response headers needs changes here and in the
homelab deployment, not just a new image.
