import type { Client } from './connect.ts'
import type {
  Expense,
  Household,
  Member,
  Settlement,
} from '../../../shared/src/household.ts'
import {
  readExpense,
  readHousehold,
  readMember,
  readSettlement,
} from '../../../shared/src/records.ts'

/** A record that cannot be written as it is. */
export class RecordError extends Error {}

/** A stored row the shared readers reject. Never skipped or rewritten. */
export class StoredRecordError extends Error {}

/** A record beside its server-owned edit counter (ADR 0007, decision 6). */
export interface Stored<T> {
  record: T
  rev: number
}

type Row = Record<string, unknown>

/**
 * The canonical form the app writes: `Date#toISOString()` text, in its
 * four-digit-year form from year 0001. `toISOString()` also round-trips year
 * 0000 and the six-digit extended years, which `timestamptz` cannot hold.
 */
const STORABLE = /^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

function canonical(table: string, field: string, value: string): string {
  const date = new Date(value)
  if (
    !STORABLE.test(value) ||
    Number.isNaN(date.getTime()) ||
    date.toISOString() !== value
  ) {
    throw new RecordError(
      `${table}.${field} is not in the canonical form (toISOString): ${value}`,
    )
  }
  return value
}

/** Whether any string in `value` (a key or a value) holds U+0000. */
function hasNul(value: unknown): boolean {
  if (typeof value === 'string') return value.includes('\u0000')
  if (Array.isArray(value)) return value.some(hasNul)
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).some(([k, v]) => hasNul(k) || hasNul(v))
  }
  return false
}

/**
 * PostgreSQL text and jsonb cannot hold U+0000, and the shared readers accept
 * it, so a record that carries one is refused here rather than as a driver
 * error (`ss-06`'s follow-up).
 */
function noNul(table: string, record: unknown): void {
  if (hasNul(record)) {
    throw new RecordError(`a ${table} record holds a U+0000 character`)
  }
}

/** An id as the app makes them: 1 to 64 characters of `A-Za-z0-9_-`. */
export function isValidId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value)
}

/** `null` in a column is an absent field in the record, never `''`. */
function present(row: Row): Row {
  const out: Row = {}
  for (const [key, value] of Object.entries(row)) {
    if (value !== null && value !== undefined) out[key] = value
  }
  return out
}

/**
 * A stored timestamp must be the canonical form the write side demands
 * (`canonical`). `connect.ts` hands back text it cannot read as it is, and the
 * shared readers check these fields only as strings, so the row boundary is
 * where `infinity` or a non-canonical value is refused.
 */
function checkTimestamps(table: string, row: Row, fields: string[]): void {
  for (const field of fields) {
    const value = row[field]
    if (value === null || value === undefined) continue
    if (typeof value !== 'string') return fail(table, row)
    const date = new Date(value)
    if (Number.isNaN(date.getTime()) || date.toISOString() !== value) {
      return fail(table, row)
    }
  }
}

function fail(table: string, row: Row): never {
  throw new StoredRecordError(
    `a stored ${table} row is not a valid record (id ${String(row.id)})`,
  )
}

function revOf(table: string, row: Row): number {
  if (typeof row.rev !== 'number' || !Number.isSafeInteger(row.rev)) {
    return fail(table, row)
  }
  return row.rev
}

/* households */

export const HOUSEHOLD_INSERT = `INSERT INTO households
  (id, v, rev, name, created_at, updated_at, archived_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7)`
export const HOUSEHOLD_SELECT = `SELECT id, v, rev, name, created_at, updated_at,
  archived_at FROM households WHERE id = $1`

export function householdToRow(record: Household, rev: number): unknown[] {
  noNul('households', record)
  return [
    record.id,
    record.v,
    rev,
    record.name,
    canonical('households', 'createdAt', record.createdAt),
    canonical('households', 'updatedAt', record.updatedAt),
    record.archivedAt === undefined
      ? null
      : canonical('households', 'archivedAt', record.archivedAt),
  ]
}

