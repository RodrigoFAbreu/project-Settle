import pg from 'pg'
import { ConfigError } from '../config.ts'
import { SESSION_SETUP, types } from './connect.ts'
import { STEPS } from './migrate.ts'

/** A pooled connection's size and how long a connect may take. */
export const POOL_MAX = 5
export const CONNECT_TIMEOUT_MS = 5_000

/**
 * A pool whose connections read dates and timestamps exactly as `connect`
 * does (same type parsers, ISO `DateStyle`). `onIdleError` is called, with
 * nothing about the error, when an idle client fails: without a listener
 * `pg` would raise it as an uncaught exception.
 */
export function createPool(
  connectionString: string,
  onIdleError: () => void,
): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    types,
    // Runs on each new connection before the pool hands it out.
    verify: (client, done) => {
      client.query(SESSION_SETUP).then(
        () => done(),
        (error: Error) => done(error),
      )
    },
    max: POOL_MAX,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  })
  pool.on('error', () => onIdleError())
  return pool
}

/**
 * Refuses a database that is not at the schema this server was built for: the
 * highest `schema_migrations` row must be `STEPS.length`. The server does not
 * migrate itself (`npm run migrate` does). The messages name versions only.
 */
export async function assertSchemaCurrent(pool: pg.Pool): Promise<void> {
  const expected = STEPS.length
  let current: number
  try {
    const { rows } = await pool.query<{ current: number }>(
      'SELECT coalesce(max(version), 0)::int AS current FROM schema_migrations',
    )
    current = rows[0]?.current ?? 0
  } catch (error) {
    // 42P01: undefined_table, a database nobody has migrated.
    if ((error as { code?: string }).code !== '42P01') throw error
    current = 0
  }
  if (current === expected) return
  if (current > expected) {
    throw new ConfigError(
      `the database is at schema version ${current}, newer than this server's ${expected}: update the server`,
    )
  }
  throw new ConfigError(
    `the database is at schema version ${current}, this server needs ${expected}: run npm run migrate`,
  )
}
