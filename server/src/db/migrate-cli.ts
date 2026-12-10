import { ConfigError, loadConfig } from '../config.ts'
import { createLogger } from '../log.ts'
import { connect } from './connect.ts'
import { migrate, MigrationError, STEPS } from './migrate.ts'

const logger = createLogger((line) => process.stdout.write(line))

/** The URL carries a password: it is never printed, even inside an error. */
function scrub(text: string, url: string): string {
  const secrets = [url]
  try {
    const { password } = new URL(url)
    if (password) secrets.push(password, decodeURIComponent(password))
  } catch {
    // Not a URL: the whole text is already in the list.
  }
  return secrets.reduce((acc, s) => acc.split(s).join('[redacted]'), text)
}

let databaseUrl: string | undefined
try {
  databaseUrl = loadConfig(process.env).databaseUrl
  if (databaseUrl === undefined) {
    throw new ConfigError('DATABASE_URL is required to migrate')
  }
} catch (error) {
  if (error instanceof ConfigError) {
    process.stderr.write(`${error.message}\n`)
    process.exit(1)
  }
  throw error
}

const url = databaseUrl
let code = 0
try {
  const client = await connect(url)
  try {
    const applied = await migrate(client, STEPS)
    for (const version of applied) {
      const step = STEPS[version - 1]
      logger.info('applied migration', {
        version,
        name: step?.name ?? '',
      })
    }
    logger.info('migrations complete', { applied: applied.length })
  } finally {
    await client.end().catch(() => undefined)
  }
} catch (error) {
  code = 1
  const text = error instanceof Error ? error.message : String(error)
  const kind =
    error instanceof MigrationError ? 'migration failed' : 'could not migrate'
  process.stderr.write(`${kind}: ${scrub(text, url)}\n`)
}
process.exit(code)
