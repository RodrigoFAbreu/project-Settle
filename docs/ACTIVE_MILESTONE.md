# Active Milestone

## Active: ss-09-api-write-ledger — Add write endpoints for expenses and settlements

M5.5 slice 9. The ledger writes (ADR 0007, decisions 5 to 7): a save is one
transaction that locks the household row, checks the repository's contract and
writes (CP1 settlements, CP2 expenses with the members the save dialog adds),
reached by four `PUT` / `DELETE` routes (CP3). Three checkpoints. Plan:
`docs/milestones/ss-09-api-write-ledger-PLAN.md`.

- **CP1 (complete):** `server/src/db/ledgerWrites.ts` (`saveSettlement`,
  `deleteSettlement`, on a generic `writeRecord` / `deleteRecord` core that CP2
  reuses) and `db/writes.ts` exporting its plumbing (`lockHousehold` now takes
  `FOR UPDATE` or `FOR SHARE`) and the codes `missing_reference`,
  `expense_not_found`, `settlement_not_found`; `ledgerWrites.test.ts` (24 tests
  against PostgreSQL, including the forced-interleave concurrent replace and
  the `FOR SHARE` / `deleteMember` wait). From `server/`, `typecheck`, `lint`,
  `format:check` and `npm test` pass (266 tests, with `TEST_DATABASE_URL`);
  `git diff main -- app shared` is empty and `writes.test.ts` is untouched. Two
  deliberate breaks, each reverted: no lock on the settlement row fails the
  concurrent-replace test, and skipping the member check fails the
  `missing_reference` tests.
- **CP2 (complete):** `ledgerWrites.ts` gains `saveExpense` (body
  `{ expense, newMembers? }`; household `FOR UPDATE` when members are added,
  `FOR SHARE` otherwise, decided before the transaction; new members written
  with the next `position` under the `addMember` limits, then every referenced
  member checked, then the expense) and `deleteExpense`, both on CP1's
  `writeRecord` / `deleteRecord`; `writes.ts` only exports `MEMBER_RETURNING`.
  `ledgerWrites.test.ts` grows to 43 tests (quick and itemised splits with a
  receipt key, references, new members including the 20-active, 50-row and
  `POSITION_MAX` limits, field rules, another household's and corrupted rows,
  deletes, and the concurrent replace, concurrent adds and save-versus-
  `deleteMember` races). From `server/`, `typecheck`, `lint`, `format:check` and
  `npm test` pass (285 tests, with `TEST_DATABASE_URL`); `git diff main -- app
  shared` is empty. Two deliberate breaks, each reverted: `FOR SHARE` when
  members are added fails the concurrent-adds test, and committing instead of
  rolling back a failed save fails the "no member left behind" tests.
- **CP3 (complete):** `server/src/apiLedgerWrites.ts` (`ledgerWriteRoutes`:
  `expenses.put`, `expenses.delete`, `settlements.put`, `settlements.delete`,
  registered in `server.ts` after `writeRoutes`), on the plumbing
  `apiWrites.ts` now exports (status table, path and precondition checks,
  `bodyOf` with a limit, `sendRecord` with an optional payload, `sendFailure`);
  `body.ts` gains `EXPENSE_BODY_LIMIT` (512 KiB, the expense `PUT` only). The
  expense answers its `{ expense, members }` envelope. `apiLedgerWrites.test.ts`
  (12 tests over real `http` and PostgreSQL, including the maximal itemised
  expense with 50 new members, the stale-write `current`, the 405 and the
  log-line cases), one `server.test.ts` case each with and without
  `DATABASE_URL`, and the 405 expectations of `api.test.ts` and
  `apiWrites.test.ts` updated. `README.md`'s "The write API" lists the four
  routes, the envelope (new members at `rev` 1), the codes, the lock rule and
  the two client rules for `ss-10`. From `server/`, `typecheck`, `lint`,
  `format:check` and `npm test` pass (299 tests, with `TEST_DATABASE_URL`);
  `git diff main -- app shared` is empty. Two deliberate breaks, each reverted:
  a missing precondition treated as a create fails the precondition test, and a
  409 `current` built from the sent body fails the stale-write test.

## Previously completed: ss-08-api-write-households — Add write endpoints for households and members

