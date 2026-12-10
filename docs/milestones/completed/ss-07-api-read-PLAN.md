# Serve the ledger's read endpoints: execution plan (Revision 3)

Pull request title: `feat: serve the ledger's read endpoints`

- **Work item:** `ss-07-api-read` (product, two checkpoints).
- **Plan revision:** 3.
- **Base commit:** `91bd5635684e155738155148a777363bc2b27b8d` (`main`).
- **Backlog page:** `docs/items/ss-07-api-read.md`.
- **Registry:** `docs/ai-workflow/registry/ss-07-api-read-registry.json`
- **Requirement mapping:** `docs/ai-workflow/requirements/ss-07-api-read-mapping.json`
- **Artifact declarations:** `docs/ai-workflow/registry/ss-07-api-read-artifacts.json`

## Checkpoints

| id | name | depends_on | complexity | session_target |
| --- | --- | --- | --- | --- |
| CP1 | the read queries and the /api/v1 routes | - | 2 | 1 |
| CP2 | the server connects, and the image carries pg | CP1 | 2 | 1 |

## Goal

ADR 0007 (decision 5) gives the ledger a JSON API under `/api/v1`. This slice
builds its **reads**: list and get households, list members, list and get
expenses (with the duplicate-receipt filter), list and get settlements. Each
answers what the browser store's matching read answers (`LedgerStore`,
`app/src/data/ledgerStore.ts`), built through the shared readers so the app's
validation and the server's agree, with each record's `rev`. Nothing is
written: `ss-08` and `ss-09` add the writes.

**What the user sees:** nothing in the app yet (`ss-10` is the app's HTTP
store). A server started with `DATABASE_URL` set, on a migrated database,
answers the reads. Started without it, the server is exactly as before.

**What does not change:** `app/`, `shared/`, the release scripts, the schema
(no migration step), `/api/health`, and the site serving.

## Decisions

**One new mechanism: the read API.** Its parts are the queries (CP1), the
routes (CP1) and the start-up wiring that gives them a database (CP2). The
wiring and the image are the plumbing `ss-06` said the first connecting slice
would do, not a second mechanism.

**URLs** (ADR 0007, decision 5; nesting makes "belongs to this household" a
property of the URL). All `GET`:

| path | answers |
| --- | --- |
| `/api/v1/households` | `{ items, unreadable }` |
| `/api/v1/households/{id}` | the household |
| `/api/v1/households/{id}/members` | `{ items, unreadable }` |
| `/api/v1/households/{id}/expenses` | `{ items, unreadable }` |
| `/api/v1/households/{id}/expenses?receiptKey={key}` | `{ items }` |
| `/api/v1/households/{id}/expenses/{expenseId}` | the expense |
| `/api/v1/households/{id}/settlements` | `{ items, unreadable }` |
| `/api/v1/households/{id}/settlements/{settlementId}` | the settlement |

**Shapes.** A single read's body is the record exactly as the shared reader
returns it, so the app can run `readHousehold(body)` on it, and its `rev` is
the response's `ETag` (`"<rev>"`, ADR 0007 decision 6). A list cannot carry
one ETag per item, so each item is `{ record, rev }`. `unreadable` is the
count of stored rows the readers (or the cross-reference rule below) rejected,
as `Listed<T>` in the store interface. Conditional requests (`If-None-Match`
on a read) are not built; nothing needs them yet.

**Semantics, taken from the store interface's reads, not invented:**

- *An unreadable record is skipped and counted, never deleted or rewritten*
  (ADR 0005, H1). A list catches `StoredRecordError` per row. A single read of
  a row the reader rejects answers 404, as the browser store answers `null`.
- *Cross-reference filter.* `listExpenses` keeps an expense only if it reads
  **and** every member it names (`referencedMemberIds`) is a readable member of
  the household; `listSettlements` likewise for `fromId` and `toId`. The rest
  are counted in `unreadable`. The members and the rows come from **one
  snapshot** (`BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`), so a
  concurrent member delete cannot show an expense without its member. A single
  `GET` of an expense or settlement does no such check, as `getExpense` and
  `getSettlement` do not.
