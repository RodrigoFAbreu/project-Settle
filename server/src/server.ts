import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { ConfigError, type Config } from './config.ts'
import { createHandler, type Route } from './handler.ts'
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
  const handler = createHandler({
    version: config.version,
    logger,
    routes: options.routes,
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

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.port, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const port = (server.address() as AddressInfo).port

  let stopped: Promise<void> | undefined
  const shutdown = (): Promise<void> => {
    stopped ??= new Promise<void>((resolve) => {
      stopping = true
      const timer = setTimeout(() => server.closeAllConnections(), graceMs)
      server.close(() => {
        clearTimeout(timer)
        resolve()
      })
      server.closeIdleConnections()
    })
    return stopped
  }

  return { port, server, shutdown }
}
