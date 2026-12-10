import { describe, expect, it } from 'vitest'
import { connect, parseTimestamptz } from './connect.ts'
import {
  migrate,
  MigrationError,
  StepFailedError,
  type Step,
} from './migrate.ts'
import {
  databaseAvailable,
  urlForSchema,
  withTestSchema,
} from './testDatabase.ts'

const table = (version: number, name: string): Step => ({
  version,
  name: `create ${name}`,
  up: async (client) => {
    await client.query(`CREATE TABLE ${name} (id integer)`)
    await client.query(`INSERT INTO ${name} VALUES (${version})`)
  },
})

const A = table(1, 'a')
const B = table(2, 'b')
const C = table(3, 'c')

const tableNames = async (client: Parameters<typeof migrate>[0]) =>
  (
    await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = current_schema() ORDER BY table_name`,
    )
  ).rows.map((r) => r.table_name)

describe('parseTimestamptz', () => {
  it('turns the server text into toISOString text in any zone', () => {
    expect(parseTimestamptz('2026-03-01 10:00:00+00')).toBe(
      '2026-03-01T10:00:00.000Z',
    )
    expect(parseTimestamptz('2026-03-01 12:00:00.5+02')).toBe(
      '2026-03-01T10:00:00.500Z',
    )
    expect(parseTimestamptz('2026-03-01 05:30:00.123456-05:30')).toBe(
      '2026-03-01T11:00:00.123Z',
    )
  })

  it('returns text it cannot read unchanged', () => {
    expect(parseTimestamptz('infinity')).toBe('infinity')
  })
})

describe('migration list checks', () => {
  // These need no database: the list is checked before the client is used.
  const unused = {
    query: () => Promise.reject(new Error('the client was used')),
  } as unknown as Parameters<typeof migrate>[0]
  const named = (version: number, name = 'x'): Step => ({
    version,
    name,
    up: () => Promise.resolve(),
  })

  it.each([
    ['a gap', [named(1), named(3)]],
    ['a repeat', [named(1), named(1)]],
    ['a start at zero', [named(0), named(1)]],
    ['an unnamed step', [named(1, '  ')]],
  ])('refuses %s before touching the database', async (_label, steps) => {
    await expect(migrate(unused, steps)).rejects.toBeInstanceOf(MigrationError)
  })
})

describe.skipIf(!databaseAvailable)('database types', () => {
  it('returns a date, a timestamptz and an integer as decided', () =>
    withTestSchema(async (client) => {
      await client.query("SET TIME ZONE 'Asia/Tokyo'")
      const { rows } = await client.query<Record<string, unknown>>(
        `SELECT '2026-03-01'::date AS d,
                '2026-03-01T10:00:00.5Z'::timestamptz AS t,
                7::integer AS i, 3::smallint AS s`,
      )
      expect(rows[0]).toEqual({
        d: '2026-03-01',
        t: '2026-03-01T10:00:00.500Z',
        i: 7,
        s: 3,
      })
    }))

  it('reads ISO text even when the session asks for another DateStyle', () =>
    withTestSchema(async (_client, schema) => {
      // A connection string (or a server default) asking for SQL style: the
      // client still pins ISO, so the parsers above get the text they read.
      const url = new URL(urlForSchema(schema))
      url.searchParams.set('options', '-c DateStyle=SQL,DMY')
      const client = await connect(url.toString())
      try {
        const { rows } = await client.query<Record<string, unknown>>(
          `SELECT '2026-03-01'::date AS d,
                  '2026-03-01T10:00:00.5Z'::timestamptz AS t`,
        )
        expect(rows[0]).toEqual({
          d: '2026-03-01',
          t: '2026-03-01T10:00:00.500Z',
        })
        // The option did reach the server: RESET returns to it.
        await client.query('RESET DateStyle')
        const shown = await client.query<{ DateStyle: string }>(
          'SHOW DateStyle',
        )
        expect(shown.rows[0]?.DateStyle).toBe('SQL, DMY')
      } finally {
        await client.end()
      }
    }))
})

describe.skipIf(!databaseAvailable)('migrate', () => {
  it('applies every step in order to an empty database, then nothing', () =>
    withTestSchema(async (client) => {
      expect(await migrate(client, [A, B])).toEqual([1, 2])
      expect(await tableNames(client)).toEqual(['a', 'b', 'schema_migrations'])
      const { rows } = await client.query<{ version: number; name: string }>(
        'SELECT version, name FROM schema_migrations ORDER BY version',
      )
      expect(rows).toEqual([
        { version: 1, name: 'create a' },
        { version: 2, name: 'create b' },
      ])
      expect(await migrate(client, [A, B])).toEqual([])
    }))

  it('applies steps added later from where the first run stopped', () =>
    withTestSchema(async (client) => {
      await migrate(client, [A])
      expect(await migrate(client, [A, B, C])).toEqual([2, 3])
      expect(await tableNames(client)).toContain('c')
    }))

  it('rolls a failed step back, keeping the earlier version and its rows', () =>
    withTestSchema(async (client) => {
      await migrate(client, [A])
      const failing: Step = {
        version: 2,
        name: 'fails late',
        up: async (c) => {
          await c.query('CREATE TABLE b (id integer)')
          throw new Error('boom')
        },
      }
      const error = await migrate(client, [A, failing]).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(StepFailedError)
      expect((error as StepFailedError).version).toBe(2)
      expect((error as StepFailedError).message).toContain('boom')
      expect(await tableNames(client)).toEqual(['a', 'schema_migrations'])
      const versions = await client.query<{ version: number }>(
        'SELECT version FROM schema_migrations',
      )
      expect(versions.rows).toEqual([{ version: 1 }])
      const a = await client.query('SELECT id FROM a')
      expect(a.rows).toEqual([{ id: 1 }])
    }))

  it('runs a fresh database in one transaction: step 2 failing undoes step 1', () =>
    withTestSchema(async (client) => {
      const failing: Step = {
        version: 2,
        name: 'fails',
        up: () => Promise.reject(new Error('nope')),
      }
      await expect(migrate(client, [A, failing])).rejects.toBeInstanceOf(
        StepFailedError,
      )
      expect(await tableNames(client)).toEqual([])
    }))

  it('refuses a database newer than the list and changes nothing', () =>
    withTestSchema(async (client) => {
      await migrate(client, [A, B, C])
      const before = await tableNames(client)
      const error = await migrate(client, [A, B]).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(MigrationError)
      expect(error).not.toBeInstanceOf(StepFailedError)
      expect((error as Error).message).toMatch(/3.*2/)
      expect(await tableNames(client)).toEqual(before)
      const { rows } = await client.query(
        'SELECT version FROM schema_migrations',
      )
      expect(rows).toHaveLength(3)
    }))

  it('applies each step once when two runs start together', () =>
    withTestSchema(async (client, _schema, open) => {
      const other = await open()
      const [one, two] = await Promise.all([
        migrate(client, [A, B]),
        migrate(other, [A, B]),
      ])
      expect([one, two].sort((x, y) => y.length - x.length)).toEqual([
        [1, 2],
        [],
      ])
      const { rows } = await client.query('SELECT id FROM a')
      expect(rows).toHaveLength(1)
    }))

  it('applies each step once when two runs start together under REPEATABLE READ', () =>
    withTestSchema(async (client, _schema, open) => {
      // A database whose default isolation is stricter than READ COMMITTED:
      // the run that waits for the lock must still see the other's steps.
      const other = await open()
      for (const c of [client, other]) {
        await c.query("SET default_transaction_isolation TO 'repeatable read'")
      }
      const [one, two] = await Promise.all([
        migrate(client, [A, B]),
        migrate(other, [A, B]),
      ])
      expect([one, two].sort((x, y) => y.length - x.length)).toEqual([
        [1, 2],
        [],
      ])
    }))
})

describe('connect', () => {
  it('rejects a refused connection instead of hanging', async () => {
    // Needs no database: nothing listens on port 1.
    await expect(
      connect('postgres://u:p@127.0.0.1:1/none'),
    ).rejects.toBeInstanceOf(Error)
  })
})
