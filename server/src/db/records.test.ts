import { describe, expect, it } from 'vitest'
import { migrate, STEPS } from './migrate.ts'
import {
  EXPENSE_INSERT,
  MEMBER_INSERT,
  SETTLEMENT_INSERT,
  EXPENSE_SELECT,
  HOUSEHOLD_SELECT,
  MEMBER_SELECT,
  SETTLEMENT_SELECT,
  RecordError,
  StoredRecordError,
  expenseFromRow,
  expenseToRow,
  isValidId,
  householdFromRow,
  householdToRow,
  memberFromRow,
  memberToRow,
  selectOne,
  settlementFromRow,
  settlementToRow,
} from './records.ts'
import {
  databaseAvailable,
  loadFixture,
  readFixture,
  withTestSchema,
} from './testDatabase.ts'

describe.skipIf(!databaseAvailable)('records against PostgreSQL', () => {
  for (const name of ['v1', 'v2'] as const) {
    it(`reads every ${name}.json record back equal, at rev 1`, () =>
      withTestSchema(async (client) => {
        await migrate(client, STEPS)
        const fixture = await loadFixture(client, name)
        const read = async <T>(
          select: string,
          from: (row: Record<string, unknown>) => { record: T; rev: number },
          id: string,
        ) => {
          const row = await selectOne(client, select, id)
          expect(row).not.toBeNull()
          return from(row as Record<string, unknown>)
        }
        for (const r of fixture.households) {
          const got = await read(HOUSEHOLD_SELECT, householdFromRow, r.id)
          expect(got).toEqual({ record: r, rev: 1 })
        }
        for (const r of fixture.members) {
          const got = await read(MEMBER_SELECT, memberFromRow, r.id)
          expect(got).toEqual({ record: r, rev: 1 })
        }
        for (const r of fixture.expenses) {
          const got = await read(EXPENSE_SELECT, expenseFromRow, r.id)
          expect(got).toEqual({ record: r, rev: 1 })
        }
        for (const r of fixture.settlements) {
          const got = await read(SETTLEMENT_SELECT, settlementFromRow, r.id)
          expect(got).toEqual({ record: r, rev: 1 })
        }
      }))
  }

  it('stores optional fields as NULL and reads them back absent', () =>
    withTestSchema(async (client) => {
      await migrate(client, STEPS)
      await loadFixture(client, 'v2')
      const { rows } = await client.query(
        `SELECT
           (SELECT archived_at FROM households WHERE id = 'h1') AS archived,
           (SELECT left_on FROM members WHERE id = 'ana') AS left_on,
           (SELECT receipt FROM expenses WHERE id = 'e1') AS receipt,
           (SELECT receipt_key FROM expenses WHERE id = 'e1') AS receipt_key,
           (SELECT note FROM settlements WHERE id = 's1') AS note`,
      )
      expect(rows[0]).toEqual({
        archived: null,
        left_on: null,
        receipt: null,
        receipt_key: null,
        note: null,
      })
      const e1 = expenseFromRow(
        (await selectOne(client, EXPENSE_SELECT, 'e1')) as Record<
          string,
          unknown
        >,
      )
      expect('receipt' in e1.record).toBe(false)
      expect('receiptKey' in e1.record).toBe(false)
    }))

  it('keeps the split kinds the fixtures use', () => {
    const kinds = new Set(readFixture('v2').expenses.map((e) => e.split.kind))
    expect([...kinds].sort()).toEqual(['equal', 'itemised', 'percent'])
  })

  it('rejects what the constraints forbid', () =>
    withTestSchema(async (client) => {
      await migrate(client, STEPS)
      const fixture = await loadFixture(client, 'v2')
      const member = fixture.members[0]!
      const expense = fixture.expenses[0]!
      const settlement = fixture.settlements[0]!
      const orphan = { householdId: 'nope' }
      const insertMember = (m: typeof member, rev: number) =>
        client.query(MEMBER_INSERT, memberToRow(m, rev))
      await expect(
        insertMember({ ...member, id: 'x1', ...orphan }, 1),
      ).rejects.toThrow(/foreign key/)
      await expect(
        client.query(
          EXPENSE_INSERT,
          expenseToRow({ ...expense, id: 'x2', ...orphan }, 1),
        ),
      ).rejects.toThrow(/foreign key/)
      await expect(
        client.query(
          SETTLEMENT_INSERT,
          settlementToRow({ ...settlement, id: 'x3', ...orphan }, 1),
        ),
      ).rejects.toThrow(/foreign key/)
      await expect(insertMember({ ...member, id: 'x4' }, 0)).rejects.toThrow(
        /rev/,
      )
      await expect(insertMember(member, 1)).rejects.toThrow(/duplicate key/)
    }))

  it("deletes a household's records with it, and no other household's", () =>
    withTestSchema(async (client) => {
      await migrate(client, STEPS)
      await loadFixture(client, 'v2')
      await client.query(`DELETE FROM households WHERE id = 'h1'`)
      const count = async (table: string, household: string) =>
        (
          await client.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM ${table} WHERE household_id = $1`,
            [household],
          )
        ).rows[0]?.n
      for (const table of ['members', 'expenses', 'settlements']) {
        expect(await count(table, 'h1')).toBe(0)
      }
      expect(await count('members', 'h2')).toBe(1)
    }))

  it('throws StoredRecordError for a stored row the readers reject', () =>
    withTestSchema(async (client) => {
      await migrate(client, STEPS)
      await loadFixture(client, 'v2')
      const row = async () =>
        (await selectOne(client, MEMBER_SELECT, 'ana')) as Record<
          string,
          unknown
        >
      expect(memberFromRow(await row()).rev).toBe(1)
      await client.query(`UPDATE members SET v = 2 WHERE id = 'ana'`)
      const bad = await row()
      expect(() => memberFromRow(bad)).toThrow(StoredRecordError)
      await client.query(`UPDATE members SET v = 1, name = '' WHERE id = 'ana'`)
      const empty = await row()
      expect(() => memberFromRow(empty)).toThrow(StoredRecordError)
    }))
})

describe('the row mapping without a database', () => {
  const household = readFixture('v1').households[0]!

  it('refuses a timestamp that is not toISOString text', () => {
    expect(() =>
      householdToRow({ ...household, createdAt: '2026-10-01T10:00:00Z' }, 1),
    ).toThrow(RecordError)
    expect(() =>
      householdToRow({ ...household, updatedAt: 'yesterday' }, 1),
    ).toThrow(RecordError)
    expect(() =>
      householdToRow({ ...household, archivedAt: '2026-10-01' }, 1),
    ).toThrow(RecordError)
  })

  it('throws StoredRecordError for a bad row', () => {
    const good = {
      v: 1,
      rev: 1,
      id: 'h1',
      name: 'Home',
      created_at: '2026-10-01T10:00:00.000Z',
      updated_at: '2026-10-01T10:00:00.000Z',
      archived_at: null,
    }
    expect(householdFromRow(good).rev).toBe(1)
    expect(() => householdFromRow({ ...good, v: 2 })).toThrow(StoredRecordError)
    expect(() => householdFromRow({ ...good, name: null })).toThrow(
      StoredRecordError,
    )
    expect(() => householdFromRow({ ...good, name: '   ' })).toThrow(
      StoredRecordError,
    )
    expect(() => householdFromRow({ ...good, rev: null })).toThrow(
      StoredRecordError,
    )
    const fixture = readFixture('v1')
    expect(settlementToRow).toBeTypeOf('function')
    expect(expenseToRow(fixture.expenses[0]!, 1)).toHaveLength(13)
  })
})

describe('the canonical timestamp check at the row boundary', () => {
  const fixture = readFixture('v2')
  const bad = [
    'infinity',
    '-infinity',
    'yesterday',
    '2026-03-01T10:00:00Z',
    '2026-03-01',
  ]
  const household = fixture.households[0]!
  const expense = fixture.expenses[0]!
  const settlement = fixture.settlements[0]!
  const rowOf = {
    household: () =>
      ({
        v: household.v,
        rev: 1,
        id: household.id,
        name: household.name,
        created_at: household.createdAt,
        updated_at: household.updatedAt,
        archived_at: household.archivedAt ?? null,
      }) as Record<string, unknown>,
    expense: () => {
      const [
        id,
        v,
        ,
        householdId,
        description,
        date,
        category,
        payerId,
        split,
        receipt,
        receiptKey,
        createdAt,
        updatedAt,
      ] = expenseToRow(expense, 1)
      return {
        id,
        v,
        rev: 1,
        household_id: householdId,
        description,
        date,
        category,
        payer_id: payerId,
        split: JSON.parse(split as string) as unknown,
        receipt:
          receipt === null ? null : (JSON.parse(receipt as string) as unknown),
        receipt_key: receiptKey,
        created_at: createdAt,
        updated_at: updatedAt,
      } as Record<string, unknown>
    },
    settlement: () => {
      const [
        id,
        v,
        ,
        householdId,
        fromId,
        toId,
        amount,
        date,
        note,
        createdAt,
        updatedAt,
      ] = settlementToRow(settlement, 1)
      return {
        id,
        v,
        rev: 1,
        household_id: householdId,
        from_id: fromId,
        to_id: toId,
        amount,
        date,
        note,
        created_at: createdAt,
        updated_at: updatedAt,
      } as Record<string, unknown>
    },
  }

  it('maps a valid row, with and without archived_at', () => {
    expect(householdFromRow(rowOf.household()).rev).toBe(1)
    expect(
      householdFromRow({
        ...rowOf.household(),
        archived_at: '2026-09-01T10:00:00.000Z',
      }).rev,
    ).toBe(1)
    expect(expenseFromRow(rowOf.expense()).record).toEqual(expense)
    expect(settlementFromRow(rowOf.settlement()).record).toEqual(settlement)
  })

  it.each(bad)('refuses %s in every timestamp column', (value) => {
    for (const column of ['created_at', 'updated_at', 'archived_at']) {
      expect(() =>
        householdFromRow({ ...rowOf.household(), [column]: value }),
      ).toThrow(StoredRecordError)
    }
    for (const column of ['created_at', 'updated_at']) {
      expect(() =>
        expenseFromRow({ ...rowOf.expense(), [column]: value }),
      ).toThrow(StoredRecordError)
      expect(() =>
        settlementFromRow({ ...rowOf.settlement(), [column]: value }),
      ).toThrow(StoredRecordError)
    }
  })
})

describe('timestamps PostgreSQL cannot store, on the write side', () => {
  const fixture = readFixture('v2')
  const household = fixture.households[0]!
  const expense = fixture.expenses[0]!
  const settlement = fixture.settlements[0]!
  const unstorable = [
    '0000-01-01T00:00:00.000Z',
    '-000001-01-01T00:00:00.000Z',
    '+010000-01-01T00:00:00.000Z',
  ]

  it.each(unstorable)('refuses %s in every write-side mapper', (value) => {
    for (const field of ['createdAt', 'updatedAt', 'archivedAt'] as const) {
      expect(() => householdToRow({ ...household, [field]: value }, 1)).toThrow(
        RecordError,
      )
    }
    for (const field of ['createdAt', 'updatedAt'] as const) {
      expect(() => expenseToRow({ ...expense, [field]: value }, 1)).toThrow(
        RecordError,
      )
      expect(() =>
        settlementToRow({ ...settlement, [field]: value }, 1),
      ).toThrow(RecordError)
    }
  })

  it('still accepts the first storable instant', () => {
    const first = '0001-01-01T00:00:00.000Z'
    expect(() =>
      householdToRow({ ...household, createdAt: first, updatedAt: first }, 1),
    ).not.toThrow()
  })
})

describe('the U+0000 check and the id rule', () => {
  const fixture = readFixture('v2')
  const NUL = 'a\u0000b'
  const household = fixture.households[0]!
  const member = fixture.members[0]!
  const expense = fixture.expenses[0]!
  const settlement = fixture.settlements[1]!

  it('maps the fixture records as before', () => {
    expect(householdToRow(household, 1)[3]).toBe(household.name)
    expect(memberToRow(member, 1)[4]).toBe(member.name)
    expect(expenseToRow(expense, 1)[4]).toBe(expense.description)
    expect(settlementToRow(settlement, 1)[8]).toBe(settlement.note)
  })

  it('refuses U+0000 in every field that can hold text', () => {
    expect(() => householdToRow({ ...household, name: NUL }, 1)).toThrow(
      RecordError,
    )
    expect(() => memberToRow({ ...member, name: NUL }, 1)).toThrow(RecordError)
    expect(() => memberToRow({ ...member, id: NUL }, 1)).toThrow(RecordError)
    expect(() => expenseToRow({ ...expense, description: NUL }, 1)).toThrow(
      RecordError,
    )
    expect(() => expenseToRow({ ...expense, receiptKey: NUL }, 1)).toThrow(
      RecordError,
    )
    expect(() =>
      expenseToRow({ ...expense, receipt: { merchant: NUL } }, 1),
    ).toThrow(RecordError)
    const split = expense.split
    expect(() =>
      expenseToRow(
        {
          ...expense,
          split: { ...split, memberIds: [NUL] } as typeof split,
        },
        1,
      ),
    ).toThrow(RecordError)
    expect(() => settlementToRow({ ...settlement, note: NUL }, 1)).toThrow(
      RecordError,
    )
  })

  it('does not mistake a backslash and the digits for U+0000', () => {
    expect(() =>
      householdToRow({ ...household, name: 'a\\u0000b' }, 1),
    ).not.toThrow()
  })

  it('accepts ids of 1 to 64 safe characters only', () => {
    for (const id of [
      '2f1c9a52-0b1e-4f77-9a53-6f0f6a4d5b11',
      'ana',
      'h_1',
      'x'.repeat(64),
    ]) {
      expect(isValidId(id)).toBe(true)
    }
    for (const id of ['', 'x'.repeat(65), 'a/b', 'a b', 'a\u0000', 5, null]) {
      expect(isValidId(id)).toBe(false)
    }
  })
})
