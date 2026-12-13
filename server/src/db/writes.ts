import type pg from 'pg'
import {
  HOUSEHOLD_LIMITS,
  RECORD_VERSION,
  peakActiveWith,
  referencedMemberIds,
  type Expense,
  type Household,
  type Member,
  type Settlement,
} from '../../../shared/src/household.ts'
import { readHousehold, readMember } from '../../../shared/src/records.ts'
import { listMembers } from './reads.ts'
import {
  HOUSEHOLD_INSERT,
  HOUSEHOLD_SELECT,
  MEMBER_INSERT,
  MEMBER_SELECT,
  RecordError,
  StoredRecordError,
  expenseFromRow,
  householdFromRow,
  householdToRow,
  isValidId,
  memberFromRow,
  memberToRow,
  settlementFromRow,
  type Stored,
} from './records.ts'

/**
 * The household and member writes (ADR 0007, decisions 5 to 7). Each is one
 * `READ COMMITTED` transaction that takes the household row `FOR UPDATE`
 * first (a household create is serialised by its primary key instead), checks
 * the version and the repository's contract, and writes. None knows HTTP: a
 * failure names a stable code, and `current` or `reason` where it applies. A
 * failure writes nothing.
 */

export type WriteCode =
  | 'invalid_id'
  | 'invalid_record'
  | 'id_mismatch'
  | 'immutable_field'
  | 'household_not_found'
  | 'member_not_found'
  | 'version_conflict'
  | 'already_exists'
  | 'id_in_use'
  | 'member_limit'
  | 'member_in_use'
  | 'missing_reference'
  | 'expense_not_found'
  | 'settlement_not_found'

export interface WriteFailure {
  ok: false
  code: WriteCode
  /** The stored record that read, for `version_conflict` and `already_exists`. */
  current?: Stored<Household | Member | Expense | Settlement>
  reason?: 'referenced' | 'unreadable'
}

export type Written<T> = { ok: true; stored: Stored<T> } | WriteFailure
export type Deleted = { ok: true } | WriteFailure

export function fail(
  code: WriteCode,
  extra: Pick<WriteFailure, 'current' | 'reason'> = {},
): WriteFailure {
  return { ok: false, code, ...extra }
}

export type Row = Record<string, unknown>

export const UNIQUE_VIOLATION = '23505'

/** `members.position` is an SQL `integer`: 32 bits, signed. */
const POSITION_MIN = -2147483648
export const POSITION_MAX = 2147483647

const HOUSEHOLD_RETURNING = `RETURNING id, v, rev, name, created_at, updated_at,
  archived_at`
export const MEMBER_RETURNING = `RETURNING id, v, rev, household_id, name, position,
  joined_on, left_on`

/**
 * Runs `body` in one transaction on one connection: committed when it answers
 * `ok`, rolled back for a failure or a throw (a `RecordError` becomes
 * `invalid_record`). A connection whose rollback fails is released broken.
 */
