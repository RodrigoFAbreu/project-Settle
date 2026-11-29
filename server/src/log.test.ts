import { describe, expect, it } from 'vitest'
import { createLogger } from './log.ts'

describe('createLogger', () => {
  const at = () => new Date('2026-01-02T03:04:05.000Z')

  it('writes one JSON object per line', () => {
    const lines: string[] = []
    const logger = createLogger((l) => lines.push(l), at)
    logger.info('hello', { n: 1, ok: true, who: 'me' })
    logger.error('bad')
    expect(lines).toHaveLength(2)
    expect(
      lines.every((l) => l.endsWith('\n') && l.indexOf('\n') === l.length - 1),
    ).toBe(true)
    expect(JSON.parse(lines[0] as string)).toEqual({
      time: '2026-01-02T03:04:05.000Z',
      level: 'info',
      msg: 'hello',
      n: 1,
      ok: true,
      who: 'me',
    })
    expect(JSON.parse(lines[1] as string)).toMatchObject({
      level: 'error',
      msg: 'bad',
    })
  })

  it('does not let a field override time, level or msg', () => {
    const lines: string[] = []
    createLogger((l) => lines.push(l), at).info('real', {
      msg: 'fake',
      level: 'x',
      time: 'y',
    })
    expect(JSON.parse(lines[0] as string)).toMatchObject({
      msg: 'real',
      level: 'info',
      time: '2026-01-02T03:04:05.000Z',
    })
  })

  it('does not accept an object as a field value', () => {
    const logger = createLogger(() => {})
    // @ts-expect-error a field value can only be a string, number or boolean
    logger.info('x', { body: { secret: 1 } })
  })
})