M5.5 slice 8. The `PUT` and `DELETE` writes for households and members (ADR
0007, decisions 5 to 7): one transaction that locks the household row, checks
the `rev` and the repository's contract, and writes (CP1), then the routes with
`If-Match` / `If-None-Match: *` (CP2). Two checkpoints. Accepted on 2026-12-13,
by policy.

- **Verification:** eleven functional flows passed; PR #24 checks are green.
- **Optional findings:** nine. Seven fixed, two dropped with reasons. See
  `docs/milestones/completed/ss-08-api-write-households-findings.md`.
- **Plan:** archived at `docs/milestones/completed/ss-08-api-write-households-PLAN.md`.

- **CP1 (complete):** `server/src/db/writes.ts` (`createHousehold`,
  `replaceHousehold`, `addMember`, `replaceMember`, `deleteMember`, each a
  result union with a stable code) with `writes.test.ts` (29 tests against
  PostgreSQL, including the concurrent create, add and replace cases and the
  `FOR SHARE` wait), and `records.ts` now refuses U+0000 in the four `...ToRow`
  functions and has `isValidId`. From `server/`, `typecheck`, `lint`,
  `format:check` and `npm test` pass (194 tests, with `TEST_DATABASE_URL`).
  Two deliberate breaks, each reverted: dropping `FOR UPDATE` from the
  household lock fails the concurrent-add and the lock test; comparing no
  `rev` in `replaceHousehold` fails the stale-write tests.
- **CP2 (complete):** `server/src/body.ts` (`readJsonBody`: 415, 413 past
  64 KiB with the connection closed, 400, nothing quoted), `sendProblem` extras
  (`current`, `reason`, never over `code` or `status`), `server/src/apiWrites.ts`
  (`households.put`, `members.put`, `members.delete`, with the precondition
  parsing and the status mapping) registered in `server.ts` after the reads, and
  "The write API" in `server/README.md`. From `server/`, `typecheck`, `lint`,
  `format:check` and `npm test` pass (234 tests, with `TEST_DATABASE_URL`);
  `git diff main -- app shared` is empty. Two deliberate breaks, each reverted:
  no 428 fails the precondition test, and writing `current` from the sent body
  fails four tests (stale write, repeats, races, already-exists).

## Previously completed: ss-07-api-read — Serve the ledger's read endpoints

M5.5 slice 7. The `/api/v1` reads (households, members, expenses with the
receipt-key filter, settlements), built on the shared readers: queries in
`server/src/db/reads.ts`, routes in `server/src/api.ts`, `:name` path matching
and problem+json errors in `handler.ts`, the pool and the start-up schema check
in `server.ts`, and `pg` in the image. Two checkpoints. Accepted on 2026-12-10,
by policy.

- **Verification:** eight functional flows passed; PR #23 checks are green. The
  ARM64 image build (`npm ci`) is first exercised by the pull request's `Image`
  job.
- **Optional findings:** seventeen. Fourteen fixed, three dropped with reasons.
  See `docs/milestones/completed/ss-07-api-read-findings.md`.
- **Plan:** archived at `docs/milestones/completed/ss-07-api-read-PLAN.md`.

## Previously completed: ss-06-db-schema — Add the PostgreSQL schema and migration runner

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

`/milestone-plan` takes the next backlog item: `ss-08-api-write-households`
(add write endpoints for households and members). M5.5 is cut into slices
(`ss-01` to `ss-14`, `docs/items/milestone-5-5.md`); the Controller takes them
in order, each is one milestone and one squash PR. `ss-14-deploy-homelab` is
homelab-gitops work, not a Controller item.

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

None. The last plan, `ss-07-api-read`'s, is archived at
`docs/milestones/completed/ss-07-api-read-PLAN.md`.

## Functional review checklist

`ss-08-api-write-households` (implementation revision 3). Server-only: `git diff
main -- app shared` is empty, so no browser flow applies. Every flow is `curl`
against the server, offline.

**Setup** (from `server/`; Node 24, a PostgreSQL 17; no network beyond localhost):

```sh
docker run --rm -d --name settle-pg -p 5432:5432 -e POSTGRES_PASSWORD=settle postgres:17-alpine
export DATABASE_URL=postgres://postgres:settle@localhost:5432/postgres
npm ci && npm run migrate
PORT=3000 npm start &        # logs one JSON line per request
B=http://localhost:3000/api/v1
```

Without Docker, any reachable PostgreSQL works; flow 0 covers a host with none.

