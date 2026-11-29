import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { add, cents } from '../../shared/src/money.ts'

it('imports the shared package by relative path', () => {
  expect(add(cents(150), cents(275))).toBe(cents(425))
})

it('resolves the same import under Node itself', () => {
  const url = pathToFileURL(
    new URL('../../shared/src/money.ts', import.meta.url).pathname,
  ).href
  const out = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const m = await import(${JSON.stringify(url)}); console.log(m.add(m.cents(150), m.cents(275)))`,
    ],
    { encoding: 'utf8' },
  )
  expect(out.trim()).toBe(String(cents(425)))
})
