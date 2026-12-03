import type {
  IncomingMessage,
  RequestListener,
  ServerResponse,
} from 'node:http'
import { identify, type Identity } from './identity.ts'
import type { Logger } from './log.ts'
import type { SiteHandler } from './site.ts'

export interface Route {
  /** The name that is logged for a matched route. */
  readonly name: string
  readonly method: string
  readonly path: string
  handle(
    req: IncomingMessage,
    res: ServerResponse,
    identity: Identity,
  ): void | Promise<void>
}

export interface HandlerOptions {
  readonly version: string
  readonly logger: Logger
  /** Test-only: replaces the production routes. */
  readonly routes?: readonly Route[]
  /** The built site. Without it, every non-API path is the JSON 404. */
  readonly site?: Pick<SiteHandler, 'handle'>
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(text),
    ...headers,
  })
  res.end(text)
}

export function healthRoute(version: string): Route {
  return {
    name: 'health',
    method: 'GET',
    path: '/api/health',
    handle: (_req, res) => {
      sendJson(
        res,
        200,
        { status: 'ok', version },
        { 'Cache-Control': 'no-store' },
      )
    },
  }
}

const SITE_ALLOW = 'GET, HEAD'

function isApiPath(path: string): boolean {
  return path === '/api' || path.startsWith('/api/')
}

/** The path alone: the query string is cut off and never kept or logged. */
function pathOf(url: string | undefined): string {
  const raw = url ?? ''
  const end = raw.search(/[?#]/)
  return end === -1 ? raw : raw.slice(0, end)
}

export function createHandler(options: HandlerOptions): RequestListener {
  const { logger } = options
  const routes = options.routes ?? [healthRoute(options.version)]

  return (req, res) => {
    const started = performance.now()
    const method = req.method ?? ''
    let routeName: string | undefined

    const finish = (status: number, failed: boolean) => {
      if (failed) {
        logger.error('request failed', { method, status })
        return
      }
      logger.info('request', {
        method,
        status,
        durationMs: Math.round(performance.now() - started),
        ...(routeName === undefined ? {} : { route: routeName }),
      })
    }

    void (async () => {
      try {
        const path = pathOf(req.url)
        const onPath = routes.filter((route) => route.path === path)
        const route = onPath.find((r) => r.method === method)
        if (route) {
          routeName = route.name
          await route.handle(req, res, identify(req))
        } else if (onPath.length > 0) {
          const allow = [...new Set(onPath.map((r) => r.method))].join(', ')
          sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: allow })
        } else if (options.site === undefined || isApiPath(path)) {
          sendJson(res, 404, { error: 'not_found' })
        } else if (method === 'GET' || method === 'HEAD') {
          routeName = 'site'
          await options.site.handle(req, res)
        } else {
          routeName = 'site'
          sendJson(
            res,
            405,
            { error: 'method_not_allowed' },
            { Allow: SITE_ALLOW },
          )
        }
        finish(res.statusCode, false)
      } catch {
        // The error's text can quote input, so it is never logged.
        if (res.headersSent) {
          res.destroy()
        } else {
          sendJson(res, 500, { error: 'internal' })
        }
        finish(500, true)
      }
    })()
  }
}
