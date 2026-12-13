# Add write endpoints for households and members: execution plan (Revision 1)

Pull request title: `feat: add write endpoints for households and members`

- **Work item:** `ss-08-api-write-households` (product, two checkpoints).
- **Plan revision:** 1.
- **Base commit:** `5a2cee10be61ca5d59b7da5d0dfa861018a488f3` (`main`).
- **Backlog page:** `docs/items/ss-08-api-write-households.md`.
- **Registry:** `docs/ai-workflow/registry/ss-08-api-write-households-registry.json`
- **Requirement mapping:** `docs/ai-workflow/requirements/ss-08-api-write-households-mapping.json`
- **Artifact declarations:** `docs/ai-workflow/registry/ss-08-api-write-households-artifacts.json`

## Checkpoints

| id | name | depends_on | complexity | session_target |
| --- | --- | --- | --- | --- |
| CP1 | the write transactions, with the version check and the contract | - | 3 | 1 |
| CP2 | the PUT and DELETE routes, wired into the server | CP1 | 2 | 1 |

## Goal

ADR 0007 (decisions 5 to 7) gives the ledger writes: `PUT` to create or
replace, `DELETE` to remove, a server-owned `rev` carried as `ETag`,
`If-Match` and `If-None-Match: *`, 409 with the current record for a stale or
already-existing write, 428 for no precondition, 422 for a body that does not
validate. `ss-07` built the reads. This slice builds the **household and
member writes**: create, rename, archive and restore a household; add, rename,
mark as left, restore and delete a member. It keeps the contract
`app/src/data/repository.ts` enforces today (the member limits, a member named
by an expense or payment cannot be deleted, the typed errors), as typed
failures with stable codes. Expense and settlement writes are `ss-09`.

**What the user sees:** nothing in the app yet (`ss-10` is the HTTP store). A
server on a migrated database accepts the household and member writes below;
everything else is as it was.

**What does not change:** `app/`, `shared/`, the schema (no migration step),
the reads, `/api/health`, the site, and the expense and settlement paths,
which stay `GET`-only until `ss-09`.

## Decisions

**One new mechanism: the write path.** A write is one database transaction
that locks, checks and writes (CP1), reached by `PUT` and `DELETE` routes
(CP2). The request-body reader and the problem extras are plumbing for it, not
a second mechanism.

**URLs and methods** (nesting as in `ss-07`):

| method and path | precondition | body | answers |
| --- | --- | --- | --- |
| `PUT /api/v1/households/{id}` | `If-None-Match: *` | `{ household, members }` | 201, the household, `ETag` |
| `PUT /api/v1/households/{id}` | `If-Match: "<rev>"` | the household record | 200, the household, `ETag` |
| `PUT /api/v1/households/{id}/members/{memberId}` | `If-None-Match: *` | the member **without** `position` | 201, the member with its `position`, `ETag` |
| `PUT /api/v1/households/{id}/members/{memberId}` | `If-Match: "<rev>"` | the member record | 200, the member, `ETag` |
| `DELETE /api/v1/households/{id}/members/{memberId}` | `If-Match: "<rev>"` | none | 204 |

