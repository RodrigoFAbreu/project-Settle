import type pg from 'pg'
import { describe, expect, it } from 'vitest'
import type { Household, Member } from '../../../shared/src/household.ts'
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
  addMember,
  createHousehold,
  deleteMember,
  replaceHousehold,
  replaceMember,
} from './writes.ts'
import { getHousehold, listMembers } from './reads.ts'
import {
  EXPENSE_INSERT,
  expenseToRow,
  settlementToRow,
  SETTLEMENT_INSERT,
} from './records.ts'
import { readFixture } from './testDatabase.ts'
import { readHousehold } from '../../../shared/src/records.ts'

const T0 = '2026-11-01T10:00:00.000Z'
const T1 = '2026-11-02T10:00:00.000Z'

const household = (id: string, over: Partial<Household> = {}): Household => ({
  v: 1,
  id,
  name: `House ${id}`,
  createdAt: T0,
  updatedAt: T0,
  ...over,
})

const member = (
  id: string,
  householdId: string,
  over: Partial<Member> = {},
): Member => ({
  v: 1,
  id,
  householdId,
  name: `Person ${id}`,
  position: 0,
  joinedOn: '2026-01-01',
  ...over,
})

/** A member body to add: no `position`. */
const body = (id: string, householdId: string, over: object = {}) => {
  const { position: _position, ...rest } = member(id, householdId)
  void _position
  return { ...rest, ...over }
}

async function migrated(
  run: (pool: pg.Pool, client: pg.Client, schema: string) => Promise<void>,
  fixture: 'v2' | null = null,
) {
  await withTestPool(async (pool, client, schema) => {
    await migrate(client, STEPS)
    if (fixture !== null) await loadFixture(client, fixture)
    await run(pool, client, schema)
  })
}

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Resolves to 'pending' if `promise` has not settled after `ms`. */
async function settledWithin(promise: Promise<unknown>, ms: number) {
  let done = false
  void promise.then(
    () => (done = true),
    () => (done = true),
  )
  await tick(ms)
  return done
}

const rowOf = async (
  client: pg.Client,
  table: string,
  id: string,
): Promise<Record<string, unknown> | undefined> =>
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

/** Makes a stored household row fail the shared reader (an empty name). */
const corruptHousehold = (client: pg.Client, id: string) =>
  client.query("UPDATE households SET name = '' WHERE id = $1", [id])

