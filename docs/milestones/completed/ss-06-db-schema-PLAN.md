# Add the PostgreSQL schema and migration runner: execution plan (Revision 2)

Pull request title: `feat: add the server's PostgreSQL schema and migration runner`

- **Work item:** `ss-06-db-schema` (product, three checkpoints).
- **Plan revision:** 2.
- **Base commit:** `9fb490566c92f23d22ab55f93bc349d7dcf5d4ea` (`main`).
- **Backlog page:** `docs/items/ss-06-db-schema.md`.
- **Registry:** `docs/ai-workflow/registry/ss-06-db-schema-registry.json`
- **Requirement mapping:** `docs/ai-workflow/requirements/ss-06-db-schema-mapping.json`
- **Artifact declarations:** `docs/ai-workflow/registry/ss-06-db-schema-artifacts.json`

## Checkpoints

| id | name | depends_on | complexity | session_target |
| --- | --- | --- | --- | --- |
| CP1 | the migration runner and its command | - | 2 | 1 |
| CP2 | schema version 1 and the record mapping | CP1 | 2 | 1 |
| CP3 | PostgreSQL in CI and the documentation | CP2 | 1 | 1 |

## Goal

ADR 0007 (decisions 1 and 6) puts the ledger in PostgreSQL, with a
server-owned `rev` on every record. This slice gives `server/` the tables for
households, members, expenses and settlements, and a migration runner that
creates and upgrades them. The slice stops there: no endpoint reads or writes
the tables yet (`ss-07` onward), the server does not connect to a database
when it starts, and the image is unchanged.

**What the user sees:** nothing in the app or the running server. A
developer or a deployment can run `npm run migrate` in `server/` against an
empty PostgreSQL and get the schema.

**What does not change:** `app/`, `shared/`, `container/`, the release scripts,
`server/src/main.ts`, the handler and the config.

## Decisions

**One new mechanism: the migration runner.** The tables are its first step.
The row-to-record mapping (CP2) is the thin layer `ss-07` to `ss-09` need
anyway; it holds no query beyond what the tests use.

**The driver is `pg` 8.x**, the server's first runtime dependency (MIT, no
native build). Node has no PostgreSQL client of its own, and a hand-written
wire protocol is a second mechanism. `@types/pg` is a development dependency.
The code that imports `pg` lives under `server/src/db/`, and `main.ts` does
not import it, so the running server and the image behave as before. The
image's `make-context.sh` copies only top-level `server/src/*.ts` and the
image runs no `npm install`, so `db/` is not in the image; `ss-07` (the first
slice that connects at runtime) changes both.

**Column names follow ADR 0007, not the backlog page.** The page says
"`version` for editing"; ADR 0007 decision 6 names the server-owned counter
`rev` and keeps it apart from the record's format version `v`. The columns are
`v` and `rev`. `rev` starts at 1 and is not part of the record the shared
readers produce; a mapping function returns it beside the record.

