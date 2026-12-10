import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type pg from 'pg'
import { connect, type Client } from './connect.ts'
import { createPool } from './pool.ts'
import type {
  Expense,
  Household,
  Member,
  Settlement,
} from '../../../shared/src/household.ts'
import {
  EXPENSE_INSERT,
  HOUSEHOLD_INSERT,
  MEMBER_INSERT,
  SETTLEMENT_INSERT,
  expenseToRow,
  householdToRow,
  memberToRow,
  settlementToRow,
} from './records.ts'

const url = process.env.TEST_DATABASE_URL
const required = process.env.SETTLE_REQUIRE_DB === '1'

if (required && !url) {
  throw new Error(
    'SETTLE_REQUIRE_DB=1 but TEST_DATABASE_URL is not set: the database tests would silently not run',
  )
}

/** False when the database tests should be skipped (`describe.skipIf`). */
export const databaseAvailable = Boolean(url)

/** The test database's URL that opens in `schema`. */
export function urlForSchema(schema: string): string {
  const parsed = new URL(url as string)
  parsed.searchParams.set('options', `-c search_path=${schema}`)
  return parsed.toString()
}

/** Runs `body` in a freshly created schema, dropped afterwards. */
export async function withTestSchema(
  body: (
    client: Client,
    schema: string,
    open: () => Promise<Client>,
  ) => Promise<void>,
): Promise<void> {
  const admin = await connect(url as string)
  const schema = `t_${randomBytes(6).toString('hex')}`
  const opened: Client[] = [admin]
  const open = async () => {
    const client = await connect(urlForSchema(schema))
    opened.push(client)
    return client
  }
  try {
    await admin.query(`CREATE SCHEMA ${schema}`)
    await body(await open(), schema, open)
  } finally {
    await admin
      .query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
      .catch(() => undefined)
    await Promise.all(opened.map((c) => c.end().catch(() => undefined)))
  }
}

/**
 * Like `withTestSchema`, with a pool that opens in the same schema. `client`
 * is the setup connection; the pool is ended afterwards.
 */
export async function withTestPool(
  body: (pool: pg.Pool, client: Client, schema: string) => Promise<void>,
): Promise<void> {
  await withTestSchema(async (client, schema) => {
    const pool = createPool(urlForSchema(schema), () => undefined)
    try {
      await body(pool, client, schema)
    } finally {
      await pool.end().catch(() => undefined)
    }
  })
}

const FIXTURES = '../../../app/src/data/fixtures/'

export interface Fixture {
  households: Household[]
  members: Member[]
  expenses: Expense[]
  settlements: Settlement[]
}

/** The app's frozen raw records (`v1.json`, `v2.json`); `_comment` is skipped. */
export function readFixture(name: 'v1' | 'v2'): Fixture {
  const raw = JSON.parse(
    readFileSync(new URL(`${FIXTURES}${name}.json`, import.meta.url), 'utf8'),
  ) as Partial<Fixture>
  return {
    households: raw.households ?? [],
    members: raw.members ?? [],
    expenses: raw.expenses ?? [],
    settlements: raw.settlements ?? [],
  }
}

/** Inserts every record of a fixture at `rev` 1, parents first. */
export async function loadFixture(
  client: Client,
  name: 'v1' | 'v2',
): Promise<Fixture> {
  const fixture = readFixture(name)
  for (const r of fixture.households)
    await client.query(HOUSEHOLD_INSERT, householdToRow(r, 1))
  for (const r of fixture.members)
    await client.query(MEMBER_INSERT, memberToRow(r, 1))
  for (const r of fixture.expenses)
    await client.query(EXPENSE_INSERT, expenseToRow(r, 1))
  for (const r of fixture.settlements)
    await client.query(SETTLEMENT_INSERT, settlementToRow(r, 1))
  return fixture
}
