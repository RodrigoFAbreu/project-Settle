/**
 * Straightening a tilted photo of a receipt (pure).
 *
 * PaddleOCR's detector draws upright boxes, so on a line tilted by more than
 * a degree or so a word is clipped at its ends and rows are read short or
 * not at all. `rotatePage` turns the page by the angle of its text lines, and
 * `unrotateBox` puts a box found on the turned page back on the original one
 * (the review draws boxes on the page as it was photographed).
 */
import type { ReceiptPage } from './model.ts'
import type { PaddleBox } from './paddleLines.ts'

export interface Rotated {
  page: ReceiptPage
  /** Where a point of the turned page is on the original page. */
  toSource(x: number, y: number): { x: number; y: number }
}

/**
 * The page turned so a text line that descends to the right by `slope`
 * pixels per pixel becomes horizontal. The page grows to hold the corners;
 * what the turn uncovers is white. Bilinear.
 */
export function rotatePage(page: ReceiptPage, slope: number): Rotated {
  const theta = Math.atan(slope)
  const cos = Math.cos(theta)
  const sin = Math.sin(theta)
  const width = Math.ceil(page.width * cos + page.height * Math.abs(sin))
  const height = Math.ceil(page.width * Math.abs(sin) + page.height * cos)
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  const cx = page.width / 2
  const cy = page.height / 2
  const ox = width / 2
  const oy = height / 2
  const at = (x: number, y: number, c: number) =>
    page.data[(y * page.width + x) * 4 + c] ?? 255
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = x - ox
      const v = y - oy
      const sx = u * cos - v * sin + cx
      const sy = u * sin + v * cos + cy
      if (sx < 0 || sy < 0 || sx > page.width - 1 || sy > page.height - 1) {
        continue
      }
      const x0 = Math.floor(sx)
      const y0 = Math.floor(sy)
      const x1 = Math.min(x0 + 1, page.width - 1)
      const y1 = Math.min(y0 + 1, page.height - 1)
      const fx = sx - x0
      const fy = sy - y0
      const out = (y * width + x) * 4
      for (let c = 0; c < 3; c++) {
        const top = at(x0, y0, c) * (1 - fx) + at(x1, y0, c) * fx
        const bottom = at(x0, y1, c) * (1 - fx) + at(x1, y1, c) * fx
        data[out + c] = top * (1 - fy) + bottom * fy
      }
      data[out + 3] = 255
    }
  }
  return {
    page: { width, height, data },
    toSource(x, y) {
      const u = x - ox
      const v = y - oy
      return { x: u * cos - v * sin + cx, y: u * sin + v * cos + cy }
    },
  }
}

/**
 * A box found on the turned page, on the original: the same size, centred on
 * where its centre came from (a tilted line's own bounding box is a little
 * larger, which the review's overlay does not need).
 */
export function unrotateBox(box: PaddleBox, rotated: Rotated): PaddleBox {
  const centre = rotated.toSource(
    box.box.x + box.box.width / 2,
    box.box.y + box.box.height / 2,
  )
  return {
    ...box,
    box: {
      x: centre.x - box.box.width / 2,
      y: centre.y - box.box.height / 2,
      width: box.box.width,
      height: box.box.height,
    },
  }
}

/** How much a reading is worth: its characters, weighted by confidence. */
export function readingScore(boxes: readonly PaddleBox[]): number {
  return boxes.reduce(
    (sum, entry) => sum + entry.confidence * entry.text.trim().length,
    0,
  )
}

/**
 * The page enlarged or reduced by `factor` (bilinear). A box found on it is
 * put back by dividing its numbers by `factor`.
 */
export function scalePage(page: ReceiptPage, factor: number): ReceiptPage {
  const width = Math.max(1, Math.round(page.width * factor))
  const height = Math.max(1, Math.round(page.height * factor))
  const data = new Uint8ClampedArray(width * height * 4)
  const at = (x: number, y: number, c: number) =>
    page.data[(y * page.width + x) * 4 + c] ?? 255
  for (let y = 0; y < height; y++) {
    const sy = Math.min(page.height - 1, Math.max(0, (y + 0.5) / factor - 0.5))
    const y0 = Math.floor(sy)
    const y1 = Math.min(y0 + 1, page.height - 1)
    const fy = sy - y0
    for (let x = 0; x < width; x++) {
      const sx = Math.min(page.width - 1, Math.max(0, (x + 0.5) / factor - 0.5))
      const x0 = Math.floor(sx)
      const x1 = Math.min(x0 + 1, page.width - 1)
      const fx = sx - x0
      const out = (y * width + x) * 4
      for (let c = 0; c < 3; c++) {
        const top = at(x0, y0, c) * (1 - fx) + at(x1, y0, c) * fx
        const bottom = at(x0, y1, c) * (1 - fx) + at(x1, y1, c) * fx
        data[out + c] = top * (1 - fy) + bottom * fy
      }
      data[out + 3] = 255
    }
  }
  return { width, height, data }
}
