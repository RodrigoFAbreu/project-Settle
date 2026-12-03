# Active Milestone

## Last completed: ss-05-server-image — Publish the Settle server image

M5.5 slice 5. The Node server serves the built site when `SITE_DIR` is set
(`server/src/site.ts`, routing in `handler.ts`, start-up check in `server.ts`),
and a `settle-server` image (`container/server/`) is built, smoke-tested and
published beside the static image (`tests.yml`, `build-and-publish.yml`, the
`images` input). Two checkpoints. Accepted on 2026-12-03, by policy.

- **Verification:** seven functional flows passed; PR #20 checks are green.
  The ARM64 build, the push and the promotion are first exercised by the
  pull request's `Image` job and the first release.
- **Optional findings:** eight. Four fixed, four dropped with reasons (the
  percent-encoded and double-slash `/api` paths reaching the site fallback, the
  unused `.map` type, the free-string `images` input). See
  `docs/milestones/completed/ss-05-server-image-findings.md`.
- **Plan:** archived at `docs/milestones/completed/ss-05-server-image-PLAN.md`.

## Previously completed: ss-04-server-skeleton — Add the server skeleton with a health endpoint

M5.5 slice 4. A `server/` package (Node 24 standard library, no runtime
dependencies) that starts, answers `GET /api/health`, logs without logging
data, and shuts down cleanly. Two checkpoints. Accepted on 2026-11-29, by policy.

- **CP1:** the package, config, logger, identity, handler, server and `main.ts`,
  with six test files (33 tests). From `server/`, `typecheck`, `lint`,
  `format:check` and `npm test` pass.
- **CP2:** a `server` job in `.github/workflows/tests.yml`; `ci.yml` is
  unchanged. `CLAUDE.md`'s testing line and `shared/README.md` mention `server/`.
- **Verification:** eight functional flows passed; the app's four checks pass
  with unchanged counts; PR #18 checks are green.
- **Optional findings:** twelve. Four fixed in the code and tests, eight dropped
  with reasons (plan and classification bookkeeping, wrapping, two small test
  gaps). See `docs/milestones/completed/ss-04-server-skeleton-findings.md`.
- **Plan:** archived at `docs/milestones/completed/ss-04-server-skeleton-PLAN.md`.

## Previously completed: ss-03-shared-domain — Share the domain types and validators in one package

M5.5 slice 3. Behaviour-neutral move of five modules into `shared/` at the
repository root, imported by relative path (`money`, `bill`, `household`,
`records`, and the pure readers of the draft). Three checkpoints.
`app/src/data/sharedBoundary.test.ts` fails if a `shared/src/` file imports
anything but a relative path inside `shared/src/`. Accepted on 2026-11-27.

- **Verification:** `typecheck`, `lint`, `format:check` pass; full `npm test`
  passes (100 files, 1697 passed, 1 skipped). The release build and verify
  scripts pass and the built file list equals the baseline's. Seven functional
  flows passed. Browser flows were not run by the implementer.
- **Optional findings:** fourteen, all dropped with reasons (plan wording, stale
  comment and doc paths, bookkeeping). See
  `docs/milestones/completed/ss-03-shared-domain-findings.md`.
- **Plan:** archived at `docs/milestones/completed/ss-03-shared-domain-PLAN.md`.

## Previously completed: ss-02-store-interface — Put the ledger behind a store interface

M5.5 slice 2. Behaviour-neutral refactor, three checkpoints: the ledger sits
behind `LedgerStore` (`app/src/data/ledgerStore.ts`, IndexedDB binding
`createIdbStore`, selected by `activeStore(db)`); the 14 consumers read `store`
from `useHouseholdData()`; `app/src/data/seam.test.ts` fails if a non-test file
outside `src/data/` imports `repository.ts`. Accepted on 2026-11-26.

- **Verification:** `typecheck`, `lint`, `format:check` pass; full `npm test`
  passes (99 files, 1694 tests, 1 skipped). Browser flows were not run by the
  implementer.
- **Optional findings:** five, all dropped with reasons (two plan wording, one
  cosmetic parameter name, two seam-guard hardenings no consumer needs yet). See
  `docs/milestones/completed/ss-02-store-interface-findings.md`.
- **Plan:** archived at `docs/milestones/completed/ss-02-store-interface-PLAN.md`.

## Earlier: ss-01-adr — Record the self-hosted storage decisions

ADR 0007 (`docs/adr/0007-self-hosted-ledger-store.md`), the first slice of
**M5.5 Self-hosted central storage** (14 slices, `docs/items/milestone-5-5.md`).
Docs only, one checkpoint; `docs/ROADMAP.md`'s M5.5 section points at the ADR.
Accepted on 2026-11-25.

- **CP1:** the ADR written. `typecheck`, `lint`, `format:check` and `npm test`
  pass (1685 tests, 1 skipped).
