# Settle server

The server side of Settle (ADR 0007): TypeScript on Node 24, importing the record
code in `../shared/` by relative path. It starts, answers `GET /api/health`,
serves the ledger API under `/api/v1` when `DATABASE_URL` is set (every read,
and the household and member writes), logs without ever logging data, and stops
cleanly. It has the PostgreSQL schema and a migration command; expense and
settlement writes and authentication do not exist yet.

```sh
npm ci
npm start          # node src/main.ts: Node strips the types, no build step
npm run check      # typecheck, lint, format:check and test
```

## Configuration

Read once, in `src/config.ts`. An unset or empty variable counts as unset.

| Variable         | Default     | Meaning                                                               |
| ---------------- | ----------- | --------------------------------------------------------------------- |
| `PORT`           | `3000`      | A whole number from 0 to 65535 (0: any free port).                    |
| `DATABASE_URL`   | none        | The ledger's database: `/api/v1` and `npm run migrate`. Never logged. |
| `SETTLE_VERSION` | `0.0.0-dev` | Reported by `/api/health`; the image sets it later.                   |
| `SITE_DIR`       | none        | The built site's directory; see Serving the site.                     |

## Database

PostgreSQL holds the ledger (ADR 0007). The code that imports `pg` lives under
`src/db/`. The server connects at start-up when `DATABASE_URL` is set, and the
image now carries `pg`, and the server reads and writes the ledger through it
(`src/db/reads.ts`, `src/db/writes.ts`). The server does not migrate itself: it checks that the
highest `schema_migrations` row is the version it was built for and otherwise
exits 1 without listening ("run npm run migrate" for an older database, "newer
than this server" for a newer one). An unreachable database also exits 1, with
the URL and password scrubbed from the message. Without `DATABASE_URL` no
connection is made and every `/api/v1` path answers the 404 below.

| File                    | Holds                                                         |
| ----------------------- | ------------------------------------------------------------- |
| `src/db/connect.ts`     | Opens a `pg` client; date, timestamp and integer type parsers |
| `src/db/migrate.ts`     | The runner, `migrate(client, steps)`, and the list `STEPS`    |
| `src/db/schema.ts`      | Schema version 1: the four tables                             |
| `src/db/records.ts`     | Row-to-record mapping, through the shared readers             |
| `src/db/migrate-cli.ts` | The `npm run migrate` command                                 |
| `src/db/pool.ts`        | The pool and `assertSchemaCurrent`                            |
| `src/db/reads.ts`       | The read queries behind `/api/v1`                             |
| `src/db/writes.ts`      | The household and member write transactions                   |
| `src/db/scrub.ts`       | Removes the URL and password from error text                  |

`connect` pins the session's `DateStyle` to ISO, so dates and timestamps read
the same whatever the server's default, and `migrate` runs at READ COMMITTED
whatever the database's default isolation.

Every table has `v`, the record's format version, and `rev`, the server-owned
counter that starts at 1. `rev` is not part of the record the shared readers
produce; the mapping returns it beside the record.

### The read API

All `GET`, under `/api/v1`, with no authentication: the data is readable by
anyone who can reach the port (ADR 0007, decision 10).

| Path                                                 | Answers                 |
| ---------------------------------------------------- | ----------------------- |
| `/api/v1/households`                                 | `{ items, unreadable }` |
| `/api/v1/households/{id}`                            | the household           |
| `/api/v1/households/{id}/members`                    | `{ items, unreadable }` |
| `/api/v1/households/{id}/expenses`                   | `{ items, unreadable }` |
| `/api/v1/households/{id}/expenses?receiptKey={key}`  | `{ items }`             |
| `/api/v1/households/{id}/expenses/{expenseId}`       | the expense             |
| `/api/v1/households/{id}/settlements`                | `{ items, unreadable }` |
| `/api/v1/households/{id}/settlements/{settlementId}` | the settlement          |

A single read's body is the record as the shared reader returns it; its `rev`
is the `ETag` (`"<rev>"`). A list's items are `{ record, rev }`, ordered by
`id` in byte order, and `unreadable` counts the stored rows the readers (or the
cross-reference rule: an expense or settlement naming a member that does not
read) rejected. They are skipped, never deleted. Every answer carries
`Cache-Control: no-store`. Every error under `/api/v1` is
`application/problem+json` with a stable `code`: `not_found`, `invalid_query`
(any unknown, empty or repeated query parameter), `method_not_allowed` and
`internal`. Elsewhere the errors keep the `{ "error": ... }` shape.

### The write API

`PUT` creates or replaces and `DELETE` removes (ADR 0007, decisions 5 to 7).
Each is one `READ COMMITTED` transaction (`src/db/writes.ts`) behind a route in
`src/apiWrites.ts` (households and members) and `src/apiLedgerWrites.ts`
(expenses and settlements, over `src/db/ledgerWrites.ts`). There is no
household delete.

| Method and path                                             | Precondition        | Body                              | Answers                                             |
| ----------------------------------------------------------- | ------------------- | --------------------------------- | --------------------------------------------------- |
| `PUT /api/v1/households/{id}`                               | `If-None-Match: *`  | `{ household, members }`          | 201, the household, `ETag`, `Location`              |
| `PUT /api/v1/households/{id}`                               | `If-Match: "<rev>"` | the household record              | 200, the household, `ETag`                          |
| `PUT /api/v1/households/{id}/members/{memberId}`            | `If-None-Match: *`  | the member **without** `position` | 201, the member with `position`, `ETag`, `Location` |
| `PUT /api/v1/households/{id}/members/{memberId}`            | `If-Match: "<rev>"` | the member record                 | 200, the member, `ETag`                             |
| `DELETE /api/v1/households/{id}/members/{memberId}`         | `If-Match: "<rev>"` | none                              | 204                                                 |
| `PUT /api/v1/households/{id}/expenses/{expenseId}`          | `If-None-Match: *`  | `{ expense, newMembers? }`        | 201, `{ expense, members }`, `ETag`, `Location`     |
| `PUT /api/v1/households/{id}/expenses/{expenseId}`          | `If-Match: "<rev>"` | `{ expense, newMembers? }`        | 200, `{ expense, members }`, `ETag`                 |
| `DELETE /api/v1/households/{id}/expenses/{expenseId}`       | `If-Match: "<rev>"` | none                              | 204                                                 |
| `PUT /api/v1/households/{id}/settlements/{settlementId}`    | `If-None-Match: *`  | the settlement record             | 201, the settlement, `ETag`, `Location`             |
| `PUT /api/v1/households/{id}/settlements/{settlementId}`    | `If-Match: "<rev>"` | the settlement record             | 200, the settlement, `ETag`                         |
| `DELETE /api/v1/households/{id}/settlements/{settlementId}` | `If-Match: "<rev>"` | none                              | 204                                                 |

A household is created **with its first members in one transaction**, so a
failure never leaves an empty household; the members carry their `position`.

**Expense saves carry their new members.** The body is the envelope
`{ expense, newMembers? }` on both the create and the replace. `newMembers` are
member records **without** `position` (the server assigns the next ones, under
`ss-08`'s limits: 50 rows, 20 active on a day, the largest `integer` position)
and may be absent or empty. The answer is `{ expense, members }`, `members`
being the members this call added, with their `position`; the `ETag` is the
expense's. **Those members are always at `rev` 1**, so the envelope carries no
`rev` for them. The expense body is read up to 512 KiB (`EXPENSE_BODY_LIMIT`);
every other write keeps 64 KiB.

**Preconditions.** `If-Match` is exactly one strong tag `"<digits>"` and
`If-None-Match` exactly `*`. Both, or an unusable one (a list, `*` for
`If-Match`, a weak tag), is 400 `invalid_precondition`; neither is 428
`precondition_required`. A write never has a "last writer wins" form.

**The version check.** Replace and delete compare the tag with the row's `rev`
inside the transaction. A different `rev` is 409 `version_conflict`, and a
create of an id that exists is 409 `already_exists`; each carries
`current: { record, rev }`. A replace sets `rev = rev + 1`, a create sets
`rev = 1`. A row that exists but does not read is never rewritten and never
shown as `current`: replace or delete of it is 404, a create onto it is 409
`id_in_use` with no `current`. A repeated request is therefore safe without any
server memory, and when `current.record` equals what was sent, the client counts
the write as done. **The member create is the one exception:** its body has no
`position` (the server assigns it) and the stored member has
`v = RECORD_VERSION`, so the client compares `current.record` with the body it
sent **ignoring `position` and `v`**.

**Codes.** All `application/problem+json` with `Cache-Control: no-store`; the
body never quotes input. 400 `invalid_json`, `invalid_precondition`,
`invalid_query`; 404 `household_not_found`, `member_not_found`; 409
`version_conflict`, `already_exists`, `id_in_use`, `member_limit`,
`member_in_use` (with `reason`: `referenced` or `unreadable`),
`missing_reference` (a payer, split member, or payment party that is not a
member of the household that reads); 404 also `expense_not_found`,
`settlement_not_found`; 413
`body_too_large` (over 64 KiB, or 512 KiB for an expense; the connection
closes); 415
`unsupported_media_type`; 422 `invalid_record`, `invalid_id`, `id_mismatch`,
`immutable_field`; 428 `precondition_required`; 500 `internal`. The checks run
in this order and the first failure answers: the path's ids (1 to 64 of
`A-Za-z0-9_-`) and the query, the preconditions, the body, the record, then the
field rules and the limits. A string holding U+0000 is 422 `invalid_record`.

**The lock rule.** Every write except a household create takes
`SELECT ... FROM households WHERE id = $1 FOR UPDATE` first, so two writers on
one household are serialised (a create is serialised by the primary key). **An
expense or settlement save takes the same row `FOR SHARE`** (`FOR UPDATE` when
an expense save adds members; the mode is decided from the body before the
transaction, so a lock is never upgraded): that excludes a member delete or add,
but not another save, so a save that names a member and a delete of that member
cannot both pass their checks. A replace or delete then locks the record's own
row `FOR UPDATE`, always after the household row.

**Rules for `ss-10`.** A repeated expense create answers 409 `already_exists`
(the expense's existence is checked before its new members), so the client
**re-reads the members** to see what was added. A delete the user repeats may
answer 404. A row that does not read can never be deleted through the API (404);
`ss-08`'s member delete then refuses with `member_in_use` while any such expense
or payment of the household exists, until it is repaired in SQL.

### The migration runner

`migrate` runs in one transaction: it takes an advisory lock (two instances
starting together run each step once), creates `schema_migrations` if absent,
and applies every step above the database's highest version, recording each. An
error rolls the whole run back. A database **newer than the list** (a version
with no step) is refused with a `MigrationError` and left unchanged. The list is
checked first: versions are 1, 2, 3, ... with no gaps and each step has a name.

```sh
DATABASE_URL=postgres://user:password@host:5432/settle npm run migrate
```

It logs one line per applied step and exits 0; a missing `DATABASE_URL` or a
failed run exits 1. The URL carries a password and is never printed.

### Database tests

`TEST_DATABASE_URL` names a PostgreSQL for the tests; each test gets its own
schema. To run one locally:

```sh
docker run --rm -d -p 5432:5432 -e POSTGRES_PASSWORD=settle postgres:17-alpine
TEST_DATABASE_URL=postgres://postgres:settle@localhost:5432/postgres npm test
```

Without `TEST_DATABASE_URL` the database tests are reported skipped. With
`SETTLE_REQUIRE_DB=1` an unset variable fails the run instead; CI sets it, so a
mis-wired service cannot turn the tests into a silent pass.

### Changing the schema

A fresh install runs every step, so it never exercises an upgrade. Any later
change to the tables is a new numbered step in `STEPS` plus an upgrade check
against the previous version's data; `src/db/upgrade.test.ts` is the pattern.

## Serving the site

With `SITE_DIR` set, the server also serves the built site from that directory
(`src/site.ts`), so one origin carries the site and the API and the app's
same-origin Content-Security-Policy stays as it is. Start-up fails naming
`SITE_DIR` unless `index.html` is in it. Unset, every non-API path is the JSON 404.

Routing: a matching route (`GET /api/health`) first; any other path equal to
`/api` or under `/api/` keeps the JSON 404 or 405, never `index.html`; then
`GET` and `HEAD` go to the site and any other method is 405 with
`Allow: GET, HEAD`. The site follows `container/nginx.conf`: a path that is not
a file falls back to `index.html`, except under `/assets/`, `/vendor/` and
`/icons/`, where it is a plain 404; `/assets/` is immutable and everything
else `no-cache`; an `ETag` and `304`; the three security headers; the same
types. The Content-Security-Policy stays in `index.html`'s `<meta>` tag.

Known differences from the static image: **no compression and no `Range`
requests.** nginx gzips text and WASM; this server does not. The deployment is
a private network and the saving is small there; decide it when a deployment
shows it matters.

## Logs

One JSON object per line on standard output. The code logs only fixed
messages, the method, the status, the duration and a matched route's own
name (`site` for every site request): never a URL, query string, header, body or the configuration. A test
(`src/handler.test.ts`) enforces it.

## Shutdown

`SIGTERM` or `SIGINT` stops accepting connections, lets requests in flight
finish and exits 0; after 10 seconds it cuts off what is left. A second signal
exits 1 at once.