describe.skipIf(!databaseAvailable)('household writes', () => {
  it('creates a household with its members at rev 1', () =>
    migrated(async (pool, client) => {
      const h = household('a1')
      const ms = [member('m1', 'a1'), member('m2', 'a1', { position: 1 })]
      const result = await createHousehold(pool, 'a1', h, ms)
      expect(result).toEqual({ ok: true, stored: { record: h, rev: 1 } })
      const row = await rowOf(client, 'households', 'a1')
      expect(
        readHousehold(await getHousehold(pool, 'a1').then((s) => s?.record)),
      ).toEqual(h)
      expect(row?.rev).toBe(1)
      expect(
        (await listMembers(pool, 'a1')).items.map((m) => m.record),
      ).toEqual(ms)
    }))

  it('answers a second create with already_exists and the sent household', () =>
    migrated(async (pool) => {
      const h = household('a1')
      await createHousehold(pool, 'a1', h, [member('m1', 'a1')])
      const again = await createHousehold(pool, 'a1', h, [member('m1', 'a1')])
      expect(again).toEqual({
        ok: false,
        code: 'already_exists',
        current: { record: h, rev: 1 },
      })
    }))

  it('writes nothing when a later member fails', () =>
    migrated(async (pool, client) => {
      await createHousehold(pool, 'other', household('other'), [
        member('taken', 'other'),
      ])
      const dup = await createHousehold(pool, 'a1', household('a1'), [
        member('m1', 'a1'),
        member('m1', 'a1', { position: 1 }),
      ])
      expect(dup).toMatchObject({ ok: false, code: 'id_in_use' })
      const taken = await createHousehold(pool, 'a2', household('a2'), [
        member('m1', 'a2'),
        member('taken', 'a2', { position: 1 }),
      ])
      expect(taken).toMatchObject({ ok: false, code: 'id_in_use' })
      expect(await rowOf(client, 'households', 'a1')).toBeUndefined()
      expect(await rowOf(client, 'households', 'a2')).toBeUndefined()
      expect(await count(client, 'members')).toBe(1)
    }))

  it('refuses a position outside the integer column and writes nothing', () =>
    migrated(async (pool, client) => {
      for (const position of [2147483648, -2147483649]) {
        expect(
          await createHousehold(pool, 'a1', household('a1'), [
            member('m1', 'a1'),
            member('m2', 'a1', { position }),
          ]),
        ).toMatchObject({ ok: false, code: 'invalid_record' })
      }
      expect(await count(client, 'households')).toBe(0)
      expect(await count(client, 'members')).toBe(0)
      // The largest position the column holds is accepted.
      expect(
        await createHousehold(pool, 'a1', household('a1'), [
          member('m1', 'a1', { position: 2147483647 }),
        ]),
      ).toMatchObject({ ok: true })
    }))

  it('refuses a member add whose next position would overflow', () =>
    migrated(async (pool, client) => {
      await createHousehold(pool, 'a1', household('a1'), [
        member('m1', 'a1', { position: 2147483647 }),
      ])
      expect(await addMember(pool, 'a1', 'm2', body('m2', 'a1'))).toMatchObject(
        {
          ok: false,
          code: 'member_limit',
        },
      )
      expect(await count(client, 'members')).toBe(1)
    }))

  it('refuses more than 20 members and a member of another household', async () => {
    await migrated(async (pool, client) => {
      const many = Array.from({ length: 21 }, (_, i) =>
        member(`m${i}`, 'a1', { position: i }),
      )
      expect(
        await createHousehold(pool, 'a1', household('a1'), many),
      ).toMatchObject({
        ok: false,
        code: 'member_limit',
      })
      expect(
        await createHousehold(pool, 'a1', household('a1'), [
          member('m1', 'zzz'),
        ]),
      ).toMatchObject({ ok: false, code: 'id_mismatch' })
      expect(
        await createHousehold(pool, 'a1', household('zzz'), []),
      ).toMatchObject({ ok: false, code: 'id_mismatch' })
      expect(await count(client, 'households')).toBe(0)
    })
  })

  it('refuses a body that does not read, a bad id and a U+0000', () =>
    migrated(async (pool) => {
      expect(await createHousehold(pool, 'a1', { nope: 1 }, [])).toMatchObject({
        code: 'invalid_record',
      })
      expect(
        await createHousehold(pool, 'a1', household('a1'), 'x'),
      ).toMatchObject({
        code: 'invalid_record',
      })
      expect(
        await createHousehold(pool, 'a b', household('a b'), []),
      ).toMatchObject({
        code: 'invalid_id',
      })
      expect(
        await createHousehold(
          pool,
          'a1',
          household('a1', { name: 'a\u0000b' }),
          [],
        ),
      ).toMatchObject({ code: 'invalid_record' })
      expect(
        await createHousehold(
          pool,
          'a1',
          household('a1', { createdAt: '2026-11-01T10:00:00Z' }),
          [],
        ),
      ).toMatchObject({ code: 'invalid_record' })
    }))

  it('renames, archives and restores, bumping rev by one each time', () =>
    migrated(async (pool) => {
      const h = household('a1')
      await createHousehold(pool, 'a1', h, [])
      const renamed = { ...h, name: 'New name', updatedAt: T1 }
      expect(await replaceHousehold(pool, 'a1', renamed, 1)).toEqual({
        ok: true,
        stored: { record: renamed, rev: 2 },
      })
      const archived = { ...renamed, archivedAt: T1 }
      expect(await replaceHousehold(pool, 'a1', archived, 2)).toEqual({
        ok: true,
        stored: { record: archived, rev: 3 },
      })
      expect(await replaceHousehold(pool, 'a1', renamed, 3)).toEqual({
        ok: true,
        stored: { record: renamed, rev: 4 },
      })
    }))

  it('answers a stale rev with the current record and changes nothing', () =>
    migrated(async (pool, client) => {
      const h = household('a1')
      await createHousehold(pool, 'a1', h, [])
      const next = { ...h, name: 'Second', updatedAt: T1 }
      await replaceHousehold(pool, 'a1', next, 1)
      const before = await rowOf(client, 'households', 'a1')
      const stale = await replaceHousehold(
        pool,
        'a1',
        { ...h, name: 'Third' },
        1,
      )
      expect(stale).toEqual({
        ok: false,
        code: 'version_conflict',
        current: { record: next, rev: 2 },
      })
      expect(await rowOf(client, 'households', 'a1')).toEqual(before)
      // Repeating a successful replace with the old rev: current is what was sent.
      const repeat = await replaceHousehold(pool, 'a1', next, 1)
      expect(repeat).toMatchObject({ code: 'version_conflict' })
      expect((repeat as { current: unknown }).current).toEqual({
        record: next,
        rev: 2,
      })
    }))

  it('refuses immutable and mismatched fields', () =>
    migrated(async (pool) => {
      const h = household('a1')
      await createHousehold(pool, 'a1', h, [])
      expect(
        await replaceHousehold(pool, 'a1', { ...h, createdAt: T1 }, 1),
      ).toMatchObject({ code: 'immutable_field' })
      expect(
        await replaceHousehold(pool, 'a1', { ...h, v: 2 }, 1),
      ).toMatchObject({ code: 'invalid_record' })
      expect(
        await replaceHousehold(pool, 'a1', household('zzz'), 1),
      ).toMatchObject({ code: 'id_mismatch' })
      expect(
        await replaceHousehold(pool, 'nope', household('nope'), 1),
      ).toMatchObject({ code: 'household_not_found' })
    }))

  it('never rewrites a row that does not read', () =>
    migrated(async (pool, client) => {
      await createHousehold(pool, 'a1', household('a1'), [])
      await corruptHousehold(client, 'a1')
      const before = await rowOf(client, 'households', 'a1')
      expect(
        await replaceHousehold(pool, 'a1', household('a1'), 1),
      ).toMatchObject({
        ok: false,
        code: 'household_not_found',
      })
      const create = await createHousehold(pool, 'a1', household('a1'), [])
      expect(create).toEqual({ ok: false, code: 'id_in_use' })
      expect(await rowOf(client, 'households', 'a1')).toEqual(before)
    }))
})

