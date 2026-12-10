export interface Config {
  readonly port: number
  /** The API's database. Unset: no `/api/v1` routes. It carries a password: never log it. */
  readonly databaseUrl: string | undefined
  readonly version: string
  /** The built site's directory. Unset: the server answers the API only. */
  readonly siteDir: string | undefined
}

export class ConfigError extends Error {}

const DEFAULT_PORT = 3000
const DEFAULT_VERSION = '0.0.0-dev'

/** An unset or empty variable counts as unset. */
function read(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name]
  return value === undefined || value === '' ? undefined : value
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_PORT
  const port = /^\d{1,5}$/.test(raw) ? Number(raw) : NaN
  if (!(port >= 0 && port <= 65535)) {
    throw new ConfigError('PORT must be a whole number from 0 to 65535')
  }
  return port
}

/** The one place the environment is read. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  return {
    port: parsePort(read(env, 'PORT')),
    databaseUrl: read(env, 'DATABASE_URL'),
    version: read(env, 'SETTLE_VERSION') ?? DEFAULT_VERSION,
    siteDir: read(env, 'SITE_DIR'),
  }
}
