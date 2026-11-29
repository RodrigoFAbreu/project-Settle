import { describe, expect, it } from 'vitest'
import { ConfigError, loadConfig } from './config.ts'

describe('loadConfig', () => {
  it('uses the defaults for an empty environment', () => {
    expect(loadConfig({})).toEqual({
      port: 3000,
      databaseUrl: undefined,
      version: '0.0.0-dev',
    })
  })

  it('reads the three variables', () => {
    expect(
      loadConfig({
        PORT: '8080',
        DATABASE_URL: 'postgres://x',
        SETTLE_VERSION: '1.2.3',
      }),
    ).toEqual({ port: 8080, databaseUrl: 'postgres://x', version: '1.2.3' })
  })

  it('counts an empty variable as unset', () => {
    expect(
      loadConfig({ PORT: '', SETTLE_VERSION: '', DATABASE_URL: '' }),
    ).toEqual({
      port: 3000,
      databaseUrl: undefined,
      version: '0.0.0-dev',
    })
  })

  it('accepts the whole range, 0 included', () => {
    expect(loadConfig({ PORT: '0' }).port).toBe(0)
    expect(loadConfig({ PORT: '65535' }).port).toBe(65535)
  })

  it.each(['abc', '-1', '65536', '1.5', '80x', ' 80', '1e3', '0x10', '000000'])(
    'refuses PORT=%s, naming the variable and the rule',
    (port) => {
      expect(() => loadConfig({ PORT: port })).toThrow(ConfigError)
      expect(() => loadConfig({ PORT: port })).toThrow(/PORT.*0 to 65535/)
    },
  )
})
