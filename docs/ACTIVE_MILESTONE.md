# Active Milestone

## In progress: ss-07-api-read — Serve the ledger's read endpoints

M5.5 slice 7. The `/api/v1` reads (households, members, expenses with the
receipt-key filter, settlements), built on the shared readers. Two checkpoints.

- **CP1 (complete):** `db/reads.ts` (the queries, cross-reference lists in one
  repeatable-read snapshot), `api.ts` (the routes, `ETag` from `rev`),
  `:name` path matching and problem+json errors under `/api/v1` in
  `handler.ts`, `db/pool.ts`, the canonical-timestamp row check in
  `records.ts`. From `server/`, `typecheck`, `lint`, `format:check` and
  `npm test` pass with `TEST_DATABASE_URL` set (148 tests). Both deliberate
  breaks (no `ORDER BY` in `listMembers`; no member check in `listExpenses`)
  failed the tests meant to catch them and were reverted.
- **CP2 (complete):** with `DATABASE_URL` set, `startServer` makes the pool,
  asserts the schema version (`assertSchemaCurrent`, a `ConfigError` naming
  `npm run migrate` or "newer"), registers `apiRoutes` and ends the pool in
  `shutdown`; the scrub moved to `db/scrub.ts`. The image runs
  `npm ci --omit=dev --ignore-scripts` and asserts `pg` and `db/pool.ts`
  import; `make-context.sh` copies `package-lock.json` and `server/src/db/`
  without `testDatabase.ts` or tests (run by hand into a throwaway directory:
  the context holds those files, and the Dockerfile's import assertions pass
  against it). From `server/`, `typecheck`, `lint`, `format:check` and
  `npm test` pass with `TEST_DATABASE_URL` set (158 tests); `git diff main --
  app shared` is empty. The image build itself (`npm ci`, ARM64) is left to the
  pull request's `Image` job: it was not run here.

## Last completed: ss-06-db-schema — Add the PostgreSQL schema and migration runner

M5.5 slice 6. The server's schema version 1 (households, members, expenses,
settlements, each with `v` and a server-owned `rev`), a migration runner
(`server/src/db/migrate.ts`: one transaction, advisory lock, newer-database
refusal), `npm run migrate`, the row mapping (`records.ts`) and a
`postgres:17-alpine` service in the `server` CI job. `pg` is the server's first
runtime dependency. Three checkpoints. Accepted on 2026-12-10, by policy.

- **Verification:** six functional flows passed; PR #21 checks are green. The CI
  service container is first exercised by the pull request's `Server (checks)` job.
- **Optional findings:** seven. Five fixed, two follow-ups (a credential-scrub
  regression test for `ss-14`; NUL characters in strings for `ss-08`). See
  `docs/milestones/completed/ss-06-db-schema-findings.md`.
- **Plan:** archived at `docs/milestones/completed/ss-06-db-schema-PLAN.md`.

## Previously completed: ss-05-server-image — Publish the Settle server image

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

## Next action

`/milestone-plan` takes the next backlog item: `ss-07-api-read` (serve the
ledger's read endpoints). M5.5 is cut into slices (`ss-01` to `ss-14`,
`docs/items/milestone-5-5.md`); the Controller takes them in order, each is one
milestone and one squash PR. `ss-14-deploy-homelab` is homelab-gitops work, not
a Controller item.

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

None. The last plan, `ss-06-db-schema`'s, is archived at
`docs/milestones/completed/ss-06-db-schema-PLAN.md`.

## Functional review checklist

Item `ss-07-api-read` (the server's read API under `/api/v1`: the queries in
`server/src/db/reads.ts`, the routes in `server/src/api.ts`, `:name` path
matching and problem+json errors in `handler.ts`, the connection pool and the
start-up schema check in `server.ts`, and `pg` in the image). `app/` and
`shared/` are untouched. Flows 1-3, 7 and 8 run offline with no database, `gh`,
`claude`, `codex` or `ssh`, and write nothing inside the clone. Flows 4-6 need a
PostgreSQL.

**Setup:** branch `feature/ss-07-api-read`, clean tree, Node 24,
`server/node_modules` present (`npm ci` in `server/` once). Keep logs and
scratch files outside the clone (for example `$TMPDIR`). For flows 4-6 start a
throwaway PostgreSQL, for example `docker run --rm -d -p 5432:5432 -e
POSTGRES_PASSWORD=settle postgres:17-alpine`, and create a scratch database
`settle_review`.

