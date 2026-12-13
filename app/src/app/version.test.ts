import { afterEach, describe, expect, it, vi } from 'vitest'
import { appVersion } from './version.ts'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('appVersion', () => {
  it('is the release the build was made from', () => {
    vi.stubEnv('VITE_SETTLE_VERSION', '1.2.3')
    expect(appVersion()).toBe('1.2.3')
  })

  it('is "dev" when the build did not set one', () => {
    vi.stubEnv('VITE_SETTLE_VERSION', '')
    expect(appVersion()).toBe('dev')
  })
})