- *Receipt key.* `?receiptKey=` lists the household's **readable** expenses with
  that key (the `(household_id, receipt_key)` index), no member check, no
  `unreadable`, as `expensesWithReceiptKey`. An empty value, a repeated one or
  any other query parameter answers 400 `invalid_query`, so a misspelt name
  never turns into a full list.
- *Unknown household in a nested list answers 200 with no items*, as the store
  does (`listMembers` of an id that does not exist is empty); `ss-10`'s store
  needs no special case. A single expense or settlement that exists but
  belongs to another household answers 404: the URL says which household.
- *Order.* Lists are ordered by `id` in byte order (`COLLATE "C"`), the same
  order the browser store's index walk gives; the app sorts for display, as it
  does now.

**Errors.** **Every** error answer under `/api/v1` (the path `/api/v1` or one
starting `/api/v1/`) is `application/problem+json` with a stable `code` and no
text that quotes input (ADR 0007, decision 5): `{ "type": "about:blank",
"status": 404, "code": "not_found" }`. That covers a route's own 404 and 400
and also the answers the handler gives itself: a path that matches no route or
has an undecodable segment (404 `not_found`), a wrong method (405
`method_not_allowed`, keeping `Allow`) and a failure while handling (500
`internal`). So `handler.ts` chooses the format by path: under `/api/v1` it
sends problem+json, and everywhere else (`/api/health`, other `/api/...`
paths, the site) it keeps today's `{ "error": ... }` JSON, byte for byte. One
format under `/api/v1` means `ss-10`'s HTTP store reads `code` for every
failure. Codes in this slice: `not_found`, `invalid_query`,
`method_not_allowed`, `internal`. A database failure is that 500; its text is
never logged (the URL carries a password).

**Caching.** Every `/api/v1` answer, success or error, carries
`Cache-Control: no-store`, as `/api/health` does: ledger data changes under the
reader, and conditional reads are not built yet.

**Query strings.** Only the expenses list reads one (`receiptKey`). On every
other route any query parameter answers 400 `invalid_query`, the same rule as
the expenses list's unknown parameter, so a misspelt name is never silently
ignored.

**Path parameters.** `Route.path` is an exact string today. A route's path may
now hold `:name` segments, each matching one non-empty segment that is then
percent-decoded and passed to the handler; a segment that does not decode is
a 404 `not_found`. Exact paths match as before, so `/api/health` and the
handler's 405 rule are unchanged.

**A corrupted timestamp skips one row, it does not fail the list.**
`parseTimestamptz` (`server/src/db/connect.ts`) now returns the database's text
unchanged when it cannot read it (`infinity`, a BC date, a year past 9999 all
fit a `timestamptz` column) instead of throwing during row parsing, which
would fail the whole list with a 500. The shared readers cannot be what
rejects that text: `readHousehold`, `readExpense` and `readSettlement` check
`createdAt`, `updatedAt` and `archivedAt` only as strings, so `'infinity'`
would come back as a readable record. The rejection is therefore the server's
own, at its row boundary: `db/records.ts` gains one check, applied by
`householdFromRow`, `expenseFromRow` and `settlementFromRow` before the shared
reader runs, that each non-null `created_at`, `updated_at` and `archived_at`
is the canonical form (`new Date(text).toISOString() === text`, the form the
write side already demands in `canonical`). A value that is not throws
`StoredRecordError`, exactly as a row the reader rejects does, so the lists
skip and count it (H1), a single read answers 404, and nothing is rewritten.
Every timestamp the parser reads from a valid value is already canonical, so
no readable row changes. This is the one change to `records.ts`'s mapping; the
migration runner, the parser's other caller, only uses it on values it wrote.