export function householdFromRow(row: Row): Stored<Household> {
  checkTimestamps('households', row, [
    'created_at',
    'updated_at',
    'archived_at',
  ])
  const record = readHousehold(
    present({
      v: row.v,
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      archivedAt: row.archived_at,
    }),
  )
  return record
    ? { record, rev: revOf('households', row) }
    : fail('households', row)
}

/* members */

export const MEMBER_INSERT = `INSERT INTO members
  (id, v, rev, household_id, name, position, joined_on, left_on)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`
export const MEMBER_SELECT = `SELECT id, v, rev, household_id, name, position,
  joined_on, left_on FROM members WHERE id = $1`

export function memberToRow(record: Member, rev: number): unknown[] {
  noNul('members', record)
  return [
    record.id,
    record.v,
    rev,
    record.householdId,
    record.name,
    record.position,
    record.joinedOn,
    record.leftOn ?? null,
  ]
}

export function memberFromRow(row: Row): Stored<Member> {
  const record = readMember(
    present({
      v: row.v,
      id: row.id,
      householdId: row.household_id,
      name: row.name,
      position: row.position,
      joinedOn: row.joined_on,
      leftOn: row.left_on,
    }),
  )
  return record ? { record, rev: revOf('members', row) } : fail('members', row)
}

/* expenses */

export const EXPENSE_INSERT = `INSERT INTO expenses
  (id, v, rev, household_id, description, date, category, payer_id, split,
   receipt, receipt_key, created_at, updated_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`
export const EXPENSE_SELECT = `SELECT id, v, rev, household_id, description,
  date, category, payer_id, split, receipt, receipt_key, created_at, updated_at
  FROM expenses WHERE id = $1`

export function expenseToRow(record: Expense, rev: number): unknown[] {
  noNul('expenses', record)
  return [
    record.id,
    record.v,
    rev,
    record.householdId,
    record.description,
    record.date,
    record.category,
    record.payerId,
    JSON.stringify(record.split),
    record.receipt === undefined ? null : JSON.stringify(record.receipt),
    record.receiptKey ?? null,
    canonical('expenses', 'createdAt', record.createdAt),
    canonical('expenses', 'updatedAt', record.updatedAt),
  ]
}

export function expenseFromRow(row: Row): Stored<Expense> {
  checkTimestamps('expenses', row, ['created_at', 'updated_at'])
  const record = readExpense(
    present({
      v: row.v,
      id: row.id,
      householdId: row.household_id,
      description: row.description,
      date: row.date,
      category: row.category,
      payerId: row.payer_id,
      split: row.split,
      receipt: row.receipt,
      receiptKey: row.receipt_key,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }),
  )
  return record
    ? { record, rev: revOf('expenses', row) }
    : fail('expenses', row)
}

/* settlements */

export const SETTLEMENT_INSERT = `INSERT INTO settlements
  (id, v, rev, household_id, from_id, to_id, amount, date, note, created_at,
   updated_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`
export const SETTLEMENT_SELECT = `SELECT id, v, rev, household_id, from_id,
  to_id, amount, date, note, created_at, updated_at
  FROM settlements WHERE id = $1`

export function settlementToRow(record: Settlement, rev: number): unknown[] {
  noNul('settlements', record)
  return [
    record.id,
    record.v,
    rev,
    record.householdId,
    record.fromId,
    record.toId,
    record.amount,
    record.date,
    record.note ?? null,
    canonical('settlements', 'createdAt', record.createdAt),
    canonical('settlements', 'updatedAt', record.updatedAt),
  ]
}

export function settlementFromRow(row: Row): Stored<Settlement> {
  checkTimestamps('settlements', row, ['created_at', 'updated_at'])
  const record = readSettlement(
    present({
      v: row.v,
      id: row.id,
      householdId: row.household_id,
      fromId: row.from_id,
      toId: row.to_id,
      amount: row.amount,
      date: row.date,
      note: row.note,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }),
  )
  return record
    ? { record, rev: revOf('settlements', row) }
    : fail('settlements', row)
}

/** Reads one row of `select` (a `…_SELECT` above) by id, or `null`. */
export async function selectOne(
  client: Client,
  select: string,
  id: string,
): Promise<Row | null> {
  const { rows } = await client.query<Row>(select, [id])
  return rows[0] ?? null
}