- **Optional findings:** eighteen. Eight fixed in the ADR, four dropped with
  reasons, six follow-ups for ss-09 and ss-11 to settle. See
  `docs/milestones/completed/ss-01-adr-findings.md`.
- **Plan:** archived at `docs/milestones/completed/ss-01-adr-PLAN.md`.

## Earlier: lidl-layout-fixture — Lidl receipt layout as a text fixture

One invented whole-receipt text fixture of the Lidl layout
(`26-pt-lidl-desconto-sublinhado`), so the existing fixture test guards it.
No app code changes. Accepted on 2026-11-22.

- **CP1:** `.txt` and `.expected.json` added under
  `app/src/features/receipt/fixtures/text/`. The expected file is the parser's
  output, checked by hand: seven items summing to the total 34,66, no warnings.
  `typecheck`, `lint`, `format:check` and `npm test` pass (1681 tests); a
  changed price in the `.txt` makes the case fail, and reverting the v0.7.3
  parser fix makes only this case fail.
- **Optional findings:** four, all dropped with reasons. Two note that a text
  fixture cannot guard the v0.7.4 PDF text-layer fix or the v0.7.5 lost-name
  weighed-line fix (both have their own unit tests); two note that the
  invented tax table does not reconcile with the items (the parser ignores
  it). See `docs/milestones/completed/lidl-layout-fixture-findings.md`.
- **Plan:** archived at `docs/milestones/completed/lidl-layout-fixture-PLAN.md`.

## In progress: ss-06-db-schema — Add the PostgreSQL schema and migration runner

M5.5 slice 6. Three checkpoints (plan: `docs/milestones/ss-06-db-schema-PLAN.md`).

- **CP1 (complete):** the migration runner (`server/src/db/migrate.ts`: one
  transaction, advisory lock, newer-database refusal), the typed `pg` client
  (`connect.ts`), `npm run migrate` (`migrate-cli.ts`, never prints the URL) and
  the per-test schema helper (`testDatabase.ts`). `pg` is the server's first
  runtime dependency. From `server/`, `typecheck`, `lint`, `format:check` and
  `npm test` pass against PostgreSQL 17 (94 tests; 8 pass and 9 are skipped
  without `TEST_DATABASE_URL`).
- **CP2 (complete):** schema version 1 (`server/src/db/schema.ts`: households,
  members, expenses, settlements, each with `v` and a server-owned `rev`; the
  household is the only foreign key, `ON DELETE CASCADE`), `STEPS = [schemaV1]`,
  and the row mapping (`records.ts`: `…ToRow`/`…FromRow` through the shared
  readers, `RecordError`, `StoredRecordError`). `connect.ts` now parses `jsonb`.
  `v1.json` and `v2.json` read back equal; `upgrade.test.ts` is the upgrade
  check (a successful step 2, and a failed one rolled back in full). Both
  deliberate breaks (`split` as `text`, no cascade on `settlements`) fail the
  intended tests. The `migrate` script, missing from CP1's `package.json`, is
  added. From `server/`, the four checks pass against PostgreSQL 17 (105 tests).
- **CP3 (complete):** the `server` job in `.github/workflows/tests.yml` gains a
  `postgres:17-alpine` service with `TEST_DATABASE_URL` and
  `SETTLE_REQUIRE_DB: '1'`; `server/README.md` documents the layout, the
  `rev`/`v` split, the runner's contract, `npm run migrate`, running the
  database tests, and the rule that a schema change is a new step with an
  upgrade check. The workflow file parses as YAML; `tests.yml` classifies
  `protected` and `ci.yml` `excluded`. Locally, `SETTLE_REQUIRE_DB=1` without
  `TEST_DATABASE_URL` fails `npm test`, and without it the database tests are
  skipped. The service container itself is first exercised by the pull
  request's `Server (checks)` job; no PostgreSQL ran in this checkpoint.
- **Self-review (complete):** three of the plan reviewers' optional findings
  fixed. `connect` pins `DateStyle` to ISO (a server or URL asking for SQL
  style no longer breaks every date and timestamp read), `migrate` begins
  `ISOLATION LEVEL READ COMMITTED` (two runs under a `repeatable read` default
  no longer fail the waiting one), and `upgrade.test.ts` reads every row back
  through the mapping after step 2. Each new test fails without its fix. From
  `server/`, the four checks pass against PostgreSQL 17.

## Next action

`/milestone-plan` takes the next backlog item: `ss-06-db-schema` (add the
PostgreSQL schema and migration runner). M5.5 is cut into slices (`ss-01` to
`ss-14`, `docs/items/milestone-5-5.md`); the Controller takes them in order, each
is one milestone and one squash PR. `ss-14-deploy-homelab` is homelab-gitops
work, not a Controller item.