describe.skipIf(!databaseAvailable)('member writes', () => {
  const setup = async (pool: pg.Pool, id = 'a1') =>
    createHousehold(pool, id, household(id), [])

  it('assigns positions 0, 1, 2 and the first after a gap', () =>
    migrated(async (pool, client) => {
      await setup(pool)
      for (const [i, id] of ['m0', 'm1', 'm2'].entries()) {
        const added = await addMember(pool, 'a1', id, body(id, 'a1'))
        expect(added).toMatchObject({ ok: true, stored: { rev: 1 } })
        expect((added as { stored: { record: Member } }).stored.record).toEqual(
          member(id, 'a1', { position: i }),
        )
      }
      await client.query("UPDATE members SET position = 9 WHERE id = 'm2'")
      const next = await addMember(pool, 'a1', 'm3', body('m3', 'a1'))
      expect(next).toMatchObject({
        ok: true,
        stored: { record: { position: 10 } },
      })
    }))

  it('keeps 20 active members a day and 50 rows, readable or not', () =>
    migrated(async (pool, client) => {
      await setup(pool)
      for (let i = 0; i < 20; i++) {
        await addMember(pool, 'a1', `m${i}`, body(`m${i}`, 'a1'))
      }
      expect(await addMember(pool, 'a1', 'x', body('x', 'a1'))).toMatchObject({
        code: 'member_limit',
      })
      // A member whose membership does not overlap fits.
      await client.query("UPDATE members SET left_on = '2026-06-30'")
      const later = await addMember(
        pool,
        'a1',
        'late',
        body('late', 'a1', { joinedOn: '2026-07-01' }),
      )
      expect(later).toMatchObject({ ok: true })
      for (let i = 21; i < 50; i++) {
        const day = `2027-03-${String(i - 20).padStart(2, '0')}`
        const r = await addMember(
          pool,
          'a1',
          `m${i}`,
          body(`m${i}`, 'a1', { joinedOn: day, leftOn: day }),
        )
        expect(r).toMatchObject({ ok: true })
      }
      await client.query("UPDATE members SET name = '' WHERE id = 'm3'")
      expect(
        await addMember(
          pool,
          'a1',
          'over',
          body('over', 'a1', { joinedOn: '2030-01-01' }),
        ),
      ).toMatchObject({ code: 'member_limit' })
      expect(await count(client, 'members')).toBe(50)
    }))

  it("refuses an unknown household, another household's id and a position", () =>
    migrated(async (pool) => {
      await setup(pool)
      await setup(pool, 'a2')
      expect(
        await addMember(pool, 'zzz', 'm1', body('m1', 'zzz')),
      ).toMatchObject({
        code: 'household_not_found',
      })
      await addMember(pool, 'a2', 'm1', body('m1', 'a2'))
      expect(await addMember(pool, 'a1', 'm1', body('m1', 'a1'))).toMatchObject(
        {
          ok: false,
          code: 'id_in_use',
        },
      )
      expect(
        await addMember(pool, 'a1', 'm2', member('m2', 'a1', { position: 3 })),
      ).toMatchObject({ code: 'invalid_record' })
      expect(await addMember(pool, 'a1', 'm2', body('m3', 'a1'))).toMatchObject(
        {
          code: 'id_mismatch',
        },
      )
      expect(
        await addMember(
          pool,
          'a1',
          'm2',
          body('m2', 'a1', { name: 'a\u0000' }),
        ),
      ).toMatchObject({ code: 'invalid_record' })
    }))

  it('answers a repeated add with already_exists, equal apart from position and v', () =>
    migrated(async (pool) => {
      await setup(pool)
      await addMember(pool, 'a1', 'm0', body('m0', 'a1'))
      const sent = body('m1', 'a1')
      await addMember(pool, 'a1', 'm1', sent)
      const again = await addMember(pool, 'a1', 'm1', sent)
      expect(again).toMatchObject({ ok: false, code: 'already_exists' })
      const { position, v, ...current } = (
        again as { current: { record: Member } }
      ).current.record
      const { v: sentV, ...rest } = sent as { v: number }
      expect(position).toBe(1)
      expect(v).toBe(1)
      expect(sentV).toBe(1)
      expect(current).toEqual(rest)
    }))

  it('renames, marks as left and restores a member', () =>
    migrated(async (pool) => {
      await setup(pool)
      await addMember(pool, 'a1', 'm1', body('m1', 'a1'))
      const m = member('m1', 'a1')
      const renamed = { ...m, name: 'Renamed' }
      expect(await replaceMember(pool, 'a1', 'm1', renamed, 1)).toEqual({
        ok: true,
        stored: { record: renamed, rev: 2 },
      })
      const left = { ...renamed, leftOn: '2026-05-01' }
      expect(await replaceMember(pool, 'a1', 'm1', left, 2)).toEqual({
        ok: true,
        stored: { record: left, rev: 3 },
      })
      expect(await replaceMember(pool, 'a1', 'm1', renamed, 3)).toEqual({
        ok: true,
        stored: { record: renamed, rev: 4 },
      })
    }))

  it('refuses a change of position, joinedOn, householdId or id', () =>
    migrated(async (pool) => {
      await setup(pool)
      await addMember(pool, 'a1', 'm1', body('m1', 'a1'))
      const m = member('m1', 'a1')
      for (const over of [{ position: 4 }, { joinedOn: '2026-02-02' }]) {
        expect(
          await replaceMember(pool, 'a1', 'm1', { ...m, ...over }, 1),
        ).toMatchObject({ code: 'immutable_field' })
      }
      for (const over of [{ householdId: 'a2' }, { id: 'm9' }]) {
        expect(
          await replaceMember(pool, 'a1', 'm1', { ...m, ...over }, 1),
        ).toMatchObject({ code: 'id_mismatch' })
      }
    }))

  it('keeps the limit when a left membership is lengthened', () =>
    migrated(async (pool) => {
      await setup(pool)
      for (let i = 0; i < 20; i++) {
        await addMember(pool, 'a1', `m${i}`, body(`m${i}`, 'a1'))
      }
      const left = member('m0', 'a1', { leftOn: '2026-03-01' })
      const r1 = await replaceMember(pool, 'a1', 'm0', left, 1)
      expect(r1).toMatchObject({ ok: true })
      const base = (r1 as { stored: { record: Member } }).stored.record
      // A 21st member who starts after m0 left: 20 active on every day.
      expect(
        await addMember(
          pool,
          'a1',
          'm20',
          body('m20', 'a1', { joinedOn: '2026-03-02' }),
        ),
      ).toMatchObject({ ok: true })
      // Making m0 active again would put 21 on one day.
      expect(
        await replaceMember(
          pool,
          'a1',
          'm0',
          { ...base, leftOn: undefined },
          2,
        ),
      ).toMatchObject({ code: 'member_limit' })
      expect(
        await replaceMember(
          pool,
          'a1',
          'm0',
          { ...base, leftOn: '2026-04-01' },
          2,
        ),
      ).toMatchObject({ code: 'member_limit' })
      expect(
        await replaceMember(
          pool,
          'a1',
          'm0',
          { ...base, leftOn: '2026-02-01' },
          2,
        ),
      ).toMatchObject({ ok: true })
    }))

  it('answers a stale rev and a member of another household', () =>
    migrated(async (pool) => {
      await setup(pool)
      await setup(pool, 'a2')
      await addMember(pool, 'a1', 'm1', body('m1', 'a1'))
      const m = member('m1', 'a1')
      const stale = await replaceMember(pool, 'a1', 'm1', m, 7)
      expect(stale).toEqual({
        ok: false,
        code: 'version_conflict',
        current: { record: m, rev: 1 },
      })
      expect(
        await replaceMember(pool, 'a2', 'm1', member('m1', 'a2'), 1),
      ).toMatchObject({ code: 'member_not_found' })
      expect(await deleteMember(pool, 'a2', 'm1', 1)).toMatchObject({
        code: 'member_not_found',
      })
      expect(await deleteMember(pool, 'a1', 'm1', 7)).toMatchObject({
        code: 'version_conflict',
      })
    }))

  it('replaces and deletes in a household whose own row does not read', () =>
    migrated(async (pool, client) => {
      await setup(pool)
      await addMember(pool, 'a1', 'm1', body('m1', 'a1'))
      await addMember(pool, 'a1', 'm2', body('m2', 'a1'))
      await corruptHousehold(client, 'a1')
      const m = member('m1', 'a1', { name: 'Still works' })
      expect(await replaceMember(pool, 'a1', 'm1', m, 1)).toMatchObject({
        ok: true,
      })
      expect(await deleteMember(pool, 'a1', 'm2', 1)).toEqual({ ok: true })
    }))
})

