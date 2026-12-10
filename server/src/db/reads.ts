import type pg from 'pg'
import {
  referencedMemberIds,
  type Expense,
  type Household,
  type Member,
  type Settlement,
} from '../../../shared/src/household.ts'
import {
  StoredRecordError,
  expenseFromRow,
  householdFromRow,
  memberFromRow,
  settlementFromRow,
  type Stored,
} from './records.ts'

/** Records that read, and how many did not (kept, never deleted: ADR 0005, H1). */
export interface Listed<T> {
  items: T[]
  unreadable: number
}

type Row = Record<string, unknown>

/** Lists are in byte order of `id`, the order of the browser store's index walk. */
const ORDER = 'ORDER BY id COLLATE "C"'

const HOUSEHOLD_COLUMNS = `id, v, rev, name, created_at, updated_at, archived_at`
const MEMBER_COLUMNS = `id, v, rev, household_id, name, position, joined_on, left_on`
const EXPENSE_COLUMNS = `id, v, rev, household_id, description, date, category,
  payer_id, split, receipt, receipt_key, created_at, updated_at`
const SETTLEMENT_COLUMNS = `id, v, rev, household_id, from_id, to_id, amount, date,
  note, created_at, updated_at`

/** Anything that can run a query: a pool or a client. */
type Queryable = Pick<pg.Pool, 'query'>

function mapRow<T>(
  row: Row,
  fromRow: (row: Row) => Stored<T>,
): Stored<T> | null {
  try {
    return fromRow(row)
  } catch (error) {
    if (error instanceof StoredRecordError) return null
    throw error
  }
}

function toListed<T>(
  rows: Row[],
  fromRow: (row: Row) => Stored<T>,
  keep: (stored: Stored<T>) => boolean = () => true,
): Listed<Stored<T>> {
  const items: Stored<T>[] = []
  let unreadable = 0
  for (const row of rows) {
    const stored = mapRow(row, fromRow)
    if (stored !== null && keep(stored)) items.push(stored)
    else unreadable += 1
  }
  return { items, unreadable }
}

async function one<T>(
  db: Queryable,
  sql: string,
  params: unknown[],
  fromRow: (row: Row) => Stored<T>,
): Promise<Stored<T> | null> {
  const { rows } = await db.query<Row>(sql, params)
  return rows[0] === undefined ? null : mapRow(rows[0], fromRow)
}

/**
 * Runs `body` on one pooled connection in a read-only repeatable-read
 * transaction, so every query in it sees the same snapshot.
 */
async function inSnapshot<T>(
  pool: pg.Pool,
  body: (client: Queryable) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
  let broken: Error | undefined
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const result = await body(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch((e: unknown) => {
      broken = e instanceof Error ? e : new Error('rollback failed')
    })
    throw error
  } finally {
    client.release(broken)
  }
}

export async function listHouseholds(
  db: Queryable,
): Promise<Listed<Stored<Household>>> {
  const { rows } = await db.query<Row>(
    `SELECT ${HOUSEHOLD_COLUMNS} FROM households ${ORDER}`,
  )
  return toListed(rows, householdFromRow)
}

export function getHousehold(
  db: Queryable,
  id: string,
): Promise<Stored<Household> | null> {
  return one(
    db,
    `SELECT ${HOUSEHOLD_COLUMNS} FROM households WHERE id = $1`,
    [id],
    householdFromRow,
  )
}

const MEMBERS_SQL = `SELECT ${MEMBER_COLUMNS} FROM members
  WHERE household_id = $1 ${ORDER}`
const EXPENSES_SQL = `SELECT ${EXPENSE_COLUMNS} FROM expenses
  WHERE household_id = $1 ${ORDER}`
const SETTLEMENTS_SQL = `SELECT ${SETTLEMENT_COLUMNS} FROM settlements
  WHERE household_id = $1 ${ORDER}`

export async function listMembers(
  db: Queryable,
  householdId: string,
): Promise<Listed<Stored<Member>>> {
  const { rows } = await db.query<Row>(MEMBERS_SQL, [householdId])
  return toListed(rows, memberFromRow)
}

async function readableMemberIds(
  db: Queryable,
  householdId: string,
): Promise<Set<string>> {
  const members = await listMembers(db, householdId)
  return new Set(members.items.map((m) => m.record.id))
}

/** Expenses that read and whose every named member is a readable member. */
export function listExpenses(
  pool: pg.Pool,
  householdId: string,
): Promise<Listed<Stored<Expense>>> {
  return inSnapshot(pool, async (client) => {
    const ids = await readableMemberIds(client, householdId)
    const { rows } = await client.query<Row>(EXPENSES_SQL, [householdId])
    return toListed(rows, expenseFromRow, ({ record }) =>
      referencedMemberIds(record).every((id) => ids.has(id)),
    )
  })
}

export function getExpense(
  db: Queryable,
  householdId: string,
  id: string,
): Promise<Stored<Expense> | null> {
  return one(
    db,
    `SELECT ${EXPENSE_COLUMNS} FROM expenses WHERE id = $1 AND household_id = $2`,
    [id, householdId],
    expenseFromRow,
  )
}

/** The household's readable expenses with this receipt key: no member check. */
export async function expensesWithReceiptKey(
  db: Queryable,
  householdId: string,
  receiptKey: string,
): Promise<Stored<Expense>[]> {
  const { rows } = await db.query<Row>(
    `SELECT ${EXPENSE_COLUMNS} FROM expenses
     WHERE household_id = $1 AND receipt_key = $2 ${ORDER}`,
    [householdId, receiptKey],
  )
  return toListed(rows, expenseFromRow).items
}

/** Settlements that read and whose payer and payee are readable members. */
export function listSettlements(
  pool: pg.Pool,
  householdId: string,
): Promise<Listed<Stored<Settlement>>> {
  return inSnapshot(pool, async (client) => {
    const ids = await readableMemberIds(client, householdId)
    const { rows } = await client.query<Row>(SETTLEMENTS_SQL, [householdId])
    return toListed(
      rows,
      settlementFromRow,
      ({ record }) => ids.has(record.fromId) && ids.has(record.toId),
    )
  })
}

export function getSettlement(
  db: Queryable,
  householdId: string,
  id: string,
): Promise<Stored<Settlement> | null> {
  return one(
    db,
    `SELECT ${SETTLEMENT_COLUMNS} FROM settlements
     WHERE id = $1 AND household_id = $2`,
    [id, householdId],
    settlementFromRow,
  )
}
