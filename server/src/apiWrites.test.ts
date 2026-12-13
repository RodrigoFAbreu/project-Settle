import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type pg from 'pg'
import { afterEach, describe, expect, it } from 'vitest'
import { apiRoutes } from './api.ts'
import { writeRoutes } from './apiWrites.ts'
import { ledgerWriteRoutes } from './apiLedgerWrites.ts'
import { createHandler, healthRoute } from './handler.ts'
import { createLogger } from './log.ts'
import { migrate, STEPS } from './db/migrate.ts'
import { createPool } from './db/pool.ts'
import {
  EXPENSE_INSERT,
  SETTLEMENT_INSERT,
  expenseToRow,
  settlementToRow,
} from './db/records.ts'
import {
  databaseAvailable,
  readFixture,
  urlForSchema,
  withTestPool,
} from './db/testDatabase.ts'

interface Reply {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

interface Options {
  json?: unknown
  raw?: string | Buffer
  headers?: Record<string, string>
}

const MARKER = 'SECRET-MARKER-123'
const T0 = '2026-11-01T10:00:00.000Z'
const T1 = '2026-11-02T10:00:00.000Z'
const BASE = '/api/v1/households'

let open: Server[] = []
afterEach(async () => {
  await Promise.all(
    open.map(
      (s) =>
        new Promise<void>((resolve) => {
          s.closeAllConnections()
          s.close(() => resolve())
        }),
    ),
  )
  open = []
})

async function serve(pool: pg.Pool) {
  const lines: string[] = []
  const logger = createLogger((l) => lines.push(l))
  const server = createServer(
    createHandler({
      version: '9.9.9',
      logger,
      routes: [
        healthRoute('9.9.9'),
        ...apiRoutes(pool),
        ...writeRoutes(pool),
        ...ledgerWriteRoutes(pool),
      ],
    }),
  )
  open.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const send = (method: string, path: string, options: Options = {}) =>
    new Promise<Reply>((resolve, reject) => {
      const headers: Record<string, string> = { ...options.headers }
      let payload: string | Buffer | undefined = options.raw
      if (options.json !== undefined) {
        payload = JSON.stringify(options.json)
        headers['Content-Type'] ??= 'application/json'
      }
      const req = request(
        { host: '127.0.0.1', port, method, path, agent: false, headers },
        (res) => {
          let text = ''
          res.setEncoding('utf8')
          res.on('data', (c: string) => (text += c))
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: text,
            }),
          )
        },
      )
      req.on('error', reject)
      req.end(payload)
    })
  return { send, lines }
}

type Api = Awaited<ReturnType<typeof serve>>

async function withApi(
  body: (api: Api, client: pg.Client, pool: pg.Pool) => Promise<void>,
) {
  await withTestPool(async (pool, client) => {
    await migrate(client, STEPS)
    await body(await serve(pool), client, pool)
  })
}

const household = (id: string, over: object = {}) => ({
  v: 1,
  id,
  name: `House ${id}`,
  createdAt: T0,
  updatedAt: T0,
  ...over,
})

const member = (id: string, householdId: string, position = 0, over = {}) => ({
  v: 1,
  id,
  householdId,
  name: `Person ${id}`,
  position,
  joinedOn: '2026-01-01',
  ...over,
})

/** A member body to add: no `position`. */
const newMember = (id: string, householdId: string, over: object = {}) => {
  const { position: _position, ...rest } = member(id, householdId)
  void _position
  return { ...rest, ...over }
}

const NEW = { 'If-None-Match': '*' }
const match = (rev: number | string) => ({ 'If-Match': `"${rev}"` })
const json = (r: Reply) => JSON.parse(r.body) as Record<string, unknown>

function problem(r: Reply, status: number, code: string) {
  expect(r.status, r.body).toBe(status)
  expect(r.headers['content-type']).toBe('application/problem+json')
  expect(r.headers['cache-control']).toBe('no-store')
  expect(json(r)).toMatchObject({ type: 'about:blank', status, code })
}

const create = (api: Api, id: string, members = [member('m0', id, 0)]) =>
  api.send('PUT', `${BASE}/${id}`, {
    json: { household: household(id), members },
    headers: NEW,
  })

