import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type pg from 'pg'
import { afterEach, describe, expect, it } from 'vitest'
import { apiRoutes } from './api.ts'
import { ledgerWriteRoutes } from './apiLedgerWrites.ts'
import { writeRoutes } from './apiWrites.ts'
import { createHandler, healthRoute } from './handler.ts'
import { createLogger } from './log.ts'
import { migrate, STEPS } from './db/migrate.ts'
import { createPool } from './db/pool.ts'
import {
  databaseAvailable,
  loadFixture,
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
const BASE = '/api/v1/households/h1'
const NEW = { 'If-None-Match': '*' }
const match = (rev: number | string) => ({ 'If-Match': `"${rev}"` })
interface Parsed {
  code?: string
  members: unknown[]
  items: { record: { id: string; position: number } }[]
  current: { rev: number; record: { description?: string; amount?: number } }
}
const json = (r: Reply) => JSON.parse(r.body) as Parsed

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

/** The `v2` fixture's household h1 (ana, marta, joao) behind the real routes. */
async function withApi(
  body: (api: Api, client: pg.Client, pool: pg.Pool) => Promise<void>,
) {
  await withTestPool(async (pool, client) => {
    await migrate(client, STEPS)
    await loadFixture(client, 'v2')
    await body(await serve(pool), client, pool)
  })
}

function problem(r: Reply, status: number, code: string) {
  expect(r.status, r.body).toBe(status)
  expect(r.headers['content-type']).toBe('application/problem+json')
  expect(r.headers['cache-control']).toBe('no-store')
  expect(json(r)).toMatchObject({ type: 'about:blank', status, code })
}

const expense = (id: string, over: object = {}) => ({
  v: 1,
  id,
  householdId: 'h1',
  description: 'Groceries',
  date: '2026-11-01',
  category: 'groceries',
  payerId: 'ana',
  split: { kind: 'equal', amount: 3000, memberIds: ['ana', 'marta'] },
  createdAt: T0,
  updatedAt: T0,
  ...over,
})

const settlement = (id: string, over: object = {}) => ({
  v: 1,
  id,
  householdId: 'h1',
  fromId: 'ana',
  toId: 'marta',
  amount: 1000,
  date: '2026-11-01',
  createdAt: T0,
  updatedAt: T0,
  ...over,
})

const newMember = (id: string, over: object = {}) => ({
  v: 1,
  id,
  householdId: 'h1',
  name: id.toUpperCase(),
  joinedOn: '2026-01-01',
  ...over,
})

/** Every table, as text, to prove that a refusal changed nothing. */
async function snapshot(client: pg.Client): Promise<string> {
  const out: unknown[] = []
  for (const table of ['households', 'members', 'expenses', 'settlements']) {
    out.push((await client.query(`SELECT * FROM ${table} ORDER BY id`)).rows)
  }
  return JSON.stringify(out)
}

const EXPENSE = `${BASE}/expenses`
const SETTLEMENT = `${BASE}/settlements`

describe.skipIf(!databaseAvailable)('the /api/v1 ledger writes', () => {
  it('answers each row of the URL table', () =>
    withApi(async ({ send }, client) => {
      const e = expense('x1')
      const made = await send('PUT', `${EXPENSE}/x1`, {
        json: { expense: e, newMembers: [newMember('zed')] },
        headers: NEW,
      })
      expect(made.status, made.body).toBe(201)
      expect(made.headers['content-type']).toBe('application/json')
      expect(made.headers['cache-control']).toBe('no-store')
      expect(made.headers.etag).toBe('"1"')
      expect(made.headers.location).toBe(`${EXPENSE}/x1`)
      expect(json(made)).toEqual({
        expense: e,
        members: [{ ...newMember('zed'), position: 3 }],
      })
      const listed = json(await send('GET', `${BASE}/members`))
      expect(
        listed.items.map((m) => [m.record.id, m.record.position]),
      ).toContainEqual(['zed', 3])
      expect(json(await send('GET', `${EXPENSE}/x1`))).toEqual(e)

      const edited = expense('x1', { description: 'Edited', updatedAt: T1 })
      const replaced = await send('PUT', `${EXPENSE}/x1`, {
        json: { expense: edited },
        headers: match(1),
      })
      expect(replaced.status, replaced.body).toBe(200)
      expect(replaced.headers.etag).toBe('"2"')
      expect(replaced.headers.location).toBeUndefined()
      expect(replaced.headers['cache-control']).toBe('no-store')
      expect(json(replaced)).toEqual({ expense: edited, members: [] })
      expect(
        (await client.query('SELECT rev FROM expenses WHERE id = $1', ['x1']))
          .rows,
      ).toEqual([{ rev: 2 }])

      const s = settlement('y1')
      const paid = await send('PUT', `${SETTLEMENT}/y1`, {
        json: s,
        headers: NEW,
      })
      expect(paid.status, paid.body).toBe(201)
      expect(paid.headers.etag).toBe('"1"')
      expect(paid.headers.location).toBe(`${SETTLEMENT}/y1`)
      expect(paid.headers['cache-control']).toBe('no-store')
      expect(json(paid)).toEqual(s)
      const fixed = settlement('y1', { amount: 1500, updatedAt: T1 })
      const again = await send('PUT', `${SETTLEMENT}/y1`, {
        json: fixed,
        headers: match(1),
      })
      expect(again.status).toBe(200)
      expect(again.headers.etag).toBe('"2"')
      expect(json(again)).toEqual(fixed)
      expect(json(await send('GET', `${SETTLEMENT}/y1`))).toEqual(fixed)

      for (const [path, rev] of [
        [`${EXPENSE}/x1`, 2],
        [`${SETTLEMENT}/y1`, 2],
      ] as const) {
        const gone = await send('DELETE', path, { headers: match(rev) })
        expect(gone.status).toBe(204)
        expect(gone.body).toBe('')
        expect(gone.headers['cache-control']).toBe('no-store')
        expect((await send('GET', path)).status).toBe(404)
      }
    }))

  const routes = (h: Record<string, string>) =>
    [
      ['PUT', `${EXPENSE}/x1`, { expense: expense('x1') }],
      ['PUT', `${SETTLEMENT}/y1`, settlement('y1')],
      ['DELETE', `${EXPENSE}/x1`, undefined],
      ['DELETE', `${SETTLEMENT}/y1`, undefined],
    ].map(([method, path, body]) => ({
      method: method as string,
      path: path as string,
      body,
      h,
    }))

  it('checks the preconditions, the ids and the query on all four routes', () =>
    withApi(async ({ send }, client) => {
      const before = await snapshot(client)
      const run = (
        r: ReturnType<typeof routes>[number],
        headers: Record<string, string>,
        path = r.path,
      ) => send(r.method, path, { json: r.body, headers })
      for (const r of routes({})) {
        problem(await run(r, {}), 428, 'precondition_required')
        const refused: Record<string, string>[] = [
          { 'If-Match': '*' },
          { 'If-Match': 'W/"1"' },
          { 'If-Match': '"1", "2"' },
          { 'If-Match': 'abc' },
          { 'If-Match': '"1"', 'If-None-Match': '*' },
        ]
        for (const bad of refused) {
          problem(await run(r, bad), 400, 'invalid_precondition')
        }
        problem(await run(r, match(1), `${r.path}?x=1`), 400, 'invalid_query')
      }
      for (const del of routes({}).filter((r) => r.method === 'DELETE')) {
        problem(await run(del, NEW), 400, 'invalid_precondition')
      }
      for (const r of routes({})) {
        for (const id of ['a%20b', 'a'.repeat(65)]) {
          const path = r.path.replace(/[^/]+$/, id)
          problem(await run(r, {}, path), 422, 'invalid_id')
        }
      }
      expect(await snapshot(client)).toBe(before)
    }))

  it('saves a maximal itemised expense with 50 new members, then replaces it', () =>
    withTestPool(async (pool, client) => {
      await migrate(client, STEPS)
      await client.query(
        `INSERT INTO households (id, v, rev, name, created_at, updated_at)
         VALUES ('h1', 1, 1, 'Big', $1, $1)`,
        [T0],
      )
      const { send } = await serve(pool)
      // At most 20 are active on one day: three disjoint groups.
      const members = Array.from({ length: 50 }, (_, i) =>
        newMember(`n${i}`, {
          joinedOn:
            i < 20 ? '2020-01-01' : i < 40 ? '2021-01-01' : '2022-01-01',
          ...(i < 20
            ? { leftOn: '2020-02-01' }
            : i < 40
              ? { leftOn: '2021-02-01' }
              : {}),
        }),
      )
      const people = Array.from({ length: 20 }, (_, i) => ({
        id: `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`,
        name: `Person ${i}`,
      }))
      const items = Array.from({ length: 100 }, (_, i) => ({
        id: `22222222-2222-4222-8222-${String(i).padStart(12, '0')}`,
        name: `Item ${i}`,
        quantity: { numerator: 1, denominator: 1 },
        unitPrice: 100,
        assignees: people.map((p) => ({ personId: p.id, weight: 1 })),
      }))
      const big = expense('big', {
        date: '2020-01-15',
        payerId: 'n0',
        split: {
          kind: 'itemised',
          members: people.map((p, i) => ({
            personId: p.id,
            memberId: `n${i}`,
          })),
          bill: {
            people,
            items,
            tax: { kind: 'amount', value: 0 },
            taxMode: 'proportional',
            tip: { kind: 'amount', value: 0 },
            tipMode: 'proportional',
            discount: { kind: 'amount', value: 0 },
            payerId: people[0]!.id,
          },
        },
        receipt: {
          merchant: 'Shop',
          merchantTaxId: '502011475',
          date: '2020-01-15',
          total: 10000,
          totalSource: 'printed',
        },
        receiptKey: 'qr:502011475:big',
      })
      const payload = JSON.stringify({ expense: big, newMembers: members })
      expect(Buffer.byteLength(payload)).toBeGreaterThan(64 * 1024)
      const made = await send('PUT', `${EXPENSE}/big`, {
        raw: payload,
        headers: { ...NEW, 'Content-Type': 'application/json' },
      })
      expect(made.status, made.body.slice(0, 300)).toBe(201)
      expect(json(made).members).toHaveLength(50)
      expect(json(await send('GET', `${EXPENSE}/big`))).toEqual(big)
      const replaced = await send('PUT', `${EXPENSE}/big`, {
        json: { expense: { ...big, updatedAt: T1 } },
        headers: match(1),
      })
      expect(replaced.status, replaced.body.slice(0, 300)).toBe(200)
    }))

  it('refuses a position past the column and changes nothing', () =>
    withApi(async ({ send }, client) => {
      await client.query(
        `UPDATE members SET position = 2147483647 WHERE id = 'joao'`,
      )
      const before = await snapshot(client)
      problem(
        await send('PUT', `${EXPENSE}/x1`, {
          json: { expense: expense('x1'), newMembers: [newMember('zed')] },
          headers: NEW,
        }),
        409,
        'member_limit',
      )
      expect(await snapshot(client)).toBe(before)
    }))

  it('answers a stale write with the stored record as current', () =>
    withApi(async ({ send }, client) => {
      const first = expense('x1', { description: 'First', updatedAt: T1 })
      await send('PUT', `${EXPENSE}/x1`, {
        json: { expense: expense('x1') },
        headers: NEW,
      })
      const won = await send('PUT', `${EXPENSE}/x1`, {
        json: { expense: first },
        headers: match(1),
      })
      expect(won.status).toBe(200)
      const before = await snapshot(client)
      const stale = await send('PUT', `${EXPENSE}/x1`, {
        json: { expense: expense('x1', { description: 'Stale' }) },
        headers: match(1),
      })
      problem(stale, 409, 'version_conflict')
      expect(json(stale).current).toEqual({ record: first, rev: 2 })
      expect(json(stale).current.record.description).not.toBe('Stale')
      expect(await snapshot(client)).toBe(before)

      const dup = await send('PUT', `${EXPENSE}/x1`, {
        json: { expense: first },
        headers: NEW,
      })
      problem(dup, 409, 'already_exists')
      expect(json(dup).current).toEqual({ record: first, rev: 2 })

      await send('PUT', `${SETTLEMENT}/y1`, {
        json: settlement('y1'),
        headers: NEW,
      })
      await send('PUT', `${SETTLEMENT}/y1`, {
        json: settlement('y1', { amount: 5 }),
        headers: match(1),
      })
      const staleSettlement = await send('PUT', `${SETTLEMENT}/y1`, {
        json: settlement('y1', { amount: 9 }),
        headers: match(1),
      })
      problem(staleSettlement, 409, 'version_conflict')
      expect(json(staleSettlement).current.rev).toBe(2)
      expect(json(staleSettlement).current.record.amount).toBe(5)

      for (const path of [`${EXPENSE}/x1`, `${SETTLEMENT}/y1`]) {
        problem(
          await send('DELETE', path, { headers: match(1) }),
          409,
          'version_conflict',
        )
        expect((await send('GET', path)).status).toBe(200)
      }
      for (const path of [`${EXPENSE}/nope`, `${SETTLEMENT}/nope`]) {
        problem(
          await send('DELETE', path, { headers: match(1) }),
          404,
          path.includes('expenses')
            ? 'expense_not_found'
            : 'settlement_not_found',
        )
      }
      problem(
        await send('PUT', `${EXPENSE}/nope`, {
          json: { expense: expense('nope') },
          headers: match(1),
        }),
        404,
        'expense_not_found',
      )
      problem(
        await send('PUT', `${SETTLEMENT}/nope`, {
          json: settlement('nope'),
          headers: match(1),
        }),
        404,
        'settlement_not_found',
      )
    }))

  it('refuses bad requests with a code, quoting nothing, and changes nothing', () =>
    withApi(async ({ send }, client) => {
      const before = await snapshot(client)
      const put = (path: string, o: Options) =>
        send('PUT', path, { headers: NEW, ...o })
      const e = (over: object = {}) => ({ expense: expense('x1', over) })
      const cases: [string, Reply][] = [
        [
          'unsupported_media_type',
          await put(`${EXPENSE}/x1`, {
            raw: '{}',
            headers: { ...NEW, 'Content-Type': 'text/plain' },
          }),
        ],
        [
          'invalid_json',
          await put(`${EXPENSE}/x1`, {
            raw: '{',
            headers: { ...NEW, 'Content-Type': 'application/json' },
          }),
        ],
        ['invalid_record', await put(`${EXPENSE}/x1`, { json: [] })],
        [
          'invalid_record',
          await put(`${EXPENSE}/x1`, { json: e({ description: undefined }) }),
        ],
        [
          'invalid_record',
          await put(`${EXPENSE}/x1`, {
            json: e({ createdAt: '2026-11-01T10:00:00Z' }),
          }),
        ],
        [
          'invalid_record',
          await put(`${EXPENSE}/x1`, { json: e({ description: 'a\u0000b' }) }),
        ],
        [
          'invalid_record',
          await put(`${EXPENSE}/x1`, { json: { ...e(), newMembers: 'x' } }),
        ],
        [
          'invalid_record',
          await put(`${SETTLEMENT}/y1`, {
            json: settlement('y1', { amount: 0 }),
          }),
        ],
        [
          'id_mismatch',
          await put(`${EXPENSE}/x1`, { json: e({ id: 'other' }) }),
        ],
        [
          'id_mismatch',
          await put(`${SETTLEMENT}/y1`, { json: settlement('other') }),
        ],
        [
          'missing_reference',
          await put(`${EXPENSE}/x1`, { json: e({ payerId: 'ghost' }) }),
        ],
        [
          'missing_reference',
          await put(`${SETTLEMENT}/y1`, {
            json: settlement('y1', { toId: 'ghost' }),
          }),
        ],
      ]
      const expected = [
        415, 400, 422, 422, 422, 422, 422, 422, 422, 422, 409, 409,
      ]
      cases.forEach(([code, r], i) => {
        problem(r, expected[i]!, code)
        expect(r.body).not.toContain('ghost')
      })
      // The expense limit is 512 KiB, the settlement's 64 KiB.
      const pad = (n: number) => 'x'.repeat(n)
      const bigSettlement = await put(`${SETTLEMENT}/y1`, {
        json: settlement('y1', { note: pad(70 * 1024) }),
      })
      problem(bigSettlement, 413, 'body_too_large')
      const bigExpense = await put(`${EXPENSE}/x1`, {
        json: e({ description: pad(520 * 1024) }),
      })
      problem(bigExpense, 413, 'body_too_large')
      expect(await snapshot(client)).toBe(before)
    }))

  it('keeps a member used by an expense or payment from being deleted', () =>
    withApi(async ({ send }) => {
      await send('PUT', `${EXPENSE}/x1`, {
        json: { expense: expense('x1', { payerId: 'joao' }) },
        headers: NEW,
      })
      await send('PUT', `${SETTLEMENT}/y1`, {
        json: settlement('y1', { fromId: 'joao' }),
        headers: NEW,
      })
      // joao is in the fixture's own expenses too; use a member added here.
      const added = await send('PUT', `${EXPENSE}/x2`, {
        json: {
          expense: expense('x2', { payerId: 'zed' }),
          newMembers: [newMember('zed')],
        },
        headers: NEW,
      })
      expect(added.status, added.body).toBe(201)
      const del = () =>
        send('DELETE', `${BASE}/members/zed`, { headers: match(1) })
      problem(await del(), 409, 'member_in_use')
      expect(
        (await send('DELETE', `${EXPENSE}/x2`, { headers: match(1) })).status,
      ).toBe(204)
      expect((await del()).status).toBe(204)
    }))

  it('answers a household that does not read with 404', () =>
    withApi(async ({ send }, client) => {
      await client.query(`UPDATE households SET name = '' WHERE id = 'h1'`)
      problem(
        await send('PUT', `${EXPENSE}/x1`, {
          json: { expense: expense('x1') },
          headers: NEW,
        }),
        404,
        'household_not_found',
      )
    }))

  it('serialises two replaces and two creates', () =>
    withApi(async ({ send }) => {
      await send('PUT', `${SETTLEMENT}/y1`, {
        json: settlement('y1'),
        headers: NEW,
      })
      const both = await Promise.all(
        [100, 200].map((amount) =>
          send('PUT', `${SETTLEMENT}/y1`, {
            json: settlement('y1', { amount, updatedAt: T1 }),
            headers: match(1),
          }),
        ),
      )
      expect(both.map((r) => r.status).sort()).toEqual([200, 409])
      expect((await send('GET', `${SETTLEMENT}/y1`)).headers.etag).toBe('"2"')

      const creates = await Promise.all(
        [1, 2].map((n) =>
          send('PUT', `${EXPENSE}/z1`, {
            json: { expense: expense('z1', { description: `D${n}` }) },
            headers: NEW,
          }),
        ),
      )
      expect(creates.map((r) => r.status).sort()).toEqual([201, 409])
      const lost = creates.find((r) => r.status === 409)!
      expect(json(lost).code).toBe('already_exists')
    }))

  it('answers 405 on the collections and a POST on an item path', () =>
    withApi(async ({ send }, client) => {
      const before = await snapshot(client)
      for (const [method, path, allow] of [
        ['PUT', EXPENSE, 'GET'],
        ['DELETE', EXPENSE, 'GET'],
        ['PUT', SETTLEMENT, 'GET'],
        ['DELETE', SETTLEMENT, 'GET'],
        ['POST', `${EXPENSE}/x1`, 'GET, PUT, DELETE'],
        ['POST', `${SETTLEMENT}/y1`, 'GET, PUT, DELETE'],
      ] as const) {
        const r = await send(method, path, { json: {}, headers: match(1) })
        problem(r, 405, 'method_not_allowed')
        expect(r.headers.allow, `${method} ${path}`).toBe(allow)
      }
      expect(await snapshot(client)).toBe(before)
    }))

  it('answers a closed pool with 500 internal and leaks nothing', () =>
    withTestPool(async (_pool, client, schema) => {
      await migrate(client, STEPS)
      const dead = createPool(
        `${urlForSchema(schema)}&application_name=${MARKER}`,
        () => undefined,
      )
      await dead.end()
      const api = await serve(dead)
      const r = await api.send('PUT', `${EXPENSE}/id-LEAK`, {
        json: { expense: expense('id-LEAK', { description: 'NAME-LEAK' }) },
        headers: NEW,
      })
      problem(r, 500, 'internal')
      for (const text of [r.body, ...api.lines]) {
        expect(text).not.toContain(MARKER)
        expect(text).not.toContain('NAME-LEAK')
        expect(text).not.toContain('id-LEAK')
      }
      expect(api.lines).toHaveLength(1)
    }))

  it('logs a write as its route, method and status only', () =>
    withApi(async (api) => {
      const sent = [
        [
          'PUT',
          `${EXPENSE}/id-LEAK`,
          { expense: expense('id-LEAK', { description: 'NAME-LEAK' }) },
          NEW,
        ],
        ['DELETE', `${EXPENSE}/id-LEAK`, undefined, match(1)],
        [
          'PUT',
          `${SETTLEMENT}/id-LEAK`,
          settlement('id-LEAK', { note: 'NAME-LEAK' }),
          NEW,
        ],
        ['DELETE', `${SETTLEMENT}/id-LEAK`, undefined, match(1)],
      ] as const
      for (const [method, path, body, headers] of sent) {
        await api.send(method, path, { json: body, headers })
      }
      const logged = api.lines.map(
        (l) => JSON.parse(l) as Record<string, unknown>,
      )
      expect(logged.map((l) => [l.route, l.method, l.status])).toEqual([
        ['expenses.put', 'PUT', 201],
        ['expenses.delete', 'DELETE', 204],
        ['settlements.put', 'PUT', 201],
        ['settlements.delete', 'DELETE', 204],
      ])
      for (const text of ['id-LEAK', 'NAME-LEAK']) {
        expect(api.lines.join('')).not.toContain(text)
      }
    }))
})
