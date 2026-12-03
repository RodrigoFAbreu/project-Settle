/**
 * The upgrade check (ADR 0005's pattern): a database holding real data at
 * version 1 meets a pending step 2. Every later schema change copies this.
 */
import { describe, expect, it } from 'vitest'
import type { Client } from './connect.ts'
import { migrate, type Step } from './migrate.ts'
import {
  EXPENSE_SELECT,
  HOUSEHOLD_SELECT,
  MEMBER_SELECT,
  SETTLEMENT_SELECT,
  expenseFromRow,
  householdFromRow,
  memberFromRow,
  selectOne,
  settlementFromRow,
} from './records.ts'
import { schemaV1 } from './schema.ts'
import {
  databaseAvailable,
  loadFixture,
  withTestSchema,
  type Fixture,
} from './testDatabase.ts'

const TABLES = ['households', 'members', 'expenses', 'settlements'] as const

async function seed(client: Client): Promise<Fixture> {
  await migrate(client, [schemaV1])
  return loadFixture(client, 'v2')
}

/** Reads one row back through the record mapping, as the server will. */
async function readBack<T>(
  client: Client,
  select: string,
  from: (row: Record<string, unknown>) => { record: T; rev: number },
  id: string,
): Promise<{ record: T; rev: number }> {
  const row = await selectOne(client, select, id)
  expect(row).not.toBeNull()
  return from(row as Record<string, unknown>)
}

/** The schema, `schema_migrations` and every row, for before/after equality. */
async function snapshot(client: Client) {
  const columns = await client.query<{ column_name: string }>(
    `SELECT table_name, column_name, data_type, is_nullable, column_default
     FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = ANY($1)
     ORDER BY table_name, ordinal_position`,
    [[...TABLES]],
  )
  const migrations = await client.query<{ version: number; name: string }>(
    'SELECT version, name FROM schema_migrations ORDER BY version',
  )
  const rows: Record<string, unknown[]> = {}
  for (const table of TABLES) {
    rows[table] = (
      await client.query(`SELECT * FROM ${table} ORDER BY id`)
    ).rows
  }
  return { columns: columns.rows, migrations: migrations.rows, rows }
}

describe.skipIf(!databaseAvailable)('upgrading a database at version 1', () => {
  it('applies a pending step and keeps every row', () =>
    withTestSchema(async (client) => {
      const fixture = await seed(client)
      const before = await snapshot(client)
      const step2: Step = {
        version: 2,
        name: 'test step',
        up: async (c) => {
          await c.query(
            `ALTER TABLE expenses ADD COLUMN flag boolean NOT NULL DEFAULT false`,
          )
          await c.query(`UPDATE expenses SET description = description || '!'`)
        },
      }
      expect(await migrate(client, [schemaV1, step2])).toEqual([2])
      const after = await snapshot(client)
      for (const table of TABLES) {
        expect(after.rows[table]?.map((r) => (r as { id: string }).id)).toEqual(
          before.rows[table]?.map((r) => (r as { id: string }).id),
        )
      }
      for (const table of ['households', 'members', 'settlements'] as const) {
        expect(after.rows[table]).toEqual(before.rows[table])
      }
      // The columns the record reads use are unchanged; one was added.
      expect(after.columns.filter((c) => c.column_name !== 'flag')).toEqual(
        before.columns,
      )
      expect(after.migrations.map((m) => m.version)).toEqual([1, 2])
      // Every row still reads back as its record; only the rewrite shows.
      for (const r of fixture.households) {
        expect(
          await readBack(client, HOUSEHOLD_SELECT, householdFromRow, r.id),
        ).toEqual({ record: r, rev: 1 })
      }
      for (const r of fixture.members) {
        expect(
          await readBack(client, MEMBER_SELECT, memberFromRow, r.id),
        ).toEqual({ record: r, rev: 1 })
      }
      for (const r of fixture.expenses) {
        expect(
          await readBack(client, EXPENSE_SELECT, expenseFromRow, r.id),
        ).toEqual({
          record: { ...r, description: `${r.description}!` },
          rev: 1,
        })
      }
      for (const r of fixture.settlements) {
        expect(
          await readBack(client, SETTLEMENT_SELECT, settlementFromRow, r.id),
        ).toEqual({ record: r, rev: 1 })
      }
    }))

  it('rolls a failed step back completely', () =>
    withTestSchema(async (client) => {
      await seed(client)
      const before = await snapshot(client)
      let executed = false
      const failing: Step = {
        version: 2,
        name: 'failing step',
        up: async (c) => {
          await c.query(`ALTER TABLE expenses ADD COLUMN flag text`)
          await c.query(`UPDATE members SET name = name || ' (changed)'`)
          executed = true
          throw new Error('boom')
        },
      }
      await expect(migrate(client, [schemaV1, failing])).rejects.toThrow(/boom/)
      expect(executed).toBe(true)
      expect(await snapshot(client)).toEqual(before)
      expect(before.migrations).toEqual([
        { version: 1, name: 'create the ledger tables' },
      ])
    }))
})