/** Every table, as text, to prove that a refusal changed nothing. */
async function snapshot(client: pg.Client): Promise<string> {
  const out: unknown[] = []
  for (const table of ['households', 'members', 'expenses', 'settlements']) {
    out.push((await client.query(`SELECT * FROM ${table} ORDER BY id`)).rows)
  }
  return JSON.stringify(out)
}

describe.skipIf(!databaseAvailable)('the /api/v1 writes', () => {
  it('answers each row of the URL table', () =>
    withApi(async (api, client) => {
      const { send } = api
      const made = await create(api, 'h1', [
        member('m0', 'h1', 0),
        member('m1', 'h1', 1),
      ])
      expect(made.status).toBe(201)
      expect(made.headers['content-type']).toBe('application/json')
      expect(made.headers['cache-control']).toBe('no-store')
      expect(made.headers.etag).toBe('"1"')
      expect(made.headers.location).toBe(`${BASE}/h1`)
      expect(json(made)).toEqual(household('h1'))
      const stored = await client.query(
        'SELECT id, rev FROM members ORDER BY id',
      )
      expect(stored.rows).toEqual([
        { id: 'm0', rev: 1 },
        { id: 'm1', rev: 1 },
      ])

      const renamed = household('h1', { name: 'Renamed', updatedAt: T1 })
      const replaced = await send('PUT', `${BASE}/h1`, {
        json: renamed,
        headers: match(1),
      })
      expect(replaced.status).toBe(200)
      expect(replaced.headers.etag).toBe('"2"')
      expect(replaced.headers.location).toBeUndefined()
      expect(replaced.headers['cache-control']).toBe('no-store')
      expect(json(replaced)).toEqual(renamed)
      const read = await send('GET', `${BASE}/h1`)
      expect(json(read)).toEqual(renamed)
      expect(read.headers.etag).toBe('"2"')

      const added = await send('PUT', `${BASE}/h1/members/m2`, {
        json: newMember('m2', 'h1'),
        headers: NEW,
      })
      expect(added.status).toBe(201)
      expect(added.headers.etag).toBe('"1"')
      expect(added.headers.location).toBe(`${BASE}/h1/members/m2`)
      expect(json(added)).toEqual(member('m2', 'h1', 2))

      const left = member('m2', 'h1', 2, { name: 'Left', leftOn: '2026-06-30' })
      const changed = await send('PUT', `${BASE}/h1/members/m2`, {
        json: left,
        headers: match(1),
      })
      expect(changed.status).toBe(200)
      expect(changed.headers.etag).toBe('"2"')
      expect(json(changed)).toEqual(left)

      const removed = await send('DELETE', `${BASE}/h1/members/m2`, {
        headers: match(2),
      })
      expect(removed.status).toBe(204)
      expect(removed.body).toBe('')
      expect(removed.headers['cache-control']).toBe('no-store')
      const rows = await client.query("SELECT id FROM members WHERE id = 'm2'")
      expect(rows.rows).toEqual([])
    }))

  it('requires exactly one usable precondition', () =>
    withApi(async (api, client) => {
      const { send } = api
      await create(api, 'h1')
      const before = await snapshot(client)
      const routes: [string, string, Options][] = [
        [
          'PUT',
          `${BASE}/h9`,
          { json: { household: household('h9'), members: [] } },
        ],
        ['PUT', `${BASE}/h1/members/m5`, { json: newMember('m5', 'h1') }],
        ['DELETE', `${BASE}/h1/members/m0`, {}],
      ]
      for (const [method, path, options] of routes) {
        problem(await send(method, path, options), 428, 'precondition_required')
      }
      const bad: Record<string, string>[] = [
        { 'If-Match': '*' },
        { 'If-Match': 'W/"1"' },
        { 'If-Match': '"1", "2"' },
        { 'If-Match': 'abc' },
        { 'If-Match': '1' },
        { 'If-Match': '"01"' },
        { 'If-Match': '"-1"' },
        { 'If-Match': '""' },
        { 'If-Match': '"99999999999999999999"' },
        { 'If-None-Match': '"1"' },
        { 'If-None-Match': '*, *' },
        { 'If-None-Match': 'W/*' },
        { 'If-Match': '"1"', 'If-None-Match': '*' },
      ]
      for (const headers of bad) {
        for (const [method, path, options] of routes) {
          const r = await send(method, path, { ...options, headers })
          expect(r.status, `${method} ${JSON.stringify(headers)}`).toBe(400)
          problem(r, 400, 'invalid_precondition')
        }
      }
      // A delete is never conditional on absence.
      problem(
        await send('DELETE', `${BASE}/h1/members/m0`, { headers: NEW }),
        400,
        'invalid_precondition',
      )
      expect(await snapshot(client)).toBe(before)
    }))

  it('answers an existing household with already_exists and a missing one with 404', () =>
    withApi(async (api, client) => {
      const { send } = api
      await create(api, 'h1')
      const again = await send('PUT', `${BASE}/h1`, {
        json: { household: household('h1'), members: [] },
        headers: NEW,
      })
      problem(again, 409, 'already_exists')
      expect(json(again).current).toEqual({ record: household('h1'), rev: 1 })
      const before = await snapshot(client)
      problem(
        await send('PUT', `${BASE}/nope`, {
          json: household('nope'),
          headers: match(1),
        }),
        404,
        'household_not_found',
      )
      problem(
        await send('PUT', `${BASE}/h1/members/nope`, {
          json: member('nope', 'h1'),
          headers: match(1),
        }),
        404,
        'member_not_found',
      )
      problem(
        await send('DELETE', `${BASE}/h1/members/nope`, { headers: match(1) }),
        404,
        'member_not_found',
      )
      expect(await snapshot(client)).toBe(before)
    }))

  it('answers a stale tag with the stored record and changes nothing', () =>
    withApi(async (api, client) => {
      const { send } = api
      await create(api, 'h1')
      const renamed = household('h1', { name: 'New', updatedAt: T1 })
      expect(
        (await send('PUT', `${BASE}/h1`, { json: renamed, headers: match(1) }))
          .status,
      ).toBe(200)
      const before = await snapshot(client)

      // The body differs from the stored row, so `current` can only be read
      // from the row.
      const stale = await send('PUT', `${BASE}/h1`, {
        json: household('h1', { name: 'Other', updatedAt: T0 }),
        headers: match(1),
      })
      problem(stale, 409, 'version_conflict')
      expect(json(stale).current).toEqual({ record: renamed, rev: 2 })

      const staleMember = await send('PUT', `${BASE}/h1/members/m0`, {
        json: member('m0', 'h1', 0, { name: 'Other' }),
        headers: match(7),
      })
      problem(staleMember, 409, 'version_conflict')
      expect(json(staleMember).current).toEqual({
        record: member('m0', 'h1'),
        rev: 1,
      })

      const staleDelete = await send('DELETE', `${BASE}/h1/members/m0`, {
        headers: match(2),
      })
      problem(staleDelete, 409, 'version_conflict')
      expect(await snapshot(client)).toBe(before)
      expect(
        (await client.query("SELECT id FROM members WHERE id = 'm0'")).rows,
      ).toHaveLength(1)
    }))

  it('treats a repeated request as already done, by what current holds', () =>
    withApi(async (api) => {
      const { send } = api
      const first = {
        household: household('h1'),
        members: [member('m0', 'h1')],
      }
      expect(
        (await send('PUT', `${BASE}/h1`, { json: first, headers: NEW })).status,
      ).toBe(201)
      const repeated = await send('PUT', `${BASE}/h1`, {
        json: first,
        headers: NEW,
      })
      problem(repeated, 409, 'already_exists')
      expect((json(repeated).current as { record: unknown }).record).toEqual(
        first.household,
      )

      const next = household('h1', { name: 'Next', updatedAt: T1 })
      expect(
        (await send('PUT', `${BASE}/h1`, { json: next, headers: match(1) }))
          .status,
      ).toBe(200)
      const again = await send('PUT', `${BASE}/h1`, {
        json: next,
        headers: match(1),
      })
      problem(again, 409, 'version_conflict')
      expect((json(again).current as { record: unknown }).record).toEqual(next)

      const sent = newMember('m1', 'h1')
      expect(
        (
          await send('PUT', `${BASE}/h1/members/m1`, {
            json: sent,
            headers: NEW,
          })
        ).status,
      ).toBe(201)
      const lost = await send('PUT', `${BASE}/h1/members/m1`, {
        json: sent,
        headers: NEW,
      })
      problem(lost, 409, 'already_exists')
      const { record } = json(lost).current as {
        record: Record<string, unknown>
      }
      const { position, ...rest } = record
      expect(position).toBe(1)
      expect(rest).toEqual(sent)
    }))

  it.each([
    [
      'a body of another type',
      'PUT',
      `${BASE}/h1`,
      { raw: '{}', headers: { 'Content-Type': 'text/plain', ...NEW } },
      415,
      'unsupported_media_type',
    ],
    [
      'a body that is not JSON',
      'PUT',
      `${BASE}/h1`,
      {
        raw: `{"household": ${MARKER}`,
        headers: { 'Content-Type': 'application/json', ...NEW },
      },
      400,
      'invalid_json',
    ],
    [
      'an array',
      'PUT',
      `${BASE}/h1`,
      { json: [household('h1')], headers: NEW },
      422,
      'invalid_record',
    ],
    [
      'an array for a replace',
      'PUT',
      `${BASE}/h1`,
      { json: [household('h1')], headers: match(1) },
      422,
      'invalid_record',
    ],
    [
      'a name that is empty',
      'PUT',
      `${BASE}/h1`,
      { json: household('h1', { name: '' }), headers: match(1) },
      422,
      'invalid_record',
    ],
    [
      'a name of 61 characters',
      'PUT',
      `${BASE}/h1`,
      { json: household('h1', { name: 'a'.repeat(61) }), headers: match(1) },
      422,
      'invalid_record',
    ],
    [
      'a name with surrounding spaces',
      'PUT',
      `${BASE}/h1`,
      { json: household('h1', { name: ' padded ' }), headers: match(1) },
      422,
      'invalid_record',
    ],
    [
      'a createdAt without milliseconds on create',
      'PUT',
      `${BASE}/h7`,
      {
        json: {
          household: household('h7', { createdAt: '2026-11-01T10:00:00Z' }),
          members: [],
        },
        headers: NEW,
      },
      422,
      'invalid_record',
    ],
    [
      'a createdAt without milliseconds on replace',
      'PUT',
      `${BASE}/h1`,
      {
        json: household('h1', { createdAt: '2026-11-01T10:00:00Z' }),
        headers: match(1),
      },
      422,
      'immutable_field',
    ],
    [
      'a name with U+0000',
      'PUT',
      `${BASE}/h1`,
      {
        json: household('h1', { name: `a\u0000${MARKER}` }),
        headers: match(1),
      },
      422,
      'invalid_record',
    ],
    [
      'a household with a name with U+0000 on create',
      'PUT',
      `${BASE}/h7`,
      {
        json: {
          household: household('h7', { name: `a\u0000${MARKER}` }),
          members: [],
        },
        headers: NEW,
      },
      422,
      'invalid_record',
    ],
    [
      'a mismatched id',
      'PUT',
      `${BASE}/h1`,
      { json: household('other'), headers: match(1) },
      422,
      'id_mismatch',
    ],
    [
      'a changed createdAt',
      'PUT',
      `${BASE}/h1`,
      { json: household('h1', { createdAt: T1 }), headers: match(1) },
      422,
      'immutable_field',
    ],
    [
      'a changed member position',
      'PUT',
      `${BASE}/h1/members/m0`,
      { json: member('m0', 'h1', 5), headers: match(1) },
      422,
      'immutable_field',
    ],
    [
      'a changed member joinedOn',
      'PUT',
      `${BASE}/h1/members/m0`,
      {
        json: member('m0', 'h1', 0, { joinedOn: '2026-02-02' }),
        headers: match(1),
      },
      422,
      'immutable_field',
    ],
    [
      'a member of another household',
      'PUT',
      `${BASE}/h1/members/m0`,
      { json: member('m0', 'h2'), headers: match(1) },
      422,
      'id_mismatch',
    ],
    [
      'a URL id with a space',
      'PUT',
      `${BASE}/a%20b`,
      { json: household('a b'), headers: match(1) },
      422,
      'invalid_id',
    ],
    [
      'a URL id of 65 characters',
      'PUT',
      `${BASE}/${'a'.repeat(65)}`,
      { json: household('h1') },
      422,
      'invalid_id',
    ],
    [
      'a member URL id with a space and no precondition',
      'DELETE',
      `${BASE}/h1/members/a%20b`,
      {},
      422,
      'invalid_id',
    ],
    [
      'a member body that carries a position',
      'PUT',
      `${BASE}/h1/members/m5`,
      { json: member('m5', 'h1', 3), headers: NEW },
      422,
      'invalid_record',
    ],
    [
      'a query parameter',
      'PUT',
      `${BASE}/h1?x=${MARKER}`,
      { json: household('h1'), headers: match(1) },
      400,
      'invalid_query',
    ],
  ] as [string, string, string, Options, number, string][])(
    'refuses %s without quoting it and changes nothing',
    (_label, method, path, options, status, code) =>
      withApi(async (api, client) => {
        await create(api, 'h1')
        const before = await snapshot(client)
        const lines = api.lines.length
        const r = await api.send(method, path, options)
        problem(r, status, code)
        expect(r.body).not.toContain(MARKER)
        expect(api.lines.slice(lines).join('')).not.toContain(MARKER)
        expect(await snapshot(client)).toBe(before)
      }),
  )

  it('refuses a body over 64 KiB with 413 and closes the connection', () =>
    withApi(async (api, client) => {
      await create(api, 'h1')
      const before = await snapshot(client)
      const big = JSON.stringify(
        household('h1', { name: 'a'.repeat(64 * 1024) }),
      )
      const r = await api.send('PUT', `${BASE}/h1`, {
        raw: big,
        headers: { 'Content-Type': 'application/json', ...match(1) },
      })
      problem(r, 413, 'body_too_large')
      expect(r.headers.connection).toBe('close')
      expect(await snapshot(client)).toBe(before)
    }))

  it('answers a timestamp PostgreSQL cannot store with 422, not 500', () =>
    withApi(async (api, client) => {
      const year0 = '0000-01-01T00:00:00.000Z'
      const r = await api.send('PUT', `${BASE}/ht`, {
        json: {
          household: household('ht', { createdAt: year0, updatedAt: year0 }),
          members: [],
        },
        headers: NEW,
      })
      problem(r, 422, 'invalid_record')
      expect((await client.query('SELECT 1 FROM households')).rowCount).toBe(0)
      await create(api, 'hu')
      const before = await snapshot(client)
      problem(
        await api.send('PUT', `${BASE}/hu`, {
          json: household('hu', { archivedAt: year0 }),
          headers: match(1),
        }),
        422,
        'invalid_record',
      )
      expect(await snapshot(client)).toBe(before)
    }))

  it('answers a position outside the integer column with 422, not 500', () =>
    withApi(async (api, client) => {
      const r = await api.send('PUT', `${BASE}/hp`, {
        json: {
          household: household('hp'),
          members: [member('a', 'hp', 2147483648)],
        },
        headers: NEW,
      })
      problem(r, 422, 'invalid_record')
      const rows = await client.query('SELECT 1 FROM households')
      expect(rows.rowCount).toBe(0)
      const top = await api.send('PUT', `${BASE}/hq`, {
        json: {
          household: household('hq'),
          members: [member('a', 'hq', 2147483647)],
        },
        headers: NEW,
      })
      expect(top.status).toBe(201)
      problem(
        await api.send('PUT', `${BASE}/hq/members/b`, {
          json: newMember('b', 'hq'),
          headers: NEW,
        }),
        409,
        'member_limit',
      )
    }))

  it('keeps the contract: a household, its members, the limits and the references', () =>
    withApi(async (api, client) => {
      const { send } = api
      const hid = 'hw'
      const made = await send('PUT', `${BASE}/${hid}`, {
        json: {
          household: household(hid),
          members: [member('a', hid, 0), member('b', hid, 1)],
        },
        headers: NEW,
      })
      expect(made.status).toBe(201)
      const added = await send('PUT', `${BASE}/${hid}/members/c`, {
        json: newMember('c', hid),
        headers: NEW,
      })
      expect((json(added) as { position: number }).position).toBe(2)
      const renamed = member('c', hid, 2, { name: 'Renamed' })
      expect(
        (
          await send('PUT', `${BASE}/${hid}/members/c`, {
            json: renamed,
            headers: match(1),
          })
        ).status,
      ).toBe(200)
      const left = { ...renamed, leftOn: '2026-03-01' }
      expect(
        (
          await send('PUT', `${BASE}/${hid}/members/c`, {
            json: left,
            headers: match(2),
          })
        ).status,
      ).toBe(200)
      const restored = await send('PUT', `${BASE}/${hid}/members/c`, {
        json: renamed,
        headers: match(3),
      })
      expect(restored.status).toBe(200)
      expect(restored.headers.etag).toBe('"4"')
      expect(
        (
          await send('DELETE', `${BASE}/${hid}/members/c`, {
            headers: match(4),
          })
        ).status,
      ).toBe(204)

      // The limit: 20 active members on a day, then one more.
      for (let i = 0; i < 18; i += 1) {
        const r = await send('PUT', `${BASE}/${hid}/members/x${i}`, {
          json: newMember(`x${i}`, hid),
          headers: NEW,
        })
        expect(r.status).toBe(201)
      }
      const over = await send('PUT', `${BASE}/${hid}/members/over`, {
        json: newMember('over', hid),
        headers: NEW,
      })
      problem(over, 409, 'member_limit')

      // A lengthening at the limit: a member who left, made active again.
      const gone = await send('PUT', `${BASE}/${hid}/members/x0`, {
        json: member('x0', hid, 2, { name: 'Person x0', leftOn: '2026-02-01' }),
        headers: match(1),
      })
      expect(gone.status).toBe(200)
      const added21 = await send('PUT', `${BASE}/${hid}/members/late`, {
        json: newMember('late', hid, { joinedOn: '2026-03-01' }),
        headers: NEW,
      })
      expect(added21.status).toBe(201)
      problem(
        await send('PUT', `${BASE}/${hid}/members/x0`, {
          json: member('x0', hid, 2, { name: 'Person x0' }),
          headers: match(2),
        }),
        409,
        'member_limit',
      )

      // A member an expense or a payment names cannot be deleted.
      const fixture = readFixture('v2')
      const expense = {
        ...fixture.expenses[0]!,
        id: 'ex',
        householdId: hid,
        payerId: 'a',
        split: { ...fixture.expenses[0]!.split, memberIds: ['a', 'b'] },
      }
      const payment = {
        ...fixture.settlements[0]!,
        id: 'sx',
        householdId: hid,
        fromId: 'b',
        toId: 'x1',
      }
      await client.query(EXPENSE_INSERT, expenseToRow(expense, 1))
      await client.query(SETTLEMENT_INSERT, settlementToRow(payment, 1))
      for (const id of ['a', 'b', 'x1']) {
        const r = await send('DELETE', `${BASE}/${hid}/members/${id}`, {
          headers: match(1),
        })
        problem(r, 409, 'member_in_use')
        expect(json(r).reason).toBe('referenced')
      }
      // An expense that does not read might name anyone.
      await client.query("UPDATE expenses SET description = '' WHERE id = 'ex'")
      const unreadable = await send('DELETE', `${BASE}/${hid}/members/x2`, {
        headers: match(1),
      })
      problem(unreadable, 409, 'member_in_use')
      expect(json(unreadable).reason).toBe('unreadable')
    }))

  it('lets exactly one of two concurrent writes win', () =>
    withApi(async (api, client) => {
      const { send } = api
      await create(api, 'h1')
      const [a, b] = await Promise.all(
        ['A', 'B'].map((name) =>
          send('PUT', `${BASE}/h1`, {
            json: household('h1', { name, updatedAt: T1 }),
            headers: match(1),
          }),
        ),
      )
      expect([a!.status, b!.status].sort()).toEqual([200, 409])
      const read = await send('GET', `${BASE}/h1`)
      expect(read.headers.etag).toBe('"2"')
      const winner = [a!, b!].find((r) => r.status === 200)!
      expect(json(read)).toEqual(json(winner))
      const loser = [a!, b!].find((r) => r.status === 409)!
      expect(json(loser).code).toBe('version_conflict')
      expect(json(loser).current).toEqual({ record: json(winner), rev: 2 })

      for (let round = 0; round < 5; round += 1) {
        const id = `race${round}`
        const sent = { household: household(id), members: [] }
        const both = await Promise.all(
          [0, 1].map(() =>
            send('PUT', `${BASE}/${id}`, { json: sent, headers: NEW }),
          ),
        )
        expect(both.map((r) => r.status).sort()).toEqual([201, 409])
        const lost = both.find((r) => r.status === 409)!
        expect(json(lost).code).toBe('already_exists')
        expect(json(lost).current).toEqual({ record: sent.household, rev: 1 })
      }
      expect(
        (await client.query('SELECT id FROM households')).rows,
      ).toHaveLength(6)
    }))

  it('answers 405 with the declared Allow to the other paths and changes nothing', () =>
    withApi(async ({ send }, client) => {
      const fixture = readFixture('v2')
      for (const h of fixture.households) {
        await client.query(
          'INSERT INTO households (id, v, rev, name, created_at, updated_at) VALUES ($1, 1, 1, $2, $3, $3)',
          [h.id, h.name, T0],
        )
      }
      const before = await snapshot(client)
      const cases: [string, string[], string][] = [
        [BASE, ['PUT', 'DELETE', 'POST'], 'GET'],
        [`${BASE}/h1`, ['DELETE', 'POST'], 'GET, PUT'],
        [`${BASE}/h1/members`, ['PUT', 'DELETE'], 'GET'],
        [`${BASE}/h1/members/m1`, ['GET', 'POST'], 'PUT, DELETE'],
        [`${BASE}/h1/expenses`, ['PUT', 'DELETE'], 'GET'],
        [`${BASE}/h1/expenses/e1`, ['POST'], 'GET, PUT, DELETE'],
        [`${BASE}/h1/settlements`, ['PUT', 'DELETE'], 'GET'],
        [`${BASE}/h1/settlements/s1`, ['POST'], 'GET, PUT, DELETE'],
      ]
      for (const [path, methods, allow] of cases) {
        for (const method of methods) {
          const r = await send(method, path, {
            json: {},
            headers: { ...match(1) },
          })
          problem(r, 405, 'method_not_allowed')
          expect(r.headers.allow, `${method} ${path}`).toBe(allow)
        }
      }
      expect(await snapshot(client)).toBe(before)
    }))

  it('answers a closed pool with 500 internal and logs nothing from the request', () =>
    withTestPool(async (_pool, client, schema) => {
      await migrate(client, STEPS)
      const dead = createPool(
        `${urlForSchema(schema)}&application_name=${MARKER}`,
        () => undefined,
      )
      await dead.end()
      const api = await serve(dead)
      const r = await api.send('PUT', `${BASE}/id-LEAK`, {
        json: {
          household: household('id-LEAK', { name: 'NAME-LEAK' }),
          members: [],
        },
        headers: NEW,
      })
      problem(r, 500, 'internal')
      const seen = r.body + api.lines.join('')
      for (const text of [MARKER, 'id-LEAK', 'NAME-LEAK']) {
        expect(seen).not.toContain(text)
      }
      expect(api.lines).toHaveLength(1)
    }))

  it('logs a write as its route, method and status only', () =>
    withApi(async (api) => {
      await create(api, 'id-LEAK')
      await api.send('PUT', `${BASE}/id-LEAK/members/mem-LEAK`, {
        json: newMember('mem-LEAK', 'id-LEAK', { name: 'NAME-LEAK' }),
        headers: NEW,
      })
      await api.send('DELETE', `${BASE}/id-LEAK/members/mem-LEAK`, {
        headers: match(1),
      })
      const logged = api.lines.map(
        (l) => JSON.parse(l) as Record<string, unknown>,
      )
      expect(logged.map((l) => [l.route, l.method, l.status])).toEqual([
        ['households.put', 'PUT', 201],
        ['members.put', 'PUT', 201],
        ['members.delete', 'DELETE', 204],
      ])
      for (const text of ['id-LEAK', 'mem-LEAK', 'NAME-LEAK']) {
        expect(api.lines.join('')).not.toContain(text)
      }
    }))
})
