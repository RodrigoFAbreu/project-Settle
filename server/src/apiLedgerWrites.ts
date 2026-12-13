import type pg from 'pg'
import { EXPENSE_BODY_LIMIT } from './body.ts'
import { sendProblem, type Route } from './handler.ts'
import {
  BASE,
  NO_STORE,
  bodyOf,
  checked,
  sendFailure,
  sendRecord,
} from './apiWrites.ts'
import {
  deleteExpense,
  deleteSettlement,
  saveExpense,
  saveSettlement,
} from './db/ledgerWrites.ts'
import type { Deleted } from './db/writes.ts'

/** The expense and settlement writes of `/api/v1` (ADR 0007, decisions 5 to 7). */
export function ledgerWriteRoutes(pool: pg.Pool): Route[] {
  const expensePath = `${BASE}/:householdId/expenses/:expenseId`
  const settlementPath = `${BASE}/:householdId/settlements/:settlementId`

  const expensePut: Route = {
    name: 'expenses.put',
    method: 'PUT',
    path: expensePath,
    handle: async (req, res, _identity, params) => {
      const householdId = params.householdId as string
      const expenseId = params.expenseId as string
      const precondition = checked(req, res, [householdId, expenseId], true)
      if (precondition === null) return
      const body = await bodyOf(req, res, EXPENSE_BODY_LIMIT)
      if (body === null) return
      const saved = await saveExpense(
        pool,
        householdId,
        expenseId,
        body.value,
        precondition.kind === 'create' ? 'create' : { rev: precondition.rev },
      )
      if (!saved.ok) return sendFailure(res, saved)
      const envelope = {
        expense: saved.stored.record,
        members: saved.members.map((m) => m.record),
      }
      if (precondition.kind === 'create') {
        sendRecord(
          res,
          201,
          saved.stored,
          `${BASE}/${householdId}/expenses/${expenseId}`,
          envelope,
        )
      } else sendRecord(res, 200, saved.stored, undefined, envelope)
    },
  }

  const settlementPut: Route = {
    name: 'settlements.put',
    method: 'PUT',
    path: settlementPath,
    handle: async (req, res, _identity, params) => {
      const householdId = params.householdId as string
      const settlementId = params.settlementId as string
      const precondition = checked(req, res, [householdId, settlementId], true)
      if (precondition === null) return
      const body = await bodyOf(req, res)
      if (body === null) return
      const saved = await saveSettlement(
        pool,
        householdId,
        settlementId,
        body.value,
        precondition.kind === 'create' ? 'create' : { rev: precondition.rev },
      )
      if (!saved.ok) return sendFailure(res, saved)
      if (precondition.kind === 'create') {
        sendRecord(
          res,
          201,
          saved.stored,
          `${BASE}/${householdId}/settlements/${settlementId}`,
        )
      } else sendRecord(res, 200, saved.stored)
    },
  }

  const remove = (
    name: string,
    path: string,
    idName: 'expenseId' | 'settlementId',
    run: (householdId: string, id: string, rev: number) => Promise<Deleted>,
  ): Route => ({
    name,
    method: 'DELETE',
    path,
    handle: async (req, res, _identity, params) => {
      const householdId = params.householdId as string
      const id = params[idName] as string
      const precondition = checked(req, res, [householdId, id], false)
      if (precondition === null) return
      if (precondition.kind !== 'replace') {
        return sendProblem(res, 400, 'invalid_precondition')
      }
      const done = await run(householdId, id, precondition.rev)
      if (done.ok) {
        res.writeHead(204, NO_STORE)
        res.end()
      } else sendFailure(res, done)
    },
  })

  return [
    expensePut,
    remove('expenses.delete', expensePath, 'expenseId', (h, id, rev) =>
      deleteExpense(pool, h, id, rev),
    ),
    settlementPut,
    remove('settlements.delete', settlementPath, 'settlementId', (h, id, rev) =>
      deleteSettlement(pool, h, id, rev),
    ),
  ]
}