## Before that: M5 — Balances and settling up

Settle tells a household who owes whom, exactly, and makes settling up
one press away. Balances are derived from the ledger each time and are
never stored.

- **CP1:** the chart notes and M4's follow-ups:
  - a kit tip shows a mark's value at once (hover, a tap, keyboard
    focus);
  - each bar chart is one Tab stop with roving focus, and the roles are
    fixed (L1-I2);
  - the month on screen isn't a link;
  - M4's O-12 to O-14 are done;
  - the literal-text guard is hardened (R2-O1).
- **CP2:** payments (`Settlement`) and the database's first real
  migration, version 2, which adds the `settlements` store and rewrites
  nothing. A failed upgrade has its own state (O-4). A member named by a
  payment can't be deleted. ADR 0005.
- **CP3:** the balances engine (`features/household/balances.ts`, pure):
  - balances in integer cents, as of a date or over every record, with
    `complete` (M-I-1);
  - the fewest payments, exact up to 16 non-zero balances and above
    that a fallback;
  - explanations, and the payment dialog's outcome;
  - ADR 0006.
- **CP4:** the Balances tab, with Settle up and Mark as paid, Record a
  payment, and balances on a date. Also the payment dialog with its
  "After this…" line, each member's explanation, and the overview's
  balances card. With unreadable records the app fails closed.
- **CP5:** payments in the Expenses history and in their own dialog
  (edit, delete), and the settle-up text to copy or share.
- **CP6:** the completion scenario with payments across the real
  version-1 to version-2 upgrade, the screens check (20 screens), the
  design and privacy checks, the docs and the design canvas
  (version 31).
