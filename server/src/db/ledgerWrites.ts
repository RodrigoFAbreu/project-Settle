import type pg from 'pg'
import type { Expense, Settlement } from '../../../shared/src/household.ts'
import { readSettlement } from '../../../shared/src/records.ts'
import { listMembers } from './reads.ts'
import {
  SETTLEMENT_INSERT,
  SETTLEMENT_SELECT,
  RecordError,
  isValidId,
  settlementFromRow,
  settlementToRow,
  type Stored,
} from './records.ts'
import {
  fail,
  inTransaction,
  lockHousehold,
  readable,
  type Deleted,
  type Row,
  type WriteCode,
  type WriteFailure,
  type Written,
} from './writes.ts'

/**
 * The expense and settlement writes (ADR 0007, decisions 5 to 7), on the
 * plumbing of `writes.ts`. A save is one `READ COMMITTED` transaction: the
 * household row is locked first (`FOR SHARE`, or `FOR UPDATE` when the save
 * adds members, decided before the transaction so a lock is never upgraded),
 * then the record's own row `FOR UPDATE`, always in that order. The first
 * failure answers: the household, the existing record, its `rev`, the field
 * rules, then whatever the kind checks before the write. None knows HTTP.
 */

/** `'create'` is `If-None-Match: *`; `{ rev }` is `If-Match`. */
export type Precondition = 'create' | { rev: number }

/** A ledger record: what a save is generic over. */
type Ledger = Expense | Settlement

/** The SQL and mappers of one ledger table. */
interface Kind<T extends Ledger> {
  select: string
  insert: string
  update: string
  returning: string
  fromRow: (row: Row) => Stored<T>
  toRow: (record: T, rev: number) => unknown[]
  notFound: WriteCode
}

const SETTLEMENT_RETURNING = `RETURNING id, v, rev, household_id, from_id,
  to_id, amount, date, note, created_at, updated_at`

const SETTLEMENT: Kind<Settlement> = {
  select: SETTLEMENT_SELECT,
  insert: SETTLEMENT_INSERT,
  update: `UPDATE settlements SET v = $2, rev = $3, household_id = $4,
    from_id = $5, to_id = $6, amount = $7, date = $8, note = $9,
    created_at = $10, updated_at = $11 WHERE id = $1`,
  returning: SETTLEMENT_RETURNING,
  fromRow: settlementFromRow,
  toRow: settlementToRow,
  notFound: 'settlement_not_found',
}

/** Whether `record` can be written at all (canonical timestamps, no U+0000). */
export function storable<T extends Ledger>(
  kind: Pick<Kind<T>, 'toRow'>,
  record: T,
): boolean {
  try {
    kind.toRow(record, 1)
    return true
  } catch (error) {
    if (error instanceof RecordError) return false
    throw error
  }
}

/**
 * The row of this household with this id, locked, if it reads. A row of
 * another household, or one the shared readers reject, is as good as absent:
 * it is never rewritten or shown.
 */
async function lockOwn<T extends Ledger>(
  client: pg.PoolClient,
  kind: Kind<T>,
  householdId: string,
  id: string,
): Promise<Stored<T> | null> {
  const { rows } = await client.query<Row>(
    `${kind.select} AND household_id = $2 FOR UPDATE`,
    [id, householdId],
  )
  const row = rows[0]
  return row === undefined ? null : readable(() => kind.fromRow(row))
}

/** A create's id is taken: by this household's readable record, or by a row we cannot show. */
async function takenBy<T extends Ledger>(
  client: pg.PoolClient,
  kind: Kind<T>,
  householdId: string,
  id: string,
  lock: boolean,
): Promise<'free' | WriteFailure> {
  const { rows } = await client.query<Row>(
    `${kind.select}${lock ? ' FOR UPDATE' : ''}`,
    [id],
  )
  const row = rows[0]
  if (row === undefined) return 'free'
  const stored = readable(() => kind.fromRow(row))
  return stored !== null && stored.record.householdId === householdId
    ? fail('already_exists', { current: stored })
    : fail('id_in_use')
}

/**
 * Everything after the household lock: precondition, existing row, `rev`,
 * field rules, `beforeWrite` (the kind's own checks and side writes), then the
 * write. `record` is already read and storable.
 */
