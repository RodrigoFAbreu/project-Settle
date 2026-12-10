# Settle server

The server side of Settle (ADR 0007): TypeScript on Node 24, importing the record
code in `../shared/` by relative path. It starts, answers `GET /api/health`,
serves the read-only ledger API under `/api/v1` when `DATABASE_URL` is set,
logs without ever logging data, and stops cleanly. It has the PostgreSQL schema
and a migration command; writes and authentication do not exist yet.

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
image now carries `pg`. The server does not migrate itself: it checks that the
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