**The pool.** `server/src/db/pool.ts` makes a `pg.Pool` with the same type
parsers and ISO `DateStyle` as `connect.ts` (one definition, shared by both),
a small fixed size, a connect timeout of 5 seconds (so a database that drops
packets fails start-up in seconds, not after the operating system's TCP
timeout, and `ss-14`'s restart on a database not ready yet is quick), and an idle-client error listener that calls a callback the
server sets to log a fixed line, never the error text. The server uses it only
when `DATABASE_URL` is set; without it no pool is made and no connection
attempted.

**Start-up refuses a database that is not at the schema this server was built
for.** After the pool is made, `startServer` reads the highest row of
`schema_migrations`; if the table is missing, or the version is not
`STEPS.length`, the server throws a `ConfigError` ("run npm run migrate" for an
older one, "the database is newer than this server" for a newer one) and exits
1 without listening. Without this, every request on an unmigrated database
would be an opaque 500. The server **does not migrate itself**: running
`npm run migrate` is the deployer's step (`ss-14`); the image carries
`src/db/migrate-cli.ts`, so `node src/db/migrate-cli.ts` runs from it.
The connection text of a failure is scrubbed of the URL and password as
`migrate-cli.ts` does (the scrub is moved to one shared function).

**Shutdown** ends the pool after the HTTP server has closed.

**The image.** `pg` is the server's first runtime dependency, so the image
runs `npm ci --omit=dev --ignore-scripts` in `/app/server` (needs
`package-lock.json` in the context), and `make-context.sh` also copies the
non-test files of `server/src/db/` (not `testDatabase.ts`). The build asserts
`import('pg')` and `import('./src/db/pool.ts')` load, as it already asserts the
shared import. The image's smoke test has no database and is unchanged: it
proves the server still starts, serves the site and `/api/health` without
`DATABASE_URL`.

**Authentication** is out of scope (ADR 0007 decision 10): every request is
`identify`'s anonymous identity, which no read consults. The README says the
data is readable by anyone who can reach the port.

**Schema changes: none.** No stored data changes, so no migration step and no
upgrade check; the reads use the version-1 tables as they are.

<!-- CP1 -->
## CP1: the read queries and the `/api/v1` routes

**Files:**
`server/src/handler.ts`,
`server/src/handler.test.ts`,
`server/src/api.ts`,
`server/src/api.test.ts`,
`server/src/db/reads.ts`,
`server/src/db/reads.test.ts`,
`server/src/db/connect.ts`,
`server/src/db/migrate.test.ts`,
`server/src/db/records.ts`,
`server/src/db/records.test.ts`,
`server/src/db/pool.ts`,
`server/src/db/pool.test.ts`,
`server/src/db/testDatabase.ts`

`handler.ts` gains the `:name` path matching and passes `params` to a route's
`handle` (a fourth argument; existing routes ignore it), and answers its own
404, 405 and 500 as problem+json under `/api/v1` (see Errors). `api.ts`'s
routes set `Cache-Control: no-store` on their answers and the handler does the
same on its own `/api/v1` errors. `db/reads.ts` holds the
queries, each taking a `pg` client or pool and returning `Stored<T>` values or
`Listed<Stored<T>>`: `listHouseholds`, `getHousehold`, `listMembers`,
`listExpenses`, `getExpense`, `expensesWithReceiptKey`, `listSettlements`,
`getSettlement`. The two lists that check references take their snapshot in one
read-only repeatable-read transaction on one pooled connection. The queries
reuse `db/records.ts`'s row mapping and keep their own `SELECT` text; the
mapping changes only by the canonical-timestamp check described under
Decisions.
`connect.ts` returns unreadable timestamp text instead of throwing, exports its type parsers and session setup, and `pool.ts` has
`createPool(url, onIdleError)` built from them, so a pooled connection reads
dates and timestamps exactly as `connect` does. `testDatabase.ts` gains a
helper that opens a pool on the test's schema. `api.ts` has `apiRoutes(reads)`:
the eight routes, the problem responses and the `ETag`.

**Tests** (Vitest; the database tests run against a real PostgreSQL, skipped
only without `TEST_DATABASE_URL`, failing under `SETTLE_REQUIRE_DB=1`):

- `handler.test.ts`: a `:name` route receives its decoded segments; an empty
  segment, an extra segment and a malformed `%` escape do not match (404); an
  exact route still matches first; the 405 rule and `Allow` hold for a pattern
  route; under `/api/v1` the handler's own answers are `application/problem+json`
  with `code` and `Cache-Control: no-store`: an unmatched path
  (`not_found`), a malformed `%` escape (`not_found`), a wrong method
  (`method_not_allowed`, with `Allow`) and a route that throws (500
  `internal`); the same four cases outside `/api/v1` (`/nope`, `/api/nope`, a
  wrong method on `/api/health`, a throwing route) still answer today's
  `application/json` `{ "error": ... }`; no existing test changes.
- `migrate.test.ts`: `parseTimestamptz('infinity')` now returns `'infinity'`
  (it replaces the "refuses text it cannot read" test); the readable cases are
  unchanged.
- `records.test.ts`: `householdFromRow`, `expenseFromRow` and
  `settlementFromRow` each throw `StoredRecordError` for a `created_at`,
  `updated_at` or (household) `archived_at` of `'infinity'`, `'-infinity'`,
  a non-ISO string or a non-canonical ISO string (`2026-03-01T10:00:00Z`
  without the milliseconds); a valid row, with and without `archived_at`, still
  maps as before.
- `reads.test.ts`, with the app's frozen `v1.json` and `v2.json` loaded
  (`loadFixture`) in a per-test schema: every list and get returns the
  fixture's records `toEqual` the shared reader's output, each at `rev` 1;
  `rev` of a row set to 7 comes back 7; lists are in `id` order; an unknown
  household gives empty lists and `null`s; a row corrupted in SQL (a `v` of 2, a
  name the validator rejects, a `created_at` of `infinity`, set on a household, an expense and a settlement
  row each) is skipped, counted in `unreadable`, **and still present and
  byte-identical** in its table afterwards, while the list's other rows are
  returned (no 500); an expense naming a
  member who is not in the household, an expense naming a member whose own row
  is unreadable, and a settlement with an unknown `to_id` are counted and
  skipped by the lists yet returned by `getExpense` and `getSettlement`;
  `expensesWithReceiptKey` returns only the household's readable expenses
  with that key, and another household's expense with the same key is absent;
  the two reference-checking lists send `BEGIN ISOLATION LEVEL REPEATABLE READ
  READ ONLY`, their queries and `COMMIT` on one connection (the queries a
  spied-on client receives), and release it when a query fails.
- `pool.test.ts` (real PostgreSQL): the pool's `connectionTimeoutMillis` is the
  5 seconds set; a pooled connection returns a `date` as
  its `YYYY-MM-DD` string and a `timestamptz` as ISO text, whatever
  `DateStyle` the database's default is (`ALTER DATABASE ... SET datestyle`
  in the test's own throwaway database or role setting); an error on an idle
  client reaches the callback and not the process.
- `api.test.ts`, the real handler, a real `http` server, a real PostgreSQL: each
  of the eight URLs returns the expected status, `Content-Type`
  (`application/json` or `application/problem+json`), body and `ETag`; a
  record's body passes the shared reader; an expense requested under the
  wrong household is 404; a corrupted row (including a `created_at` of `infinity`) is 404 singly and
  counted in a list;
  the unmatched path, undecodable segment, 405 and 500 cases are
  `application/problem+json` with their `code` through the real server, and
  every `/api/v1` answer has `Cache-Control: no-store`; any query parameter on
  a route other than the expenses list is 400 `invalid_query`;
  `?receiptKey=` works and `?receiptKey=`, `?receiptKey=a&receiptKey=b` and
  `?other=1` are 400 `invalid_query`; `POST`, `PUT` and `DELETE` on each path are
  405 with `Allow: GET` and the table is unchanged afterwards; a closed pool
  gives 500 `internal` whose body and log lines contain no marker placed in the
  connection URL; a request logs its route name and status and never an id,
  name or query.

Then, from `server/`, `typecheck`, `lint`, `format:check` and `npm test` pass
with `TEST_DATABASE_URL` set. Two deliberate breaks, each tried alone and
reverted: removing `ORDER BY` from `listMembers` fails the order test; making
`listExpenses` skip the member check fails the cross-reference test.

**Migration:** none.
<!-- /CP1 -->

<!-- CP2 -->
## CP2: the server connects, and the image carries `pg`

**Files:**
`server/src/config.ts`,
`server/src/config.test.ts`,
`server/src/server.ts`,
`server/src/server.test.ts`,
`server/src/main.test.ts`,
`server/src/db/pool.ts`,
`server/src/db/pool.test.ts`,
`server/src/db/scrub.ts`,
`server/src/db/migrate-cli.ts`,
`container/server/Dockerfile`,
`container/server/make-context.sh`,
`container/README.md`,
`server/README.md`

`config.ts`'s `databaseUrl` comment now says the server reads it too.
`scrub.ts` is `migrate-cli.ts`'s `scrub`, moved unchanged and imported by
both. `pool.ts` gains `assertSchemaCurrent(pool)`.
`server.ts`: when `config.databaseUrl` is set, it creates the pool, asserts the
schema, registers `apiRoutes` beside the health route, and ends the pool in
`shutdown`; with it unset nothing changes. The `container/` edits are as in
the decisions above, and `container/README.md`'s server-image bullets (no
`DATABASE_URL`, no `npm install`) are corrected. `server/README.md` documents the URLs, shapes, errors and the
start-up check; "Database" no longer says the server never connects, and the
image paragraph says it now carries `pg`.

