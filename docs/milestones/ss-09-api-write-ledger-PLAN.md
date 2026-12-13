# Add write endpoints for expenses and settlements: execution plan (Revision 2)

Pull request title: `feat: add write endpoints for expenses and settlements`

- **Work item:** `ss-09-api-write-ledger` (product, three checkpoints).
- **Plan revision:** 2.
- **Base commit:** `e0e46ce5addb150229ec8ee7719918d15848df02` (`main`).
- **Backlog page:** `docs/items/ss-09-api-write-ledger.md`.
- **Registry:** `docs/ai-workflow/registry/ss-09-api-write-ledger-registry.json`
- **Requirement mapping:** `docs/ai-workflow/requirements/ss-09-api-write-ledger-mapping.json`
- **Artifact declarations:** `docs/ai-workflow/registry/ss-09-api-write-ledger-artifacts.json`

## Checkpoints

| id | name | depends_on | complexity | session_target |
| --- | --- | --- | --- | --- |
| CP1 | the settlement writes, on the shared write plumbing | - | 2 | 1 |
| CP2 | the expense writes, with the members the save dialog adds | CP1 | 3 | 1 |
| CP3 | the four routes, wired into the server | CP1, CP2 | 3 | 1 |

## Goal

`ss-08` built the household and member writes and left the rule this slice
follows: a save takes the household row `FOR SHARE`. This slice builds the
**expense and settlement writes** with the contract of the repository's
`saveExpense`, `deleteExpense`, `saveSettlement` and `deleteSettlement`
(`app/src/data/repository.ts`): the household exists, every member an expense
or payment names exists in it, the members the save dialog adds are written in
the same transaction, an edit only replaces a record of this household that
still exists, and a stale `rev` is 409. The balances engine stays derived and
client-side; nothing is stored for it.

**What the user sees:** nothing in the app yet (`ss-10` is the HTTP store). A
server on a migrated database accepts the four writes below; every other path
is as it was.

**What does not change:** `app/`, `shared/`, the schema (no migration step),
the reads, the household and member writes, `/api/health`, the site.

## Decisions

**One new mechanism: the ledger write path.** A save is one database
transaction that locks, checks references and writes (CP1, CP2), reached by
`PUT` and `DELETE` routes (CP3). It reuses `ss-08`'s transaction wrapper,
failure union, body reader, precondition parsing and problem extras; none of
that is rebuilt.

**URLs and methods** (nesting as in `ss-07`):

| method and path | precondition | body | answers |
| --- | --- | --- | --- |
| `PUT /api/v1/households/{id}/expenses/{expenseId}` | `If-None-Match: *` | `{ expense, newMembers? }` | 201, `{ expense, members }`, `ETag` of the expense |
| `PUT /api/v1/households/{id}/expenses/{expenseId}` | `If-Match: "<rev>"` | `{ expense, newMembers? }` | 200, `{ expense, members }`, `ETag` |
| `DELETE /api/v1/households/{id}/expenses/{expenseId}` | `If-Match: "<rev>"` | none | 204 |
| `PUT /api/v1/households/{id}/settlements/{settlementId}` | `If-None-Match: *` | the settlement record | 201, the settlement, `ETag` |
| `PUT /api/v1/households/{id}/settlements/{settlementId}` | `If-Match: "<rev>"` | the settlement record | 200, the settlement, `ETag` |
| `DELETE /api/v1/households/{id}/settlements/{settlementId}` | `If-Match: "<rev>"` | none | 204 |

An expense save carries the members the save dialog added, as
`saveExpense(expense, newMembers)` does, so its body is an envelope on both
the create and the replace: `newMembers` is a list of member records **without
`position`** (the server assigns it, as `addMember` does) and may be absent or
empty. The answer is `{ expense, members }`, `members` being the members this
call added, stored, with their `position`; the `ETag` is the expense's. A member the call
added is always at `rev` 1, so the envelope's members carry no `rev`, and the
README's "The write API" says so for `ss-10`. The
owner sees this envelope in the pull request. A `201` also carries `Location`.
`ss-08`'s preconditions, 428, 400, query and id rules apply unchanged (the
URL ids, `A-Za-z0-9_-`, 1 to 64, are checked with the path, before the
headers).

