import type pg from 'pg'
import { describe, expect, it } from 'vitest'
import {
  readExpense,
  readHousehold,
  readMember,
  readSettlement,
} from '../../../shared/src/records.ts'
import {
  expensesWithReceiptKey,
  getExpense,
  getHousehold,
  getSettlement,
  listExpenses,
  listHouseholds,
  listMembers,
  listSettlements,
} from './reads.ts'
import { migrate, STEPS } from './migrate.ts'
import {
  databaseAvailable,
  loadFixture,
  withTestPool,
  type Fixture,
} from './testDatabase.ts'

const ids = <T extends { record: { id: string } }>(items: T[]) =>
  items.map((s) => s.record.id)

async function seeded(
  name: 'v1' | 'v2',
  body: (pool: pg.Pool, client: pg.Client, fixture: Fixture) => Promise<void>,
) {
  await withTestPool(async (pool, client) => {
    await migrate(client, STEPS)
    await body(pool, client, await loadFixture(client, name))
  })
}

describe.skipIf(!databaseAvailable)('reads against PostgreSQL', () => {
  for (const name of ['v1', 'v2'] as const) {
    it(`returns every ${name}.json record as the shared reader reads it, at rev 1`, () =>
      seeded(name, async (pool, _client, fixture) => {
        const want = <T>(raw: unknown[], read: (r: unknown) => T | null) =>
          raw.map((r) => ({ record: read(r), rev: 1 }))
        expect((await listHouseholds(pool)).items).toEqual(
          want(fixture.households, readHousehold),
        )
        expect(await getHousehold(pool, 'h1')).toEqual({
          record: readHousehold(fixture.households[0]),
          rev: 1,
        })
        const members = fixture.members.filter((m) => m.householdId === 'h1')
        expect((await listMembers(pool, 'h1')).items).toEqual(
          want(members, readMember).sort((a, b) =>
            a.record!.id < b.record!.id ? -1 : 1,
          ),
        )
        const expenses = await listExpenses(pool, 'h1')
        expect(expenses.unreadable).toBe(0)
        expect(expenses.items).toEqual(want(fixture.expenses, readExpense))
        expect(await getExpense(pool, 'h1', 'e2')).toEqual({
          record: readExpense(fixture.expenses[1]),
          rev: 1,
        })
        const settlements = await listSettlements(pool, 'h1')
        expect(settlements.unreadable).toBe(0)
        expect(settlements.items).toEqual(
          want(fixture.settlements, readSettlement),
        )
        if (fixture.settlements[0]) {
          expect(await getSettlement(pool, 'h1', 's1')).toEqual({
            record: readSettlement(fixture.settlements[0]),
            rev: 1,
          })
        }
      }))
  }

  it('returns the rev the row holds', () =>
    seeded('v2', async (pool, client) => {
      await client.query(`UPDATE households SET rev = 7 WHERE id = 'h1'`)
      await client.query(`UPDATE expenses SET rev = 4 WHERE id = 'e1'`)
      expect((await getHousehold(pool, 'h1'))?.rev).toBe(7)
      expect((await listHouseholds(pool)).items.map((s) => s.rev)).toEqual([
        7, 1,
      ])
      expect((await getExpense(pool, 'h1', 'e1'))?.rev).toBe(4)
    }))

  it('lists in byte order of id', () =>
    seeded('v2', async (pool, client) => {
      // 'Z' sorts before 'a' in byte order; most locales say otherwise.
      await client.query(
        `INSERT INTO households (id, v, name, created_at, updated_at)
         SELECT id || 'x', v, name, created_at, updated_at FROM households`,
      )
      await client.query(
        `INSERT INTO households (id, v, name, created_at, updated_at)
         VALUES ('Z', 1, 'Z', now(), now()), ('a', 1, 'a', now(), now()),
                ('B', 1, 'B', now(), now())`,
      )
      const got = ids((await listHouseholds(pool)).items)
      expect(got).toEqual([...got].sort((a, b) => (a < b ? -1 : 1)))
      expect(got.indexOf('Z')).toBeLessThan(got.indexOf('a'))
      expect(ids((await listMembers(pool, 'h1')).items)).toEqual([
        'ana',
        'joao',
        'marta',
      ])
    }))

  it('gives empty lists and nulls for an unknown household', () =>
    seeded('v2', async (pool) => {
      expect(await getHousehold(pool, 'nope')).toBeNull()
      expect(await listMembers(pool, 'nope')).toEqual({
        items: [],
        unreadable: 0,
      })
      expect(await listExpenses(pool, 'nope')).toEqual({
        items: [],
        unreadable: 0,
      })
      expect(await listSettlements(pool, 'nope')).toEqual({
        items: [],
        unreadable: 0,
      })
      expect(await getExpense(pool, 'nope', 'e1')).toBeNull()
      expect(await getSettlement(pool, 'nope', 's1')).toBeNull()
      expect(await expensesWithReceiptKey(pool, 'nope', 'k')).toEqual([])
    }))

  it('skips and counts an unreadable row, and leaves it as it is', () =>
    seeded('v2', async (pool, client) => {
      const snapshot = async () => {
        const all: unknown[] = []
        for (const t of ['households', 'members', 'expenses', 'settlements']) {
          all.push((await client.query(`SELECT * FROM ${t} ORDER BY id`)).rows)
        }
        return JSON.stringify(all)
      }
      await client.query(`UPDATE households SET v = 2 WHERE id = 'h2'`)
      await client.query(`UPDATE expenses SET description = '' WHERE id = 'e1'`)
      await client.query(
        `UPDATE settlements SET created_at = 'infinity' WHERE id = 's1'`,
      )
      await client.query(
        `UPDATE households SET created_at = 'infinity' WHERE id = 'h1'`,
      )
      const before = await snapshot()

      const households = await listHouseholds(pool)
      expect(households).toEqual({ items: [], unreadable: 2 })
      expect(await getHousehold(pool, 'h1')).toBeNull()
      expect(await getHousehold(pool, 'h2')).toBeNull()

      const expenses = await listExpenses(pool, 'h1')
      expect(ids(expenses.items)).toEqual(['e2', 'e3'])
      expect(expenses.unreadable).toBe(1)
      expect(await getExpense(pool, 'h1', 'e1')).toBeNull()

      const settlements = await listSettlements(pool, 'h1')
      expect(ids(settlements.items)).toEqual(['s2'])
      expect(settlements.unreadable).toBe(1)
      expect(await getSettlement(pool, 'h1', 's1')).toBeNull()

      expect(await snapshot()).toBe(before)
    }))

  it('counts a member whose own row is unreadable as unknown', () =>
    seeded('v2', async (pool, client) => {
      await client.query(`UPDATE members SET name = '' WHERE id = 'marta'`)
      const members = await listMembers(pool, 'h1')
      expect(ids(members.items)).toEqual(['ana', 'joao'])
      expect(members.unreadable).toBe(1)
      // e1 is paid by marta; s1 pays marta.
      const expenses = await listExpenses(pool, 'h1')
      expect(expenses.unreadable).toBeGreaterThan(0)
      expect(ids(expenses.items)).not.toContain('e1')
      expect((await getExpense(pool, 'h1', 'e1'))?.record.id).toBe('e1')
      const settlements = await listSettlements(pool, 'h1')
      expect(ids(settlements.items)).not.toContain('s1')
      expect((await getSettlement(pool, 'h1', 's1'))?.record.id).toBe('s1')
    }))

  it('counts an expense or a settlement naming a member outside the household', () =>
    seeded('v2', async (pool, client) => {
      await client.query(`DELETE FROM members WHERE id = 'joao'`)
      const expenses = await listExpenses(pool, 'h1')
      expect(ids(expenses.items)).not.toContain('e2')
      expect(expenses.unreadable).toBeGreaterThan(0)
      await client.query(
        `UPDATE settlements SET to_id = 'ghost' WHERE id = 's2'`,
      )
      const settlements = await listSettlements(pool, 'h1')
      expect(ids(settlements.items)).not.toContain('s2')
      expect(settlements.unreadable).toBeGreaterThan(0)
      expect((await getExpense(pool, 'h1', 'e2'))?.record.id).toBe('e2')
      expect((await getSettlement(pool, 'h1', 's2'))?.record.id).toBe('s2')
    }))

  it('does not return an expense or settlement under another household', () =>
    seeded('v2', async (pool) => {
      expect(await getExpense(pool, 'h2', 'e1')).toBeNull()
      expect(await getSettlement(pool, 'h2', 's1')).toBeNull()
    }))

  it('finds only the household’s readable expenses with a receipt key', () =>
    seeded('v2', async (pool, client) => {
      const key = 'qr:502011475:JFX5JJ7K-123'
      expect(ids(await expensesWithReceiptKey(pool, 'h1', key))).toEqual(['e3'])
      expect(await expensesWithReceiptKey(pool, 'h2', key)).toEqual([])
      await client.query(
        `INSERT INTO expenses (id, v, household_id, description, date, category,
           payer_id, split, receipt_key, created_at, updated_at)
         SELECT 'e3b', v, 'h2', description, date, category, payer_id, split,
           receipt_key, created_at, updated_at FROM expenses WHERE id = 'e3'`,
      )
      expect(ids(await expensesWithReceiptKey(pool, 'h2', key))).toEqual([
        'e3b',
      ])
      expect(ids(await expensesWithReceiptKey(pool, 'h1', key))).toEqual(['e3'])
      await client.query(`UPDATE expenses SET description = '' WHERE id = 'e3'`)
      expect(await expensesWithReceiptKey(pool, 'h1', key)).toEqual([])
    }))

  describe('the snapshot of the two reference-checking lists', () => {
    function spied(
      pool: pg.Pool,
      failOn?: string,
    ): { sql: string[]; released: unknown[]; used: pg.Pool } {
      const sql: string[] = []
      const released: unknown[] = []
      const connect = pool.connect.bind(pool) as () => Promise<pg.PoolClient>
      const used = Object.create(pool) as pg.Pool
      used.connect = (async () => {
        const client = await connect()
        const query = client.query.bind(client) as (...a: unknown[]) => unknown
        client.query = ((text: unknown, ...rest: unknown[]) => {
          const t = typeof text === 'string' ? text : ''
          sql.push(t)
          if (failOn !== undefined && t.includes(failOn)) {
            return Promise.reject(new Error('boom'))
          }
          return query(text, ...rest)
        }) as typeof client.query
        const release = client.release.bind(client)
        client.release = (arg?: unknown) => {
          released.push(arg)
          return release(arg as Error | undefined)
        }
        return client
      }) as typeof pool.connect
      return { sql, released, used }
    }

    for (const [label, list, table] of [
      ['listExpenses', listExpenses, 'expenses'],
      ['listSettlements', listSettlements, 'settlements'],
    ] as const) {
      it(`${label} reads members and rows in one read-only repeatable-read transaction`, () =>
        seeded('v2', async (pool) => {
          const { sql, released, used } = spied(pool)
          await list(used, 'h1')
          expect(sql[0]).toBe('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
          expect(sql[1]).toContain('FROM members')
          expect(sql[2]).toContain(`FROM ${table}`)
          expect(sql[3]).toBe('COMMIT')
          expect(sql).toHaveLength(4)
          expect(released).toHaveLength(1)
        }))

      it(`${label} releases its connection when a query fails`, () =>
        seeded('v2', async (pool) => {
          const { sql, released, used } = spied(pool, `FROM ${table}`)
          await expect(list(used, 'h1')).rejects.toThrow('boom')
          expect(sql.at(-1)).toBe('ROLLBACK')
          expect(released).toHaveLength(1)
          // The pool still serves a query afterwards.
          expect((await listHouseholds(pool)).items.length).toBeGreaterThan(0)
        }))
    }
  })
})
