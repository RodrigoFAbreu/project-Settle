import type {
  IncomingMessage,
  RequestListener,
  ServerResponse,
} from 'node:http'
import { identify, type Identity } from './identity.ts'
import type { Logger } from './log.ts'
import type { SiteHandler } from './site.ts'

/** A route's path segments that were `:name` in its pattern, decoded. */
export type Params = Readonly<Record<string, string>>

export interface Route {
  /** The name that is logged for a matched route. */
  readonly name: string
  readonly method: string
  /**
   * An exact path, or one with `:name` segments, each matching one non-empty
   * segment that is percent-decoded and passed to `handle` as `params`.
   */
  readonly path: string
  handle(
    req: IncomingMessage,
    res: ServerResponse,
    identity: Identity,
    params: Params,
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

export function sendJson(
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

/** The members a write's problem may add: the stored record, and a reason. */
export interface ProblemExtras {
  readonly current?: unknown
  readonly reason?: string
}

/**
 * Every error under `/api/v1` is `application/problem+json` with a stable
 * `code` and no text that quotes input (ADR 0007, decision 5).
 */
export function sendProblem(
  res: ServerResponse,
  status: number,
  code: string,
  headers: Record<string, string> = {},
  extra: ProblemExtras = {},
): void {
  const body: Record<string, unknown> = { type: 'about:blank', status, code }
  // The extras follow the fixed members and cannot replace them.
  for (const [key, value] of Object.entries(extra)) {
    if (!(key in body) && value !== undefined) body[key] = value
  }
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/problem+json',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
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

function isV1Path(path: string): boolean {
  return path === '/api/v1' || path.startsWith('/api/v1/')
}

/** The route's decoded params when `path` matches its pattern, else `null`. */
function matchPath(pattern: string, path: string): Params | null {
  if (!pattern.includes(':')) return pattern === path ? {} : null
  const want = pattern.split('/')
  const have = path.split('/')
  if (want.length !== have.length) return null
  const params: Record<string, string> = {}
  for (const [i, part] of want.entries()) {
    const segment = have[i] as string
    if (part.startsWith(':')) {
      if (segment === '') return null
      try {
        params[part.slice(1)] = decodeURIComponent(segment)
      } catch {
        return null
      }
    } else if (part !== segment) {
      return null
    }
  }
  return params
}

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
      let path = ''
      try {
        path = pathOf(req.url)
        const v1 = isV1Path(path)
        // An exact path wins over a pattern.
        const onPath = routes
          .flatMap((route) => {
            const params = matchPath(route.path, path)
            return params === null ? [] : [{ route, params }]
          })
          .sort(
            (a, b) =>
              Number(a.route.path.includes(':')) -
              Number(b.route.path.includes(':')),
          )
        const found = onPath.find((m) => m.route.method === method)
        if (found) {
          routeName = found.route.name
          await found.route.handle(req, res, identify(req), found.params)
        } else if (onPath.length > 0) {
          const allow = [...new Set(onPath.map((m) => m.route.method))].join(
            ', ',
          )
          if (v1) sendProblem(res, 405, 'method_not_allowed', { Allow: allow })
          else
            sendJson(
              res,
              405,
              { error: 'method_not_allowed' },
              { Allow: allow },
            )
        } else if (v1) {
          sendProblem(res, 404, 'not_found')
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
        } else if (isV1Path(path)) {
          sendProblem(res, 500, 'internal')
        } else {
          sendJson(res, 500, { error: 'internal' })
        }
        finish(500, true)
      }
    })()
  }
}
