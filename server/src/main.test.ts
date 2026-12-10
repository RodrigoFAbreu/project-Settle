import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { migrate, STEPS } from './db/migrate.ts'
import {
  databaseAvailable,
  urlForSchema,
  withTestSchema,
} from './db/testDatabase.ts'

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url))
const MARKER = 'SECRET-MARKER-123'

interface Child {
  proc: ChildProcess
  out: () => string
  err: () => string
  exited: Promise<number | null>
  waitFor: (text: string) => Promise<void>
}

function start(env: Record<string, string>): Child {
  const proc = spawn(process.execPath, [MAIN], {
    env: {
      PATH: process.env.PATH ?? '',
      ...env,
    },
  })
  let out = ''
  let err = ''
  const watchers: (() => void)[] = []
  proc.stdout.on('data', (c: Buffer) => {
    out += c.toString()
    watchers.forEach((w) => w())
  })
  proc.stderr.on('data', (c: Buffer) => (err += c.toString()))
  const exited = new Promise<number | null>((resolve) =>
    proc.on('close', resolve),
  )
  const waitFor = (text: string) =>
    new Promise<void>((resolve) => {
      const check = () => out.includes(text) && resolve()
      watchers.push(check)
      check()
    })
  return { proc, out: () => out, err: () => err, exited, waitFor }
}

async function listeningPort(child: Child): Promise<number> {
  await child.waitFor('"listening"')
  const line = child
    .out()
    .split('\n')
    .find((l) => l.includes('"listening"')) as string
  return (JSON.parse(line) as { port: number }).port
}

describe('main', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)(
    'starts under Node alone, answers, and exits 0 on %s',
    async (signal) => {
      const child = start({ PORT: '0', SETTLE_VERSION: '4.5.6' })
      const port = await listeningPort(child)
      const res = await fetch(`http://127.0.0.1:${port}/api/health`)
      expect(await res.json()).toEqual({ status: 'ok', version: '4.5.6' })
      child.proc.kill(signal)
      expect(await child.exited).toBe(0)
      const last = child.out().trim().split('\n').at(-1) as string
      expect(JSON.parse(last)).toMatchObject({ msg: 'stopped' })
      expect(child.out()).not.toContain(MARKER)
      expect(child.err()).not.toContain(MARKER)
    },
  )

  it('exits 1 naming PORT when it is invalid', async () => {
    const child = start({ PORT: 'abc' })
    expect(await child.exited).toBe(1)
    expect(child.err()).toContain('PORT')
    expect(child.out() + child.err()).not.toContain(MARKER)
  })

  it('exits 1 at once on a second signal during shutdown', async () => {
    const child = start({ PORT: '0' })
    const port = await listeningPort(child)
    // Half a request's headers: the connection is busy, so shutdown stays pending.
    const socket = createConnection(port, '127.0.0.1')
    await new Promise((r) => socket.once('connect', r))
    socket.write('GET /api/health HTTP/1.1\r\nHost: x\r\n')
    await new Promise((r) => setTimeout(r, 100))
    const t = Date.now()
    child.proc.kill('SIGTERM')
    await child.waitFor('shutting down')
    await new Promise((r) => setTimeout(r, 100))
    expect(child.proc.exitCode).toBeNull()
    child.proc.kill('SIGTERM')
    expect(await child.exited).toBe(1)
    expect(Date.now() - t).toBeLessThan(5000)
    expect(child.out()).not.toContain(MARKER)
    socket.destroy()
  })

  it('serves the site and the API with SITE_DIR set, and exits 0 on SIGTERM', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'settle-main-'))
    try {
      await writeFile(join(dir, 'index.html'), '<p>site</p>')
      const child = start({ PORT: '0', SITE_DIR: dir })
      const port = await listeningPort(child)
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe(
        '<p>site</p>',
      )
      const health = await fetch(`http://127.0.0.1:${port}/api/health`)
      expect(health.status).toBe(200)
      child.proc.kill('SIGTERM')
      expect(await child.exited).toBe(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('exits 1 naming SITE_DIR when it has no index.html', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'settle-main-'))
    try {
      const child = start({ PORT: '0', SITE_DIR: dir })
      expect(await child.exited).toBe(1)
      expect(child.err()).toContain('SITE_DIR')
      expect(child.out() + child.err()).not.toContain(MARKER)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('exits 1 with the message and no URL on an unmigrated database', async () => {
    if (!databaseAvailable) return
    await withTestSchema(async (_client, schema) => {
      const real = new URL(urlForSchema(schema))
      const child = start({ PORT: '0', DATABASE_URL: real.toString() })
      expect(await child.exited).toBe(1)
      expect(child.err()).toContain('npm run migrate')
      if (real.password) {
        expect(child.out() + child.err()).not.toContain(real.password)
      }
    })
  })

  it('starts and stops on a migrated database', async () => {
    if (!databaseAvailable) return
    await withTestSchema(async (client, schema) => {
      await migrate(client, STEPS)
      const child = start({ PORT: '0', DATABASE_URL: urlForSchema(schema) })
      const port = await listeningPort(child)
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/households`)
      expect(res.status).toBe(200)
      child.proc.kill('SIGTERM')
      expect(await child.exited).toBe(0)
      const real = new URL(urlForSchema(schema)).password
      if (real) expect(child.out() + child.err()).not.toContain(real)
    })
  })
})
