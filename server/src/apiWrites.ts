import type { IncomingMessage, ServerResponse } from 'node:http'
import type pg from 'pg'
import { BODY_LIMIT, readJsonBody } from './body.ts'
import { sendProblem, type Params, type Route } from './handler.ts'
import {
  addMember,
  createHousehold,
  deleteMember,
  replaceHousehold,
  replaceMember,
  type WriteCode,
  type WriteFailure,
} from './db/writes.ts'
import { isValidId, type Stored } from './db/records.ts'

export const NO_STORE = { 'Cache-Control': 'no-store' }
export const BASE = '/api/v1/households'

export const STATUS: Record<WriteCode, number> = {
  invalid_id: 422,
  invalid_record: 422,
  id_mismatch: 422,
  immutable_field: 422,
  household_not_found: 404,
  member_not_found: 404,
  version_conflict: 409,
  already_exists: 409,
  id_in_use: 409,
  member_limit: 409,
  member_in_use: 409,
  missing_reference: 409,
  expense_not_found: 404,
  settlement_not_found: 404,
}

export type Accepted = { kind: 'create' } | { kind: 'replace'; rev: number }

type Precondition = Accepted | { kind: 'refused'; status: number; code: string }

/**
 * `If-Match` is exactly one strong tag `"<digits>"` and `If-None-Match`
 * exactly `*`. Neither is 428; both, or an unusable one, is 400.
 */
function preconditionOf(
  req: IncomingMessage,
  allowCreate: boolean,
): Precondition {
  const match = req.headers['if-match']
  const noneMatch = req.headers['if-none-match']
  const bad: Precondition = {
    kind: 'refused',
    status: 400,
    code: 'invalid_precondition',
  }
  if (match === undefined && noneMatch === undefined) {
    return { kind: 'refused', status: 428, code: 'precondition_required' }
  }
  if (match !== undefined && noneMatch !== undefined) return bad
  if (noneMatch !== undefined) {
    return allowCreate && noneMatch === '*' ? { kind: 'create' } : bad
  }
  const tag = /^"(0|[1-9][0-9]*)"$/.exec(match as string)
  const rev = tag === null ? NaN : Number(tag[1])
  return Number.isSafeInteger(rev) ? { kind: 'replace', rev } : bad
}

function etag(stored: Stored<unknown>): Record<string, string> {
  return { ETag: `"${stored.rev}"` }
}

/** Answers `stored` (its record, or `payload` when the answer wraps it). */
export function sendRecord(
  res: ServerResponse,
  status: 200 | 201,
  stored: Stored<unknown>,
  location?: string,
  payload: unknown = stored.record,
): void {
  const text = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(text),
    ...NO_STORE,
    ...etag(stored),
    ...(location === undefined ? {} : { Location: location }),
  })
  res.end(text)
}

export function sendFailure(res: ServerResponse, failure: WriteFailure): void {
  const extra: { current?: unknown; reason?: string } = {}
  if (failure.current !== undefined) {
    extra.current = { record: failure.current.record, rev: failure.current.rev }
  }
  if (failure.reason !== undefined) extra.reason = failure.reason
  sendProblem(res, STATUS[failure.code], failure.code, NO_STORE, extra)
}

/** The path's ids, then the query, then the preconditions. */
export function checked(
  req: IncomingMessage,
  res: ServerResponse,
  ids: string[],
  allowCreate: boolean,
): Accepted | null {
  if (!ids.every(isValidId)) {
    sendProblem(res, 422, 'invalid_id')
    return null
  }
  if ((req.url ?? '').split('#')[0]?.includes('?')) {
    sendProblem(res, 400, 'invalid_query')
    return null
  }
  const precondition = preconditionOf(req, allowCreate)
  if (precondition.kind === 'refused') {
    sendProblem(res, precondition.status, precondition.code)
    return null
  }
  return precondition
}

/** The JSON body, or `null` after the refusal has been sent. */
export async function bodyOf(
  req: IncomingMessage,
  res: ServerResponse,
  limit: number = BODY_LIMIT,
): Promise<{ value: unknown } | null> {
  const body = await readJsonBody(req, limit)
  if (body.ok) return { value: body.value }
  if (body.status === 413) {
    // What is left of the body is not read: the connection closes.
    res.once('finish', () => req.destroy())
    sendProblem(res, 413, body.code, { Connection: 'close' })
  } else {
    sendProblem(res, body.status, body.code)
  }
  return null
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The household and member writes of `/api/v1` (ADR 0007, decisions 5 to 7). */
export function writeRoutes(pool: pg.Pool): Route[] {
  const memberPath = `${BASE}/:householdId/members/:memberId`
  const ids = (params: Params) => [
    params.householdId as string,
    params.memberId as string,
  ]

  const householdPut: Route = {
    name: 'households.put',
    method: 'PUT',
    path: `${BASE}/:householdId`,
    handle: async (req, res, _identity, params) => {
      const id = params.householdId as string
      const precondition = checked(req, res, [id], true)
      if (precondition === null) return
      const body = await bodyOf(req, res)
      if (body === null) return
      if (precondition.kind === 'create') {
        const { value } = body
        if (!isObject(value)) return sendProblem(res, 422, 'invalid_record')
        const made = await createHousehold(
          pool,
          id,
          value.household,
          value.members,
        )
        if (made.ok) sendRecord(res, 201, made.stored, `${BASE}/${id}`)
        else sendFailure(res, made)
      } else {
        const done = await replaceHousehold(
          pool,
          id,
          body.value,
          precondition.rev,
        )
        if (done.ok) sendRecord(res, 200, done.stored)
        else sendFailure(res, done)
      }
    },
  }

  const memberPut: Route = {
    name: 'members.put',
    method: 'PUT',
    path: memberPath,
    handle: async (req, res, _identity, params) => {
      const [householdId, memberId] = ids(params) as [string, string]
      const precondition = checked(req, res, [householdId, memberId], true)
      if (precondition === null) return
      const body = await bodyOf(req, res)
      if (body === null) return
      if (precondition.kind === 'create') {
        const added = await addMember(pool, householdId, memberId, body.value)
        if (added.ok) {
          sendRecord(
            res,
            201,
            added.stored,
            `${BASE}/${householdId}/members/${memberId}`,
          )
        } else sendFailure(res, added)
      } else {
        const done = await replaceMember(
          pool,
          householdId,
          memberId,
          body.value,
          precondition.rev,
        )
        if (done.ok) sendRecord(res, 200, done.stored)
        else sendFailure(res, done)
      }
    },
  }

  const memberDelete: Route = {
    name: 'members.delete',
    method: 'DELETE',
    path: memberPath,
    handle: async (req, res, _identity, params) => {
      const [householdId, memberId] = ids(params) as [string, string]
      const precondition = checked(req, res, [householdId, memberId], false)
      if (precondition === null) return
      if (precondition.kind !== 'replace') {
        return sendProblem(res, 400, 'invalid_precondition')
      }
      const done = await deleteMember(
        pool,
        householdId,
        memberId,
        precondition.rev,
      )
      if (done.ok) {
        res.writeHead(204, NO_STORE)
        res.end()
      } else sendFailure(res, done)
    },
  }

  return [householdPut, memberPut, memberDelete]
}