**Tests:**

- `config.test.ts`: unchanged (the edit is a comment only).
- `pool.test.ts` (real PostgreSQL), extended: `assertSchemaCurrent` passes after `migrate(STEPS)`, rejects on an empty database (no
  `schema_migrations`), on one at an older version, and on one newer than
  `STEPS`, each message naming the versions and none containing the URL's
  password.
- `server.test.ts`: without `DATABASE_URL` the server starts and `/api/v1/…` is
  the problem+json 404 `not_found`; with it, on a migrated per-test schema, `GET /api/v1/households` is
  200 with the fixture's households; on an unmigrated one `startServer`
  rejects with a `ConfigError` mentioning `npm run migrate`, nothing listens,
  and the pool is closed; `shutdown` ends the pool (a second `shutdown` is
  harmless); an unreachable URL carrying `SECRET-PASSWORD-123` rejects without
  that marker in the error.
- `main.test.ts` (existing, extended): its `start()` helper
  (`main.test.ts:20-27`) no longer gives every child a default
  `DATABASE_URL` (the unresolvable `postgres://user:SECRET-MARKER-123@db/x`),
  because the server now connects at start-up when it is set; the existing
  start-and-answer, second-signal and `SITE_DIR` tests run without it, and
  the never-logs-the-URL assertions move to the new tests that pass a
  `DATABASE_URL` explicitly: the process exits 1 with the message and no URL on
  an unmigrated database, and starts and stops on a migrated one.
- `make-context.sh` has no test of its own; the implementer runs it by hand
  into a throwaway directory outside the clone and reports that the context
  holds `server/package-lock.json`, `server/src/db/pool.ts` and
  `server/src/db/migrate-cli.ts`, and no `*.test.ts` or `testDatabase.ts`.

The image build itself (`npm ci`, the `import('pg')` assertions, the
ARM64 build) is exercised by the pull request's `Image` job; a sandbox with no
Docker or network says so and leaves that evidence to CI. The image smoke
test (no database) is unchanged and must still pass there.

Then `typecheck`, `lint`, `format:check` and `npm test` pass from `server/`
with `TEST_DATABASE_URL` set, and `git diff main -- app shared` is empty.

**Migration:** none.
<!-- /CP2 -->

## Out of scope

Writes, `If-Match`/`If-None-Match` and conditional reads, pagination, other
filters, authentication, connection-pool tuning, running migrations from the
server itself, deploying PostgreSQL (`ss-14`), the app's HTTP store (`ss-10`),
and changes to `app/`, `shared/` and the release scripts.

## Pull request

`feat: serve the ledger's read endpoints`. The server image gains the API when
`DATABASE_URL` is set and is otherwise unchanged, so the release is a minor
one.