export async function writeRecord<T extends Ledger>(
  client: pg.PoolClient,
  kind: Kind<T>,
  householdId: string,
  id: string,
  record: T,
  precondition: Precondition,
  beforeWrite: () => Promise<WriteFailure | null>,
): Promise<Written<T>> {
  let stored: Stored<T> | null = null
  if (precondition === 'create') {
    const taken = await takenBy(client, kind, householdId, id, false)
    if (taken !== 'free') return taken
  } else {
    stored = await lockOwn(client, kind, householdId, id)
    if (stored === null) return fail(kind.notFound)
    if (stored.rev !== precondition.rev) {
      return fail('version_conflict', { current: stored })
    }
  }
  if (record.id !== id || record.householdId !== householdId) {
    return fail('id_mismatch')
  }
  if (
    stored !== null &&
    (record.v !== stored.record.v ||
      record.createdAt !== stored.record.createdAt)
  ) {
    return fail('immutable_field')
  }
  const failure = await beforeWrite()
  if (failure !== null) return failure

  if (stored !== null) {
    const updated = await client.query<Row>(
      `${kind.update} ${kind.returning}`,
      kind.toRow(record, stored.rev + 1),
    )
    return { ok: true, stored: kind.fromRow(updated.rows[0] as Row) }
  }
  // A create. `ON CONFLICT DO NOTHING` waits for a concurrent inserter of the
  // id; the re-select, a new statement, then sees the committed winner. A row
  // deleted in between leaves nothing to find: insert once more, and a second
  // miss is `id_in_use`, never `internal`.
  for (let attempt = 0; attempt < 2; attempt++) {
    const inserted = await client.query<Row>(
      `${kind.insert} ON CONFLICT (id) DO NOTHING ${kind.returning}`,
      kind.toRow(record, 1),
    )
    const row = inserted.rows[0]
    if (row !== undefined) return { ok: true, stored: kind.fromRow(row) }
    const taken = await takenBy(client, kind, householdId, id, true)
    if (taken !== 'free') return taken
  }
  return fail('id_in_use')
}

/** Deletes the household's own readable record `rev`, locking only its row. */
export async function deleteRecord<T extends Ledger>(
  pool: pg.Pool,
  kind: Kind<T>,
  table: string,
  householdId: string,
  id: string,
  rev: number,
): Promise<Deleted> {
  if (!isValidId(householdId) || !isValidId(id)) return fail('invalid_id')
  return inTransaction<{ ok: true }>(pool, async (client) => {
    const stored = await lockOwn(client, kind, householdId, id)
    if (stored === null) return fail(kind.notFound)
    if (stored.rev !== rev) return fail('version_conflict', { current: stored })
    await client.query(`DELETE FROM ${table} WHERE id = $1`, [id])
    return { ok: true }
  })
}

/** Whether every id is a member of the household that reads. */
export async function allMembersRead(
  client: pg.PoolClient,
  householdId: string,
  ids: readonly string[],
): Promise<boolean> {
  const { items } = await listMembers(client, householdId)
  const known = new Set(items.map((m) => m.record.id))
  return ids.every((id) => known.has(id))
}

/* settlements */

export async function saveSettlement(
  pool: pg.Pool,
  householdId: string,
  settlementId: string,
  body: unknown,
  precondition: Precondition,
): Promise<Written<Settlement>> {
  if (!isValidId(householdId) || !isValidId(settlementId)) {
    return fail('invalid_id')
  }
  const record = readSettlement(body)
  if (record === null || !storable(SETTLEMENT, record)) {
    return fail('invalid_record')
  }
  if (!isValidId(record.id) || !isValidId(record.householdId)) {
    return fail('invalid_id')
  }
  return inTransaction(pool, async (client) => {
    const household = await lockHousehold(client, householdId, 'FOR SHARE')
    if (household.state !== 'ok') return fail('household_not_found')
    return writeRecord(
      client,
      SETTLEMENT,
      householdId,
      settlementId,
      record,
      precondition,
      async () =>
        (await allMembersRead(client, householdId, [
          record.fromId,
          record.toId,
        ]))
          ? null
          : fail('missing_reference'),
    )
  })
}

export function deleteSettlement(
  pool: pg.Pool,
  householdId: string,
  settlementId: string,
  rev: number,
): Promise<Deleted> {
  return deleteRecord(
    pool,
    SETTLEMENT,
    'settlements',
    householdId,
    settlementId,
    rev,
  )
}