describe.skipIf(!databaseAvailable)('deleteMember against the fixture', () => {
  const withFixture = (
    run: (pool: pg.Pool, client: pg.Client) => Promise<void>,
  ) => migrated((pool, client) => run(pool, client), 'v2')

  it('deletes a member nothing names', () =>
    withFixture(async (pool, client) => {
      await addMember(pool, 'h1', 'extra', body('extra', 'h1'))
      expect(await deleteMember(pool, 'h1', 'extra', 1)).toEqual({ ok: true })
      expect(await rowOf(client, 'members', 'extra')).toBeUndefined()
    }))

  it('refuses a member an expense names, or a payment names', () =>
    withFixture(async (pool, client) => {
      // e1 names marta, e2 joao, e3 ana; s1 ana to marta; s2 joao to ana.
      for (const id of ['marta', 'joao', 'ana']) {
        expect(await deleteMember(pool, 'h1', id, 1)).toEqual({
          ok: false,
          code: 'member_in_use',
          reason: 'referenced',
        })
      }
      await client.query('DELETE FROM expenses')
      // Payer and payee of a payment.
      expect(await deleteMember(pool, 'h1', 'ana', 1)).toMatchObject({
        reason: 'referenced',
      })
      expect(await deleteMember(pool, 'h1', 'marta', 1)).toMatchObject({
        reason: 'referenced',
      })
      expect(await count(client, 'members')).toBe(4)
    }))

  it('refuses with unreadable when one that does not read might name them, and referenced wins', () =>
    withFixture(async (pool, client) => {
      await addMember(pool, 'h1', 'extra', body('extra', 'h1'))
      await client.query("UPDATE settlements SET amount = -1 WHERE id = 's1'")
      expect(await deleteMember(pool, 'h1', 'extra', 1)).toEqual({
        ok: false,
        code: 'member_in_use',
        reason: 'unreadable',
      })
      await client.query("UPDATE expenses SET description = '' WHERE id = 'e1'")
      expect(await deleteMember(pool, 'h1', 'joao', 1)).toMatchObject({
        reason: 'referenced',
      })
      expect(await count(client, 'members')).toBe(5)
    }))

  it("is not blocked by another household's expense or payment", () =>
    withFixture(async (pool, client) => {
      await addMember(pool, 'h1', 'twin', body('twin', 'h1'))
      const fixture = readFixture('v2')
      const e = {
        ...fixture.expenses[0]!,
        id: 'x1',
        householdId: 'h2',
        payerId: 'twin',
      }
      const s = {
        ...fixture.settlements[0]!,
        id: 'sx',
        householdId: 'h2',
        fromId: 'twin',
      }
      await client.query(EXPENSE_INSERT, expenseToRow(e, 1))
      await client.query(SETTLEMENT_INSERT, settlementToRow(s, 1))
      expect(await deleteMember(pool, 'h1', 'twin', 1)).toEqual({ ok: true })
    }))
})

