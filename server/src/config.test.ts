import { describe, expect, it } from 'vitest'
import { ConfigError, loadConfig } from './config.ts'

describe('loadConfig', () => {
  it('uses the defaults for an empty environment', () => {
    expect(loadConfig({})).toEqual({
      port: 3000,
      databaseUrl: undefined,
      version: '0.0.0-dev',
      siteDir: undefined,
    })
  })

  it('reads the four variables', () => {
    expect(
      loadConfig({
        PORT: '8080',
        DATABASE_URL: 'postgres://x',
        SETTLE_VERSION: '1.2.3',
        SITE_DIR: '/app/site',
      }),
    ).toEqual({
      port: 8080,
      databaseUrl: 'postgres://x',
      version: '1.2.3',
      siteDir: '/app/site',
    })
  })

  it('leaves SITE_DIR unset when it is absent or empty', () => {
    expect(loadConfig({}).siteDir).toBeUndefined()
    expect(loadConfig({ SITE_DIR: '' }).siteDir).toBeUndefined()
  })

  it('counts an empty variable as unset', () => {
    expect(
      loadConfig({
        PORT: '',
        SETTLE_VERSION: '',
        DATABASE_URL: '',
        SITE_DIR: '',
      }),
    ).toEqual({
      port: 3000,
      databaseUrl: undefined,
      version: '0.0.0-dev',
      siteDir: undefined,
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