**Test data:** none to seed; each flow creates its own ids. `J='-H Content-Type:application/json'`
and `-i` on every `curl` to see status and headers. Timestamps are ISO, e.g.
`2026-01-01T00:00:00.000Z`. The household body is `{"household":{"v":1,"id":"h1","name":"Flat","createdAt":T,"updatedAt":T},"members":[{"v":1,"id":"m1","householdId":"h1","name":"Ana","position":1,"joinedOn":"2026-01-01"}]}`.

0. **Automated checks (any host).** `npm run typecheck && npm run lint && npm run
   format:check && npm test`. Expect all green; 234 tests with `TEST_DATABASE_URL`
   set (the database tests are reported skipped without it).
1. **Create a household with its members.** `curl -i -X PUT $J -H 'If-None-Match: *' -d '<body>' $B/households/h1`.
   Expect 201, the household, `ETag: "1"`, `Location` of `/api/v1/households/h1`.
   `GET $B/households/h1` and `$B/households/h1/members` show the household and
   `m1`.
2. **Create again (repeat).** Same request. Expect 409 `already_exists` with
   `current: { record, rev: 1 }`, `record` equal to what was sent.
3. **Replace with the right and a stale tag.** PUT the household record with a new
   `name` and `If-Match: "1"`: 200, `ETag: "2"`. Repeat the same request: 409
   `version_conflict` with `current.rev` 2 and the new name.
4. **Preconditions.** No header: 428 `precondition_required`. Both headers, `If-Match: *`,
   `If-Match: W/"1"`, `If-Match: "1", "2"`, `If-None-Match: "1"`: each 400
   `invalid_precondition`.
5. **Add a member.** PUT `.../members/m2` with `If-None-Match: *` and a body
   **without** `position`: 201, the member with `position` 2, `ETag: "1"`, `Location`.
   Repeat: 409 `already_exists`; `current.record` equals the body ignoring
   `position` and `v`.
6. **Replace a member.** PUT `m2` with `If-Match: "1"` and a new `name`, `position` 2:
   200, `ETag: "2"`. Changing `position`, `id` or `householdId` gives 422
   `immutable_field` or `id_mismatch`; the stored member is unchanged in `GET .../members`
   (the member path has no `GET`: `GET .../members/m2` is 405).
7. **Delete a member.** `DELETE .../members/m2` with `If-Match: "2"`: 204, then
   `GET .../members` no longer lists `m2` (the member path has no `GET`, so
   `GET .../members/m2` is 405, not 404). A stale tag: 409 `version_conflict`; no
   `If-Match`: 428. Delete of an unknown member, or of `m2` again: 404 `member_not_found`.
8. **Bad input.** Body `{` : 400 `invalid_json`. `Content-Type: text/plain`: 415. A body
   over 64 KiB (`head -c 70000 /dev/zero | tr '\0' a`): 413 `body_too_large` and the
   connection closes. An id of 65 characters or with `.`: 422 `invalid_id`. A name
   containing `\u0000`, or a timestamp PostgreSQL cannot hold (`"createdAt":"+275760-09-13T00:00:00.000Z"` or year `0000`): 422 `invalid_record`. A `PUT` of a household whose
   path id differs from the body id: 422 `id_mismatch`. Unknown household: 404
   `household_not_found`. Every error is `application/problem+json`,
   `Cache-Control: no-store`, and its body never quotes the input.
9. **Concurrency.** Fire ten `PUT .../members/mN` creates in parallel on one
   household (`for i in $(seq 1 10); do curl ... & done; wait`): each 201 with
   a distinct `position` 1 to 10 in order of arrival, none 500, and `GET .../members`
   lists ten. Fire five replaces with the same `If-Match`: exactly one 200, four 409.
10. **Logs and secrets.** The server's stdout shows only method, status, duration and
    route name; never the URL, a body or `DATABASE_URL`.

**Known limitations / out of scope:** no household delete; expense and settlement
writes are `ss-09`; the app does not call these endpoints yet; no auth; the
server does not migrate itself (flow setup runs `npm run migrate`). A row that
exists but does not read is not rewritten (replace or delete: 404, create:
409 `id_in_use`), and is covered by the automated tests, not by a flow.

<!--
This file is `workflow_state.FUNCTIONAL_CHECKLIST_PATH`. It is
repository-local state: workflow-manager generates it once at bootstrap and
never overwrites it on update.
-->
