import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type pg from 'pg'
import { ConfigError, type Config } from './config.ts'
import { apiRoutes } from './api.ts'
import { writeRoutes } from './apiWrites.ts'
import { ledgerWriteRoutes } from './apiLedgerWrites.ts'
import { assertSchemaCurrent, createPool } from './db/pool.ts'
import { scrub } from './db/scrub.ts'
import { createHandler, healthRoute, type Route } from './handler.ts'
import type { Logger } from './log.ts'
import { createSiteHandler } from './site.ts'

export interface StartOptions {
  /** How long shutdown waits for requests in flight. Default 10 s. */
  readonly graceMs?: number
  /** Test-only: passed through to the handler. */
  readonly routes?: readonly Route[]
}

export interface RunningServer {
  readonly port: number
  readonly server: Server
  /** Stops accepting, lets requests in flight finish, then resolves. */
  shutdown(): Promise<void>
}

const DEFAULT_GRACE_MS = 10_000

export async function startServer(
  config: Config,
  logger: Logger,
  options: StartOptions = {},
): Promise<RunningServer> {
  const graceMs = options.graceMs ?? DEFAULT_GRACE_MS
  const site =
    config.siteDir === undefined ? undefined : createSiteHandler(config.siteDir)
  if (site) {
    try {
      await site.check()
    } catch {
      throw new ConfigError(
        'SITE_DIR must be a directory that holds index.html',
      )
    }
  }
  let pool: pg.Pool | undefined
  if (config.databaseUrl !== undefined) {
    const url = config.databaseUrl
    pool = createPool(url, () => logger.error('database connection error'))
    try {
      await assertSchemaCurrent(pool)
    } catch (error) {
      await pool.end().catch(() => undefined)
      if (error instanceof ConfigError) throw error
      const text = error instanceof Error ? error.message : String(error)
      throw new ConfigError(
        `could not connect to the database: ${scrub(text, url)}`,
      )
    }
  }
  const routes =
    options.routes ??
    (pool
      ? [
          healthRoute(config.version),
          ...apiRoutes(pool),
          ...writeRoutes(pool),
          ...ledgerWriteRoutes(pool),
        ]
      : undefined)
  const handler = createHandler({
    version: config.version,
    logger,
    routes,
    site,
  })
  let stopping = false

  const server = createServer((req, res) => {
    // A busy socket would stay open as an idle keep-alive one after its
    // response and hold close() up, so a response that starts once stopping
    // has begun says Connection: close, even if its request came earlier.
    const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => unknown
    res.writeHead = ((...args: unknown[]) => {
      if (stopping && !res.headersSent) res.setHeader('Connection', 'close')
      return writeHead(...args)
    }) as typeof res.writeHead
    handler(req, res)
  })

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(config.port, () => {
        server.off('error', reject)
        resolve()
      })
    })
  } catch (error) {
    await pool?.end().catch(() => undefined)
    throw error
  }
  const port = (server.address() as AddressInfo).port

  let stopped: Promise<void> | undefined
  const shutdown = (): Promise<void> => {
    stopped ??= new Promise<void>((resolve) => {
      stopping = true
      const timer = setTimeout(() => server.closeAllConnections(), graceMs)
      server.close(() => {
        clearTimeout(timer)
        // The pool ends after the HTTP server has closed.
        void (pool?.end() ?? Promise.resolve())
          .catch(() => undefined)
          .then(resolve)
      })
      server.closeIdleConnections()
    })
    return stopped
  }

  return { port, server, shutdown }
}