describe.skipIf(!databaseAvailable)('concurrency', () => {
  it('ten concurrent adds take positions 0 to 9, each once', () =>
    migrated(async (pool) => {
      await createHousehold(pool, 'a1', household('a1'), [])
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          addMember(pool, 'a1', `m${i}`, body(`m${i}`, 'a1')),
        ),
      )
      expect(results.every((r) => r.ok)).toBe(true)
      const positions = (await listMembers(pool, 'a1')).items
        .map((m) => m.record.position)
        .sort((a, b) => a - b)
      expect(positions).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    }))

  it('two replaces with the same rev give one ok and one conflict', () =>
    migrated(async (pool, client) => {
      const h = household('a1')
      await createHousehold(pool, 'a1', h, [])
      const a = { ...h, name: 'A', updatedAt: T1 }
      const b = { ...h, name: 'B', updatedAt: T1 }
      const [ra, rb] = await Promise.all([
        replaceHousehold(pool, 'a1', a, 1),
        replaceHousehold(pool, 'a1', b, 1),
      ])
      const winner = ra.ok ? a : b
      const loser = ra.ok ? rb : ra
      expect([ra.ok, rb.ok].sort()).toEqual([false, true])
      expect(loser).toEqual({
        ok: false,
        code: 'version_conflict',
        current: { record: winner, rev: 2 },
      })
      expect((await rowOf(client, 'households', 'a1'))?.rev).toBe(2)
    }))

  it('two identical creates give one ok and one already_exists with the winner', async () => {
    for (let round = 0; round < 8; round++) {
      await migrated(async (pool, client) => {
        const h = household('a1')
        const [r1, r2] = await Promise.all([
          createHousehold(pool, 'a1', h, [member('m1', 'a1')]),
          createHousehold(pool, 'a1', h, [member('m1', 'a1')]),
        ])
        expect([r1.ok, r2.ok].sort()).toEqual([false, true])
        const loser = r1.ok ? r2 : r1
        expect(loser).toEqual({
          ok: false,
          code: 'already_exists',
          current: { record: h, rev: 1 },
        })
        expect(await count(client, 'households')).toBe(1)
      })
    }
  })

  it('a concurrent create against a row that does not read is id_in_use', () =>
    migrated(async (pool, client) => {
      await createHousehold(pool, 'a1', household('a1'), [])
      await corruptHousehold(client, 'a1')
      const results = await Promise.all([
        createHousehold(pool, 'a1', household('a1'), []),
        createHousehold(pool, 'a1', household('a1'), []),
      ])
      expect(results).toEqual([
        { ok: false, code: 'id_in_use' },
        { ok: false, code: 'id_in_use' },
      ])
    }))

  it('a member delete waits for a FOR SHARE holder, then sees its expense', () =>
    migrated(async (pool, _client, schema) => {
      const open = () => withHolder(schema)
      await addMember(pool, 'h1', 'extra', body('extra', 'h1'))
      const e = {
        ...readFixture('v2').expenses[0]!,
        id: 'x1',
        payerId: 'extra',
      }

      const holder = await open()
      await holder.query('BEGIN')
      await holder.query("SELECT id FROM households WHERE id = 'h1' FOR SHARE")
      await holder.query(EXPENSE_INSERT, expenseToRow(e, 1))
      const pending = deleteMember(pool, 'h1', 'extra', 1)
      expect(await settledWithin(pending, 200)).toBe(false)
      await holder.query('COMMIT')
      holder.release()
      expect(await pending).toEqual({
        ok: false,
        code: 'member_in_use',
        reason: 'referenced',
      })

      // The same with a rollback: the delete goes through.
      await addMember(pool, 'h1', 'extra2', body('extra2', 'h1'))
      const holder2 = await open()
      await holder2.query('BEGIN')
      await holder2.query("SELECT id FROM households WHERE id = 'h1' FOR SHARE")
      await holder2.query(
        EXPENSE_INSERT,
        expenseToRow({ ...e, id: 'x2', payerId: 'extra2' }, 1),
      )
      const pending2 = deleteMember(pool, 'h1', 'extra2', 1)
      expect(await settledWithin(pending2, 200)).toBe(false)
      await holder2.query('ROLLBACK')
      holder2.release()
      expect(await pending2).toEqual({ ok: true })
    }, 'v2'))

  it('an add waits for the household row lock and then completes', () =>
    migrated(async (pool, client, schema) => {
      await createHousehold(pool, 'a1', household('a1'), [])
      const other = await withHolder(schema)
      await other.query('BEGIN')
      await other.query(
        "SELECT id FROM households WHERE id = 'a1' FOR NO KEY UPDATE",
      )
      const pending = addMember(pool, 'a1', 'm1', body('m1', 'a1'))
      expect(await settledWithin(pending, 200)).toBe(false)
      await other.query('COMMIT')
      other.release()
      expect(await pending).toMatchObject({ ok: true })
      expect(await count(client, 'members')).toBe(1)
    }))

  it('a failed write releases its connection, so the pool serves the next call', () =>
    withTestSchema(async (client, schema) => {
      await migrate(client, STEPS)
      const tiny = createPool(urlForSchema(schema), () => undefined)
      try {
        for (let i = 0; i < 12; i++) {
          // A duplicate member id after the household insert fails every time.
          const r = await createHousehold(tiny, `a${i}`, household(`a${i}`), [
            member('dup', `a${i}`),
            member('dup', `a${i}`, { position: 1 }),
          ])
          expect(r).toMatchObject({ code: 'id_in_use' })
        }
        expect(
          await createHousehold(tiny, 'ok', household('ok'), []),
        ).toMatchObject({
          ok: true,
        })
      } finally {
        await tiny.end()
      }
    }))
})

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