**Body limit.** The `ss-08` reader's 64 KiB (`BODY_LIMIT`,
`server/src/body.ts`) is kept for settlements, which are small, but not for an
expense: an itemised expense carries the whole `Bill`, up to 100 items
(`shared/src/bill.ts`, `LIMITS.maxItems`) with up to 20 assignees each, each
`{ personId, weight }` with a 36-character UUID, about 52 bytes, so roughly
100 KB for the assignments alone, before names, the `members` map, the receipt
and up to 50 `newMembers`. The expense `PUT` therefore reads its body with
`EXPENSE_BODY_LIMIT = 512 * 1024` (the largest valid itemised expense and 50
`newMembers`, with margin), a constant beside `BODY_LIMIT`; a body past it is
413 `body_too_large` as before. Every other write keeps 64 KiB.

**Order inside the transaction**, the first failure answers: the household
row, the existing expense or settlement row, its `rev`, the field rules, the
new members, the references, then the write.

**Concurrency.** The household row is locked **`FOR SHARE`** for a settlement
save and for an expense save with no new members, and **`FOR UPDATE`** for an
expense save with new members. The mode is decided from the body before the
transaction starts, so a lock is never upgraded (an upgrade can deadlock).
`FOR SHARE` excludes a member add, edit or delete (`ss-08`, `FOR UPDATE`), so
a save that names a member and a delete of that member cannot both pass their
checks; it does not exclude another save, so the record's own row is the
second lock: a replace or delete takes `SELECT ... FOR UPDATE` on the
expense or settlement row, after the household row, always in that order. Two
replaces with the same `rev` then serialise, and the second, in `READ
COMMITTED`, sees the winner's `rev` and answers 409. A create inserts with
`ON CONFLICT (id) DO NOTHING`; when no row is inserted it re-selects the row
`FOR UPDATE` in a new statement and answers `already_exists` (it reads, with
`current`) or `id_in_use` (it does not, or it is another household's), as the
household create does. If that re-select finds **no row** (a delete committed
between the insert and the re-select), the create is retried once from the
insert, in the same transaction; a second miss answers `id_in_use`, never
`internal`. A delete takes only the record's row lock: deleting a
record can break no reference.

**The household.** As the repository's `requireHousehold`, the household
record must exist **and read**: otherwise 404 `household_not_found`. (This
differs from the member writes of `ss-08`, which only lock the row, because the
repository's member writes do not call `requireHousehold` and its two saves
do.)

**References.** After the new members are written, every id in
`referencedMemberIds(expense)` (the payer and the split's members), or the
payment's `fromId` and `toId`, must be a member that **reads** and belongs to
the household; otherwise 409 `missing_reference`, nothing written. It is a 409
and not a 422 because it depends on stored state, not on the body alone. The
answer names no id.

**New members** keep the repository's rules: more than 50 rows in all
(readable and not, plus the new ones) or more than 20 active on one day is 409
`member_limit`; a member whose `householdId` is not the household's is 409
`missing_reference`; a member id that already exists anywhere is 409
`id_in_use` (the repository's raw constraint error, given a code); positions
continue after the household's last readable one, one per member in order, and
a position past 2147483647 (`POSITION_MAX`, the `integer` column's largest
value) is 409 `member_limit` and nothing is written, as `addMember` answers
(`server/src/db/writes.ts`), so a household whose last member sits at the
largest position never reaches PostgreSQL's 22003 and a 500. A body member with
a `position` is 422 `invalid_record`.

**What a replace may change.** The body expense is the whole record. `id` must
equal the URL and `householdId` the URL's (422 `id_mismatch`); `v` and
`createdAt` must equal the stored ones (422 `immutable_field`); everything
else, `updatedAt` included, is the editor's. A settlement likewise. A
record of **another** household with the URL's id is `id_in_use` for a create
and `expense_not_found` / `settlement_not_found` for a replace or delete, the
repository's `replacing` check (`storedHousehold !== expense.householdId`)
also rejects another household's record, but it compares only the stored
`householdId` field, so it would overwrite a row of this household that does not
read. The server is **stricter on purpose**: a row that does not read is never
rewritten or shown, and answers the same two ways (see "Known limitations").

**A repeated request is safe without server memory**, as in `ss-08`: a
repeated create answers 409 `already_exists` and a repeated replace 409
`version_conflict`, each with `current` equal to the record sent, which the
client counts as done (ADR 0007, decision 6). The expense's existence is
checked before its new members, so a repeated create that carried new members
answers `already_exists` and the client re-reads the members; the README's
"The write API" says so for `ss-10`.

**Delete.** `deleteExpense` and `deleteSettlement` are no-ops for a missing
id in the repository; the server, which has a precondition to check, answers
404 for a missing one, 409 `version_conflict` for a stale one, and 204 once
deleted. A deleted expense or payment frees nothing else.

**Validation** is the shared readers (`readExpense`, `readSettlement`,
`readMember`): `null` is 422 `invalid_record`, as is a timestamp that is not
the canonical `toISOString()` form and a U+0000 (`expenseToRow` and
`settlementToRow` already refuse it). An unknown field is dropped, not stored.
`receiptKey` is stored and indexed, **not** a uniqueness rule: the duplicate
receipt check (H11) stays a warning in the app.

**Errors.** `WriteCode` gains `missing_reference` (409), `expense_not_found`
(404) and `settlement_not_found` (404); every other code is `ss-08`'s, with its
status. `WriteFailure.current` may now be an expense or a settlement. All
answers stay problem+json, `Cache-Control: no-store`, nothing quoted. The log
line of a write is its route name (`expenses.put`, `expenses.delete`,
`settlements.put`, `settlements.delete`), method and status.

**Authentication** is out of scope (ADR 0007, decision 10).

**Schema changes: none.** The version-1 tables hold what is written, `rev`
included. No stored data changes, so no migration step and no upgrade check.

<!-- CP1 -->
## CP1: the settlement writes, on the shared write plumbing

**Files:**
`server/src/db/writes.ts`,
`server/src/db/ledgerWrites.ts`,
`server/src/db/ledgerWrites.test.ts`

`db/writes.ts` exports what the new file needs and adds the new codes: the
transaction wrapper, `fail`, `readable`, the `Locked` household lookup (now
taking a lock mode, `FOR UPDATE` as before or `FOR SHARE`, and returning the
record that read) and `readNewMember`; `WriteCode` and `WriteFailure.current`
widen as in "Errors" above. Nothing else in `writes.ts` changes, and its tests
pass untouched. `db/ledgerWrites.ts` holds `saveSettlement(pool,
householdId, settlementId, body, precondition)` and `deleteSettlement(pool,
householdId, settlementId, rev)`, where `precondition` is `'create'` or
`{ rev }`; each returns the same result union as `ss-08` and never an HTTP
status. A save locks the household `FOR SHARE`, creates with `ON CONFLICT DO
NOTHING` or locks the settlement row, checks the `rev`, the field rules and the
two members, and writes (`rev` 1, or `rev + 1`).

**Tests** (Vitest, real PostgreSQL in a per-test schema, skipped only without
`TEST_DATABASE_URL`, failing under `SETTLE_REQUIRE_DB=1`; the fixture `v2` is
loaded where a household with data is needed). They mirror
`app/src/data/settlements.test.ts`:

- create stores the settlement at `rev` 1 and a read of the row equals what
  was sent; replace edits amount, date and note, bumping `rev` by one and
  returning the stored record; a second create of the same id is
  `already_exists` with `current` equal to the sent settlement; a stale `rev`
  is `version_conflict` with the current record and changes nothing; repeating
  a successful replace with the old `rev` is `version_conflict` whose `current`
  equals the record sent.
- references: an unknown household is `household_not_found`, and so is one
  whose row is corrupted in SQL; a payer or payee that does not exist, belongs
  to another household or is a corrupted member row is `missing_reference`
  and writes nothing; a member who has left is accepted; payer equal to payee
  is `invalid_record` (the reader refuses it).
- field rules: a body `id` unlike the URL is `id_mismatch`; a `householdId`
  unlike the URL is `id_mismatch`; a changed `createdAt` or `v` is
  `immutable_field`; an invalid amount, date or note, and a `\u0000` in the
  note, are `invalid_record`.
- another household's: a create onto an id that is another household's
  settlement is `id_in_use` with no `current`; a replace or delete of it is
  `settlement_not_found`; a settlement row corrupted in SQL is
  `settlement_not_found` for a replace or delete, `id_in_use` for a create, and
  is byte-identical afterwards.
- delete removes the settlement; a missing id is `settlement_not_found`; a stale
  `rev` is `version_conflict` and the row remains.
- concurrency, with a pool of several connections: two concurrent replaces with
  the same `rev` give one `ok` and one `version_conflict` whose `current` is the
  winner's, and `rev` is 2; two concurrent identical creates give one `ok` and
  one `already_exists` whose `current` equals the winner's, one row, no 23505 and
  no `internal`, repeated over several rounds; a settlement save started while
  another connection holds the household `FOR UPDATE` waits (pending after
  200 ms) and completes once that connection commits; a `deleteMember` started
  while a save holds the household `FOR SHARE` and has inserted a settlement
  naming that member waits, then answers `member_in_use`, the rule `ss-08`
  proved from the other side; a failure inside a save releases its connection,
  so the pool serves the next call.

Then, from `server/`, `typecheck`, `lint`, `format:check` and `npm test` pass
with `TEST_DATABASE_URL` set, `git diff main -- app shared` is empty and
`writes.test.ts` is untouched. Two deliberate breaks, each tried alone and
reverted: taking no lock on the settlement row in a replace fails the
concurrent-replace test, and skipping the member check fails the
`missing_reference` tests.

**Migration:** none.
<!-- /CP1 -->

<!-- CP2 -->
## CP2: the expense writes, with the members the save dialog adds

**Files:**
`server/src/db/ledgerWrites.ts`,
`server/src/db/ledgerWrites.test.ts`

`db/ledgerWrites.ts` gains `saveExpense(pool, householdId, expenseId, body,
precondition)` and `deleteExpense(pool, householdId, expenseId, rev)`. `body` is
`{ expense, newMembers? }`; a body that is not that shape, or a `newMembers`
that is not a list, is `invalid_record`. A save locks the household `FOR
UPDATE` when `newMembers` is not empty and `FOR SHARE` otherwise, checks the
expense as `saveSettlement` checks a settlement, then writes the new members
(positions continue after the household's last readable one, `member_limit`
past `POSITION_MAX` as `addMember` does, the 20-active and 50-in-all limits, `id_in_use` for a taken id, `missing_reference` for another
household's), then checks every referenced member (the new ones included), then
writes the expense. `ok` carries the stored expense and the stored new members.
It reuses `expenseToRow`, `EXPENSE_INSERT` and `peakActiveWith`.

**Tests** (same harness; mirroring `app/src/data/repository.test.ts`, its
expense cases):

- create and replace of a quick split and of an itemised split with a receipt
  and a `receiptKey` store what was sent, at `rev` 1 and `rev + 1`, and the
  `receiptKey` lookup of the reads finds it; an equal repeated create is
  `already_exists`, a stale replace `version_conflict`, both with `current`
  equal to the record sent and nothing changed.
- references: a payer, a split member or an item's member that does not exist,
  belongs to another household or is a corrupted row is `missing_reference`,
  writing nothing (**the new members of that call included**); a payer outside
  the split is accepted (H6); an unknown household is `household_not_found`.
- new members: one added with the expense that names them is stored with
  `position` after the last, its `rev` 1, and returned in `members`; two keep
  their order; a replace may add members too; a 21st member active on one day
  is `member_limit` and a 21st whose membership does not overlap is added; the
  51st row (readable or not) is `member_limit`; a member id that exists is
  `id_in_use`, and so is a duplicate id inside the list; a member of another
  household is `missing_reference`; a body member with a `position` is
  `invalid_record`; a household whose last member is at position 2147483647
  takes an expense save adding one member as `member_limit` and writes neither
  member nor expense (a position of 2147483646 is accepted); every failure leaves **no** member and no expense behind.
- field rules, another household's, corrupted rows and delete: as for
  settlements (`expense_not_found`, `id_in_use`, `version_conflict`,
  `immutable_field`, `id_mismatch`, `invalid_record` including an itemised
  split whose items do not sum, a `\u0000` in the description).
- concurrency: two concurrent replaces with the same `rev` give one `ok` and
  one `version_conflict`; two concurrent saves that each add a member give
  positions that differ, and more than the limit never passes (twenty
  concurrent saves, each adding one active member to a household with 10,
  leave exactly 20 active); a save that names a member, racing a `deleteMember`
  of that member, ends either with the expense stored and the delete refused
  `member_in_use`, or the member deleted and the save `missing_reference`,
  **never** both done (repeated over several rounds); an expense save started
  while another connection holds the household `FOR UPDATE` waits.

Then, from `server/`, the four checks pass and `git diff main -- app shared`
is empty. Two deliberate breaks, each tried alone and reverted: taking the
household row `FOR SHARE` instead of `FOR UPDATE` when members are added fails
the concurrent-adds test, and not rolling back the new members when a
reference is missing fails the "no member left behind" test.

**Migration:** none.
<!-- /CP2 -->

<!-- CP3 -->
## CP3: the four routes, wired into the server

**Files:**
`server/src/body.ts`,
`server/src/apiWrites.ts`,
`server/src/apiLedgerWrites.ts`,
`server/src/apiLedgerWrites.test.ts`,
`server/src/apiWrites.test.ts`,
`server/src/api.test.ts`,
`server/src/server.ts`,
`server/src/server.test.ts`,
`server/README.md`

`body.ts` gains `EXPENSE_BODY_LIMIT` (see "Body limit"); the shared body reader
wrapper in `apiWrites.ts` takes the limit as a parameter. `apiWrites.ts` exports what `apiLedgerWrites.ts` shares: the status table
(extended with the three new codes), the precondition and path checks, the body
reader wrapper, `sendRecord` and `sendFailure`. `apiLedgerWrites.ts` has
`ledgerWriteRoutes(pool)`: `expenses.put`, `expenses.delete`, `settlements.put`
and `settlements.delete` on the same `:name` paths as the reads, parsing the
preconditions, calling `db/ledgerWrites.ts` and mapping each result to the
status and code above (`201` with `Location` and `ETag`, `200` with `ETag`,
`204`; the expense answers its `{ expense, members }` envelope; every answer
`Cache-Control: no-store`). `server.ts` registers it after `writeRoutes(pool)`
when `DATABASE_URL` is set. `README.md`'s "The write API" gains the four
routes, the envelope, the new codes, the lock rule (now stated as built), that the envelope's new members are at
`rev` 1, and the two client rules for `ss-10`: a repeated expense create re-reads the
members, and a delete the user repeats may answer 404.

**Tests** (a real `http` server, the real handler, a real PostgreSQL, as
`apiWrites.test.ts` does):

- each row of the URL table returns its status, `ETag`, `Location` where it
  applies, body, `Content-Type` and `no-store`, and the stored row is what was
  sent; an expense created with a new member answers `members` with its
  `position`, and a `GET` of the members lists it.
- preconditions on each of the four write routes: none is 428; `If-Match: *`, a
  weak tag, a list and `abc` are 400 `invalid_precondition`; both headers is
  400; a delete with `If-None-Match` is 400; a URL id of `a b` or of 65
  characters is 422 `invalid_id` with no precondition header, not 428; a query
  string is 400 `invalid_query`.
- a maximal valid itemised expense (100 items, 20 assignees each with UUID ids,
  a receipt, a `receiptKey`, and 50 `newMembers`, a body past 64 KiB) is saved
  through the route (201), and a `GET` reads back what was sent; the same
  expense replaced with `If-Match` is 200.
- a position past the limit: an expense `PUT` adding one member to a household
  whose last member is at 2147483647 is 409 `member_limit` and the tables are
  unchanged.
- stale: `If-Match: "1"` after a write is 409 `version_conflict` whose
  `current` equals the record stored by the winning write (the stale request
  sends a **different** body, and the test asserts `current.rev` is 2 and that
  `current` is not the stale body) and nothing changed; a delete with a stale
  tag is 409 and the record remains; `If-None-Match: *` on an existing id is 409
  `already_exists` with `current`; a replace or delete of a missing id is 404.
- validation, each with its code and status, no input text in the body and the
  tables unchanged: another content type, a settlement body over 64 KiB, an expense body over 512 KiB, invalid JSON, an
  array, an expense with no description, a settlement of amount 0, a
  `createdAt` without milliseconds, a mismatched id, a changed `createdAt`, a
  name with `\u0000`, `newMembers` that is a string.
- contract: a payer that is not a member is 409 `missing_reference`; a member
  named by an expense, then by a payment (inserted over HTTP) is 409
  `member_in_use` on the `ss-08` delete route, and deleting that expense or
  payment makes the member deletable; a household whose row is corrupted is
  404 `household_not_found`.
- racing: two concurrent `PUT`s with `If-Match: "1"` give one 200 and one 409,
  and a third read shows `rev` 2; two concurrent creates of one id give one
  201 and one 409 `already_exists`.
- a `PUT` or `DELETE` on `/expenses` and `/settlements` (the collections) is 405
  with the `Allow` the routes declare; a `POST` on an item path is 405; the
  tables are unchanged. A closed pool is 500 `internal` whose body and log
  lines contain no marker placed in the connection URL, and no log line holds
  an id, a name or a body.
- `apiWrites.test.ts` and `api.test.ts` (existing, one assertion each changes):
  the `ss-08` test that expects `PUT` and `DELETE` on an expense or payment
  item path to be 405 now expects those paths to answer through the new routes
  and keeps 405 for the collections and the other methods; the read tests'
  `Allow` for an item path now lists the write methods.
- `server.test.ts`: without `DATABASE_URL`, `PUT .../expenses/e1` is the
  problem+json 404 `not_found`; with it, a `PUT` creates an expense that a `GET`
  then reads, and `shutdown` ends the pool as before.

Then `typecheck`, `lint`, `format:check` and `npm test` pass from `server/`
with `TEST_DATABASE_URL` set, `git diff main -- app shared` is empty, and the
image smoke test (no database) is unchanged, since nothing in `container/`
changes. Two deliberate breaks, each tried alone and reverted: dropping the 428
check lets an expense `PUT` without a header write, and writing the `current`
of a 409 from the sent body instead of the stored row fails the stale-write
test (the stale body differs from the stored record, so the two cannot match).

**Migration:** none.
<!-- /CP3 -->

## Known limitations

- **A row that does not read cannot be deleted through the API.** A delete of an
  expense or payment whose stored row is corrupted answers `expense_not_found`
  / `settlement_not_found`, though the repository's `deleteExpense` and
  `deleteSettlement` delete any id. This is the intended fail-closed choice: the
  app sees no id for such a row. A consequence is that `ss-08`'s member delete
  refuses with `member_in_use` while any unreadable expense or payment of the
  household exists, so one corrupted row blocks every member delete in that
  household until it is repaired in SQL. `ss-10` should not treat it as a bug.

## Out of scope

The app's HTTP store (`ss-10`), choosing it (`ss-11`), importing a device's
data (`ss-12`), a household delete, a uniqueness rule on `receiptKey`, a
bulk save, conditional reads, pagination, authentication, and changes to
`app/`, `shared/`, the container files, the release scripts and the schema.

## Pull request

`feat: add write endpoints for expenses and settlements`. The server image gains
the ledger writes when `DATABASE_URL` is set and is otherwise unchanged, so the
release is a minor one. The description names the choices the owner may want to
change: an expense save is one `PUT` whose body is `{ expense, newMembers }` and
whose answer is `{ expense, members }`, and a reference to a missing member is
409 `missing_reference`.
