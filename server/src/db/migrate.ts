import type { Client } from './connect.ts'
import { schemaV1 } from './schema.ts'

export interface Step {
  /** 1, 2, 3, ... with no gaps or repeats. */
  readonly version: number
  readonly name: string
  readonly up: (client: Client) => Promise<void>
}

export class MigrationError extends Error {}

/** A step threw. Everything the run did is rolled back. */
export class StepFailedError extends MigrationError {
  readonly version: number
  readonly stepName: string
  constructor(step: Step, cause: unknown) {
    super(
      `migration ${step.version} (${step.name}) failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      { cause },
    )
    this.version = step.version
    this.stepName = step.name
  }
}

/** The production list. Each later schema change is one more step. */
export const STEPS: readonly Step[] = [schemaV1]

/** Arbitrary, but the same for every instance of the server. */
const LOCK_KEY = 7352001

function check(steps: readonly Step[]): void {
  steps.forEach((step, index) => {
    if (step.version !== index + 1) {
      throw new MigrationError(
        `migration versions must be 1, 2, 3, ... in order: found ${step.version} at position ${index + 1}`,
      )
    }
    if (step.name.trim() === '') {
      throw new MigrationError(`migration ${step.version} has no name`)
    }
  })
}

async function rollback(client: Client): Promise<void> {
  try {
    await client.query('ROLLBACK')
  } catch {
    // The original error is the one worth reporting.
  }
}

/**
 * Applies every step above the database's version, in one transaction, and
 * returns the versions it applied. Two runs at once apply each step once.
 * Steps run on the given client inside that transaction and must not commit.
 */
export async function migrate(
  client: Client,
  steps: readonly Step[],
): Promise<number[]> {
  check(steps)
  const applied: number[] = []
  let running: Step | undefined
  // READ COMMITTED whatever the database's default: a run that waited for the
  // lock must see the steps the other run committed, so each statement after
  // the lock needs a fresh snapshot.
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
  try {
    await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY])
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version integer PRIMARY KEY,
         name text NOT NULL,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    )
    const { rows } = await client.query<{ current: number }>(
      'SELECT coalesce(max(version), 0) AS current FROM schema_migrations',
    )
    const current = rows[0]?.current ?? 0
    if (current > steps.length) {
      throw new MigrationError(
        `the database is at migration ${current} but this server knows only ${steps.length}: refusing to touch it`,
      )
    }
    for (const step of steps.slice(current)) {
      running = step
      await step.up(client)
      running = undefined
      await client.query(
        'INSERT INTO schema_migrations (version, name) VALUES ($1, $2)',
        [step.version, step.name],
      )
      applied.push(step.version)
    }
    await client.query('COMMIT')
  } catch (error) {
    await rollback(client)
    if (running && !(error instanceof MigrationError)) {
      throw new StepFailedError(running, error)
    }
    throw error
  }
  return applied
}
