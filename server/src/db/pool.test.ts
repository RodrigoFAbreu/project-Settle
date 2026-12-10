import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { ConfigError } from '../config.ts'
import { connect } from './connect.ts'
import { migrate, STEPS } from './migrate.ts'
import { assertSchemaCurrent, CONNECT_TIMEOUT_MS, createPool } from './pool.ts'
import {
  databaseAvailable,
  urlForSchema,
  withTestPool,
  withTestSchema,
} from './testDatabase.ts'

describe.skipIf(!databaseAvailable)('the pool against PostgreSQL', () => {
  it('has the connect timeout set', async () => {
    const pool = createPool(urlForSchema('public'), () => undefined)
    try {
      expect(CONNECT_TIMEOUT_MS).toBe(5_000)
      expect(pool.options.connectionTimeoutMillis).toBe(5_000)
    } finally {
      await pool.end()
    }
  })

  it('reads a date and a timestamptz as text whatever the database DateStyle is', async () => {
    const admin = await connect(process.env.TEST_DATABASE_URL as string)
    const name = `t_${randomBytes(6).toString('hex')}`
    try {
      await admin.query(`CREATE DATABASE ${name}`)
      await admin.query(`ALTER DATABASE ${name} SET datestyle = 'German, DMY'`)
      const url = new URL(process.env.TEST_DATABASE_URL as string)
      url.pathname = `/${name}`
      const pool = createPool(url.toString(), () => undefined)
      try {
        const { rows } = await pool.query<{ d: unknown; t: unknown }>(
          `SELECT '2026-03-01'::date AS d,
                  '2026-03-01 10:00:00.5+02'::timestamptz AS t`,
        )
        expect(rows[0]).toEqual({
          d: '2026-03-01',
          t: '2026-03-01T08:00:00.500Z',
        })
      } finally {
        await pool.end()
      }
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      await admin.end()
    }
  })

  it('reports an error on an idle client to the callback, not the process', () =>
    withTestSchema(async (admin, schema) => {
      let reported!: () => void
      const called = new Promise<void>((resolve) => (reported = resolve))
      const pool = createPool(urlForSchema(schema), reported)
      try {
        const client = await pool.connect()
        const { rows } = await client.query<{ pid: number }>(
          'SELECT pg_backend_pid() AS pid',
        )
        client.release()
        await admin.query('SELECT pg_terminate_backend($1)', [rows[0]?.pid])
        await called
      } finally {
        await pool.end().catch(() => undefined)
      }
    }))

  describe('assertSchemaCurrent', () => {
    it('passes on a database migrated to STEPS', () =>
      withTestPool(async (pool, client) => {
        await migrate(client, STEPS)
        await expect(assertSchemaCurrent(pool)).resolves.toBeUndefined()
      }))

    it('rejects an empty database, naming the versions and migrate', () =>
      withTestPool(async (pool) => {
        const error = await assertSchemaCurrent(pool).catch((e: Error) => e)
        expect(error).toBeInstanceOf(ConfigError)
        expect((error as Error).message).toMatch(
          new RegExp(`version 0.*needs ${STEPS.length}.*npm run migrate`),
        )
      }))

    it('rejects an older version', () =>
      withTestPool(async (pool, client) => {
        await migrate(client, STEPS)
        await client.query('DELETE FROM schema_migrations')
        const error = await assertSchemaCurrent(pool).catch((e: Error) => e)
        expect((error as Error).message).toMatch(/version 0.*npm run migrate/)
      }))

    it('rejects a newer version', () =>
      withTestPool(async (pool, client) => {
        await migrate(client, STEPS)
        await client.query(
          "INSERT INTO schema_migrations (version, name) VALUES ($1, 'future')",
          [STEPS.length + 1],
        )
        const error = await assertSchemaCurrent(pool).catch((e: Error) => e)
        expect(error).toBeInstanceOf(ConfigError)
        expect((error as Error).message).toMatch(
          new RegExp(`version ${STEPS.length + 1}.*newer.*${STEPS.length}`),
        )
      }))
  })
})
