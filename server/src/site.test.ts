import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSiteHandler } from './site.ts'

const INDEX = '<!doctype html><meta http-equiv="Content-Security-Policy">\n'
const OUTSIDE = 'OUTSIDE-MARKER-456'

interface Reply {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
}

let dir: string
let server: Server
let port: number
let handlerFor: ReturnType<typeof createSiteHandler>

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'settle-site-'))
  const root = join(dir, 'root')
  const put = async (name: string, data: string | Buffer) => {
    await mkdir(join(root, name, '..'), { recursive: true })
    await writeFile(join(root, name), data)
  }
  await put('index.html', INDEX)
  await put('assets/index-abc123.js', 'console.log(1)')
  await put('vendor/ort/ort.wasm', Buffer.from([0, 0x61, 0x73, 0x6d]))
  await put('vendor/ort/worker.mjs', 'export {}')
  await put('vendor/paddle/det.onnx', Buffer.from([1, 2, 3]))
  await put('manifest.webmanifest', '{}')
  await put('font.ttf', 'ttf')
  await put('THIRD_PARTY_NOTICES.md', '# notices')
  await put('data.unknownext', 'x')
  await mkdir(join(root, 'icons', 'sub'), { recursive: true })
  await writeFile(join(dir, 'marker.txt'), OUTSIDE)
  await symlink(join(dir, 'marker.txt'), join(root, 'assets', 'link.txt'))
  await symlink(join(dir, 'marker.txt'), join(root, 'link.txt'))
  handlerFor = createSiteHandler(root)
  server = createServer((req, res) => {
    void handlerFor.handle(req, res)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  port = (server.address() as AddressInfo).port
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((r) => server.close(() => r()))
  await rm(dir, { recursive: true, force: true })
})

function send(
  method: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method, path, headers, agent: false },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        )
      },
    )
    req.on('error', reject)
    req.end()
  })
}

const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
}

