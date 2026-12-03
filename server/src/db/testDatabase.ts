import { randomBytes } from 'node:crypto'
import { connect, type Client } from './connect.ts'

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
