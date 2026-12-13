import type { IncomingMessage } from 'node:http'

/** The largest request body a write accepts. */
export const BODY_LIMIT = 64 * 1024

/**
 * The largest body of an expense save: an itemised expense carries the whole
 * bill (up to 100 items, each with up to 20 assignees), a receipt and up to
 * 50 new members. Settlements and every other write keep `BODY_LIMIT`.
 */
export const EXPENSE_BODY_LIMIT = 512 * 1024

export type BodyRefusal =
  | { status: 415; code: 'unsupported_media_type' }
  | { status: 413; code: 'body_too_large' }
  | { status: 400; code: 'invalid_json' }

export type BodyResult =
  { ok: true; value: unknown } | ({ ok: false } & BodyRefusal)

const refuse = <R extends BodyRefusal>(refusal: R): { ok: false } & R => ({
  ok: false,
  ...refusal,
})

function isJsonType(header: string | undefined): boolean {
  if (header === undefined) return false
  const [type] = header.split(';')
  return (type as string).trim().toLowerCase() === 'application/json'
}

/**
 * Reads the request's JSON body. The refusals name a status and a stable
 * code and never quote the input. A body past `limit` bytes is not kept: what
 * is still arriving is discarded, so the caller can answer 413 and close.
 */
export async function readJsonBody(
  req: IncomingMessage,
  limit: number,
): Promise<BodyResult> {
  if (!isJsonType(req.headers['content-type'])) {
    return refuse({ status: 415, code: 'unsupported_media_type' })
  }
  const declared = req.headers['content-length']
  if (declared !== undefined && Number(declared) > limit) {
    req.resume()
    return refuse({ status: 413, code: 'body_too_large' })
  }
  const chunks: Buffer[] = []
  let size = 0
  const outcome = await new Promise<'end' | 'too_large'>((resolve, reject) => {
    req.on('data', (chunk: Buffer) => {
      if (size > limit) return
      size += chunk.length
      if (size > limit) {
        chunks.length = 0
        resolve('too_large')
      } else {
        chunks.push(chunk)
      }
    })
    req.on('end', () => resolve('end'))
    req.on('error', reject)
  })
  if (outcome === 'too_large') {
    return refuse({ status: 413, code: 'body_too_large' })
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(
      Buffer.concat(chunks),
    )
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch {
    return refuse({ status: 400, code: 'invalid_json' })
  }
}
