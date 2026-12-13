import type pg from 'pg'
import { describe, expect, it } from 'vitest'
import type {
  Expense,
  Member,
  Settlement,
} from '../../../shared/src/household.ts'
import type { Cents } from '../../../shared/src/money.ts'
import { migrate, STEPS } from './migrate.ts'
import { createPool } from './pool.ts'
import {
  databaseAvailable,
  loadFixture,
  urlForSchema,
  withTestPool,
  withTestSchema,
} from './testDatabase.ts'
import {
  deleteExpense,
  deleteSettlement,
  saveExpense,
  saveSettlement,
} from './ledgerWrites.ts'
import { addMember, deleteMember } from './writes.ts'
import {
  EXPENSE_INSERT,
  SETTLEMENT_INSERT,
  expenseToRow,
  settlementToRow,
} from './records.ts'
import {
  expensesWithReceiptKey,
  getExpense,
  listMembers,
  listSettlements,
} from './reads.ts'

const T0 = '2026-11-01T10:00:00.000Z'
const T1 = '2026-11-02T10:00:00.000Z'

/** A settlement of household `h1` of the `v2` fixture (ana pays marta). */
const settlement = (
  id: string,
  over: Partial<Settlement> = {},
): Settlement => ({
  v: 1,
  id,
  householdId: 'h1',
  fromId: 'ana',
  toId: 'marta',
  amount: 1000 as Cents,
  date: '2026-11-01',
  createdAt: T0,
  updatedAt: T0,
  ...over,
})

async function migrated(
  run: (pool: pg.Pool, client: pg.Client, schema: string) => Promise<void>,
) {
  await withTestPool(async (pool, client, schema) => {
    await migrate(client, STEPS)
    await loadFixture(client, 'v2')
    await run(pool, client, schema)
  })
}

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Whether `promise` has settled after `ms`. */
async function settledWithin(promise: Promise<unknown>, ms: number) {
  let done = false
  void promise.then(
    () => (done = true),
    () => (done = true),
  )
  await tick(ms)
  return done
}

const rowOf = async (client: pg.Client, table: string, id: string) =>
  (
    await client.query<Record<string, unknown>>(
      `SELECT * FROM ${table} WHERE id = $1`,
      [id],
    )
  ).rows[0]

