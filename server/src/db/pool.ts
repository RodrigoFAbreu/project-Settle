import pg from 'pg'
import { SESSION_SETUP, types } from './connect.ts'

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