**Layout (ADR 0005's stores, as tables).** Ids are `text`, client-generated
and never defaulted. Every table has `v smallint NOT NULL` and
`rev integer NOT NULL DEFAULT 1 CHECK (rev >= 1)`.

| table | columns beyond `id`, `v`, `rev` |
| --- | --- |
| `households` | `name`, `created_at`, `updated_at` (`timestamptz`), `archived_at` (`timestamptz`, null) |
| `members` | `household_id`, `name`, `position integer`, `joined_on` (`date`), `left_on` (`date`, null) |
| `expenses` | `household_id`, `description`, `date`, `category`, `payer_id`, `split jsonb`, `receipt jsonb` (null), `receipt_key` (null), `created_at`, `updated_at` |
| `settlements` | `household_id`, `from_id`, `to_id`, `amount integer`, `date`, `note` (null), `created_at`, `updated_at` |

- *Foreign keys.* `members`, `expenses` and `settlements` reference
  `households(id) ON DELETE CASCADE`, so deleting a household deletes its
  records (ADR 0007 decision 11). Nothing else is a foreign key: that a
  payer, split member, `from_id` or `to_id` is a member of the household is
  the write contract, re-checked inside the write's transaction by `ss-08`
  and `ss-09` (decision 7), as the browser store does.
- *Indexes.* `household_id` on the three child tables, and
  `(household_id, receipt_key)` on `expenses` where `receipt_key IS NOT NULL`
  (ADR 0005's `byReceiptKey`; not unique, since a duplicate receipt is a
  warning, not an error).
- *Document columns.* `split` and `receipt` are `jsonb`: they are nested
  unions the app reads whole, never queried by field. An optional scalar is a
  nullable column, and an absent value is `NULL`, never an empty string.
- *Amounts.* Cents are `integer`; the app's largest amount is 100 000 000.
- *No owner column.* ADR 0007 does not call for one.
- *No validation in SQL beyond structure.* Name lengths, dates in range and
  split sums stay the shared validators' job, so the two stores keep one
  contract.

**The driver's types are decided in one place.** `server/src/db/connect.ts`
opens a `pg` client whose type parsers return a `date` as its `YYYY-MM-DD`
string, a `timestamptz` as `Date#toISOString()` text and an `integer` as a
number. Writing a record whose `createdAt`, `updatedAt` or `archivedAt` is not
in that canonical form (what the app writes) throws a `RecordError`, so a
read-back is always the record that went in. The mapping builds every record
through the shared readers (`readHousehold`, `readMember`, `readExpense`,
`readSettlement`), so a stored row the readers reject throws a
`StoredRecordError`, and is never skipped or rewritten silently.

**The runner is one transaction.** `migrate(client, steps)` takes the whole
ordered list and runs, in a single transaction:

1. `pg_advisory_xact_lock(<constant>)`, so two instances starting together
   run the steps once, the second waiting and then finding nothing to do;
2. `CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY,
   name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`;
3. read the highest applied version; a database **newer than the list**
   (a version with no step) refuses with a `MigrationError` naming both
   numbers and changes nothing, as the app refuses a newer IndexedDB;
4. run each step above that version in order, inserting its
   `schema_migrations` row after it.

Any error rolls everything back: a failed step leaves the schema, and the
rows in it, exactly as they were when the run began (PostgreSQL DDL is
transactional). The list is checked before anything is sent: versions are
1, 2, 3, … without gaps or repeats and each step has a name; otherwise a
`MigrationError` and no connection use. A step is
`{ version, name, up(client) }`. The production list `STEPS` holds one step;
tests pass `STEPS` plus a step of their own, as the app's tests do (ADR
0005, H2). `migrate` returns the versions it applied.

**Running it.** `npm run migrate` runs `server/src/db/migrate-cli.ts`: it reads
`DATABASE_URL` through `loadConfig`, connects, runs `migrate`, logs one fixed
line per applied step (version and name) and a final line, and exits 0; a
missing `DATABASE_URL` is a `ConfigError` message and exit 1; a failed run
prints the step's version and name and exits 1. The URL, which carries a
password, is never printed or logged, and the connection error's text is
printed only after the URL has been removed from it. The server does not run
the command at start-up in this slice.

**Tests run against a real PostgreSQL.** `TEST_DATABASE_URL` names it. A
helper gives each test its own freshly created schema (`CREATE SCHEMA`,
`SET search_path`, dropped afterwards), so test files run in parallel without
meeting. When the variable is unset the database tests are skipped, so a
developer without PostgreSQL can still run the rest; when
`SETTLE_REQUIRE_DB=1` an unset variable **fails** the run instead, and CI sets
it, so a mis-wired service cannot turn the tests into a silent pass.

**Schema changes from here on.** A fresh install runs every step, so
an upgrade is not exercised by it. Any later change to the tables is a new
numbered step plus an upgrade check against the previous version's data;
CP2's tests are the pattern (README says so).

<!-- CP1 -->
## CP1: the migration runner and its command

**Files:**
`server/package.json`,
`server/package-lock.json`,
`server/src/db/connect.ts`,
`server/src/db/migrate.ts`,
`server/src/db/migrate.test.ts`,
`server/src/db/migrate-cli.ts`,
`server/src/db/migrate-cli.test.ts`,
`server/src/db/testDatabase.ts`

