import { Agent, get, request, Server } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { describe, expect, it, vi } from 'vitest'
import { ConfigError } from './config.ts'
import type { Route } from './handler.ts'
import { migrate, STEPS } from './db/migrate.ts'
import {
  databaseAvailable,
  loadFixture,
  urlForSchema,
  withTestSchema,
} from './db/testDatabase.ts'
import { createLogger } from './log.ts'
import { startServer } from './server.ts'

const logger = createLogger(() => {})
const config = {
  port: 0,
  databaseUrl: undefined,
  version: '1.0.0',
  siteDir: undefined,
}

const slow = (ms: number): Route => ({
  name: 'slow',
  method: 'GET',
  path: '/slow',
  handle: (_req, res) =>
    new Promise<void>((resolve) =>
      setTimeout(() => {
        res.end('done')
        resolve()
      }, ms),
    ),
})

const never: Route = {
  name: 'never',
  method: 'GET',
  path: '/never',
  handle: () => new Promise<void>(() => {}),
}

function fetchHealth(port: number, agent?: Agent) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    get({ host: '127.0.0.1', port, path: '/api/health', agent }, (res) => {
      let body = ''
      res.on('data', (c: Buffer) => (body += c.toString()))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    }).on('error', reject)
  })
}

describe('startServer', () => {
  it('starts, answers over a real socket and stops', async () => {
    const running = await startServer(config, logger)
    expect(running.port).toBeGreaterThan(0)
    const r = await fetchHealth(running.port)
    expect(r.status).toBe(200)
    expect(JSON.parse(r.body)).toEqual({ status: 'ok', version: '1.0.0' })
    await running.shutdown()
    await expect(fetchHealth(running.port)).rejects.toThrow()
  })

  it('shuts down with an idle keep-alive connection open', async () => {
    const running = await startServer(config, logger)
    const agent = new Agent({ keepAlive: true })
    await fetchHealth(running.port, agent)
    const t = Date.now()
    await running.shutdown()
    expect(Date.now() - t).toBeLessThan(1000)
    agent.destroy()
  })

  it('lets an in-flight request finish with Connection: close, well before the grace period', async () => {
    const running = await startServer(config, logger, {
      graceMs: 5000,
      routes: [slow(200)],
    })
    const agent = new Agent({ keepAlive: true })
    const reply = new Promise<{ connection: string | undefined; body: string }>(
      (resolve, reject) => {
        get(
          { host: '127.0.0.1', port: running.port, path: '/slow', agent },
          (res) => {
            let body = ''
            res.on('data', (c: Buffer) => (body += c.toString()))
            res.on('end', () =>
              resolve({ connection: res.headers.connection, body }),
            )
          },
        ).on('error', reject)
      },
    )
    await new Promise((r) => setTimeout(r, 50))
    const stopping = running.shutdown()
    const r = await reply
    const t = Date.now()
    await stopping
    expect(Date.now() - t).toBeLessThan(1000)
    expect(r).toEqual({ connection: 'close', body: 'done' })
    agent.destroy()
  })

  it('cuts off a request that never finishes after the grace period', async () => {
    const running = await startServer(config, logger, {
      graceMs: 50,
      routes: [never],
    })
    const outcome = new Promise<string>((resolve) => {
      const req = request({
        host: '127.0.0.1',
        port: running.port,
        path: '/never',
        agent: false,
      })
      req.on('error', () => resolve('cut'))
      req.on('response', () => resolve('response'))
      req.end()
    })
    await new Promise((r) => setTimeout(r, 50))
    await running.shutdown()
    expect(await outcome).toBe('cut')
  })

  it('keeps a half-sent request open until the grace period', async () => {
    const running = await startServer(config, logger, { graceMs: 100 })
    const socket = createConnection(running.port, '127.0.0.1')
    await new Promise((r) => socket.once('connect', r))
    socket.write('GET /api/health HTTP/1.1\r\nHost: x\r\n')
    await new Promise((r) => setTimeout(r, 30))
    const t = Date.now()
    await running.shutdown()
    expect(Date.now() - t).toBeGreaterThanOrEqual(50)
    socket.destroy()
  })

  describe('with SITE_DIR', () => {
    async function withSite<T>(
      files: Record<string, string>,
      body: (dir: string) => Promise<T>,
    ): Promise<T> {
      const dir = await mkdtemp(join(tmpdir(), 'settle-start-'))
      try {
        for (const [name, text] of Object.entries(files)) {
          await writeFile(join(dir, name), text)
        }
        return await body(dir)
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }

    it('serves the site and the health route on one port', async () => {
      await withSite({ 'index.html': '<p>hi</p>' }, async (dir) => {
        const running = await startServer({ ...config, siteDir: dir }, logger)
        try {
          const page = await fetch(`http://127.0.0.1:${running.port}/`)
          expect(page.status).toBe(200)
          expect(await page.text()).toBe('<p>hi</p>')
          const health = await fetch(
            `http://127.0.0.1:${running.port}/api/health`,
          )
          expect(await health.json()).toEqual({
            status: 'ok',
            version: '1.0.0',
          })
        } finally {
          await running.shutdown()
        }
      })
    })

    it('rejects with a ConfigError naming SITE_DIR without index.html', async () => {
      await withSite({ 'other.html': 'x' }, async (dir) => {
        const failure = startServer({ ...config, siteDir: dir }, logger)
        await expect(failure).rejects.toThrow(ConfigError)
        await expect(
          startServer({ ...config, siteDir: dir }, logger),
        ).rejects.toThrow(/SITE_DIR/)
      })
      await expect(
        startServer({ ...config, siteDir: '/nonexistent-settle-site' }, logger),
      ).rejects.toThrow(/SITE_DIR/)
    })

    it('does not log a failure when a client hangs up mid-file', async () => {
      const big = 'x'.repeat(64 * 1024 * 1024)
      await withSite({ 'index.html': 'i', 'big.txt': big }, async (dir) => {
        const lines: string[] = []
        const running = await startServer(
          { ...config, siteDir: dir },
          createLogger((l) => lines.push(l)),
        )
        try {
          const socket = createConnection(running.port, '127.0.0.1')
          await new Promise((r) => socket.once('connect', r))
          socket.write('GET /big.txt HTTP/1.1\r\nHost: x\r\n\r\n')
          await new Promise((r) => socket.once('data', r))
          socket.destroy()
          await new Promise((r) => setTimeout(r, 300))
        } finally {
          await running.shutdown()
        }
        expect(lines.join('')).not.toContain('request failed')
        expect(lines.join('')).not.toContain('"level":"error"')
      })
    })
  })

  it('answers the problem+json 404 under /api/v1 without DATABASE_URL', async () => {
    const running = await startServer(config, logger)
    try {
      const res = await fetch(
        `http://127.0.0.1:${running.port}/api/v1/households`,
      )
      expect(res.status).toBe(404)
      expect(res.headers.get('content-type')).toContain(
        'application/problem+json',
      )
      expect(await res.json()).toMatchObject({ code: 'not_found' })
    } finally {
      await running.shutdown()
    }
  })

  it('answers the problem+json 404 to a write without DATABASE_URL', async () => {
    const running = await startServer(config, logger)
    try {
      const res = await fetch(
        `http://127.0.0.1:${running.port}/api/v1/households/h1`,
        {
          method: 'PUT',
          headers: { 'If-None-Match': '*', 'Content-Type': 'application/json' },
          body: '{}',
        },
      )
      expect(res.status).toBe(404)
      expect(await res.json()).toMatchObject({ code: 'not_found' })
    } finally {
      await running.shutdown()
    }
  })

  it('answers the problem+json 404 to an expense write without DATABASE_URL', async () => {
    const running = await startServer(config, logger)
    try {
      const res = await fetch(
        `http://127.0.0.1:${running.port}/api/v1/households/h1/expenses/e1`,
        {
          method: 'PUT',
          headers: { 'If-None-Match': '*', 'Content-Type': 'application/json' },
          body: '{}',
        },
      )
      expect(res.status).toBe(404)
      expect(await res.json()).toMatchObject({ code: 'not_found' })
    } finally {
      await running.shutdown()
    }
  })

  describe.skipIf(!databaseAvailable)('with DATABASE_URL', () => {
    it('creates an expense with a PUT that a GET then reads', () =>
      withTestSchema(async (client, schema) => {
        await migrate(client, STEPS)
        const T = '2026-11-01T10:00:00.000Z'
        await client.query(
          'INSERT INTO households (id, v, rev, name, created_at, updated_at) VALUES ($1, 1, 1, $2, $3, $3)',
          ['hw', 'Written', T],
        )
        const running = await startServer(
          { ...config, databaseUrl: urlForSchema(schema) },
          logger,
        )
        try {
          const url = `http://127.0.0.1:${running.port}/api/v1/households/hw`
          const expense = {
            v: 1,
            id: 'e1',
            householdId: 'hw',
            description: 'Soup',
            date: '2026-11-01',
            category: 'groceries',
            payerId: 'm1',
            split: { kind: 'equal', amount: 500, memberIds: ['m1'] },
            createdAt: T,
            updatedAt: T,
          }
          const member = {
            v: 1,
            id: 'm1',
            householdId: 'hw',
            name: 'Ana',
            joinedOn: '2026-01-01',
          }
          const put = await fetch(`${url}/expenses/e1`, {
            method: 'PUT',
            headers: {
              'If-None-Match': '*',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ expense, newMembers: [member] }),
          })
          expect(put.status).toBe(201)
          expect(put.headers.get('etag')).toBe('"1"')
          const got = await fetch(`${url}/expenses/e1`)
          expect(got.status).toBe(200)
          expect(await got.json()).toEqual(expense)
        } finally {
          await running.shutdown()
        }
      }))

    it('creates a household with a PUT that a GET then reads', () =>
      withTestSchema(async (client, schema) => {
        await migrate(client, STEPS)
        const running = await startServer(
          { ...config, databaseUrl: urlForSchema(schema) },
          logger,
        )
        try {
          const url = `http://127.0.0.1:${running.port}/api/v1/households/hw`
          const household = {
            v: 1,
            id: 'hw',
            name: 'Written',
            createdAt: '2026-11-01T10:00:00.000Z',
            updatedAt: '2026-11-01T10:00:00.000Z',
          }
          const put = await fetch(url, {
            method: 'PUT',
            headers: {
              'If-None-Match': '*',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ household, members: [] }),
          })
          expect(put.status).toBe(201)
          expect(put.headers.get('etag')).toBe('"1"')
          const got = await fetch(url)
          expect(got.status).toBe(200)
          expect(await got.json()).toEqual(household)
        } finally {
          await running.shutdown()
        }
      }))

    it('serves the households of a migrated schema, and shutdown ends the pool', () =>
      withTestSchema(async (client, schema) => {
        await migrate(client, STEPS)
        const fixture = await loadFixture(client, 'v2')
        const end = vi.spyOn(pg.Pool.prototype, 'end')
        const running = await startServer(
          { ...config, databaseUrl: urlForSchema(schema) },
          logger,
        )
        try {
          const base = `http://127.0.0.1:${running.port}`
          expect((await fetch(`${base}/api/health`)).status).toBe(200)
          const res = await fetch(`${base}/api/v1/households`)
          expect(res.status).toBe(200)
          const body = (await res.json()) as { items: unknown[] }
          expect(body.items).toHaveLength(fixture.households.length)
        } finally {
          await running.shutdown()
          await running.shutdown()
          expect(end).toHaveBeenCalledTimes(1)
          end.mockRestore()
        }
      }))

    it('refuses an unmigrated database with a ConfigError and listens nowhere', () =>
      withTestSchema(async (_client, schema) => {
        const end = vi.spyOn(pg.Pool.prototype, 'end')
        const listen = vi.spyOn(Server.prototype, 'listen')
        try {
          const error = await startServer(
            { ...config, databaseUrl: urlForSchema(schema) },
            logger,
          ).catch((e: Error) => e)
          expect(error).toBeInstanceOf(ConfigError)
          expect((error as Error).message).toContain('npm run migrate')
          expect(end).toHaveBeenCalledTimes(1)
          // Nothing listens: the HTTP server was never created.
          expect(listen).not.toHaveBeenCalled()
        } finally {
          end.mockRestore()
          listen.mockRestore()
        }
      }))

    it('ends the pool when listening fails', () =>
      withTestSchema(async (client, schema) => {
        await migrate(client, STEPS)
        const taken = await startServer(config, logger)
        const end = vi.spyOn(pg.Pool.prototype, 'end')
        try {
          const error = await startServer(
            {
              ...config,
              port: taken.port,
              databaseUrl: urlForSchema(schema),
            },
            logger,
          ).catch((e: Error) => e)
          expect(error).toBeInstanceOf(Error)
          expect((error as NodeJS.ErrnoException).code).toBe('EADDRINUSE')
          expect(end).toHaveBeenCalledTimes(1)
        } finally {
          end.mockRestore()
          await taken.shutdown()
        }
      }))

    it('rejects an unreachable URL without its password', async () => {
      const marker = 'SECRET-PASSWORD-123'
      const error = await startServer(
        {
          ...config,
          databaseUrl: `postgres://user:${marker}@127.0.0.1:1/x`,
        },
        logger,
      ).catch((e: Error) => e)
      expect(error).toBeInstanceOf(ConfigError)
      expect((error as Error).message).not.toContain(marker)
    })
  })
})
