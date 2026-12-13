import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { BODY_LIMIT, readJsonBody } from './body.ts'

const MARKER = 'SECRET-MARKER-123'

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

/** Sends `body` to a server that answers with `readJsonBody`'s result. */
async function post(
  body: Buffer | string,
  headers: Record<string, string> = { 'Content-Type': 'application/json' },
) {
  const server = createServer((req, res) => {
    void readJsonBody(req, BODY_LIMIT).then((result) => {
      const text = JSON.stringify(result)
      res.writeHead(200, { 'Content-Length': Buffer.byteLength(text) })
      res.end(text)
    })
  })
  open.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return new Promise<unknown>((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method: 'PUT', agent: false, headers },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (c: string) => (text += c))
        res.on('end', () => resolve(JSON.parse(text)))
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

/** A JSON string value of exactly `bytes` bytes in all. */
const jsonOfSize = (bytes: number) => `"${'a'.repeat(bytes - 2)}"`

describe('readJsonBody', () => {
  it('parses an object, with or without a charset', async () => {
    expect(await post('{"a":1}')).toEqual({ ok: true, value: { a: 1 } })
    expect(
      await post('{"a":[2]}', {
        'Content-Type': 'application/json; charset=utf-8',
      }),
    ).toEqual({ ok: true, value: { a: [2] } })
    expect(await post('null', { 'Content-Type': 'Application/JSON' })).toEqual({
      ok: true,
      value: null,
    })
  })

  it('refuses a wrong or missing Content-Type with 415', async () => {
    for (const headers of [
      {},
      { 'Content-Type': 'text/plain' },
      { 'Content-Type': 'application/jsonx' },
      { 'Content-Type': 'application/x-www-form-urlencoded' },
    ] as Record<string, string>[]) {
      expect(await post('{}', headers)).toEqual({
        ok: false,
        status: 415,
        code: 'unsupported_media_type',
      })
    }
  })

  it('accepts 64 KiB and refuses one more byte with 413', async () => {
    expect(await post(jsonOfSize(BODY_LIMIT))).toMatchObject({ ok: true })
    expect(await post(jsonOfSize(BODY_LIMIT + 1))).toEqual({
      ok: false,
      status: 413,
      code: 'body_too_large',
    })
  })

  it('refuses a body that grows past the limit without a Content-Length', async () => {
    const server = createServer((req, res) => {
      void readJsonBody(req, 10).then((result) => {
        res.end(JSON.stringify(result))
      })
    })
    open.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const reply = await new Promise<string>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          method: 'PUT',
          agent: false,
          headers: { 'Content-Type': 'application/json' },
        },
        (res) => {
          let text = ''
          res.on('data', (c: Buffer) => (text += c.toString()))
          res.on('end', () => resolve(text))
        },
      )
      req.on('error', reject)
      req.write('"aaaaaa')
      req.write('aaaaaa')
      req.end('"')
    })
    expect(JSON.parse(reply)).toMatchObject({ status: 413 })
  })

  it('refuses invalid JSON, an empty body and bad UTF-8 with 400, quoting nothing', async () => {
    const refused = [
      await post(`{"a": ${MARKER}`),
      await post(''),
      await post(Buffer.from([0x22, 0xff, 0x22])),
    ]
    for (const result of refused) {
      expect(result).toEqual({ ok: false, status: 400, code: 'invalid_json' })
    }
    expect(JSON.stringify(refused)).not.toContain(MARKER)
    const unsupported = await post(MARKER, { 'Content-Type': 'text/plain' })
    expect(JSON.stringify(unsupported)).not.toContain(MARKER)
  })
})