`package.json` gains `pg` and `@types/pg` and the `migrate` script;
`package-lock.json` follows. `connect.ts` is the typed client described above.
`migrate.ts` holds `Step`, `MigrationError`, `migrate` and an empty `STEPS`
list that CP2 fills. `testDatabase.ts` is the per-test schema helper and the
skip-or-fail rule (not a test file, so lint and typecheck cover it).

**Tests** (Vitest, a real PostgreSQL):

- `migrate.test.ts`, with synthetic steps: an empty database gets
  `schema_migrations` and every step, in order, and `migrate` returns the
  versions; a second run applies nothing; steps added later apply from where
  the first run stopped; a step that creates a table and then throws leaves
  no table, no `schema_migrations` row for it, and the earlier version and
  its rows intact; a failure in step 2 of a fresh run leaves the database
  empty of step 1's table too (one transaction); a database at version 3 with
  a list of 2 steps refuses with a `MigrationError` naming 3 and 2 and
  changes nothing; a list with a gap, a repeat, a zero start or an unnamed
  step refuses before touching the database; two `migrate` calls started
  together on two clients of the same schema apply each step once and both
  resolve.
- `connect.ts` (in the same file): a `date`, a `timestamptz` and an `integer`
  come back as the string, the ISO string and the number described.
- `migrate-cli.test.ts`: `node src/db/migrate-cli.ts` with
  `DATABASE_URL` set to the test database (in a fresh schema through the
  URL's `options=-c search_path=...`) exits 0, logs a line per step, and a
  second run logs no step; without `DATABASE_URL` it exits 1 naming it; with
  an unreachable URL that carries `SECRET-PASSWORD-123` it exits 1 and neither
  its output nor its error text contains the marker (the `ss-04` privacy rule
  extended to the URL). This file's unreachable-URL case needs no database
  and always runs.

Then, from `server/` after `npm ci`: `typecheck`, `lint`, `format:check` and
`npm test` pass, with `TEST_DATABASE_URL` set to a local PostgreSQL.
`git diff` shows no change to `container/`, `shared/`, `app/` or
`server/src/main.ts`.

**Migration:** none; there is no stored data yet.
<!-- /CP1 -->

<!-- CP2 -->
## CP2: schema version 1 and the record mapping

**Files:**
`server/src/db/migrate.ts`,
`server/src/db/schema.ts`,
`server/src/db/records.ts`,
`server/src/db/records.test.ts`,
`server/src/db/upgrade.test.ts`,
`server/src/db/testDatabase.ts`

`schema.ts` holds step 1 (`create the ledger tables`) as one SQL string for
the layout above; `migrate.ts`'s `STEPS` becomes `[schemaV1]`.
`records.ts` has, for each of the four tables, a `…ToRow(record, rev)` that
returns the column values (or throws `RecordError`) and a `…FromRow(row)` that
returns `{ record, rev }` (or throws `StoredRecordError`), plus the
`INSERT`/`SELECT` text the tests use for one record. `testDatabase.ts` gains
the fixture loader: it reads `app/src/data/fixtures/v1.json` and `v2.json`
(the `_comment` key is skipped) and inserts each record at `rev` 1.

**Tests:**

- `records.test.ts`: after `migrate(client, STEPS)`, every record of
  `v1.json` loads and reads back `toEqual` the fixture record, as does every
  record of `v2.json` (including the partial payment, the payment with a
  note and the member who has left); optional fields are `NULL` columns and
  absent in the record read back; an expense's `split` and `receipt` come
  back equal, for each of the fixtures' split kinds; a stored `v` of 2, a
  missing required column value and a name the shared validator rejects each
  make `…FromRow` throw `StoredRecordError`; a non-canonical timestamp makes
  `…ToRow` throw `RecordError`. Constraint checks, each as a rejected
  insert: a member, an expense and a settlement of an unknown household; a
  `rev` of 0; a duplicate id. Deleting a household deletes its members,
  expenses and settlements, and no other household's.
- `upgrade.test.ts` (the upgrade check, ADR 0005's pattern). Each scenario
  starts in its own per-test schema, seeded the same way: `migrate(client,
  [schemaV1])`, then `v2.json` loaded. The seeded schema records version 1
  only, so a step 2 passed to the next `migrate` run is pending and executes.
  - *Successful upgrade:* run `migrate` with `[schemaV1, testStep2]`, where the
    test-only step 2 adds a column with a default to `expenses` and rewrites a
    column of every row: the step applies, every household, member, expense
    and settlement row is still there (counts and ids), the columns the record
    reads use are unchanged, and `schema_migrations` lists 1 and 2.
  - *Failed upgrade:* before the run, capture the schema (the
    `information_schema.columns` rows of the four tables), `schema_migrations`
    and a full `SELECT` of each table. Then run `migrate` with
    `[schemaV1, failingStep2]` on a freshly seeded schema of its own (never on
    one already upgraded): the step is pending, so it runs, adds the column,
    rewrites the `name` of every `members` row, then throws. The test asserts
    that `migrate` rejects with that step's error, that the step did execute
    (a `failingStep2` flag set just before the throw), and that the captured
    schema, `schema_migrations` (version 1 only) and every row of every table
    are equal to what they were before, so the rolled-back column and the
    rewritten member rows are gone.
- `migrate-cli.test.ts` (extended): after one CLI run, the four tables exist.

Then `typecheck`, `lint`, `format:check` and `npm test` pass from `server/`
with `TEST_DATABASE_URL` set. Two deliberate breaks, each tried alone and
reverted: changing `schemaV1`'s `expenses.split` to `text` fails the
`split` read-back; removing `ON DELETE CASCADE` from `settlements` fails the
household-deletion test.

**Migration:** this *is* the first schema; no earlier version exists and no
stored data is converted. `upgrade.test.ts` is the upgrade check for every
later step.
<!-- /CP2 -->

<!-- CP3 -->
## CP3: PostgreSQL in CI and the documentation

**Files:**
`.github/workflows/tests.yml`,
`server/README.md`

`tests.yml`'s `server` job gains a `services.postgres` container
(`postgres:17-alpine`, a throwaway password, `pg_isready` health options so the
job waits for it) and the environment
`TEST_DATABASE_URL` (the service on `localhost:5432`) and
`SETTLE_REQUIRE_DB: '1'`; its steps are unchanged. The header comment names
the database. `.github/workflows/tests.yml` is protected by exact path in
`implementation_stage.protected_paths` of the artifact declarations (the
`.github/` prefix stays excluded, and exact paths are checked first), so the
service wiring is bound by technical approval.

`server/README.md` gains: the layout table, the `rev`/`v` split, the
runner's contract (one transaction, newer-database refusal), `npm run
migrate` and its environment, how to run the database tests (a
`docker run postgres:17-alpine` line with `TEST_DATABASE_URL`), the
`SETTLE_REQUIRE_DB` rule, the rule that a later schema change is a new step
with an upgrade check, and that the server does not connect at start-up and
the image has no `pg` yet. The configuration table's `DATABASE_URL` row now
says the migrate command reads it.

**Tests:** the workflow file parses as YAML and `shellcheck` is unaffected (no
script changed). `classify_path_implementation_stage` returns `protected` for
`.github/workflows/tests.yml` and `excluded` for `.github/workflows/ci.yml`.
The pull request's `Server (checks)` job is the evidence that the service
container works: it runs the database tests with `SETTLE_REQUIRE_DB=1`. As
a local check of the guard, unsetting `TEST_DATABASE_URL` with
`SETTLE_REQUIRE_DB=1` makes `npm test` fail, and without the variable the
database tests are reported skipped.

**Migration:** none.
<!-- /CP3 -->

## Out of scope

Endpoints, `DATABASE_URL`'s use by the server at start-up, connection pooling,
`pg` in the image, authentication and an owner column, deployment of
PostgreSQL (`ss-14`), changes to `app/`, `shared/`, `container/` and the
release scripts, and any validation in SQL beyond structure.

## Pull request

`feat: add the server's PostgreSQL schema and migration runner`. The released
site and image do not change; it is a feature of the server package, so the
release is a minor one.
