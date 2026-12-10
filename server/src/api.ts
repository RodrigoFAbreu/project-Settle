import type { IncomingMessage, ServerResponse } from 'node:http'
import type pg from 'pg'
import { sendJson, sendProblem, type Params, type Route } from './handler.ts'
import {
  expensesWithReceiptKey,
  getExpense,
  getHousehold,
  getSettlement,
  listExpenses,
  listHouseholds,
  listMembers,
  listSettlements,
} from './db/reads.ts'
import type { Stored } from './db/records.ts'

const NO_STORE = { 'Cache-Control': 'no-store' }

/** The query's parameter names and values, in the order sent. */
function queryOf(req: IncomingMessage): [string, string][] {
  const raw = req.url ?? ''
  const at = raw.indexOf('?')
  if (at === -1) return []
  const end = raw.indexOf('#', at)
  const query = raw.slice(at + 1, end === -1 ? undefined : end)
  return [...new URLSearchParams(query)]
}

/** A route that reads no query parameter: any one is a 400. */
function noQuery(req: IncomingMessage, res: ServerResponse): boolean {
  if (queryOf(req).length === 0) return true
  sendProblem(res, 400, 'invalid_query')
  return false
}

function sendStored<T>(res: ServerResponse, stored: Stored<T>): void {
  sendJson(res, 200, stored.record, { ...NO_STORE, ETag: `"${stored.rev}"` })
}

function sendOne<T>(res: ServerResponse, stored: Stored<T> | null): void {
  if (stored === null) sendProblem(res, 404, 'not_found')
  else sendStored(res, stored)
}

type Reader = (params: Params, res: ServerResponse) => Promise<void>

function get(name: string, path: string, read: Reader): Route {
  return {
    name,
    method: 'GET',
    path,
    handle: async (req, res, _identity, params) => {
      if (!noQuery(req, res)) return
      await read(params, res)
    },
  }
}

/** The eight read routes of `/api/v1` (ADR 0007, decision 5). */
export function apiRoutes(pool: pg.Pool): Route[] {
  const base = '/api/v1/households'
  const list = <T>(
    res: ServerResponse,
    listed: { items: T[]; unreadable: number },
  ) => sendJson(res, 200, listed, NO_STORE)
  const id = (params: Params, key: string) => params[key] as string

  const expensesList: Route = {
    name: 'expenses.list',
    method: 'GET',
    path: `${base}/:householdId/expenses`,
    handle: async (req, res, _identity, params) => {
      const query = queryOf(req)
      const householdId = id(params, 'householdId')
      if (query.length === 0) {
        list(res, await listExpenses(pool, householdId))
        return
      }
      const [first] = query
      if (
        query.length !== 1 ||
        first?.[0] !== 'receiptKey' ||
        first[1] === ''
      ) {
        sendProblem(res, 400, 'invalid_query')
        return
      }
      const items = await expensesWithReceiptKey(pool, householdId, first[1])
      sendJson(res, 200, { items }, NO_STORE)
    },
  }

  return [
    get('households.list', base, async (_p, res) =>
      list(res, await listHouseholds(pool)),
    ),
    get('households.get', `${base}/:householdId`, async (p, res) =>
      sendOne(res, await getHousehold(pool, id(p, 'householdId'))),
    ),
    get('members.list', `${base}/:householdId/members`, async (p, res) =>
      list(res, await listMembers(pool, id(p, 'householdId'))),
    ),
    expensesList,
    get(
      'expenses.get',
      `${base}/:householdId/expenses/:expenseId`,
      async (p, res) =>
        sendOne(
          res,
          await getExpense(pool, id(p, 'householdId'), id(p, 'expenseId')),
        ),
    ),
    get(
      'settlements.list',
      `${base}/:householdId/settlements`,
      async (p, res) =>
        list(res, await listSettlements(pool, id(p, 'householdId'))),
    ),
    get(
      'settlements.get',
      `${base}/:householdId/settlements/:settlementId`,
      async (p, res) =>
        sendOne(
          res,
          await getSettlement(
            pool,
            id(p, 'householdId'),
            id(p, 'settlementId'),
          ),
        ),
    ),
  ]
}
