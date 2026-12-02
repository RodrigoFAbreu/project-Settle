import type { IncomingMessage, ServerResponse } from 'node:http'
import { open, realpath, stat } from 'node:fs/promises'
import { sep } from 'node:path'
import { pipeline } from 'node:stream/promises'

/**
 * Serves the built site the way container/nginx.conf does (ADR 0007: one
 * origin for the site and the API). Standard library only. Known differences
 * from nginx, on purpose: no compression and no Range requests.
 */
export interface SiteHandler {
  /** Answers a GET or HEAD request. The caller has already routed it here. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>
  /** Rejects unless index.html is a file in the site root. */
  check(): Promise<void>
}

/** nginx's table for the types the build makes, plus the five its conf adds. */
const TYPES: Readonly<Record<string, string>> = {
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  xml: 'text/xml',
  txt: 'text/plain',
  md: 'text/plain',
  js: 'text/javascript',
  mjs: 'text/javascript',
  json: 'application/json',
  webmanifest: 'application/manifest+json',
  wasm: 'application/wasm',
  onnx: 'application/octet-stream',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
}
const DEFAULT_TYPE = 'application/octet-stream'

/** Paths under these never fall back to index.html: they are real 404s. */
const NO_FALLBACK = ['/assets/', '/vendor/', '/icons/']
const IMMUTABLE_PREFIX = '/assets/'

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
} as const

function typeOf(file: string): string {
  const name = file.slice(file.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  if (dot === -1) return DEFAULT_TYPE
  return TYPES[name.slice(dot + 1).toLowerCase()] ?? DEFAULT_TYPE
}

/**
 * The decoded path as clean segments, or undefined when it must be refused:
 * an invalid escape, a NUL, or a ".." segment.
 */
function segmentsOf(rawPath: string): string[] | undefined {
  let decoded: string
  try {
    decoded = decodeURIComponent(rawPath)
  } catch {
    return undefined
  }
  if (decoded.includes('\0')) return undefined
  const segments = decoded.split('/').filter((s) => s !== '' && s !== '.')
  return segments.includes('..') ? undefined : segments
}

function matches(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false
  const strip = (tag: string) => tag.trim().replace(/^W\//, '')
  return header
    .split(',')
    .some((tag) => strip(tag) === '*' || strip(tag) === etag)
}

function isClientGone(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code
  return (
    code === 'ERR_STREAM_PREMATURE_CLOSE' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE'
  )
}

const OUTSIDE = Symbol('outside the site root')

export function createSiteHandler(root: string): SiteHandler {
  let realRoot: Promise<string> | undefined
  const rootReal = () => (realRoot ??= realpath(root))

  /**
   * The file's real path inside the root; undefined when nothing is there;
   * OUTSIDE when the path resolves outside the root (a symlink out), which
   * is a 404 whatever the prefix, never the SPA fallback.
   */
  async function locate(
    segments: string[],
  ): Promise<string | typeof OUTSIDE | undefined> {
    const base = await rootReal()
    let real: string
    try {
      real = await realpath([base, ...segments].join(sep))
    } catch {
      return undefined
    }
    if (real !== base && !real.startsWith(base + sep)) return OUTSIDE
    return real
  }

  function notFound(
    req: IncomingMessage,
    res: ServerResponse,
    cacheControl: string,
  ): void {
    const body = 'Not found\n'
    res.writeHead(404, {
      ...SECURITY_HEADERS,
      'Cache-Control': cacheControl,
      'Content-Type': 'text/plain',
      'Content-Length': Buffer.byteLength(body),
    })
    res.end(req.method === 'HEAD' ? undefined : body)
  }

  async function serve(
    req: IncomingMessage,
    res: ServerResponse,
    real: string,
    publicPath: string,
    cacheControl: string,
  ): Promise<boolean> {
    let file
    try {
      file = await open(real, 'r')
    } catch {
      return false
    }
    try {
      const info = await file.stat()
      if (!info.isFile()) {
        await file.close()
        return false
      }
      const etag = `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`
      const headers = {
        ...SECURITY_HEADERS,
        'Cache-Control': cacheControl,
        ETag: etag,
      }
      if (matches(req.headers['if-none-match'], etag)) {
        await file.close()
        res.writeHead(304, headers)
        res.end()
        return true
      }
      res.writeHead(200, {
        ...headers,
        'Content-Type': typeOf(publicPath),
        'Content-Length': info.size,
      })
      if (req.method === 'HEAD') {
        await file.close()
        res.end()
        return true
      }
      // Closes the descriptor when the file ends or the client hangs up.
      await pipeline(file.createReadStream(), res)
      return true
    } catch (error) {
      await file.close().catch(() => {})
      // A client that hangs up mid-file is not a failure.
      if (isClientGone(error)) return true
      throw error
    }
  }

  return {
    async check() {
      const real = await locate(['index.html'])
      const info =
        real === undefined || real === OUTSIDE ? undefined : await stat(real)
      if (!info?.isFile()) throw new Error('index.html is not in the site')
    },

    async handle(req, res) {
      const raw = req.url ?? ''
      const end = raw.search(/[?#]/)
      const segments = segmentsOf(end === -1 ? raw : raw.slice(0, end))
      if (segments === undefined) {
        notFound(req, res, 'no-cache')
        return
      }
      // "/" is the site's index, so it is typed as one.
      const publicPath = '/' + (segments.join('/') || 'index.html')
      const cacheControl = publicPath.startsWith(IMMUTABLE_PREFIX)
        ? 'public, max-age=31536000, immutable'
        : 'no-cache'

      const real = await locate(
        segments.length === 0 ? ['index.html'] : segments,
      )
      if (real === OUTSIDE) {
        notFound(req, res, cacheControl)
        return
      }
      if (
        real !== undefined &&
        (await serve(req, res, real, publicPath, cacheControl))
      ) {
        return
      }
      if (NO_FALLBACK.some((prefix) => (publicPath + '/').startsWith(prefix))) {
        notFound(req, res, cacheControl)
        return
      }
      const index = await locate(['index.html'])
      if (
        index === undefined ||
        index === OUTSIDE ||
        !(await serve(req, res, index, '/index.html', 'no-cache'))
      ) {
        notFound(req, res, 'no-cache')
      }
    },
  }
}