**Test data:** none for flows 1-3. For flows 5 and 6, run `npm run migrate`
with `DATABASE_URL` set to the scratch database, then insert one household, two
members, an expense and a settlement with `psql` (the column names are in
`\d households`, `\d members`, `\d expenses`, `\d settlements`; `v` is 1,
`rev` defaults to 1). The database tests load the app's frozen fixtures
themselves, each in its own schema.

**Flows**

1. **Automated checks, no database.** In `server/`: `npm run typecheck`, `lint`,
   `format:check`, `npm test`. Expected: all pass; `npm test` reports 108 passed
   and 53 skipped (14 files, 4 skipped) with `TEST_DATABASE_URL` unset.
2. **The guard.** `SETTLE_REQUIRE_DB=1 npm test` with `TEST_DATABASE_URL` unset
   fails (the database test files error, naming `TEST_DATABASE_URL`) instead of
   skipping.
3. **Server without a database.** Start `PORT=8099 node server/src/main.ts`
   from the repository root with `DATABASE_URL` unset. `GET /api/health` answers
   200. `GET /api/v1/households` answers 404 with `application/problem+json`
   and `code` `not_found`. `Ctrl-C` shuts it down cleanly.
4. **Database tests (needs PostgreSQL).** `TEST_DATABASE_URL=postgres://postgres:settle@localhost:5432/postgres
   SETTLE_REQUIRE_DB=1 npm test` in `server/`. Expected: all pass, none skipped
   (161 tests), and no `t_...` schema is left behind (`\dn` in `psql`).
5. **The read API against the scratch database (needs PostgreSQL).** Start the
   server with `DATABASE_URL` set and `PORT=8099`, then with `curl -i`:
   - `/api/v1/households` returns `{ "items": [{ "record", "rev" }], "unreadable": 0 }`,
     `Cache-Control: no-store`.
   - `/api/v1/households/{id}` returns the household and `ETag: "1"`.
   - `/members`, `/expenses` and `/settlements` list the rows, ordered by `id`;
     `/expenses/{expenseId}` and `/settlements/{settlementId}` return the record
     with an `ETag`.
   - `/expenses?receiptKey={key}` returns `{ "items": [...] }` for an expense
     whose receipt has that key, and an empty list otherwise.
   - A missing id answers 404 `not_found`. `?foo=1`, `?receiptKey=` (empty) and
     a repeated `receiptKey` answer 400 `invalid_query`; any query on a route
     other than the expenses list answers 400 too. `POST` or `DELETE` answers
     405 `method_not_allowed`. All of these are `application/problem+json`.
   - After `UPDATE expenses SET rev = 2 WHERE id = ...` the ETag reads `"2"`.
   - A row the readers reject (for example an expense naming a member that does
     not exist, inserted with `psql`) is left out and counted in `unreadable`;
     the row is still in the table.
6. **Start-up checks (needs PostgreSQL).** With `DATABASE_URL` set to an empty
   database (no migrations), the server exits 1 without listening and names
   `npm run migrate`. After `INSERT INTO schema_migrations (version, name)
   VALUES (2, 'x')` it exits 1 naming a database "newer than this server". With
   `DATABASE_URL=postgres://u:SECRET-PASSWORD-123@127.0.0.1:1/x` it exits 1 and
   neither stdout nor stderr contains `SECRET-PASSWORD-123`.
7. **Image context, no Docker.** `container/server/make-context.sh` into a
   throwaway directory outside the clone: it holds `package-lock.json` and
   `server/src/db/` without `testDatabase.ts` or any test file.
8. **Read-only checks.** `git diff main -- app shared` is empty.
   `container/server/Dockerfile` runs `npm ci --omit=dev --ignore-scripts` and
   asserts that `pg` and `db/pool.ts` import. `server/README.md` has the
   "Database" and "The read API" sections and they match flows 3, 5 and 6.

**Known limitations / out of scope:** read-only (no writes, `PUT` or `POST`);
no authentication or owner column (ADR 0007, decision 10); no pagination; no
`If-None-Match` handling (the `ETag` is only reported); the app does not call
the API yet. The ARM64 image build (`npm ci`) is exercised first by the pull
request's `Image` job, not here. In the Controller's sandbox there is no Docker,
no PostgreSQL and no network: flows 4-6 are then not run and the pull request's
`Server (checks)` job is the evidence.

<!--
This file is `workflow_state.FUNCTIONAL_CHECKLIST_PATH`. It is
repository-local state: workflow-manager generates it once at bootstrap and
never overwrites it on update.
-->
