import { describe, expect, it } from 'vitest'
import {
  TALL_SCALE,
  findGaps,
  fromCrop,
  lowConfidenceBands,
  tileRanges,
  weakRows,
} from './paddleEngine.ts'
import type { PaddleBox } from './paddleLines.ts'

describe('fromCrop: a re-read tall box’s parts on the page (P15)', () => {
  it('maps a part of an enlarged crop back to the decoded page’s pixels', () => {
    // A crop at (100, 400) on the page, enlarged twice: a part found at
    // (20, 60), 180 × 40 on the crop is at (110, 430), 90 × 20 on the page.
    expect(
      fromCrop({ x: 20, y: 60, width: 180, height: 40 }, { x: 100, y: 400 }, 2),
    ).toEqual({ x: 110, y: 430, width: 90, height: 20 })
  })

  it('is the scale the engine enlarges by', () => {
    expect(TALL_SCALE).toBe(2)
    const part = { x: 0, y: 0, width: 2, height: 2 }
    expect(fromCrop(part, { x: 5, y: 7 }, TALL_SCALE)).toEqual({
      x: 5,
      y: 7,
      width: 1,
      height: 1,
    })
  })
})

function box(text: string, y: number, confidence = 0.95, x = 10): PaddleBox {
  return { text, confidence, box: { x, y, width: 200, height: 30 } }
}

describe('findGaps: where detection skipped a line', () => {
  const rows = [0, 40, 80, 120, 200, 240, 280].map((y) => box('Item 1,00 A', y))

  it('finds a gap wider than a row and a half', () => {
    const gaps = findGaps(rows, 600)
    expect(gaps).toHaveLength(1)
    expect(gaps[0]?.top).toBeGreaterThan(120)
    expect(gaps[0]?.bottom).toBeLessThan(210)
  })

  it('finds none in evenly spaced rows or with too few boxes', () => {
    expect(
      findGaps(
        [0, 40, 80, 120, 160, 200].map((y) => box('x', y)),
        600,
      ),
    ).toEqual([])
    expect(findGaps(rows.slice(0, 3), 600)).toEqual([])
  })
})

describe('weakRows: a fragment where a line was printed', () => {
  it('marks a short fragment standing alone in its row', () => {
    const boxes = [
      ...[0, 40, 80].map((y) => box('Item 1,00 A', y)),
      box('R,', 120),
      ...[160, 200].map((y) => box('Item 1,00 A', y)),
    ]
    const weak = weakRows(boxes)
    expect(weak.boxes.size).toBe(1)
    expect(weak.strips).toHaveLength(1)
  })

  it('keeps a short box that has company in its row', () => {
    const boxes = [
      box('A', 0),
      box('Item 1,00', 0, 0.95, 300),
      box('Item 2,00 A', 40),
    ]
    expect(weakRows(boxes).boxes.size).toBe(0)
  })
})

describe('lowConfidenceBands: rows read with doubt', () => {
  it('finds a run of low-confidence rows', () => {
    const boxes = [
      box('Item 1,00 A', 0),
      ...[40, 80, 120, 160, 200, 240].map((y) => box('Ite 1,0', y, 0.5)),
      box('Item 1,00 A', 280),
    ]
    expect(lowConfidenceBands(boxes)).toHaveLength(1)
  })

  it('ignores a few low-confidence boxes', () => {
    const boxes = [0, 40, 80, 120].map((y) =>
      box('Item 1,00 A', y, y === 40 ? 0.5 : 0.95),
    )
    expect(lowConfidenceBands(boxes)).toEqual([])
  })
})

describe('tileRanges: reading a tall page in overlapping tiles', () => {
  it('reads a page that is not tall in one piece', () => {
    expect(tileRanges(661, 2000)).toHaveLength(1)
    expect(tileRanges(1000, 1200)).toHaveLength(1)
    expect(tileRanges(2000, 2400)).toHaveLength(1)
  })

  it('cuts a tall page into overlapping tiles that cover it once', () => {
    const tiles = tileRanges(762, 3844)
    expect(tiles.length).toBeGreaterThan(3)
    expect(tiles[0]?.top).toBe(0)
    expect(tiles.at(-1)?.bottom).toBe(3844)
    tiles.forEach((tile, i) => {
      expect(tile.bottom - tile.top).toBeLessThanOrEqual(960)
      const next = tiles[i + 1]
      if (next === undefined) return
      // Neighbouring tiles overlap, and their keep bands meet exactly.
      expect(next.top).toBeLessThan(tile.bottom)
      expect(tile.keepTo).toBe(next.keepFrom)
    })
    // Every y of the page belongs to exactly one tile's keep band.
    for (const y of [0, 100, 799, 880, 1700, 2500, 3843]) {
      const owners = tiles.filter(
        (tile) => y >= tile.keepFrom && y < tile.keepTo,
      )
      expect(owners).toHaveLength(1)
      const owner = owners[0]
      expect(y).toBeGreaterThanOrEqual(owner?.top ?? 0)
      expect(y).toBeLessThan(owner?.bottom ?? 0)
    }
  })
})