const count = async (client: pg.Client, table: string) =>
  Number(
    (await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`))
      .rows[0]?.n,
  )

/** A second connection in the same schema, on a pool of its own. */
async function withHolder(schema: string) {
  const pool = createPool(urlForSchema(schema), () => undefined)
  const client = await pool.connect()
  const release = client.release.bind(client)
  client.release = () => {
    release()
    void pool.end()
  }
  return client
}

const stored = async (pool: pg.Pool, id: string) =>
  (await listSettlements(pool, 'h1')).items.find((s) => s.record.id === id)

describe.skipIf(!databaseAvailable)('settlement saves', () => {
  it('creates a settlement at rev 1 and the row equals what was sent', () =>
    migrated(async (pool, client) => {
      const s = settlement('p1', { note: 'Dinner' })
      expect(await saveSettlement(pool, 'h1', 'p1', s, 'create')).toEqual({
        ok: true,
        stored: { record: s, rev: 1 },
      })
      expect((await rowOf(client, 'settlements', 'p1'))?.rev).toBe(1)
      expect((await stored(pool, 'p1'))?.record).toEqual(s)
    }))

  it('replaces amount, date and note, bumping rev by one', () =>
    migrated(async (pool, client) => {
      const s = settlement('p1')
      await saveSettlement(pool, 'h1', 'p1', s, 'create')
      const edited = {
        ...s,
        amount: 2500,
        date: '2026-11-03',
        note: 'Edited',
        updatedAt: T1,
      }
      expect(
        await saveSettlement(pool, 'h1', 'p1', edited, { rev: 1 }),
      ).toEqual({ ok: true, stored: { record: edited, rev: 2 } })
      expect((await rowOf(client, 'settlements', 'p1'))?.rev).toBe(2)
      expect((await stored(pool, 'p1'))?.record).toEqual(edited)
    }))

  it('answers a second create with already_exists and the sent settlement', () =>
    migrated(async (pool) => {
      const s = settlement('p1')
      await saveSettlement(pool, 'h1', 'p1', s, 'create')
      expect(await saveSettlement(pool, 'h1', 'p1', s, 'create')).toEqual({
        ok: false,
        code: 'already_exists',
        current: { record: s, rev: 1 },
      })
    }))

  it('answers a stale rev with the current record and changes nothing', () =>
    migrated(async (pool, client) => {
      const s = settlement('p1')
      await saveSettlement(pool, 'h1', 'p1', s, 'create')
      const edited = { ...s, amount: 2000, updatedAt: T1 }
      await saveSettlement(pool, 'h1', 'p1', edited, { rev: 1 })
      const before = await rowOf(client, 'settlements', 'p1')
      const stale = { ...s, amount: 3000, updatedAt: T1 }
      expect(await saveSettlement(pool, 'h1', 'p1', stale, { rev: 1 })).toEqual(
        {
          ok: false,
          code: 'version_conflict',
          current: { record: edited, rev: 2 },
        },
      )
      expect(await rowOf(client, 'settlements', 'p1')).toEqual(before)
    }))

  it('answers a repeated replace with version_conflict and the record sent', () =>
    migrated(async (pool) => {
      const s = settlement('p1')
      await saveSettlement(pool, 'h1', 'p1', s, 'create')
      const edited = { ...s, amount: 2000, updatedAt: T1 }
      await saveSettlement(pool, 'h1', 'p1', edited, { rev: 1 })
      expect(
        await saveSettlement(pool, 'h1', 'p1', edited, { rev: 1 }),
      ).toEqual({
        ok: false,
        code: 'version_conflict',
        current: { record: edited, rev: 2 },
      })
    }))
})

describe.skipIf(!databaseAvailable)('settlement references', () => {
  it('refuses an unknown household, and one whose row is corrupted', () =>
    migrated(async (pool, client) => {
      const s = settlement('p1', { householdId: 'nope' })
      expect(await saveSettlement(pool, 'nope', 'p1', s, 'create')).toEqual({
        ok: false,
        code: 'household_not_found',
      })
      await client.query("UPDATE households SET name = '' WHERE id = 'h1'")
      expect(
        await saveSettlement(pool, 'h1', 'p1', settlement('p1'), 'create'),
      ).toEqual({ ok: false, code: 'household_not_found' })
      expect(await rowOf(client, 'settlements', 'p1')).toBeUndefined()
    }))

  it('refuses a payer or payee that is unknown, foreign or corrupted', () =>
    migrated(async (pool, client) => {
      const before = await count(client, 'settlements')
      const missing = { ok: false, code: 'missing_reference' }
      for (const over of [
        { fromId: 'ghost' },
        { toId: 'ghost' },
        { fromId: 'rui' }, // a member of h2
        { toId: 'rui' },
      ]) {
        expect(
          await saveSettlement(
            pool,
            'h1',
            'p1',
            settlement('p1', over),
            'create',
          ),
        ).toEqual(missing)
      }
      await client.query("UPDATE members SET name = '' WHERE id = 'marta'")
      expect(
        await saveSettlement(pool, 'h1', 'p1', settlement('p1'), 'create'),
      ).toEqual(missing)
      expect(await count(client, 'settlements')).toBe(before)
    }))

  it('accepts a member who has left', () =>
    migrated(async (pool) => {
      const s = settlement('p1', { fromId: 'joao', toId: 'ana' })
      expect(await saveSettlement(pool, 'h1', 'p1', s, 'create')).toMatchObject(
        { ok: true },
      )
    }))

  it('refuses a payer equal to the payee as an invalid record', () =>
    migrated(async (pool) => {
      const s = settlement('p1', { toId: 'ana' })
      expect(await saveSettlement(pool, 'h1', 'p1', s, 'create')).toEqual({
        ok: false,
        code: 'invalid_record',
      })
    }))
})

describe.skipIf(!databaseAvailable)('settlement field rules', () => {
  it('refuses a body id or householdId unlike the URL', () =>
    migrated(async (pool) => {
      const idMismatch = { ok: false, code: 'id_mismatch' }
      expect(
        await saveSettlement(pool, 'h1', 'p1', settlement('p2'), 'create'),
      ).toEqual(idMismatch)
      expect(
        await saveSettlement(
          pool,
          'h1',
          'p1',
          settlement('p1', { householdId: 'h2' }),
          'create',
        ),
      ).toEqual(idMismatch)
      await saveSettlement(pool, 'h1', 'p1', settlement('p1'), 'create')
      expect(
        await saveSettlement(pool, 'h1', 'p1', settlement('p2'), { rev: 1 }),
      ).toEqual(idMismatch)
    }))

  it('refuses a changed createdAt or v on a replace', () =>
    migrated(async (pool, client) => {
      const s = settlement('p1')
      await saveSettlement(pool, 'h1', 'p1', s, 'create')
      const before = await rowOf(client, 'settlements', 'p1')
      const immutable = { ok: false, code: 'immutable_field' }
      expect(
        await saveSettlement(
          pool,
          'h1',
          'p1',
          { ...s, createdAt: T1 },
          { rev: 1 },
        ),
      ).toEqual(immutable)
      // `v` other than the stored one is no record the reader accepts.
      expect(
        await saveSettlement(pool, 'h1', 'p1', { ...s, v: 2 }, { rev: 1 }),
      ).toEqual({ ok: false, code: 'invalid_record' })
      expect(await rowOf(client, 'settlements', 'p1')).toEqual(before)
    }))

  it('refuses an invalid amount, date, note or U+0000, and a bad timestamp', () =>
    migrated(async (pool, client) => {
      const before = await count(client, 'settlements')
      for (const over of [
        { amount: 0 },
        { amount: 100_000_001 },
        { amount: 1.5 },
        { date: '1999-12-31' },
        { note: '   ' },
        { note: 'x'.repeat(81) },
        { note: 'a\u0000b' },
        { createdAt: '2026-11-01T10:00:00Z' },
        { updatedAt: 'not a date' },
      ]) {
        expect(
          await saveSettlement(
            pool,
            'h1',
            'p1',
            settlement('p1', over as Partial<Settlement>),
            'create',
          ),
        ).toEqual({ ok: false, code: 'invalid_record' })
      }
      expect(await saveSettlement(pool, 'h1', 'p1', null, 'create')).toEqual({
        ok: false,
        code: 'invalid_record',
      })
      expect(await count(client, 'settlements')).toBe(before)
    }))

  it('refuses a URL id that is not an id', () =>
    migrated(async (pool) => {
      expect(
        await saveSettlement(pool, 'h1', 'a b', settlement('a b'), 'create'),
      ).toEqual({ ok: false, code: 'invalid_id' })
      expect(await deleteSettlement(pool, 'h1', 'a b', 1)).toEqual({
        ok: false,
        code: 'invalid_id',
      })
    }))
})

describe.skipIf(!databaseAvailable)("another household's settlements", () => {
  const foreign = async (client: pg.Client) => {
    // A payment of h2, and a row of h1 that no longer reads.
    await client.query(
      SETTLEMENT_INSERT,
      settlementToRow(
        settlement('other', { householdId: 'h2', fromId: 'rui', toId: 'rui2' }),
        1,
      ),
    )
  }

  it('is id_in_use for a create, not found for a replace or delete', () =>
    migrated(async (pool, client) => {
      await client.query(
        `INSERT INTO members (id, v, rev, household_id, name, position, joined_on)
         VALUES ('rui2', 1, 1, 'h2', 'Rui 2', 1, '2026-07-01')`,
      )
      await foreign(client)
      const before = await rowOf(client, 'settlements', 'other')
      expect(
        await saveSettlement(
          pool,
          'h1',
          'other',
          settlement('other'),
          'create',
        ),
      ).toEqual({ ok: false, code: 'id_in_use' })
      expect(
        await saveSettlement(pool, 'h1', 'other', settlement('other'), {
          rev: 1,
        }),
      ).toEqual({ ok: false, code: 'settlement_not_found' })
      expect(await deleteSettlement(pool, 'h1', 'other', 1)).toEqual({
        ok: false,
        code: 'settlement_not_found',
      })
      expect(await rowOf(client, 'settlements', 'other')).toEqual(before)
    }))

  it('treats a row that does not read as absent, and leaves it alone', () =>
    migrated(async (pool, client) => {
      await client.query("UPDATE settlements SET note = '' WHERE id = 's1'")
      const before = await rowOf(client, 'settlements', 's1')
      expect(
        await saveSettlement(pool, 'h1', 's1', settlement('s1'), {
          rev: 1,
        }),
      ).toEqual({ ok: false, code: 'settlement_not_found' })
      expect(await deleteSettlement(pool, 'h1', 's1', 1)).toEqual({
        ok: false,
        code: 'settlement_not_found',
      })
      expect(
        await saveSettlement(pool, 'h1', 's1', settlement('s1'), 'create'),
      ).toEqual({ ok: false, code: 'id_in_use' })
      expect(await rowOf(client, 'settlements', 's1')).toEqual(before)
    }))
})

describe.skipIf(!databaseAvailable)('settlement deletes', () => {
  it('deletes the settlement', () =>
    migrated(async (pool, client) => {
      expect(await deleteSettlement(pool, 'h1', 's1', 1)).toEqual({ ok: true })
      expect(await rowOf(client, 'settlements', 's1')).toBeUndefined()
      expect(await rowOf(client, 'settlements', 's2')).toBeDefined()
    }))

  it('answers a missing id with settlement_not_found', () =>
    migrated(async (pool) => {
      expect(await deleteSettlement(pool, 'h1', 'zzz', 1)).toEqual({
        ok: false,
        code: 'settlement_not_found',
      })
    }))

  it('answers a stale rev with version_conflict and keeps the row', () =>
    migrated(async (pool, client) => {
      const current = (await stored(pool, 's1'))?.record as Settlement
      await saveSettlement(
        pool,
        'h1',
        's1',
        { ...current, amount: 1300, updatedAt: T1 },
        { rev: 1 },
      )
      const result = await deleteSettlement(pool, 'h1', 's1', 1)
      expect(result).toMatchObject({ ok: false, code: 'version_conflict' })
      expect(result).toMatchObject({ current: { rev: 2 } })
      expect(await rowOf(client, 'settlements', 's1')).toBeDefined()
    }))
})

describe.skipIf(!databaseAvailable)('settlement concurrency', () => {
  it('two replaces with the same rev give one ok and one conflict', () =>
    migrated(async (pool, client, schema) => {
      const s = settlement('p1')
      await saveSettlement(pool, 'h1', 'p1', s, 'create')
      const a = { ...s, amount: 1100, updatedAt: T1 }
      const b = { ...s, amount: 1200, updatedAt: T1 }
      // Both saves are in flight while a third connection holds the row, so
      // they meet at the row lock instead of running one after the other.
      const holder = await withHolder(schema)
      await holder.query('BEGIN')
      await holder.query(
        "SELECT id FROM settlements WHERE id = 'p1' FOR UPDATE",
      )
      const both = Promise.all([
        saveSettlement(pool, 'h1', 'p1', a, { rev: 1 }),
        saveSettlement(pool, 'h1', 'p1', b, { rev: 1 }),
      ])
      expect(await settledWithin(both, 300)).toBe(false)
      await holder.query('COMMIT')
      holder.release()
      const [ra, rb] = await both
      const winner = ra.ok ? a : b
      const loser = ra.ok ? rb : ra
      expect([ra.ok, rb.ok].sort()).toEqual([false, true])
      expect(loser).toEqual({
        ok: false,
        code: 'version_conflict',
        current: { record: winner, rev: 2 },
      })
      expect((await rowOf(client, 'settlements', 'p1'))?.rev).toBe(2)
    }))

  it('unforced concurrent replaces never both win, over several rounds', async () => {
    for (let round = 0; round < 8; round++) {
      await migrated(async (pool) => {
        const s = settlement('p1')
        await saveSettlement(pool, 'h1', 'p1', s, 'create')
        const results = await Promise.all(
          [1100, 1200, 1300].map((amount) =>
            saveSettlement(
              pool,
              'h1',
              'p1',
              { ...s, amount, updatedAt: T1 },
              { rev: 1 },
            ),
          ),
        )
        expect(results.filter((r) => r.ok)).toHaveLength(1)
      })
    }
  })

  it('two identical creates give one ok and one already_exists', async () => {
    for (let round = 0; round < 8; round++) {
      await migrated(async (pool, client) => {
        const s = settlement('p1')
        const [r1, r2] = await Promise.all([
          saveSettlement(pool, 'h1', 'p1', s, 'create'),
          saveSettlement(pool, 'h1', 'p1', s, 'create'),
        ])
        expect([r1.ok, r2.ok].sort()).toEqual([false, true])
        expect(r1.ok ? r2 : r1).toEqual({
          ok: false,
          code: 'already_exists',
          current: { record: s, rev: 1 },
        })
        expect(await count(client, 'settlements')).toBe(2 + 1)
      })
    }
  })

  it('a save waits for a FOR UPDATE holder of the household, then completes', () =>
    migrated(async (pool, client, schema) => {
      const other = await withHolder(schema)
      await other.query('BEGIN')
      await other.query("SELECT id FROM households WHERE id = 'h1' FOR UPDATE")
      const pending = saveSettlement(
        pool,
        'h1',
        'p1',
        settlement('p1'),
        'create',
      )
      expect(await settledWithin(pending, 200)).toBe(false)
      await other.query('COMMIT')
      other.release()
      expect(await pending).toMatchObject({ ok: true })
      expect(await rowOf(client, 'settlements', 'p1')).toBeDefined()
    }))

  it('a member delete waits for a save holding FOR SHARE, then refuses it', () =>
    migrated(async (pool, _client, schema) => {
      await addMember(pool, 'h1', 'extra', {
        v: 1,
        id: 'extra',
        householdId: 'h1',
        name: 'Extra',
        joinedOn: '2026-01-01',
      })
      const holder = await withHolder(schema)
      await holder.query('BEGIN')
      await holder.query("SELECT id FROM households WHERE id = 'h1' FOR SHARE")
      await holder.query(
        SETTLEMENT_INSERT,
        settlementToRow(settlement('p1', { toId: 'extra' }), 1),
      )
      const pending = deleteMember(pool, 'h1', 'extra', 1)
      expect(await settledWithin(pending, 200)).toBe(false)
      await holder.query('COMMIT')
      holder.release()
      expect(await pending).toEqual({
        ok: false,
        code: 'member_in_use',
        reason: 'referenced',
      })
    }))

  it('a failed save releases its connection, so the pool serves the next call', () =>
    withTestSchema(async (client, schema) => {
      await migrate(client, STEPS)
      await loadFixture(client, 'v2')
      const tiny = createPool(urlForSchema(schema), () => undefined)
      try {
        for (let i = 0; i < 12; i++) {
          const r = await saveSettlement(
            tiny,
            'h1',
            `p${i}`,
            settlement(`p${i}`, { fromId: 'ghost' }),
            'create',
          )
          expect(r).toEqual({ ok: false, code: 'missing_reference' })
        }
        expect(
          await saveSettlement(tiny, 'h1', 'ok', settlement('ok'), 'create'),
        ).toMatchObject({ ok: true })
      } finally {
        await tiny.end()
      }
    }))
})

/* expenses */

/** A quick-split expense of household `h1` of the `v2` fixture. */
const expense = (id: string, over: Partial<Expense> = {}): Expense => ({
  v: 1,
  id,
  householdId: 'h1',
  description: 'Groceries',
  date: '2026-11-01',
  category: 'groceries',
  payerId: 'ana',
  split: { kind: 'equal', amount: 3000 as Cents, memberIds: ['ana', 'marta'] },
  createdAt: T0,
  updatedAt: T0,
  ...over,
})

/** An itemised expense with a receipt and a receipt key. */
const itemised = (id: string, over: Partial<Expense> = {}): Expense => ({
  ...expense(id),
  split: {
    kind: 'itemised',
    members: [
      { personId: 'p1', memberId: 'ana' },
      { personId: 'p2', memberId: 'marta' },
    ],
    bill: {
      people: [
        { id: 'p1', name: 'Ana' },
        { id: 'p2', name: 'Marta' },
      ],
      items: [
        {
          id: 'i1',
          name: 'Milk',
          quantity: { numerator: 2, denominator: 1 },
          unitPrice: 89 as Cents,
          assignees: [
            { personId: 'p1', weight: 1 },
            { personId: 'p2', weight: 1 },
          ],
        },
      ],
      tax: { kind: 'amount', value: 0 },
      taxMode: 'proportional',
      tip: { kind: 'amount', value: 0 },
      tipMode: 'proportional',
      discount: { kind: 'amount', value: 0 },
      payerId: 'p1',
    },
  } as Expense['split'],
  receipt: {
    merchant: 'Shop',
    merchantTaxId: '502011475',
    date: '2026-11-01',
    total: 178 as Cents,
    totalSource: 'qr',
  },
  receiptKey: `qr:502011475:${id}`,
  ...over,
})

/** A member body as the save dialog sends it: no `position`, no `rev`. */
const newMember = (id: string, over: Partial<Member> = {}) =>
  ({
    v: 1,
    id,
    householdId: 'h1',
    name: id.toUpperCase(),
    joinedOn: '2026-01-01',
    ...over,
  }) as Member

const save = (
  pool: pg.Pool,
  e: Expense,
  precondition: 'create' | { rev: number } = 'create',
  newMembers?: unknown[],
  householdId = 'h1',
) =>
  saveExpense(
    pool,
    householdId,
    e.id,
    newMembers === undefined ? { expense: e } : { expense: e, newMembers },
    precondition,
  )

/** After joao left, so only ana and marta overlap the members added. */
const LATE = '2026-10-15'

const memberCount = (client: pg.Client) => count(client, 'members')

describe.skipIf(!databaseAvailable)('expense saves', () => {
  it('creates and replaces a quick split and an itemised split with a receipt', () =>
    migrated(async (pool, client) => {
      for (const e of [expense('x1'), itemised('x2')]) {
        expect(await save(pool, e)).toEqual({
          ok: true,
          stored: { record: e, rev: 1 },
          members: [],
        })
        const edited = { ...e, description: 'Edited', updatedAt: T1 }
        expect(await save(pool, edited, { rev: 1 })).toEqual({
          ok: true,
          stored: { record: edited, rev: 2 },
          members: [],
        })
        expect((await rowOf(client, 'expenses', e.id))?.rev).toBe(2)
        expect((await getExpense(pool, 'h1', e.id))?.record).toEqual(edited)
      }
      const found = await expensesWithReceiptKey(pool, 'h1', 'qr:502011475:x2')
      expect(found.map((f) => f.record.id)).toEqual(['x2'])
    }))

  it('answers an equal repeated create and a stale replace with the record sent', () =>
    migrated(async (pool, client) => {
      const e = expense('x1')
      await save(pool, e)
      expect(await save(pool, e)).toEqual({
        ok: false,
        code: 'already_exists',
        current: { record: e, rev: 1 },
      })
      const edited = { ...e, description: 'Edited', updatedAt: T1 }
      await save(pool, edited, { rev: 1 })
      const before = await rowOf(client, 'expenses', 'x1')
      expect(await save(pool, edited, { rev: 1 })).toEqual({
        ok: false,
        code: 'version_conflict',
        current: { record: edited, rev: 2 },
      })
      expect(await rowOf(client, 'expenses', 'x1')).toEqual(before)
    }))
})

describe.skipIf(!databaseAvailable)('expense references', () => {
  it('refuses a payer, split member or item member that is unknown, foreign or corrupted', () =>
    migrated(async (pool, client) => {
      const before = await count(client, 'expenses')
      const missing = { ok: false, code: 'missing_reference' }
      for (const ghost of ['ghost', 'rui']) {
        expect(await save(pool, expense('x1', { payerId: ghost }))).toEqual(
          missing,
        )
        expect(
          await save(
            pool,
            expense('x1', {
              split: {
                kind: 'equal',
                amount: 3000 as Cents,
                memberIds: ['ana', ghost],
              },
            }),
          ),
        ).toEqual(missing)
        const it = itemised('x1')
        const split = it.split as unknown as {
          members: { personId: string; memberId: string }[]
        }
        split.members[1] = { personId: 'p2', memberId: ghost }
        expect(await save(pool, it)).toEqual(missing)
      }
      await client.query("UPDATE members SET name = '' WHERE id = 'marta'")
      expect(await save(pool, expense('x1'))).toEqual(missing)
      expect(await count(client, 'expenses')).toBe(before)
    }))

  it('writes none of the new members when a reference is missing', () =>
    migrated(async (pool, client) => {
      const members = await memberCount(client)
      expect(
        await save(pool, expense('x1', { payerId: 'ghost' }), 'create', [
          newMember('zed'),
        ]),
      ).toEqual({ ok: false, code: 'missing_reference' })
      expect(await memberCount(client)).toBe(members)
      expect(await rowOf(client, 'expenses', 'x1')).toBeUndefined()
    }))

  it('accepts a payer outside the split, and refuses an unknown household', () =>
    migrated(async (pool) => {
      const e = expense('x1', { payerId: 'joao' })
      expect(await save(pool, e)).toMatchObject({ ok: true })
      expect(
        await save(
          pool,
          expense('x2', { householdId: 'nope' }),
          'create',
          [],
          'nope',
        ),
      ).toEqual({ ok: false, code: 'household_not_found' })
    }))
})

describe.skipIf(!databaseAvailable)('expense new members', () => {
  it('stores a member added with the expense that names them, after the last', () =>
    migrated(async (pool, client) => {
      const e = expense('x1', {
        split: {
          kind: 'equal',
          amount: 3000 as Cents,
          memberIds: ['ana', 'zed'],
        },
      })
      const result = await save(pool, e, 'create', [newMember('zed')])
      expect(result).toMatchObject({
        ok: true,
        members: [{ record: { id: 'zed', position: 3 }, rev: 1 }],
      })
      expect((await rowOf(client, 'members', 'zed'))?.rev).toBe(1)
    }))

  it('keeps the order of two, and a replace may add members too', () =>
    migrated(async (pool) => {
      const e = expense('x1')
      const first = await save(pool, e, 'create', [
        newMember('m1'),
        newMember('m2'),
      ])
      expect(
        first.ok && first.members.map((m) => [m.record.id, m.record.position]),
      ).toEqual([
        ['m1', 3],
        ['m2', 4],
      ])
      const second = await save(pool, { ...e, updatedAt: T1 }, { rev: 1 }, [
        newMember('m3'),
      ])
      expect(second.ok && second.members[0]?.record.position).toBe(5)
    }))

  it('limits the active members to 20 and the rows to 50', () =>
    migrated(async (pool, client) => {
      // ana and marta are active; fill to 20 active (joao has left).
      const fill = Array.from({ length: 18 }, (_, i) =>
        newMember(`f${i}`, { joinedOn: LATE }),
      )
      expect(await save(pool, expense('x1'), 'create', fill)).toMatchObject({
        ok: true,
      })
      const e2 = expense('x2')
      expect(await save(pool, e2, 'create', [newMember('over')])).toEqual({
        ok: false,
        code: 'member_limit',
      })
      // One whose membership does not overlap is added.
      expect(
        await save(pool, e2, 'create', [
          newMember('past', { joinedOn: '2020-01-01', leftOn: '2020-12-31' }),
        ]),
      ).toMatchObject({ ok: true })
      // Rows in all: 3 + 18 + 1 = 22; add left members up to 50, then one more.
      const rest = Array.from({ length: 28 }, (_, i) =>
        newMember(`g${i}`, {
          joinedOn: `${2000 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-01`,
          leftOn: `${2000 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-02`,
        }),
      )
      expect(await save(pool, expense('x3'), 'create', rest)).toMatchObject({
        ok: true,
      })
      expect(await memberCount(client)).toBe(50 + 1) // plus h2's rui
      expect(
        await save(pool, expense('x4'), 'create', [
          newMember('last', { joinedOn: '2010-01-01', leftOn: '2010-01-02' }),
        ]),
      ).toEqual({ ok: false, code: 'member_limit' })
    }))

  it('refuses an id in use, a duplicate in the list, and another household', () =>
    migrated(async (pool, client) => {
      const members = await memberCount(client)
      const e = expense('x1')
      expect(await save(pool, e, 'create', [newMember('ana')])).toEqual({
        ok: false,
        code: 'id_in_use',
      })
      expect(await save(pool, e, 'create', [newMember('rui')])).toEqual({
        ok: false,
        code: 'id_in_use',
      })
      expect(
        await save(pool, e, 'create', [newMember('d'), newMember('d')]),
      ).toEqual({ ok: false, code: 'id_in_use' })
      expect(
        await save(pool, e, 'create', [newMember('d', { householdId: 'h2' })]),
      ).toEqual({ ok: false, code: 'missing_reference' })
      expect(await memberCount(client)).toBe(members)
    }))

  it('refuses a body member with a position, or newMembers that is no list', () =>
    migrated(async (pool) => {
      const invalid = { ok: false, code: 'invalid_record' }
      const withPosition = { ...newMember('d'), position: 9 }
      expect(await save(pool, expense('x1'), 'create', [withPosition])).toEqual(
        invalid,
      )
      expect(
        await saveExpense(
          pool,
          'h1',
          'x1',
          { expense: expense('x1'), newMembers: 'd' },
          'create',
        ),
      ).toEqual(invalid)
      expect(await saveExpense(pool, 'h1', 'x1', [], 'create')).toEqual(invalid)
      expect(await saveExpense(pool, 'h1', 'x1', null, 'create')).toEqual(
        invalid,
      )
    }))

  it('takes a member at position 2147483646 and refuses one past 2147483647', () =>
    migrated(async (pool, client) => {
      await client.query(
        "UPDATE members SET position = 2147483645 WHERE id = 'joao'",
      )
      const e = expense('x1')
      expect(await save(pool, e, 'create', [newMember('a')])).toMatchObject({
        ok: true,
        members: [{ record: { position: 2147483646 } }],
      })
      expect(
        await save(pool, expense('x2'), 'create', [newMember('b')]),
      ).toMatchObject({
        ok: true,
        members: [{ record: { position: 2147483647 } }],
      })
      const members = await memberCount(client)
      expect(
        await save(pool, expense('x3'), 'create', [newMember('c')]),
      ).toEqual({ ok: false, code: 'member_limit' })
      expect(await memberCount(client)).toBe(members)
      expect(await rowOf(client, 'expenses', 'x3')).toBeUndefined()
    }))

  it('leaves no member behind on any failure after they were written', () =>
    migrated(async (pool, client) => {
      const members = await memberCount(client)
      await save(pool, expense('x1'))
      for (const [e, pre] of [
        [expense('x1', { id: 'x9' }), 'create'], // id_mismatch
        [expense('x1', { createdAt: T1 }), { rev: 1 }], // immutable_field
        [expense('x1'), { rev: 7 }], // version_conflict
        [expense('x1'), 'create'], // already_exists
      ] as const) {
        const r = await saveExpense(
          pool,
          'h1',
          'x1',
          { expense: e, newMembers: [newMember('zed')] },
          pre,
        )
        expect(r.ok).toBe(false)
      }
      expect(await memberCount(client)).toBe(members)
    }))
})

describe.skipIf(!databaseAvailable)('expense field rules and deletes', () => {
  it('refuses mismatches, immutable fields and invalid content', () =>
    migrated(async (pool, client) => {
      await save(pool, expense('x1'))
      const before = await rowOf(client, 'expenses', 'x1')
      expect(
        await saveExpense(
          pool,
          'h1',
          'x1',
          { expense: expense('x2') },
          { rev: 1 },
        ),
      ).toEqual({ ok: false, code: 'id_mismatch' })
      expect(
        await saveExpense(
          pool,
          'h1',
          'x1',
          { expense: expense('x1', { householdId: 'h2' }) },
          { rev: 1 },
        ),
      ).toEqual({ ok: false, code: 'id_mismatch' })
      expect(
        await save(pool, expense('x1', { createdAt: T1 }), { rev: 1 }),
      ).toEqual({ ok: false, code: 'immutable_field' })
      const bad = itemised('x5')
      ;(
        bad.split as unknown as { bill: { items: { unitPrice: number }[] } }
      ).bill.items[0]!.unitPrice = -1
      for (const e of [
        expense('x5', { description: 'a\u0000b' }),
        expense('x5', { description: '' }),
        expense('x5', {
          split: { kind: 'equal', amount: 0 as Cents, memberIds: ['ana'] },
        }),
        expense('x5', { createdAt: 'nope' }),
        bad,
      ]) {
        expect(await save(pool, e)).toEqual({
          ok: false,
          code: 'invalid_record',
        })
      }
      expect(await save(pool, expense('a b'))).toEqual({
        ok: false,
        code: 'invalid_id',
      })
      expect(await rowOf(client, 'expenses', 'x1')).toEqual(before)
    }))

  it("treats another household's and corrupted rows as absent", () =>
    migrated(async (pool, client) => {
      await client.query(
        EXPENSE_INSERT,
        expenseToRow(
          expense('other', {
            householdId: 'h2',
            payerId: 'rui',
            split: { kind: 'equal', amount: 100 as Cents, memberIds: ['rui'] },
          }),
          1,
        ),
      )
      await client.query("UPDATE expenses SET description = '' WHERE id = 'e1'")
      for (const id of ['other', 'e1']) {
        const before = await rowOf(client, 'expenses', id)
        expect(await save(pool, expense(id), 'create')).toEqual({
          ok: false,
          code: 'id_in_use',
        })
        expect(await save(pool, expense(id), { rev: 1 })).toEqual({
          ok: false,
          code: 'expense_not_found',
        })
        expect(await deleteExpense(pool, 'h1', id, 1)).toEqual({
          ok: false,
          code: 'expense_not_found',
        })
        expect(await rowOf(client, 'expenses', id)).toEqual(before)
      }
    }))

  it('deletes, and refuses a missing id and a stale rev', () =>
    migrated(async (pool, client) => {
      expect(await deleteExpense(pool, 'h1', 'zzz', 1)).toEqual({
        ok: false,
        code: 'expense_not_found',
      })
      expect(await deleteExpense(pool, 'h1', 'e2', 4)).toMatchObject({
        ok: false,
        code: 'version_conflict',
        current: { rev: 1 },
      })
      expect(await rowOf(client, 'expenses', 'e2')).toBeDefined()
      expect(await deleteExpense(pool, 'h1', 'e2', 1)).toEqual({ ok: true })
      expect(await rowOf(client, 'expenses', 'e2')).toBeUndefined()
    }))
})

describe.skipIf(!databaseAvailable)('expense concurrency', () => {
  it('two replaces with the same rev give one ok and one conflict', () =>
    migrated(async (pool, client, schema) => {
      const e = expense('x1')
      await save(pool, e)
      const holder = await withHolder(schema)
      await holder.query('BEGIN')
      await holder.query("SELECT id FROM expenses WHERE id = 'x1' FOR UPDATE")
      const both = Promise.all(
        ['A', 'B'].map((d) =>
          save(pool, { ...e, description: d, updatedAt: T1 }, { rev: 1 }),
        ),
      )
      expect(await settledWithin(both, 300)).toBe(false)
      await holder.query('COMMIT')
      holder.release()
      const results = await both
      expect(results.map((r) => r.ok).sort()).toEqual([false, true])
      expect(results.find((r) => !r.ok)).toMatchObject({
        code: 'version_conflict',
        current: { rev: 2 },
      })
      expect((await rowOf(client, 'expenses', 'x1'))?.rev).toBe(2)
    }))

  it('concurrent saves that each add a member get distinct positions and never pass the limit', () =>
    migrated(async (pool, client) => {
      // 2 active already (ana, marta); add 8 more to make 10.
      const seed = Array.from({ length: 8 }, (_, i) =>
        newMember(`s${i}`, { joinedOn: LATE }),
      )
      await save(pool, expense('x0'), 'create', seed)
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          save(pool, expense(`c${i}`), 'create', [
            newMember(`n${i}`, { joinedOn: LATE }),
          ]),
        ),
      )
      expect(results.filter((r) => r.ok)).toHaveLength(10)
      const { items } = await listMembers(pool, 'h1')
      const active = items.filter((m) => m.record.leftOn === undefined)
      expect(active).toHaveLength(20)
      const positions = items.map((m) => m.record.position)
      expect(new Set(positions).size).toBe(positions.length)
      expect(await count(client, 'expenses')).toBe(3 + 1 + 10)
    }))

  it('a save naming a member racing a deleteMember never does both', async () => {
    for (let round = 0; round < 8; round++) {
      await migrated(async (pool, client) => {
        await addMember(pool, 'h1', 'extra', newMember('extra'))
        const e = expense('x1', {
          split: {
            kind: 'equal',
            amount: 3000 as Cents,
            memberIds: ['ana', 'extra'],
          },
        })
        const [saved, deleted] = await Promise.all([
          save(pool, e),
          deleteMember(pool, 'h1', 'extra', 1),
        ])
        const hasExpense = (await rowOf(client, 'expenses', 'x1')) !== undefined
        const hasMember =
          (await rowOf(client, 'members', 'extra')) !== undefined
        expect(hasExpense && !hasMember).toBe(false)
        if (saved.ok) {
          expect(deleted).toEqual({
            ok: false,
            code: 'member_in_use',
            reason: 'referenced',
          })
          expect(hasMember).toBe(true)
        } else {
          expect(saved).toEqual({ ok: false, code: 'missing_reference' })
          expect(deleted).toEqual({ ok: true })
        }
      })
    }
  })

  it('a save waits for a FOR UPDATE holder of the household, then completes', () =>
    migrated(async (pool, client, schema) => {
      const other = await withHolder(schema)
      await other.query('BEGIN')
      await other.query("SELECT id FROM households WHERE id = 'h1' FOR UPDATE")
      const pending = save(pool, expense('x1'))
      expect(await settledWithin(pending, 200)).toBe(false)
      await other.query('COMMIT')
      other.release()
      expect(await pending).toMatchObject({ ok: true })
      expect(await rowOf(client, 'expenses', 'x1')).toBeDefined()
    }))
})
