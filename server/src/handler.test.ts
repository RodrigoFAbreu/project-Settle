import { createServer, request, type Server } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHandler, type Route } from './handler.ts'
import { createLogger } from './log.ts'
import { createSiteHandler } from './site.ts'

const MARKER = 'SECRET-MARKER-123'

interface Reply {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

let open: Server[] = []
let siteDirs: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(
    siteDirs.map((d) => rm(d, { recursive: true, force: true })),
  )
  siteDirs = []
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

const INDEX = '<!doctype html><title>site</title>\n'

async function setup(routes?: readonly Route[], withSite = false) {
  let site
  if (withSite) {
    const dir = await mkdtemp(join(tmpdir(), 'settle-handler-'))
    siteDirs.push(dir)
    await writeFile(join(dir, 'index.html'), INDEX)
    site = createSiteHandler(dir)
  }
  const lines: string[] = []
  const logger = createLogger((l) => lines.push(l))
  const server = createServer(
    createHandler({ version: '9.9.9', logger, routes, site }),
  )
  open.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const send = (
    method: string,
    path: string,
    headers: Record<string, string> = {},
    body?: string,
  ) =>
    new Promise<Reply>((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port, method, path, headers, agent: false },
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
      req.end(body)
    })
  return { send, lines }
}

describe('handler', () => {
  it('answers GET /api/health', async () => {
    const { send, lines } = await setup()
    const r = await send('GET', '/api/health')
    expect(r.status).toBe(200)
    expect(JSON.parse(r.body)).toEqual({ status: 'ok', version: '9.9.9' })
    expect(r.headers['content-type']).toBe('application/json')
    expect(r.headers['cache-control']).toBe('no-store')
    const log = JSON.parse(lines[0] as string) as Record<string, unknown>
    expect(log).toMatchObject({
      msg: 'request',
      method: 'GET',
      status: 200,
      route: 'health',
    })
    expect(typeof log.durationMs).toBe('number')
  })

  it('ignores a query string on the route', async () => {
    const { send } = await setup()
    expect((await send('GET', '/api/health?x=1')).status).toBe(200)
  })

  it('answers 405 with Allow for another method on that path', async () => {
    const { send } = await setup()
    const r = await send('POST', '/api/health')
    expect(r.status).toBe(405)
    expect(r.headers.allow).toBe('GET')
    expect(JSON.parse(r.body)).toEqual({ error: 'method_not_allowed' })
  })

  it('answers 404 for any other path', async () => {
    const { send } = await setup()
    const r = await send('GET', '/nope')
    expect(r.status).toBe(404)
    expect(JSON.parse(r.body)).toEqual({ error: 'not_found' })
  })

  it('answers 500 with a fixed body when a route throws, and keeps going', async () => {
    const boom: Route = {
      name: 'boom',
      method: 'GET',
      path: '/boom',
      handle: () => {
        throw new Error(`leaks ${MARKER}`)
      },
    }
    const { send, lines } = await setup([boom])
    const r = await send('GET', '/boom')
    expect(r.status).toBe(500)
    expect(JSON.parse(r.body)).toEqual({ error: 'internal' })
    expect(JSON.parse(lines[0] as string)).toMatchObject({
      msg: 'request failed',
      level: 'error',
      method: 'GET',
      status: 500,
    })
    expect((await send('GET', '/boom')).status).toBe(500)
    expect((await send('GET', '/other')).status).toBe(404)
    expect(lines.join('')).not.toContain(MARKER)
  })

  it('never puts request data in a log line or a response body', async () => {
    const boom: Route = {
      name: 'boom',
      method: 'GET',
      path: `/${MARKER}`,
      handle: () => {
        throw new Error(MARKER)
      },
    }
    const { send, lines } = await setup([boom])
    // Anything written to the console or the standard streams counts as a log.
    const spied = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'info'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
      vi.spyOn(process.stdout, 'write'),
      vi.spyOn(process.stderr, 'write'),
    ]
    const headers = {
      [`X-${MARKER}`]: MARKER,
      Cookie: `a=${MARKER}`,
      Authorization: MARKER,
    }
    const replies = [
      await send('GET', `/${MARKER}?q=${MARKER}`, headers, MARKER), // 500
      await send('POST', `/${MARKER}?q=${MARKER}`, headers, MARKER), // 405
      await send('GET', `/missing/${MARKER}?q=${MARKER}`, headers, MARKER), // 404
    ]
    expect(replies.map((r) => r.status)).toEqual([500, 405, 404])
    expect(lines).toHaveLength(3)
    expect(lines.join('')).not.toContain(MARKER)
    for (const spy of spied) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(MARKER)
    }
    vi.restoreAllMocks()
    expect(replies.map((r) => r.body).join('')).not.toContain(MARKER)
    expect(JSON.stringify(replies.map((r) => r.headers))).not.toContain(MARKER)
  })

  describe('with a site', () => {
    it('keeps /api/health as it is', async () => {
      const { send } = await setup(undefined, true)
      const r = await send('GET', '/api/health')
      expect(r.status).toBe(200)
      expect(JSON.parse(r.body)).toEqual({ status: 'ok', version: '9.9.9' })
    })

    it('answers the API paths with the JSON 404 and 405, never index.html', async () => {
      const { send } = await setup(undefined, true)
      for (const path of ['/api/nope', '/api', '/api/', '/api/health/x']) {
        const r = await send('GET', path)
        expect(r.status).toBe(404)
        expect(JSON.parse(r.body)).toEqual({ error: 'not_found' })
      }
      const post = await send('POST', '/api/health')
      expect(post.status).toBe(405)
      expect(post.headers.allow).toBe('GET')
      expect(JSON.parse(post.body)).toEqual({ error: 'method_not_allowed' })
    })

    it('serves the site for GET and HEAD and answers other methods 405', async () => {
      const { send } = await setup(undefined, true)
      expect((await send('GET', '/')).body).toBe(INDEX)
      expect((await send('GET', '/bills/42')).body).toBe(INDEX)
      expect((await send('HEAD', '/')).status).toBe(200)
      const post = await send('POST', '/')
      expect(post.status).toBe(405)
      expect(post.headers.allow).toBe('GET, HEAD')
    })

    it('still answers / with the JSON 404 when there is no site', async () => {
      const { send } = await setup()
      const r = await send('GET', '/')
      expect(r.status).toBe(404)
      expect(JSON.parse(r.body)).toEqual({ error: 'not_found' })
    })

    it('logs site requests as route site and never a path or query', async () => {
      const { send, lines } = await setup(undefined, true)
      const spied = [
        vi.spyOn(console, 'log'),
        vi.spyOn(console, 'error'),
        vi.spyOn(process.stdout, 'write'),
        vi.spyOn(process.stderr, 'write'),
      ]
      const replies = [
        await send('GET', `/index.html?q=${MARKER}`), // a file
        await send('GET', `/${MARKER}/deep?q=${MARKER}`), // the fallback
        await send('GET', `/assets/${MARKER}.js?q=${MARKER}`), // a 404
        await send('HEAD', `/${MARKER}`),
        await send('POST', `/${MARKER}?q=${MARKER}`), // a 405
      ]
      expect(replies.map((r) => r.status)).toEqual([200, 200, 404, 200, 405])
      expect(lines).toHaveLength(5)
      for (const line of lines) {
        expect(JSON.parse(line)).toMatchObject({
          msg: 'request',
          route: 'site',
        })
      }
      expect(lines.join('')).not.toContain(MARKER)
      for (const spy of spied) {
        expect(JSON.stringify(spy.mock.calls)).not.toContain(MARKER)
      }
      vi.restoreAllMocks()
      expect(JSON.stringify(replies.map((r) => r.headers))).not.toContain(
        MARKER,
      )
    })
  })
})