export async function inTransaction<T extends { ok: boolean }>(
  pool: pg.Pool,
  body: (client: pg.PoolClient) => Promise<T | WriteFailure>,
): Promise<T | WriteFailure> {
  const client = await pool.connect()
  let broken: Error | undefined
  try {
    await client.query('BEGIN')
    let result: T | WriteFailure
    try {
      result = await body(client)
    } catch (error) {
      if (!(error instanceof RecordError)) throw error
      result = fail('invalid_record')
    }
    await client.query(result.ok ? 'COMMIT' : 'ROLLBACK')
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

export function readable<T>(read: () => Stored<T>): Stored<T> | null {
  try {
    return read()
  } catch (error) {
    if (error instanceof StoredRecordError) return null
    throw error
  }
}

export type Locked =
  | { state: 'missing' }
  | { state: 'unreadable' }
  | { state: 'ok'; stored: Stored<Household> }

/**
 * The household row, locked: any existing row, readable or not. `FOR UPDATE`
 * unless the caller asks for `FOR SHARE` (the ledger saves, which only need
 * the household and its members not to change under them).
 */
export async function lockHousehold(
  client: pg.PoolClient,
  id: string,
  mode: 'FOR UPDATE' | 'FOR SHARE' = 'FOR UPDATE',
): Promise<Locked> {
  const { rows } = await client.query<Row>(`${HOUSEHOLD_SELECT} ${mode}`, [id])
  const row = rows[0]
  if (row === undefined) return { state: 'missing' }
  const stored = readable(() => householdFromRow(row))
  return stored === null ? { state: 'unreadable' } : { state: 'ok', stored }
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/* household create */

export async function createHousehold(
  pool: pg.Pool,
  id: string,
  household: unknown,
  members: unknown,
): Promise<Written<Household>> {
  if (!isValidId(id)) return fail('invalid_id')
  const record = readHousehold(household)
  const list = Array.isArray(members) ? members.map(readMember) : null
  if (record === null || list === null || list.some((m) => m === null)) {
    return fail('invalid_record')
  }
  const first = list as Member[]
  if (
    first.some((m) => m.position < POSITION_MIN || m.position > POSITION_MAX)
  ) {
    return fail('invalid_record')
  }
  if (
    !isValidId(record.id) ||
    first.some((m) => !isValidId(m.id) || !isValidId(m.householdId))
  ) {
    return fail('invalid_id')
  }
  if (record.id !== id || first.some((m) => m.householdId !== id)) {
    return fail('id_mismatch')
  }
  if (first.length > HOUSEHOLD_LIMITS.maxActiveMembers) {
    return fail('member_limit')
  }
  return inTransaction(pool, async (client) => {
    const inserted = await client.query<Row>(
      `${HOUSEHOLD_INSERT} ON CONFLICT (id) DO NOTHING ${HOUSEHOLD_RETURNING}`,
      householdToRow(record, 1),
    )
    const row = inserted.rows[0]
    if (row === undefined) {
      // The primary key made this insert wait for any concurrent inserter of
      // the id; a new statement now sees the committed winner.
      const winner = await lockHousehold(client, id)
      return winner.state === 'ok'
        ? fail('already_exists', { current: winner.stored })
        : fail('id_in_use')
    }
    try {
      for (const member of first) {
        await client.query(MEMBER_INSERT, memberToRow(member, 1))
      }
    } catch (error) {
      if ((error as { code?: string }).code === UNIQUE_VIOLATION) {
        return fail('id_in_use')
      }
      throw error
    }
    return { ok: true, stored: householdFromRow(row) }
  })
}

/* household replace */

export async function replaceHousehold(
  pool: pg.Pool,
  id: string,
  household: unknown,
  rev: number,
): Promise<Written<Household>> {
  if (!isValidId(id)) return fail('invalid_id')
  const record = readHousehold(household)
  if (record === null) return fail('invalid_record')
  if (!isValidId(record.id)) return fail('invalid_id')
  return inTransaction(pool, async (client) => {
    const locked = await lockHousehold(client, id)
    if (locked.state !== 'ok') return fail('household_not_found')
    const { stored } = locked
    if (stored.rev !== rev) {
      return fail('version_conflict', { current: stored })
    }
    if (record.id !== id) return fail('id_mismatch')
    if (
      record.v !== stored.record.v ||
      record.createdAt !== stored.record.createdAt
    ) {
      return fail('immutable_field')
    }
    const updated = await client.query<Row>(
      `UPDATE households SET v = $2, rev = $3, name = $4, created_at = $5,
         updated_at = $6, archived_at = $7 WHERE id = $1 ${HOUSEHOLD_RETURNING}`,
      householdToRow(record, rev + 1),
    )
    return { ok: true, stored: householdFromRow(updated.rows[0] as Row) }
  })
}

/* members */

/** A member body to add: the server decides `position`, so a body has none. */
export function readNewMember(body: unknown): Member | null {
  if (!isObject(body) || 'position' in body) return null
  return readMember({ ...body, v: body.v ?? RECORD_VERSION, position: 0 })
}

export async function addMember(
  pool: pg.Pool,
  householdId: string,
  memberId: string,
  body: unknown,
): Promise<Written<Member>> {
  if (!isValidId(householdId) || !isValidId(memberId)) {
    return fail('invalid_id')
  }
  const member = readNewMember(body)
  if (member === null) return fail('invalid_record')
  if (!isValidId(member.id) || !isValidId(member.householdId)) {
    return fail('invalid_id')
  }
  return inTransaction(pool, async (client) => {
    const household = await lockHousehold(client, householdId)
    if (household.state !== 'ok') return fail('household_not_found')
    const { rows } = await client.query<Row>(MEMBER_SELECT, [memberId])
    const existing = rows[0]
    if (existing !== undefined) {
      const stored = readable(() => memberFromRow(existing))
      return stored !== null && stored.record.householdId === householdId
        ? fail('already_exists', { current: stored })
        : fail('id_in_use')
    }
    if (member.id !== memberId || member.householdId !== householdId) {
      return fail('id_mismatch')
    }
    const { items, unreadable } = await listMembers(client, householdId)
    const readableMembers = items.map((m) => m.record)
    const position = Math.max(-1, ...readableMembers.map((m) => m.position)) + 1
    // Positions are never reused, so a household whose last position is the
    // largest the column holds cannot take another member.
    if (position > POSITION_MAX) return fail('member_limit')
    const added: Member = { ...member, position }
    if (
      peakActiveWith(readableMembers, added) >
        HOUSEHOLD_LIMITS.maxActiveMembers ||
      items.length + unreadable >= HOUSEHOLD_LIMITS.maxMembers
    ) {
      return fail('member_limit')
    }
    try {
      const inserted = await client.query<Row>(
        `${MEMBER_INSERT} ${MEMBER_RETURNING}`,
        memberToRow(added, 1),
      )
      return { ok: true, stored: memberFromRow(inserted.rows[0] as Row) }
    } catch (error) {
      if ((error as { code?: string }).code === UNIQUE_VIOLATION) {
        return fail('id_in_use')
      }
      throw error
    }
  })
}

/**
 * Locks the household row (as the repository's member writes only lock it: any
 * existing row, readable or not) and finds the member among its readable ones.
 */
async function lockedMember(
  client: pg.PoolClient,
  householdId: string,
  memberId: string,
): Promise<{
  member: Stored<Member> | undefined
  all: Member[]
}> {
  await client.query('SELECT id FROM households WHERE id = $1 FOR UPDATE', [
    householdId,
  ])
  const { items } = await listMembers(client, householdId)
  return {
    member: items.find((m) => m.record.id === memberId),
    all: items.map((m) => m.record),
  }
}

export async function replaceMember(
  pool: pg.Pool,
  householdId: string,
  memberId: string,
  body: unknown,
  rev: number,
): Promise<Written<Member>> {
  if (!isValidId(householdId) || !isValidId(memberId)) {
    return fail('invalid_id')
  }
  const record = readMember(body)
  if (record === null) return fail('invalid_record')
  if (!isValidId(record.id) || !isValidId(record.householdId)) {
    return fail('invalid_id')
  }
  return inTransaction(pool, async (client) => {
    const { member, all } = await lockedMember(client, householdId, memberId)
    if (member === undefined) return fail('member_not_found')
    if (member.rev !== rev) {
      return fail('version_conflict', { current: member })
    }
    if (record.id !== memberId || record.householdId !== householdId) {
      return fail('id_mismatch')
    }
    const was = member.record
    if (
      record.v !== was.v ||
      record.position !== was.position ||
      record.joinedOn !== was.joinedOn
    ) {
      return fail('immutable_field')
    }
    const next: Member = { ...was, name: record.name }
    if (record.leftOn === undefined) delete next.leftOn
    else next.leftOn = record.leftOn
    const lengthens =
      was.leftOn !== undefined &&
      (next.leftOn === undefined || next.leftOn > was.leftOn)
    if (
      lengthens &&
      peakActiveWith(all, next) > HOUSEHOLD_LIMITS.maxActiveMembers
    ) {
      return fail('member_limit')
    }
    const updated = await client.query<Row>(
      `UPDATE members SET v = $2, rev = $3, household_id = $4, name = $5,
         position = $6, joined_on = $7, left_on = $8
         WHERE id = $1 ${MEMBER_RETURNING}`,
      memberToRow(next, rev + 1),
    )
    return { ok: true, stored: memberFromRow(updated.rows[0] as Row) }
  })
}

/**
 * Deletes a member only when it can prove nothing names them: every expense
 * and payment of the household is read, and one that reads and names the
 * member is `referenced`; failing that, one that does not read might, so
 * `unreadable`.
 */
export async function deleteMember(
  pool: pg.Pool,
  householdId: string,
  memberId: string,
  rev: number,
): Promise<Deleted> {
  if (!isValidId(householdId) || !isValidId(memberId)) {
    return fail('invalid_id')
  }
  return inTransaction<{ ok: true }>(pool, async (client) => {
    const { member } = await lockedMember(client, householdId, memberId)
    if (member === undefined) return fail('member_not_found')
    if (member.rev !== rev) {
      return fail('version_conflict', { current: member })
    }
    let reason: 'referenced' | 'unreadable' | undefined
    const scan = async (
      table: 'expenses' | 'settlements',
      names: (row: Row) => string[] | null,
    ) => {
      const { rows } = await client.query<Row>(
        `SELECT * FROM ${table} WHERE household_id = $1`,
        [householdId],
      )
      for (const row of rows) {
        const found = names(row)
        if (found === null) reason ??= 'unreadable'
        else if (found.includes(memberId)) reason = 'referenced'
      }
    }
    await scan('expenses', (row) => {
      const stored = readable(() => expenseFromRow(row))
      return stored === null ? null : referencedMemberIds(stored.record)
    })
    await scan('settlements', (row) => {
      const stored = readable(() => settlementFromRow(row))
      return stored === null ? null : [stored.record.fromId, stored.record.toId]
    })
    if (reason !== undefined) return fail('member_in_use', { reason })
    await client.query('DELETE FROM members WHERE id = $1', [memberId])
    return { ok: true }
  })
}