- **Review rounds:** the design canvas updates, the Portuguese 360 px
  pass, the "paga a" wording and the share-bar tip check (round 1);
  completed CI evidence (round 2's manual review).

Verification:
- `npm run check` passes: typecheck, lint, format and 96 test files
  (1703 passed, 1 skipped). `npm run build` and `check-build.mjs` pass.
- The screens check: 20 screens, 204 checks, 0 problems; evidence in
  `docs/milestones/milestone-5-evidence/`.
- `app`, `workflow-conformance` and `pr-title` are green on GitHub
  (PR #13).
- Implementation review: round 1, local REVISE, fixed. Round 2: local
  APPROVE, then manual REVISE, only for the CI evidence. Round 3, the
  same content: local and manual APPROVE. Technical approval `fc6f337`.
- Functional review: round 1 checklist `e63f550`; no findings were
  written; the user accepted the milestone on 2026-10-11.

Carried forward (not blockers):
- From M5's reviews:
  - check a payment's content in the repository, not only in the form,
    once M6's import writes records without the form;
  - keep the exact-versus-fallback wording accurate in product copy:
    the fewest payments up to 16 non-zero balances; above that, at most
    n − 1 payments.
- From M5's roadmap entry: "Mark a period as settled" (Useful, not
  built).
- From M4: the add-member form's "full" counts only today, while the
  repository refuses any day over 20 (O-6).
- Backup, export and sync, without which browser storage can be
  evicted: M6.

From M3 and earlier, still open:
- A Ctrl/⌘-click on a split step link leaves a harmless focus request
  pending (R3-O2); skip `onSelect` for modified clicks if it gains other
  uses.
- Recent splits and the running "so far" total appear on the design
  canvas for later milestones.
- **The M2.5 iPhone checks** (Lockdown Mode on and off for the site)
  are still not run; suggest them at the next real-phone testing (M7,
  the PWA and deployment).
- From M2.5: the 94 % reading aim (more real receipts, then perhaps the
  opt-in "enhanced reading"), remembering the user's corrections, and
  receipts from other countries.

## Current blockers

None.

## Active plan

None. The last plan, `ss-05-server-image`'s, is archived at
`docs/milestones/completed/ss-05-server-image-PLAN.md`.

## Functional review checklist

Item `ss-05-server-image` (the Node server serves the built site when `SITE_DIR`
is set; a `settle-server` image and its smoke test; the image job in `tests.yml`;
`server-image`/`server-latest` and the `images` input in
`build-and-publish.yml`). `app/`, `shared/`, the release scripts and the static
image are unchanged. Flows 1-5 run offline on `127.0.0.1`, with no `gh`,
`claude`, `codex` or `ssh`, and write nothing inside the clone. Flow 6 needs
Docker and flow 7 is read-only.

**Setup:** branch `feature/ss-05-server-image`, clean tree, Node 24. `server/`
needs `server/node_modules` (`npm ci` once, or already present). The built site
is `app/dist/` (it has `index.html`, `assets/`, `vendor/`, `icons/`); if it is
missing, `npm run build` in `app/`. Keep logs
and scratch files outside the clone (for example `$TMPDIR`).

**Test data:** none beyond `app/dist/`. Use `PORT=0` and read the port from the
`listening` log line. In a scratch directory make a tiny site if `app/dist/` is
not available: `index.html` plus `assets/a.js`.

**Flows**

1. **Automated checks.** In `server/`: `npm run typecheck`, `lint`,
   `format:check`, `npm test`. Expected: all pass; 77 tests in 7 files.
2. **No `SITE_DIR`: unchanged from ss-04.** `PORT=0 npm start`; `GET /api/health`
   is `200 {"status":"ok","version":"0.0.0-dev"}`; `GET /` is
   `404 {"error":"not_found"}`. An empty `SITE_DIR=` counts as unset.
3. **Serves the site.** `SITE_DIR=<repo>/app/dist PORT=0 npm start`.
   - `GET /` is 200 `text/html`, `Cache-Control: no-cache`, with an `ETag`, the
     three headers `X-Content-Type-Options: nosniff`, `Referrer-Policy:
     no-referrer`, `X-Frame-Options: DENY`, and the body equal byte for byte to
     `app/dist/index.html` (`cmp`).
   - `GET /bills/some/deep/route` gives the same `index.html` with 200.
   - A real file such as `/assets/<hashed>.js` gives its bytes, a
     `text/javascript` type and `Cache-Control: public, max-age=31536000,
     immutable`; `HEAD` gives the same headers and no body.
   - `/vendor/ort/ort-wasm-simd-threaded.wasm` is `application/wasm`;
     `/manifest.webmanifest` is `application/manifest+json`.
   - `If-None-Match: <ETag from above>` gives 304 with the security headers.
4. **Missing build output and the API.** `/assets/nope.js`, `/vendor/nope.wasm`,
   `/icons/nope.png` and a directory (`/assets/`) are 404 with a non-HTML body.
   `/api/nope` and `/api` are the JSON 404, never `index.html`; `POST
   /api/health` is 405 with `Allow: GET`; `POST /` is 405 with `Allow: GET, HEAD`.
5. **Safety and bad start-up.**
   - `curl --path-as-is` to `/../etc/passwd`, `/%2e%2e/etc/passwd`,
     `/a/../../x`, `/%00` and `/%E0%A4%A` never returns a file outside the site
     (404). A symlink inside a scratch site pointing outside it is 404 under
     `/`, `/assets/`, `/vendor/` and `/icons/` alike.
   - A request with `SENTINEL` in its path and query leaves 0 matches in the log;
     each site line has `route":"site"` and no URL.
   - `SITE_DIR=<dir without index.html>` exits 1, prints a message naming
     `SITE_DIR` on stderr and listens on nothing.
   - `kill -TERM <pid>` logs `shutting down`, `stopped`, exit 0.
6. **The image (needs Docker; amd64 is enough locally).** Build a release ZIP
   from `app/dist/` (`cd app/dist && zip -qr $TMPDIR/settle.zip .`), then
   `container/server/make-context.sh $TMPDIR/ctx $TMPDIR/settle.zip` (refuses a
   non-empty directory; run it twice to see that), `docker build --build-arg
   SETTLE_VERSION=0.0.0-test -t settle-server:test $TMPDIR/ctx`, and
   `container/server/smoke-test.sh settle-server:test $TMPDIR/settle.zip
   0.0.0-test`. Expected: the build and the smoke test pass ("checked N release
   files", exit 0), and the container runs as 1000:1000 with a read-only root.
   The smoke test needs the site to contain the files the Dockerfile checks
   (notices, licences, both models, the ONNX Runtime WASM); a bare `app/dist/`
   may lack them, in which case use the release ZIP or the CI one.
7. **Workflows and the static image (read-only).** `git diff main --
   container/Dockerfile container/nginx.conf container/smoke-test.sh` is empty.
   `build-and-publish.yml` has an `images` input (`all`, `settle`,
   `settle-server`) on both triggers, `server-image` (needs `release`) and
   `server-latest`; `image` and `latest` run unless `images` is `settle-server`.
   `tests.yml`'s `image` job also builds and smoke-tests the server image on
   ARM64. `shellcheck container/server/*.sh` is clean if installed.

**Known limitations / out of scope:** no compression and no `Range` requests
(a recorded difference from the static image); no database, authentication or
ledger route; nothing deploys the image (`ss-14`). The ARM64 build, the push to
`ghcr.io/rodrigofabreu/settle-server`, the promotion of `latest` and the
package's visibility are proven only by the pull request's `Image` job and the
first release. In the Controller's sandbox there is no Docker and no network:
flow 6 is then not run and the pull request's `Image` job is the evidence.

<!--
This file is `workflow_state.FUNCTIONAL_CHECKLIST_PATH`. It is
repository-local state: workflow-manager generates it once at bootstrap and
never overwrites it on update.
-->