describe('site handler', () => {
  it.each([
    ['/index.html', 'text/html'],
    ['/assets/index-abc123.js', 'text/javascript'],
    ['/vendor/ort/ort.wasm', 'application/wasm'],
    ['/vendor/ort/worker.mjs', 'text/javascript'],
    ['/vendor/paddle/det.onnx', 'application/octet-stream'],
    ['/manifest.webmanifest', 'application/manifest+json'],
    ['/font.ttf', 'font/ttf'],
    ['/THIRD_PARTY_NOTICES.md', 'text/plain'],
    ['/data.unknownext', 'application/octet-stream'],
  ])('serves %s as %s with its length', async (path, type) => {
    const r = await send('GET', path)
    expect(r.status).toBe(200)
    expect(r.headers['content-type']).toBe(type)
    expect(r.headers['content-length']).toBe(String(r.body.length))
    expect(r.body.length).toBeGreaterThan(0)
  })

  it('serves a file byte for byte', async () => {
    const r = await send('GET', '/vendor/ort/ort.wasm')
    expect([...r.body]).toEqual([0, 0x61, 0x73, 0x6d])
  })

  it.each(['/', '/bills/some/deep/route', '/index.html'])(
    'answers %s with index.html byte for byte, 200 and no-cache',
    async (path) => {
      const r = await send('GET', path)
      expect(r.status).toBe(200)
      expect(r.body.toString()).toBe(INDEX)
      expect(r.headers['content-type']).toBe('text/html')
      expect(r.headers['cache-control']).toBe('no-cache')
    },
  )

  it.each(['/assets/missing.js', '/vendor/missing.wasm', '/icons/nope.png'])(
    'answers a missing %s with a plain 404, never HTML',
    async (path) => {
      const r = await send('GET', path)
      expect(r.status).toBe(404)
      expect(r.headers['content-type']).toBe('text/plain')
      expect(r.body.toString()).not.toContain('<!doctype')
      expect(r.body.toString()).not.toBe(INDEX)
    },
  )

  it.each(['/assets/', '/vendor/ort', '/icons/sub'])(
    'answers the directory %s with a 404, not HTML',
    async (path) => {
      const r = await send('GET', path)
      expect(r.status).toBe(404)
      expect(r.body.toString()).not.toContain('<!doctype')
    },
  )

  it('sends the three security headers on a 200, a 304 and a 404', async () => {
    const ok = await send('GET', '/')
    const etag = ok.headers.etag as string
    const notModified = await send('GET', '/', { 'If-None-Match': etag })
    const missing = await send('GET', '/assets/missing.js')
    for (const r of [ok, notModified, missing]) {
      expect(r.headers).toMatchObject(SECURITY)
    }
    expect(notModified.status).toBe(304)
    expect(notModified.body.length).toBe(0)
    expect(missing.status).toBe(404)
  })

  it('marks only /assets/ immutable', async () => {
    const immutable = 'public, max-age=31536000, immutable'
    expect(
      (await send('GET', '/assets/index-abc123.js')).headers['cache-control'],
    ).toBe(immutable)
    for (const path of ['/vendor/ort/ort.wasm', '/', '/font.ttf']) {
      expect((await send('GET', path)).headers['cache-control']).toBe(
        'no-cache',
      )
    }
  })

  it('revalidates by ETag: 304 for a match, 200 for a stale one', async () => {
    const first = await send('GET', '/font.ttf')
    const etag = first.headers.etag as string
    expect(etag).toMatch(/^"[0-9a-f]+-[0-9a-f]+"$/)
    expect(
      (await send('GET', '/font.ttf', { 'If-None-Match': etag })).status,
    ).toBe(304)
    expect(
      (await send('GET', '/font.ttf', { 'If-None-Match': `W/${etag}` })).status,
    ).toBe(304)
    expect(
      (await send('GET', '/font.ttf', { 'If-None-Match': '"stale"' })).status,
    ).toBe(200)
  })

  it('answers HEAD with the headers of GET and no body', async () => {
    for (const path of [
      '/vendor/ort/ort.wasm',
      '/some/route',
      '/assets/x.js',
    ]) {
      const get = await send('GET', path)
      const head = await send('HEAD', path)
      expect(head.status).toBe(get.status)
      expect(head.body.length).toBe(0)
      for (const name of [
        'content-type',
        'content-length',
        'cache-control',
        'etag',
      ]) {
        expect(head.headers[name]).toBe(get.headers[name])
      }
    }
  })

  it.each([
    '/..%2f',
    '/%2e%2e/marker.txt',
    '/a/../../marker.txt',
    '/%2e%2e%2fmarker.txt',
    '/x%00y',
    '/%E0%A4%A',
  ])('never serves a file outside the root for %s', async (path) => {
    const r = await send('GET', path)
    expect(r.status).toBe(404)
    expect(r.body.toString()).not.toContain(OUTSIDE)
    expect(r.body.toString()).not.toBe(INDEX)
  })

  it('does not follow a symlink that points outside the root', async () => {
    const r = await send('GET', '/assets/link.txt')
    expect(r.status).toBe(404)
    expect(r.body.toString()).not.toContain(OUTSIDE)
  })

  it('answers 404, not the SPA, for an outside-root symlink on any prefix', async () => {
    for (const method of ['GET', 'HEAD']) {
      const r = await send(method, '/link.txt')
      expect(r.status).toBe(404)
      expect(r.body.toString()).not.toContain(OUTSIDE)
      expect(r.body.toString()).not.toBe(INDEX)
    }
    const missing = await send('GET', '/some/app/route')
    expect(missing.status).toBe(200)
    expect(missing.body.toString()).toBe(INDEX)
  })

  it('ignores the query string', async () => {
    const r = await send('GET', '/font.ttf?v=1')
    expect(r.status).toBe(200)
    expect(r.body.toString()).toBe('ttf')
  })

  it('checks that index.html is in the root', async () => {
    await expect(handlerFor.check()).resolves.toBeUndefined()
    await expect(createSiteHandler(join(dir, 'nope')).check()).rejects.toThrow()
    await expect(
      createSiteHandler(join(dir, 'root', 'icons')).check(),
    ).rejects.toThrow()
  })
})
