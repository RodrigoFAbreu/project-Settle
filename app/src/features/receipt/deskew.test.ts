import { describe, expect, it } from 'vitest'
import { readingScore, rotatePage, scalePage, unrotateBox } from './deskew.ts'
import type { ReceiptPage } from './model.ts'
import type { PaddleBox } from './paddleLines.ts'

/** A white page with a dark line from (x0, y0) to (x1, y1), 3 pixels thick. */
function pageWithLine(
  width: number,
  height: number,
  [x0, y0]: [number, number],
  [x1, y1]: [number, number],
): ReceiptPage {
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  const steps = 2000
  for (let i = 0; i <= steps; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / steps)
    const y = Math.round(y0 + ((y1 - y0) * i) / steps)
    for (let d = -1; d <= 1; d++) {
      const row = y + d
      if (row < 0 || row >= height) continue
      const at = (row * width + x) * 4
      data[at] = data[at + 1] = data[at + 2] = 0
    }
  }
  return { width, height, data }
}

/** The rows (y) of the dark pixels of column x. */
function darkRows(page: ReceiptPage, x: number): number[] {
  const rows: number[] = []
  for (let y = 0; y < page.height; y++) {
    if ((page.data[(y * page.width + x) * 4] ?? 255) < 128) rows.push(y)
  }
  return rows
}

describe('rotatePage', () => {
  it('turns a line that descends to the right until it is level', () => {
    // 400 px wide, falling 8 px over 300 px: slope 0.0267.
    const page = pageWithLine(400, 200, [50, 90], [350, 98])
    const turned = rotatePage(page, 8 / 300).page
    const left = darkRows(turned, 80)
    const right = darkRows(turned, turned.width - 80)
    expect(left.length).toBeGreaterThan(0)
    expect(right.length).toBeGreaterThan(0)
    const mid = (rows: number[]) => (rows[0]! + rows.at(-1)!) / 2
    expect(Math.abs(mid(left) - mid(right))).toBeLessThanOrEqual(1.5)
  })

  it('keeps a straight page as it is, apart from its size', () => {
    const page = pageWithLine(120, 80, [10, 40], [110, 40])
    const turned = rotatePage(page, 0)
    expect(turned.page.width).toBe(120)
    expect(turned.page.height).toBe(80)
    expect(darkRows(turned.page, 60)).toEqual(darkRows(page, 60))
  })

  it('grows the page to hold the corners and fills the new corners white', () => {
    const page = pageWithLine(200, 100, [0, 0], [10, 0])
    const turned = rotatePage(page, 0.05).page
    expect(turned.width).toBeGreaterThanOrEqual(200)
    expect(turned.height).toBeGreaterThan(100)
    expect(turned.data[0]).toBe(255)
  })

  it('maps a point of the turned page back to the original page', () => {
    const page = pageWithLine(300, 200, [0, 0], [10, 0])
    const turned = rotatePage(page, 0.03)
    const centre = turned.toSource(
      turned.page.width / 2,
      turned.page.height / 2,
    )
    expect(centre.x).toBeCloseTo(150, 5)
    expect(centre.y).toBeCloseTo(100, 5)
    // A point on the turned page's horizontal axis lies on a descending line.
    const a = turned.toSource(100, 100)
    const b = turned.toSource(200, 100)
    expect((b.y - a.y) / (b.x - a.x)).toBeCloseTo(0.03, 2)
  })
})

describe('unrotateBox', () => {
  it('keeps the size and moves the centre back', () => {
    const page = pageWithLine(300, 200, [0, 0], [10, 0])
    const turned = rotatePage(page, 0.03)
    const box: PaddleBox = {
      text: 'x',
      confidence: 0.9,
      box: {
        x: turned.page.width / 2 - 20,
        y: turned.page.height / 2 - 5,
        width: 40,
        height: 10,
      },
    }
    const back = unrotateBox(box, turned)
    expect(back.box.width).toBe(40)
    expect(back.box.height).toBe(10)
    expect(back.box.x + 20).toBeCloseTo(150, 5)
    expect(back.box.y + 5).toBeCloseTo(100, 5)
  })
})

describe('readingScore', () => {
  it('weighs characters by confidence', () => {
    const box = (text: string, confidence: number): PaddleBox => ({
      text,
      confidence,
      box: { x: 0, y: 0, width: 1, height: 1 },
    })
    expect(readingScore([box('abcd', 0.5)])).toBeCloseTo(2)
    expect(readingScore([box('abcd', 0.9), box(' ', 1)])).toBeCloseTo(3.6)
    expect(readingScore([])).toBe(0)
  })
})

describe('scalePage', () => {
  it('enlarges and reduces a page, keeping a line where it was in proportion', () => {
    const page = pageWithLine(200, 100, [20, 40], [180, 40])
    const big = scalePage(page, 2)
    expect(big.width).toBe(400)
    expect(big.height).toBe(200)
    const rows = darkRows(big, 200)
    expect(rows[0]!).toBeGreaterThan(70)
    expect(rows.at(-1)!).toBeLessThan(90)
    const small = scalePage(page, 0.5)
    expect(small.width).toBe(100)
    expect(small.height).toBe(50)
    expect(darkRows(small, 50).length).toBeGreaterThan(0)
  })

  it('leaves the pixels of a page scaled by one', () => {
    const page = pageWithLine(60, 40, [5, 20], [55, 20])
    expect(darkRows(scalePage(page, 1), 30)).toEqual(darkRows(page, 30))
  })
})
