import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  databaseAvailable,
  urlForSchema,
  withTestSchema,
} from './testDatabase.ts'

const CLI = fileURLToPath(new URL('./migrate-cli.ts', import.meta.url))
const MARKER = 'SECRET-PASSWORD-123'

interface Result {
  code: number | null
  out: string
  err: string
}

function run(env: Record<string, string>): Promise<Result> {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [CLI], {
      env: { PATH: process.env.PATH ?? '', ...env },
    })
    let out = ''
    let err = ''
    proc.stdout.on('data', (c: Buffer) => (out += c.toString()))
    proc.stderr.on('data', (c: Buffer) => (err += c.toString()))
    proc.on('close', (code) => resolve({ code, out, err }))
  })
}

describe('migrate-cli without a database', () => {
  it('exits 1 naming DATABASE_URL when it is unset', async () => {
    const result = await run({})
    expect(result.code).toBe(1)
    expect(result.err).toContain('DATABASE_URL')
  })

  it('exits 1 without printing the URL when it cannot connect', async () => {
    const result = await run({
      DATABASE_URL: `postgres://user:${MARKER}@127.0.0.1:1/settle`,
    })
    expect(result.code).toBe(1)
    expect(result.err).not.toBe('')
    expect(result.out + result.err).not.toContain(MARKER)
  })
})

describe.skipIf(!databaseAvailable)('migrate-cli', () => {
  it('exits 0 and logs a line per step, and nothing the second time', () =>
    withTestSchema(async (client, schema) => {
      const env = { DATABASE_URL: urlForSchema(schema) }
      const first = await run(env)
      expect(first.err).toBe('')
      expect(first.code).toBe(0)
      const lines = first.out.trim().split('\n')
      const last = JSON.parse(lines.at(-1) as string) as { msg: string }
      expect(last.msg).toBe('migrations complete')
      expect(lines).toHaveLength(2)
      const tables = await client.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = $1 ORDER BY table_name`,
        [schema],
      )
      expect(tables.rows.map((r) => r.table_name)).toEqual([
        'expenses',
        'households',
        'members',
        'schema_migrations',
        'settlements',
      ])
      const second = await run(env)
      expect(second.code).toBe(0)
      expect(second.out).not.toContain('applied migration')
    }))
})
