import pg from 'pg'

/** A client the migration runner and the record mapping can use. */
export type Client = pg.Client

const OID_INT2 = 21
const OID_INT4 = 23
const OID_DATE = 1082
const OID_TIMESTAMPTZ = 1184
const OID_JSON = 114
const OID_JSONB = 3802

/**
 * `2026-03-01 10:00:00.5+00` (any session zone) to `2026-03-01T10:00:00.500Z`.
 * Text that is not that form is returned unchanged.
 */
export function parseTimestamptz(text: string): string {
  const match =
    /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d(?:\.\d+)?)([+-]\d\d)(?::?(\d\d))?$/.exec(
      text,
    )
  const date = match
    ? new Date(`${match[1]}T${match[2]}${match[3]}:${match[4] ?? '00'}`)
    : new Date(NaN)
  // Text it cannot read (`infinity`, a BC date, a year past 9999) comes back
  // as it is: throwing here would fail a whole list over one corrupt row.
  // `records.ts` rejects such a value at the row boundary.
  return Number.isNaN(date.getTime()) ? text : date.toISOString()
}

/**
 * The driver's types are decided here and nowhere else: a `date` is its
 * `YYYY-MM-DD` string, a `timestamptz` is `Date#toISOString()` text and an
 * `integer` is a number, a `jsonb` is its parsed value, whatever the session's time zone.
 */
export const types = {
  getTypeParser(oid: number): (text: string) => unknown {
    if (oid === OID_DATE) return (text: string) => text
    if (oid === OID_TIMESTAMPTZ) return parseTimestamptz
    if (oid === OID_JSON || oid === OID_JSONB) {
      return (text: string) => JSON.parse(text) as unknown
    }
    if (oid === OID_INT2 || oid === OID_INT4)
      return (text: string) => Number(text)
    return (text: string) => text
  },
}

/**
 * Opens a connected client. The caller ends it. The session's `DateStyle` is
 * pinned to ISO, because a `date` and a `timestamptz` are sent as text in that
 * style and the parsers above read only ISO, whatever the server's default.
 */
export const SESSION_SETUP = "SET DateStyle TO 'ISO, MDY'"

export async function connect(connectionString: string): Promise<Client> {
  const client = new pg.Client({ connectionString, types })
  await client.connect()
  try {
    await client.query(SESSION_SETUP)
  } catch (error) {
    await client.end().catch(() => undefined)
    throw error
  }
  return client
}