The first row is the one place a body is not a single record: a household is
created **with its first members in one transaction** (the store interface's
`createHousehold(household, members)`, and ADR 0005's "a new household with
its first members, in one transaction"), so a failure never leaves an empty
household. The members carry their `position`, as `createHousehold` takes
them. The envelope is chosen by the precondition, which is why a `PUT` with
neither is 428. The owner sees this choice in the pull request. A `201` also
carries `Location`. There is no household delete (the store interface has
none). A household's `GET` and the member list are as `ss-07` built them.

**Preconditions.** `If-Match` is exactly one strong tag `"<digits>"`; anything
else (a list, `*`, a weak tag) is 400 `invalid_precondition`. `If-None-Match`
is exactly `*`. Both, or an unusable one, is 400; neither is 428
`precondition_required`. A write never has a "last writer wins" form.

**The version check.** Replace and delete compare the sent tag with the row's
`rev` inside the transaction. A different `rev` is 409 `version_conflict`; a
create of an id that exists and reads is 409 `already_exists`; each carries
`current: { record, rev }` in the problem body (for the household create, the
household only). A replace sets `rev = rev + 1`; a create sets `rev = 1`. A
row that exists but does not read (H1) is never rewritten and never shown as
`current`: a replace or delete of it is 404 `household_not_found` or
`member_not_found` as the browser store's typed error is, and a create onto it
is 409 `id_in_use` with no `current`. Repeating a request whose answer was
lost is therefore safe without any server memory: a repeated create is 409
`already_exists` and a repeated replace is 409 `version_conflict`, and the
`current` record equals the one sent, which ADR 0007 (decision 6) says the
client counts as success. **The one exception is the member create**: its body
has no `position` (the server assigns it) but `current.record` is the stored
member with its `position` and with `v` set to `RECORD_VERSION`, as `addMember`
sets it. For that route the client compares `current.record` with the body
sent **ignoring `position`** (and `v`, which the body may omit or state as
`RECORD_VERSION`), and an equal member is the "already done" success. The
README's "The write API" states this rule for `ss-10` to follow.

**A household create is serialised by the primary key, not by a row lock**
(the row does not exist yet, so a `FOR UPDATE` on it locks nothing). The
household insert is `INSERT ... ON CONFLICT (id) DO NOTHING`; it waits for a
concurrent inserter of the same id to commit or roll back. When it inserts no
row, the transaction re-selects the row `FOR UPDATE` in a new statement (in
`READ COMMITTED` it sees the committed winner): a row that reads is 409
`already_exists` with `current` the winner's household, a row that does not
read is 409 `id_in_use`; the transaction is then rolled back, having written
nothing. So the loser of two concurrent creates never sees a 23505 on
`households_pkey` or a 500.

Inside the transaction the order is: the row exists, its `rev`, the field
rules below, then the limits; the first failure answers.

**What a replace may change.** The body is the whole record (what a read
returns), and the server enforces the repository's field rules:

- *household:* `name` and `archivedAt` (set to archive, absent to restore) and
  `updatedAt`. `id` must equal the URL (422 `id_mismatch`); `v` and `createdAt`
  must equal the stored ones (422 `immutable_field`).
- *member:* `name` and `leftOn` and nothing else; `id`, `householdId` (the URL's,
  422 `id_mismatch` otherwise), `position`, `joinedOn` and `v` must equal the
  stored ones (422 `immutable_field`). A `leftOn` that **lengthens** the
  membership (a left member made active again, or a later date) keeps the
  active limit on every day, as `setMemberLeft` does (409 `member_limit`); an
  earlier date is always allowed.

**Member replace and delete only lock the row.** As the repository's
`renameMember`, `setMemberLeft` and `deleteMember` do, they take the household
row `FOR UPDATE` (any existing row, readable or not) and do not require the
household itself to read; no 404 is added that the browser store does not
have. Only `addMember` and a household create read the household record.

**Adding a member** assigns `position = max(-1, positions of the readable
members) + 1` after the household's last, as `addMember` does, and refuses
(409 `member_limit`) when more than 20 would be active on one day
(`peakActiveWith`) or when the household's rows, readable and not, already
number 50. A body that carries a `position` is 422 `invalid_record`: the
server decides it. A household that does not exist is 404 `household_not_found`.
A member id that is already another household's is 409 `id_in_use`.
Creating a household with more than 20 members is 409 `member_limit`, the
check `createHousehold` makes.

**Deleting a member** (`deleteMember`'s contract): in one transaction it reads
every expense and payment **of that household**; if one that reads names the
member (`referencedMemberIds`, or a payment's `fromId`/`toId`) the delete is 409
`member_in_use` with `reason: "referenced"`, and otherwise if one does not
read it might name them, so 409 `member_in_use` with `reason: "unreadable"`.
`referenced` wins when both hold. A refusal writes nothing.

**Concurrency: the household row is the lock** (for a household that
exists; a create is serialised by the primary key, above). Every write other
than a household create takes
`SELECT ... FROM households WHERE id = $1 FOR UPDATE` first, in a `READ
COMMITTED` transaction, then reads and writes. That serialises two writers on
one existing household (so two adds cannot take the same `position` or both pass the
limit, and a stale check cannot interleave with its update) and makes the
version check a plain comparison. It is also the rule `ss-09` follows: an
expense or payment save takes the same row `FOR SHARE`, which excludes a
member delete or add but not another save, so a save that names a member and a
delete of that member cannot both pass their checks. This slice proves the
rule with a test that holds `FOR SHARE` and inserts an expense by hand while a
member delete waits.

**Validation, at the one boundary.** A request is checked in this order, each
failing before the next runs: the path and the query (any query parameter is
400 `invalid_query`, as for reads); the preconditions (400/428); the body
(`Content-Type: application/json`, else 415 `unsupported_media_type`; at most
64 KiB, else 413 `body_too_large` and the connection closes; valid JSON, else
400 `invalid_json`); then the record through the shared readers
(`readHousehold`, `readMember`), 422 `invalid_record` when one returns `null`
or a timestamp is not the canonical `toISOString()` form (`RecordError` from
the row mapping), then the field rules above. Every id (URL and body) must be
1 to 64 characters of `A-Za-z0-9_-` (the app's ids are UUIDs): 422
`invalid_id`, in the URL as well; a bad URL id is checked **with the path,
before the preconditions**, so its code does not depend on the headers. No answer quotes input. The readers rebuild
a record from known fields, so an unknown field is dropped, not stored.

**A string with U+0000 is refused, not a 500.** The shared readers accept it
and PostgreSQL rejects it (`ss-06`'s follow-up). `db/records.ts`'s four
`...ToRow` functions now throw `RecordError` for a record whose JSON holds a
`\u0000`, so every writer, this slice's and `ss-09`'s, gets 422
`invalid_record` instead of a raw driver error. Reads are not affected.

**Errors.** All problem+json with a stable `code` and `Cache-Control:
no-store` (`sendProblem` gains optional extra members, `current` and `reason`,
nothing else). Codes in this slice, with their status: 400 `invalid_json`,
`invalid_precondition`, `invalid_query`; 404 `household_not_found`,
`member_not_found`; 409 `version_conflict`, `already_exists`, `id_in_use`,
`member_limit`, `member_in_use`; 413 `body_too_large`; 415
`unsupported_media_type`; 422 `invalid_record`, `invalid_id`, `id_mismatch`,
`immutable_field`; 428 `precondition_required`; 500 `internal` (a database
failure, its text never logged). The log line of a write is its route name
(`households.put`, `members.put`, `members.delete`), method and status.

**Authentication** is out of scope (ADR 0007 decision 10): every request is the
anonymous identity, which nothing consults.

**Schema changes: none.** The version-1 tables hold what is written, `rev`
included. No stored data changes, so no migration step and no upgrade check.

<!-- CP1 -->
## CP1: the write transactions, with the version check and the contract

**Files:**
`server/src/db/writes.ts`,
`server/src/db/writes.test.ts`,
`server/src/db/records.ts`,
`server/src/db/records.test.ts`

`db/writes.ts` holds the five writes, each taking a `pg.Pool` and returning a
result union and never an HTTP status: `createHousehold(pool, id, household,
members)`, `replaceHousehold(pool, id, household, rev)`, `addMember(pool,
householdId, memberId, member)`, `replaceMember(pool, householdId, memberId,
member, rev)`, `deleteMember(pool, householdId, memberId, rev)`. Each runs in
`BEGIN` / `COMMIT` on one connection (rolled back on any failure, the
connection released broken if the rollback fails, as `inSnapshot` does), takes
the household lock first, validates with the shared readers and the field
rules, and returns `ok` with the `Stored` record or a failure naming the code
and, where it applies, `current` or `reason`. The checks reuse
`peakActiveWith`, `referencedMemberIds` and `HOUSEHOLD_LIMITS` from `shared/`.
A household create inserts with `ON CONFLICT (id) DO NOTHING` and, when no row
is inserted, re-selects the row `FOR UPDATE` and answers `already_exists` (it
reads, with `current`) or `id_in_use` (it does not), rolling back. A unique
violation on a member id (SQLSTATE 23505) after the household insert is
`id_in_use`. `db/records.ts` gains the U+0000 check in the four `...ToRow`
functions and `isValidId`.

**Tests** (Vitest, real PostgreSQL in a per-test schema, skipped only without
`TEST_DATABASE_URL`, failing under `SETTLE_REQUIRE_DB=1`; the fixture `v2` is
loaded where a household with data is needed):

- `records.test.ts`: each of `householdToRow`, `memberToRow`, `expenseToRow`
  and `settlementToRow` throws `RecordError` for a record with `\u0000` in a
  name, description, note or receipt text (each field that can hold text); the
  fixture records still map as before; `isValidId` accepts a UUID, `ana`,
  `h_1`, and refuses `''`, 65 characters, `a/b`, `a b`, `a\u0000`.
- `writes.test.ts`, household: create stores the household and its members
  at `rev` 1 (and `readHousehold` of the row equals what was sent); a second
  create of the same id is `already_exists` with `current` equal to the sent
  household; a create whose second member fails (a duplicate member id inside
  the list, then a member id that is another household's) writes **nothing**,
  the household row absent; more than 20 members is `member_limit`;
  a member whose `householdId` is not the household's is `id_mismatch`;
  replace renames and archives and restores (`archivedAt` set, then absent),
  each bumping `rev` by one and returning the stored record; a stale rev is
  `version_conflict` with the current record and **changes nothing**; a
  `createdAt` or `v` change is `immutable_field`; a body `id` unlike the
  target is `id_mismatch`; a household row corrupted in SQL is
  `household_not_found` for a replace, `id_in_use` for a create, and is
  byte-identical afterwards; repeating a successful replace with the old rev is
  `version_conflict` whose `current` `toEqual`s the record sent.
- `writes.test.ts`, members: `addMember` assigns `position` 0, 1, 2 in
  turn and the first position after a gap; a 21st active member on one day is
  `member_limit` while a 21st whose membership does not overlap is added; the
  51st row (readable or not) is `member_limit`; an unknown household is
  `household_not_found`; a member id that exists in another household is
  `id_in_use`; a member body with a `position` is `invalid_record`; a repeated
  `addMember` of the same member id is `already_exists` whose `current.record`
  equals the member sent apart from `position` and `v`; `replaceMember` and
  `deleteMember` succeed in a household whose own row is corrupted in SQL
  (they only lock it, as the repository does).
  `replaceMember` renames; marks as left; undoes it; refuses a `position`,
  `joinedOn` or `householdId` change; refuses lengthening a membership at the
  limit with `member_limit` and allows an earlier `leftOn`; a stale rev is
  `version_conflict`; a member of another household is `member_not_found`.
  `deleteMember` deletes a member nothing names; refuses one an expense names
  (`referenced`), one a payment names as payer and as payee (`referenced`), and
  one in a household that holds an unreadable expense or payment
  (`unreadable`), writing nothing; `referenced` wins over `unreadable`; a
  stale rev is `version_conflict`; a missing member is `member_not_found`; an
  expense or payment of **another** household that names the same id does not
  block it.
- `writes.test.ts`, concurrency, with a pool of several connections:
  ten concurrent `addMember` calls to one household all succeed with
  positions 0 to 9, each once; two concurrent `replaceHousehold` calls with the
  same rev give exactly one `ok` and one `version_conflict` whose `current`
  is the winner's record, and `rev` is 2; two concurrent identical
  `createHousehold` calls give one `ok` and one `already_exists` **whose
  `current` equals the winner's household**, one household row, and no 23505
  or `internal` (repeated over several rounds, so the interleaving is hit);
  a concurrent create against an id whose row was corrupted in SQL is
  `id_in_use`; a member delete started while another connection holds the household
  row `FOR SHARE` and has inserted an expense naming the member **waits**
  (still pending after 200 ms), and after that connection commits answers
  `member_in_use` `referenced`; the same with the connection rolling back
  deletes the member; a deterministic lock test for `addMember`: a second connection holds the
  household row `FOR UPDATE`, an `addMember` started meanwhile is still pending
  after 200 ms and completes once that connection commits; a failure inside a
  write (a duplicate member id after the
  household insert) releases its connection, so the pool still serves the next
  call.

Then, from `server/`, `typecheck`, `lint`, `format:check` and `npm test` pass
with `TEST_DATABASE_URL` set. Two deliberate breaks, each tried alone and
reverted: removing the `FOR UPDATE` from `addMember` fails the deterministic lock test
(and, very likely, the concurrent-add test), and comparing no `rev` in `replaceHousehold` fails the
stale-write test.

**Migration:** none.
<!-- /CP1 -->

<!-- CP2 -->
## CP2: the `PUT` and `DELETE` routes, wired into the server

**Files:**
`server/src/body.ts`,
`server/src/body.test.ts`,
`server/src/handler.ts`,
`server/src/handler.test.ts`,
`server/src/apiWrites.ts`,
`server/src/apiWrites.test.ts`,
`server/src/api.test.ts`,
`server/src/server.ts`,
`server/src/server.test.ts`,
`server/README.md`

`body.ts` has `readJsonBody(req, limit)`: it checks `Content-Type`, stops
reading past the limit and returns the parsed value or a typed refusal (415,
413, 400), never quoting the input. `handler.ts`'s `sendProblem` takes an
optional object of extra members (`current`, `reason`) merged after `type`,
`status` and `code`; nothing else in the handler changes. `apiWrites.ts` has
`writeRoutes(pool)`: the three write routes (`households.put`, `members.put`,
`members.delete`) on the same `:name` paths as the reads, parsing the
preconditions, calling `db/writes.ts` and mapping each result to the status
and code in the table above (`201` with `Location` and `ETag`, `200` with
`ETag`, `204`; every answer `Cache-Control: no-store`). `server.ts` registers
`writeRoutes(pool)` after `apiRoutes(pool)` when `DATABASE_URL` is set. The
`README.md` gains "The write API": the table, the preconditions, the codes,
the lock rule `ss-09` follows, the rule that a retried member create is
compared with its `current.record` ignoring `position` and `v`, and that "Database" now says the server writes.

**Tests** (a real `http` server, the real handler, a real PostgreSQL, as
`api.test.ts` does):

- `body.test.ts`: a valid object parses; a wrong or missing `Content-Type` is
  415 (`application/json; charset=utf-8` passes); 64 KiB passes and one more
  byte is 413; invalid JSON is 400; none of the refusals contains the input.
- `handler.test.ts`: `sendProblem` with extras writes them after the fixed
  members and cannot overwrite `code` or `status`; without extras its output is
  byte-for-byte today's.
- `apiWrites.test.ts`: each row of the URL table returns its status, `ETag`,
  `Location` where it applies, body, `Content-Type` and `no-store`, and the
  stored row is what was sent. Preconditions: no header is 428 on each of the
  three routes; `If-Match: *`, a weak tag, a list and `abc` are 400
  `invalid_precondition`; both headers is 400; `If-None-Match: *` on a
  household that exists is 409 `already_exists` with `current` and on a
  replace route's missing household is 404. Stale: `If-Match: "1"` after a
  write is 409 `version_conflict` whose `current` equals the record sent and
  nothing changed; a delete with a stale tag is 409 and the member remains.
  Validation: a body of another type, too large, not JSON, an array, a
  household with an invalid name (empty, 61 characters, surrounding spaces), a
  `createdAt` without milliseconds, a name with `\u0000`, a mismatched id, a
  changed `createdAt`/`position`/`joinedOn`, a URL id of `a b` or 65
  characters and a member body carrying `position` each give their code and
  status, with no input text in the body, and the tables are unchanged.
  Contract: a household created with two members, then a member added (position
  2), renamed, marked as left, restored and deleted; a 21st active member and
  a lengthening at the limit are 409 `member_limit`; a member named by an
  expense or a payment (inserted by SQL) is 409 `member_in_use` with the
  right `reason` over HTTP. Racing: two concurrent `PUT`s with `If-Match: "1"`
  give one 200 and one 409, and a third read shows `rev` 2; two concurrent
  creates of one id give one 201 and one 409. A repeated household create and a repeated
  replace each answer 409 whose `current` equals the body sent; a repeated
  member `PUT` with `If-None-Match: *` after a lost 201 is 409
  `already_exists` whose `current.record` equals the body sent apart from
  `position` and `v`; two concurrent creates of one id give one 201 and one
  409 `already_exists` with `current`. A URL id of `a b` with no precondition
  header is 422 `invalid_id`, not 428. A `PUT` or
  `DELETE` on the other paths (`/households`, `/members`, an expense or a
  payment, with and without an id) is 405 with the `Allow` the routes
  declare, and the tables are unchanged. A closed pool is 500 `internal`
  whose body and log lines contain no marker placed in the connection URL, and
  no log line holds an id, a name or a body.
- `api.test.ts` (existing, one test changes): the "other methods are 405 with
  `Allow: GET`" test now expects `Allow: GET, PUT` on `/households/{id}` and keeps
  `Allow: GET` on every other read path (the member path has no `GET`, so the
  write tests cover it), with the tables still unchanged for the methods that
  stay 405.
- `server.test.ts`: without `DATABASE_URL`, `PUT /api/v1/households/h1` is
  the problem+json 404 `not_found`; with it, on a migrated per-test schema, a
  `PUT` creates a household that a `GET` then reads, and `shutdown` ends the
  pool as before.

Then `typecheck`, `lint`, `format:check` and `npm test` pass from `server/`
with `TEST_DATABASE_URL` set, `git diff main -- app shared` is empty, and the
image smoke test (no database) is unchanged, since nothing in `container/`
changes: `pg` and `server/src/db/` are already in the image. Two deliberate
breaks, each tried alone and reverted: dropping the 428 check lets a `PUT`
without a header write (the precondition test fails), and writing the
`current` of a 409 from the sent body instead of the stored row fails the
stale-write test.

**Migration:** none.
<!-- /CP2 -->

## Out of scope

Expense and settlement writes (`ss-09`), a household delete, `If-None-Match`
on reads and conditional reads, pagination, authentication, the app's HTTP
store (`ss-10`), importing a device's data (`ss-12`), a check that a member's
`leftOn` is not before `joinedOn` (the repository does not make it), and
changes to `app/`, `shared/`, the container files, the release scripts and the
schema.

## Pull request

`feat: add write endpoints for households and members`. The server image gains
writes when `DATABASE_URL` is set and is otherwise unchanged, so the release is
a minor one. The description names the one choice the owner may want to
change: a household is created with its first members by a single `PUT` whose
body is `{ household, members }`.
