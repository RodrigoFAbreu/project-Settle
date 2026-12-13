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
import {
  databaseAvailable,
  loadFixture,
  withTestPool,
  type Fixture,
} from './db/testDatabase.ts'
import {
  readExpense,
  readHousehold,
  readSettlement,
} from '../../shared/src/records.ts'

interface Reply {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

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
  const send = (method: string, path: string) =>
    new Promise<Reply>((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port, method, path, agent: false },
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
      req.end()
    })
  return { send, lines }
}

async function withApi(
  body: (
    api: Awaited<ReturnType<typeof serve>>,
    client: pg.Client,
    pool: pg.Pool,
    fixture: Fixture,
  ) => Promise<void>,
) {
  await withTestPool(async (pool, client) => {
    await migrate(client, STEPS)
    const fixture = await loadFixture(client, 'v2')
    await body(await serve(pool), client, pool, fixture)
  })
}

const json = (r: Reply) => JSON.parse(r.body) as Record<string, unknown>

describe.skipIf(!databaseAvailable)('the /api/v1 reads', () => {
  it('answers each of the eight URLs', () =>
    withApi(async ({ send }, client, _pool, fixture) => {
      await client.query(`UPDATE expenses SET rev = 3 WHERE id = 'e1'`)
      const base = '/api/v1/households'
      const ok = async (path: string) => {
        const r = await send('GET', path)
        expect(r.status, path).toBe(200)
        expect(r.headers['content-type']).toBe('application/json')
        expect(r.headers['cache-control']).toBe('no-store')
        return r
      }

      const households = await ok(base)
      expect(households.headers.etag).toBeUndefined()
      expect(json(households)).toEqual({
        items: fixture.households.map((h) => ({
          record: readHousehold(h),
          rev: 1,
        })),
        unreadable: 0,
      })

      const one = await ok(`${base}/h1`)
      expect(one.headers.etag).toBe('"1"')
      expect(readHousehold(json(one))).toEqual(fixture.households[0])

      const members = json(await ok(`${base}/h1/members`))
      expect(
        (members.items as { record: { id: string } }[]).map((m) => m.record.id),
      ).toEqual(['ana', 'joao', 'marta'])
      expect(members.unreadable).toBe(0)

      const expenses = json(await ok(`${base}/h1/expenses`))
      expect(expenses.unreadable).toBe(0)
      expect((expenses.items as unknown[]).length).toBe(3)

      const e1 = await ok(`${base}/h1/expenses/e1`)
      expect(e1.headers.etag).toBe('"3"')
      expect(readExpense(json(e1))).toEqual(fixture.expenses[0])

      const settlements = json(await ok(`${base}/h1/settlements`))
      expect((settlements.items as unknown[]).length).toBe(2)

      const s1 = await ok(`${base}/h1/settlements/s1`)
      expect(s1.headers.etag).toBe('"1"')
      expect(readSettlement(json(s1))).toEqual(fixture.settlements[0])

      const byKey = json(
        await ok(
          `${base}/h1/expenses?receiptKey=qr%3A502011475%3AJFX5JJ7K-123`,
        ),
      )
      expect(Object.keys(byKey)).toEqual(['items'])
      expect(
        (byKey.items as { record: { id: string } }[]).map((x) => x.record.id),
      ).toEqual(['e3'])
    }))

  const problem = (r: Reply, status: number, code: string) => {
    expect(r.status).toBe(status)
    expect(r.headers['content-type']).toBe('application/problem+json')
    expect(r.headers['cache-control']).toBe('no-store')
    expect(json(r)).toEqual({ type: 'about:blank', status, code })
  }

  it('answers 404 for a missing record and for one under the wrong household', () =>
    withApi(async ({ send }) => {
      const base = '/api/v1/households'
      for (const path of [
        `${base}/nope`,
        `${base}/h1/expenses/nope`,
        `${base}/h2/expenses/e1`,
        `${base}/h1/settlements/nope`,
        `${base}/h2/settlements/s1`,
      ]) {
        problem(await send('GET', path), 404, 'not_found')
      }
      const empty = await send('GET', `${base}/nope/members`)
      expect(empty.status).toBe(200)
      expect(json(empty)).toEqual({ items: [], unreadable: 0 })
    }))

  it('treats a corrupted row as 404 singly and counts it in a list', () =>
    withApi(async ({ send }, client) => {
      await client.query(
        `UPDATE households SET created_at = 'infinity' WHERE id = 'h2'`,
      )
      await client.query(`UPDATE expenses SET v = 2 WHERE id = 'e1'`)
      await client.query(
        `UPDATE settlements SET updated_at = 'infinity' WHERE id = 's1'`,
      )
      const base = '/api/v1/households'
      problem(await send('GET', `${base}/h2`), 404, 'not_found')
      problem(await send('GET', `${base}/h1/expenses/e1`), 404, 'not_found')
      problem(await send('GET', `${base}/h1/settlements/s1`), 404, 'not_found')
      const households = json(await send('GET', base))
      expect(households.unreadable).toBe(1)
      expect((households.items as unknown[]).length).toBe(1)
      expect(json(await send('GET', `${base}/h1/expenses`)).unreadable).toBe(1)
      expect(json(await send('GET', `${base}/h1/settlements`)).unreadable).toBe(
        1,
      )
    }))

  it('answers the handler-level problems through the real server', () =>
    withApi(async ({ send }) => {
      problem(await send('GET', '/api/v1/nope'), 404, 'not_found')
      problem(
        await send('GET', '/api/v1/households/%E0%A4%A'),
        404,
        'not_found',
      )
      const r = await send('POST', '/api/v1/households')
      problem(r, 405, 'method_not_allowed')
      expect(r.headers.allow).toBe('GET')
    }))

  it('rejects a query parameter where none is read, and a bad receiptKey', () =>
    withApi(async ({ send }) => {
      const base = '/api/v1/households'
      for (const path of [
        `${base}?x=1`,
        `${base}/h1?x=1`,
        `${base}/h1/members?x=1`,
        `${base}/h1/settlements?x=1`,
        `${base}/h1/expenses/e1?receiptKey=a`,
        `${base}/h1/expenses?receiptKey=`,
        `${base}/h1/expenses?receiptKey=a&receiptKey=b`,
        `${base}/h1/expenses?other=1`,
        `${base}/h1/expenses?receiptKey=a&other=1`,
      ]) {
        problem(await send('GET', path), 400, 'invalid_query')
      }
    }))

  it('answers 405 to a method a path does not declare and changes nothing', () =>
    withApi(async ({ send }, client) => {
      const count = async () =>
        JSON.stringify(
          (await client.query(`SELECT * FROM expenses ORDER BY id`)).rows,
        )
      const before = await count()
      const base = '/api/v1/households'
      for (const path of [
        base,
        `${base}/h1`,
        `${base}/h1/members`,
        `${base}/h1/expenses`,
        `${base}/h1/expenses/e1`,
        `${base}/h1/settlements`,
        `${base}/h1/settlements/s1`,
      ]) {
        // The household path also takes `PUT` (ss-08) and the expense and
        // settlement item paths `PUT` and `DELETE` (ss-09); those writes are
        // covered by `apiWrites.test.ts` and `apiLedgerWrites.test.ts`.
        const item = /\/(expenses|settlements)\/[^/]+$/.test(path)
        const writes =
          path === `${base}/h1`
            ? ['POST', 'DELETE']
            : item
              ? ['POST']
              : ['POST', 'PUT', 'DELETE']
        for (const method of writes) {
          const r = await send(method, path)
          problem(r, 405, 'method_not_allowed')
          expect(r.headers.allow, `${method} ${path}`).toBe(
            path === `${base}/h1`
              ? 'GET, PUT'
              : item
                ? 'GET, PUT, DELETE'
                : 'GET',
          )
        }
      }
      expect(await count()).toBe(before)
    }))

  it('reads a household whose id is a pattern parameter name, literal or encoded', () =>
    withApi(async ({ send }, client) => {
      await client.query(
        `INSERT INTO households (id, v, rev, name, created_at, updated_at)
         SELECT ':householdId', v, 4, name, created_at, updated_at
         FROM households WHERE id = 'h1'`,
      )
      const literal = await send('GET', '/api/v1/households/:householdId')
      const encoded = await send('GET', '/api/v1/households/%3AhouseholdId')
      expect(literal.status).toBe(200)
      expect(encoded.status).toBe(200)
      expect(literal.body).toBe(encoded.body)
      expect(literal.headers.etag).toBe('"4"')
      expect(encoded.headers.etag).toBe('"4"')
      // The exact route still wins over the pattern.
      expect((await send('GET', '/api/v1/households')).status).toBe(200)
    }))

  it('answers 500 internal for a closed pool, leaking nothing, and logs only the route', () =>
    withApi(async ({ send, lines }, _client, pool) => {
      await pool.end()
      const r = await send('GET', '/api/v1/households/h1')
      problem(r, 500, 'internal')
      for (const line of [r.body, ...lines]) {
        expect(line).not.toMatch(/postgres:|password|127\.0\.0\.1:\d+/i)
      }
      expect(
        lines.map((l) => JSON.parse(l) as Record<string, unknown>)[0],
      ).toMatchObject({
        level: 'error',
        status: 500,
      })
    }))

  it('logs the route name and status and never an id, name or query', () =>
    withApi(async ({ send, lines }) => {
      await send(
        'GET',
        '/api/v1/households/h1/expenses?receiptKey=SECRET-KEY-9',
      )
      await send('GET', '/api/v1/households/h1')
      const log = lines.join('')
      expect(JSON.parse(lines[0] as string)).toMatchObject({
        route: 'expenses.list',
        status: 200,
      })
      expect(JSON.parse(lines[1] as string)).toMatchObject({
        route: 'households.get',
        status: 200,
      })
      for (const text of [
        'h1',
        'SECRET-KEY-9',
        'Rua das Flores',
        'receiptKey',
      ]) {
        expect(log).not.toContain(text)
      }
    }))
})
