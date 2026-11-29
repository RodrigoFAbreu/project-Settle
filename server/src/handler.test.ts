import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHandler, type Route } from './handler.ts'
import { createLogger } from './log.ts'

const MARKER = 'SECRET-MARKER-123'

interface Reply {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

let open: Server[] = []
afterEach(async () => {
  vi.restoreAllMocks()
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

async function setup(routes?: readonly Route[]) {
  const lines: string[] = []
  const logger = createLogger((l) => lines.push(l))
  const server = createServer(
    createHandler({ version: '9.9.9', logger, routes }),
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
})
