/**
 * The PaddleOCR engine (M2.5 plan, P4, P6), independent of where it runs:
 * the browser's worker (`paddle.worker.ts`) wraps it, and the Node tests
 * call it directly (`importDeps.node.ts`). It takes the models as same-origin
 * URLs, which PaddleOCR's own loader fetches (the app's code opens no
 * network channel, D9), or as bytes (the Node tests), and reads one
 * decoded page into PaddleOCR's text boxes.
 *
 * ONNX Runtime runs its plain wasm build, single-threaded (P4): no WebGPU
 * provider, and no thread workers, which would need cross-origin
 * isolation.
 */
import type { ReceiptPage } from './model.ts'
import {
  readingScore,
  rotatePage,
  scalePage,
  unrotateBox,
  type Rotated,
} from './deskew.ts'
import { assembleLines, estimateSlope, type PaddleBox } from './paddleLines.ts'
import { parseReceiptText, receiptGap } from './parse/parseReceiptText.ts'
import type { TextBox } from './photoQuality.ts'

/** The two models and the recognition dictionary, as URLs or bytes. */
export interface PaddleModels {
  detection: string | ArrayBuffer
  recognition: string | ArrayBuffer
  dictionary: string | ArrayBuffer
}

/** PaddleOCR's detection and recognition options this engine sets. */
export interface ReadingOptions {
  detection?: Record<string, unknown>
  recognition?: Record<string, unknown>
  /**
   * CP3: a box over two lines or more (taller than twice the page's median
   * box) is read again on its own, enlarged, so detection can part its
   * lines: two prices in one box otherwise read as one wrong number.
   */
  splitTall?: boolean
  /**
   * A gap between two text rows wider than a row and a half is read again
   * on its own, enlarged: detection sometimes skips a whole line of a
   * photo (the line between two items), and a skipped item is lost.
   */
  recoverGaps?: boolean
  /**
   * A page whose text lines are tilted by half a degree or more (the slope
   * the line assembly estimates) is turned straight and read again; the
   * better reading is kept.
   */
  deskew?: boolean
  /** The height of the tiles a tall page is read in (0: never tile). */
  tileSize?: number
  /**
   * A reading whose items do not add up to the printed total is tried again
   * differently (a tall page in tiles, the page enlarged or reduced); the
   * reading that adds up, or comes nearest, is kept.
   */
  retry?: boolean
}

/**
 * The reading options CP3 kept (M2.5 plan, P8), each measured on the local
 * set: the library's defaults, and tall boxes read again.
 */
export const READING_OPTIONS: ReadingOptions = {
  splitTall: true,
  recoverGaps: true,
  deskew: true,
  tileSize: 1400,
  retry: true,
}

export interface PaddleEngineOptions {
  models: PaddleModels
  /** Where ONNX Runtime loads its wasm from (the browser's `vendor/ort/`). */
  wasmPaths?: string
  /**
   * Runs after the libraries load and before the engine starts: the Node
   * tests register a canvas implementation here.
   */
  setUp?: () => Promise<void>
  /**
   * Overrides of {@link READING_OPTIONS}, for CP3's experiments
   * (`SETTLE_PADDLE_OPTIONS` in Node, `--options` in
   * `scripts/diag-lines.mjs`). The app never passes any.
   */
  overrides?: ReadingOptions
}

export interface PaddleEngine {
  /** One page's text boxes, in the page's pixels. */
  read(page: ReceiptPage): Promise<PaddleBox[]>
  /**
   * P11: one page's text boxes from detection alone, no recognition (a
   * fraction of `read`'s time), for the photo quality check. A separate
   * pass: `read` doesn't use it, and nothing it does is kept.
   */
  detect(page: ReceiptPage): Promise<TextBox[]>
  dispose(): Promise<void>
}

interface Canvas2d {
  width: number
  height: number
  getContext(type: '2d'): {
    drawImage(
      image: unknown,
      sx: number,
      sy: number,
      sw: number,
      sh: number,
      dx: number,
      dy: number,
      dw: number,
      dh: number,
    ): void
    createImageData(
      width: number,
      height: number,
    ): {
      data: Uint8ClampedArray
    }
    getImageData(
      x: number,
      y: number,
      width: number,
      height: number,
    ): { data: Uint8ClampedArray }
    putImageData(data: unknown, x: number, y: number): void
  } | null
}

export async function createPaddleEngine({
  models,
  wasmPaths,
  setUp,
  overrides = {},
}: PaddleEngineOptions): Promise<PaddleEngine> {
  // ONNX Runtime's settings must be in place before ppu-paddle-ocr loads,
  // or it points the runtime at a CDN (which the CSP refuses anyway).
  const ort = await import('onnxruntime-web')
  if (wasmPaths !== undefined) ort.env.wasm.wasmPaths = wasmPaths
  ort.env.wasm.numThreads = 1
  ort.env.wasm.proxy = false
  const { PaddleOcrService } = await import('ppu-paddle-ocr/web')
  const { getPlatform } = await import('ppu-ocv/canvas-web')
  await setUp?.()

  const service = new PaddleOcrService({
    model: {
      detection: models.detection,
      recognition: models.recognition,
      charactersDictionary: models.dictionary,
    },
    session: { executionProviders: ['wasm'], graphOptimizationLevel: 'all' },
    detection: { ...READING_OPTIONS.detection, ...overrides.detection },
    recognition: { ...READING_OPTIONS.recognition, ...overrides.recognition },
  } as unknown as ConstructorParameters<typeof PaddleOcrService>[0])
  await service.initialize()

  const toCanvas = (page: ReceiptPage): Canvas2d => {
    const canvas = getPlatform().createCanvas(
      page.width,
      page.height,
    ) as unknown as Canvas2d
    const context = canvas.getContext('2d')
    if (context === null) throw new Error('No 2D canvas for the page')
    const image = context.createImageData(page.width, page.height)
    image.data.set(page.data)
    context.putImageData(image, 0, 0)
    return canvas
  }

  /** One canvas's boxes, before any second reading. */
  const recognise = async (canvas: Canvas2d): Promise<PaddleBox[]> => {
    // `noCache`: no page is kept in the library's result cache.
    const result = await service.recognize(canvas, {
      flatten: true,
      noCache: true,
    })
    if (!('results' in result)) return []
    return result.results.map((item) => ({
      text: item.text,
      confidence: item.confidence,
      box: {
        x: item.box.x,
        y: item.box.y,
        width: item.box.width,
        height: item.box.height,
      },
    }))
  }

  /**
   * A tall page read in overlapping tiles. The detector shrinks its input to
   * fit 1920 pixels on the longest side, so a receipt photographed whole (say
   * 760 x 3800) is detected at half its size and small text is clipped or
   * lost. Each tile is read at its own size, and a box is kept from the tile
   * whose middle it is nearest to.
   */
  const recogniseTall = async (
    canvas: Canvas2d,
    tileSize: number,
  ): Promise<PaddleBox[]> => {
    const tiles = tileRanges(canvas.width, canvas.height, tileSize)
    if (tiles.length <= 1) return recognise(canvas)
    const out: PaddleBox[] = []
    for (const tile of tiles) {
      const part = getPlatform().createCanvas(
        canvas.width,
        tile.bottom - tile.top,
      ) as unknown as Canvas2d
      part
        .getContext('2d')
        ?.drawImage(
          canvas,
          0,
          tile.top,
          canvas.width,
          tile.bottom - tile.top,
          0,
          0,
          part.width,
          part.height,
        )
      for (const entry of await recognise(part)) {
        const mid = entry.box.y + entry.box.height / 2 + tile.top
        if (mid >= tile.keepFrom && mid < tile.keepTo) {
          out.push({
            ...entry,
            box: { ...entry.box, y: entry.box.y + tile.top },
          })
        }
      }
    }
    return out
  }

  /** How far a reading's parse is from the printed total, in cents. */
  const gapOf = (boxes: readonly PaddleBox[]): number | undefined => {
    try {
      return receiptGap(parseReceiptText(assembleLines([...boxes])))
    } catch {
      return undefined
    }
  }

  const isBetter = (gap: number | undefined, than: number | undefined) =>
    gap !== undefined && (than === undefined || gap < than)

  /**
   * One reading of a page: `tile` is the tile height (0: the page whole),
   * `scale` enlarges or reduces the page first. Boxes come back in the page's
   * own pixels.
   */
  const readOnce = async (
    original: ReceiptPage,
    tile: number,
    scale: number,
  ): Promise<PaddleBox[]> => {
    const page = scale === 1 ? original : scalePage(original, scale)
    let used = page
    let boxes = await recogniseTall(toCanvas(page), tile)
    let turned: Rotated | undefined
    const deskew = overrides.deskew ?? READING_OPTIONS.deskew
    if (deskew === true) {
      const slope = estimateSlope(boxes)
      if (Math.abs(slope) >= MIN_DESKEW_SLOPE) {
        const candidate = rotatePage(page, slope)
        const again = await recogniseTall(toCanvas(candidate.page), tile)
        if (readingScore(again) > readingScore(boxes) * 1.02) {
          used = candidate.page
          boxes = again
          turned = candidate
        }
      }
    }
    const canvas = toCanvas(used)
    const splitTall = overrides.splitTall ?? READING_OPTIONS.splitTall
    const tall =
      splitTall === true ? await splitTallBoxes(canvas, boxes) : boxes
    const recover = overrides.recoverGaps ?? READING_OPTIONS.recoverGaps
    const read = recover === true ? await recoverGapBoxes(canvas, tall) : tall
    const back = turned
    const onPage =
      back === undefined ? read : read.map((entry) => unrotateBox(entry, back))
    return scale === 1
      ? onPage
      : onPage.map((entry) => ({
          ...entry,
          box: {
            x: entry.box.x / scale,
            y: entry.box.y / scale,
            width: entry.box.width / scale,
            height: entry.box.height / scale,
          },
        }))
  }

  return {
    async read(page) {
      const retry = overrides.retry ?? READING_OPTIONS.retry
      const tileSize = overrides.tileSize ?? READING_OPTIONS.tileSize ?? 0
      const first = await readOnce(page, 0, 1)
      if (retry !== true) return first
      let best = { boxes: first, gap: gapOf(first) }
      if (best.gap === 0) return first
      // The reading did not add up: other ways to read the same page.
      const tries: [number, number][] = []
      if (
        tileSize > 0 &&
        tileRanges(page.width, page.height, tileSize).length > 1
      ) {
        tries.push([tileSize, 1])
      }
      tries.push([0, 1.3], [0, 0.8])
      for (const [tile, scale] of tries) {
        const boxes = await readOnce(page, tile, scale)
        const gap = gapOf(boxes)
        if (isBetter(gap, best.gap)) best = { boxes, gap }
        if (best.gap === 0) break
      }
      return best.boxes
    },
    async detect(page) {
      // Detection never reads or writes the library's result cache.
      const { boxes } = await service.detect(toCanvas(page))
      return boxes.map(({ x, y, width, height }) => ({ x, y, width, height }))
    },
    dispose: () => service.destroy(),
  }

  /** The boxes found on one full-width strip of the page, read again enlarged. */
  async function readStrip(
    canvas: Canvas2d,
    strip: { top: number; bottom: number },
  ): Promise<PaddleBox[]> {
    const x = 0
    const y = Math.max(0, Math.floor(strip.top))
    const width = canvas.width
    const height = Math.min(canvas.height - y, Math.ceil(strip.bottom - y))
    if (height < 8) return []
    const crop = getPlatform().createCanvas(
      width * TALL_SCALE,
      height * TALL_SCALE,
    ) as unknown as Canvas2d
    crop
      .getContext('2d')
      ?.drawImage(canvas, x, y, width, height, 0, 0, crop.width, crop.height)
    stretchContrast(crop)
    const again = await service.recognize(crop, {
      flatten: true,
      noCache: true,
    })
    return ('results' in again ? again.results : [])
      .map((part): PaddleBox => ({
        text: part.text,
        confidence: part.confidence,
        box: fromCrop(part.box, { x, y }, TALL_SCALE),
      }))
      .filter((part) => {
        const mid = centreOf(part.box).y
        return mid > strip.top && mid < strip.bottom && part.text.trim() !== ''
      })
  }

  async function recoverGapBoxes(
    canvas: Canvas2d,
    boxes: PaddleBox[],
  ): Promise<PaddleBox[]> {
    // 1. Rows detection skipped, or found only as a fragment.
    const added: PaddleBox[] = []
    const weak = weakRows(boxes)
    for (const gap of [...findGaps(boxes, canvas.width), ...weak.strips]) {
      for (const part of await readStrip(canvas, gap)) {
        if (
          ![...boxes, ...added].some(
            (other) =>
              !weak.boxes.has(other) && overlapShare(part.box, other.box) > 0.3,
          )
        ) {
          added.push(part)
        }
      }
    }
    let out = boxes
    if (added.length > 0) {
      // A weak fragment that a better reading covers is replaced by it.
      const kept = boxes.filter(
        (entry) =>
          !weak.boxes.has(entry) ||
          !added.some((part) => overlapShare(part.box, entry.box) > 0.3),
      )
      out = [...kept, ...added]
    }
    // 2. Bands of rows read with low confidence (a tilted photo cuts words
    // short): read again, and kept only where the new reading is clearly
    // more confident.
    for (const band of lowConfidenceBands(out)) {
      const inside = out.filter((entry) => {
        const mid = centreOf(entry.box).y
        return mid > band.top && mid < band.bottom
      })
      const parts = await readStrip(canvas, band)
      if (
        parts.length >= inside.length * 0.6 &&
        meanConfidence(parts) > meanConfidence(inside) + 0.1
      ) {
        out = [...out.filter((entry) => !inside.includes(entry)), ...parts]
      }
    }
    return out
  }

  async function splitTallBoxes(
    canvas: Canvas2d,
    boxes: readonly PaddleBox[],
  ): Promise<PaddleBox[]> {
    const heights = boxes.map((entry) => entry.box.height).sort((a, b) => a - b)
    const median = heights[Math.floor(heights.length / 2)] ?? 0
    const out: PaddleBox[] = []
    for (const entry of boxes) {
      if (median === 0 || entry.box.height <= 2 * median) {
        out.push(entry)
        continue
      }
      const pad = Math.round(median / 2)
      const x = Math.max(0, Math.floor(entry.box.x - pad))
      const y = Math.max(0, Math.floor(entry.box.y - pad / 2))
      const width = Math.min(
        canvas.width - x,
        Math.ceil(entry.box.width + 2 * pad),
      )
      const height = Math.min(
        canvas.height - y,
        Math.ceil(entry.box.height + pad),
      )
      const crop = getPlatform().createCanvas(
        width * TALL_SCALE,
        height * TALL_SCALE,
      ) as unknown as Canvas2d
      crop
        .getContext('2d')
        ?.drawImage(canvas, x, y, width, height, 0, 0, crop.width, crop.height)
      const again = await service.recognize(crop, {
        flatten: true,
        noCache: true,
      })
      // Only parts of this box: the crop's margin may hold its neighbours,
      // already read.
      const parts = ('results' in again ? again.results : [])
        .map((part): PaddleBox => ({
          text: part.text,
          confidence: part.confidence,
          box: fromCrop(part.box, { x, y }, TALL_SCALE),
        }))
        .filter(
          (part) =>
            contains(entry.box, centreOf(part.box)) &&
            !boxes.some(
              (other) =>
                other !== entry && overlapShare(part.box, other.box) > 0.5,
            ),
        )
      if (parts.length < 2) {
        out.push(entry)
        continue
      }
      out.push(...parts)
    }
    return out
  }
}

/** The least slope (about 0.4 degrees) worth straightening a page for. */
export const MIN_DESKEW_SLOPE = 0.007

/** How much a tall box is enlarged before it's read again. */
export const TALL_SCALE = 2

/**
 * A box found on an enlarged crop, mapped back to the page's pixels: the
 * crop's origin on the page, and how much it was enlarged. P15's review
 * draws these boxes on the decoded page.
 */
export function fromCrop(
  box: Rect,
  origin: { x: number; y: number },
  scale: number,
): Rect {
  return {
    x: origin.x + box.x / scale,
    y: origin.y + box.y / scale,
    width: box.width / scale,
    height: box.height / scale,
  }
}

type Rect = PaddleBox['box']

function centreOf(box: Rect): { x: number; y: number } {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

function contains(box: Rect, point: { x: number; y: number }): boolean {
  return (
    point.x >= box.x &&
    point.x <= box.x + box.width &&
    point.y >= box.y &&
    point.y <= box.y + box.height
  )
}

/** The share of `box`'s area that `other` covers. */
function overlapShare(box: Rect, other: Rect): number {
  const width =
    Math.min(box.x + box.width, other.x + other.width) -
    Math.max(box.x, other.x)
  const height =
    Math.min(box.y + box.height, other.y + other.height) -
    Math.max(box.y, other.y)
  const area = box.width * box.height
  return width <= 0 || height <= 0 || area === 0 ? 0 : (width * height) / area
}

/**
 * The vertical gaps between rows of text that are wider than a row and a
 * half: where detection may have skipped a line. Rows are boxes grouped by
 * their centres; the typical pitch is the median distance between rows.
 */
export function findGaps(
  boxes: readonly PaddleBox[],
  pageWidth: number,
): { top: number; bottom: number }[] {
  if (boxes.length < 6) return []
  const heights = boxes.map((entry) => entry.box.height).sort((a, b) => a - b)
  const median = heights[Math.floor(heights.length / 2)] ?? 0
  if (median === 0) return []
  const rows: { centre: number; top: number; bottom: number }[] = []
  const sorted = [...boxes].sort(
    (a, b) => centreOf(a.box).y - centreOf(b.box).y,
  )
  for (const entry of sorted) {
    const centre = centreOf(entry.box).y
    const row = rows.at(-1)
    if (row !== undefined && centre - row.centre < median * 0.6) {
      row.top = Math.min(row.top, entry.box.y)
      row.bottom = Math.max(row.bottom, entry.box.y + entry.box.height)
      continue
    }
    rows.push({
      centre,
      top: entry.box.y,
      bottom: entry.box.y + entry.box.height,
    })
  }
  const spacing = rows
    .slice(1)
    .map((row, i) => row.centre - (rows[i]?.centre ?? 0))
    .sort((a, b) => a - b)
  const pitch = spacing[Math.floor(spacing.length / 2)] ?? 0
  if (pitch === 0 || pageWidth === 0) return []
  const gaps: { top: number; bottom: number }[] = []
  rows.slice(1).forEach((row, i) => {
    const before = rows[i]
    if (before === undefined) return
    const distance = row.centre - before.centre
    if (distance > pitch * 1.5 && distance < pitch * 5) {
      gaps.push({
        top: before.bottom - median * 0.2,
        bottom: row.top + median * 0.2,
      })
    }
  })
  return gaps
}

/**
 * Stretches a crop's brightness so its faintest and darkest print fill the
 * range: a line printed faintly (or washed out by the flash) reads again.
 */
function stretchContrast(canvas: Canvas2d): void {
  const context = canvas.getContext('2d')
  if (context === null) return
  const image = context.getImageData(0, 0, canvas.width, canvas.height)
  const { data } = image
  const histogram = new Array<number>(256).fill(0)
  for (let i = 0; i < data.length; i += 4) {
    const luma = Math.round(
      0.299 * (data[i] ?? 0) +
        0.587 * (data[i + 1] ?? 0) +
        0.114 * (data[i + 2] ?? 0),
    )
    histogram[luma] = (histogram[luma] ?? 0) + 1
  }
  const pixels = data.length / 4
  const at = (share: number) => {
    let sum = 0
    for (let level = 0; level < 256; level++) {
      sum += histogram[level] ?? 0
      if (sum >= pixels * share) return level
    }
    return 255
  }
  const low = at(0.01)
  const high = at(0.9)
  if (high - low < 20) return
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const value = (((data[i + c] ?? 0) - low) * 255) / (high - low)
      data[i + c] = Math.max(0, Math.min(255, value))
    }
  }
  context.putImageData(image, 0, 0)
}

/**
 * Fragments of one or two characters standing alone in a row (`R,` where a
 * line was printed): detection saw something there but read nothing useful.
 * Their rows, as strips to read again.
 */
export function weakRows(boxes: readonly PaddleBox[]): {
  boxes: Set<PaddleBox>
  strips: { top: number; bottom: number }[]
} {
  const found = new Set<PaddleBox>()
  const strips: { top: number; bottom: number }[] = []
  const heights = boxes.map((entry) => entry.box.height).sort((a, b) => a - b)
  const median = heights[Math.floor(heights.length / 2)] ?? 0
  if (median === 0) return { boxes: found, strips }
  for (const entry of boxes) {
    const text = entry.text.trim()
    if (text.length > 3 || /\d{2}/.test(text)) continue
    const alone = !boxes.some(
      (other) =>
        other !== entry &&
        Math.abs(centreOf(other.box).y - centreOf(entry.box).y) < median * 0.6,
    )
    if (!alone) continue
    found.add(entry)
    strips.push({
      top: entry.box.y - median * 0.5,
      bottom: entry.box.y + entry.box.height + median * 0.5,
    })
  }
  return { boxes: found, strips: strips.slice(0, 8) }
}

function meanConfidence(boxes: readonly PaddleBox[]): number {
  if (boxes.length === 0) return 0
  return boxes.reduce((sum, entry) => sum + entry.confidence, 0) / boxes.length
}

/**
 * Runs of rows whose boxes were all read with confidence under 0.7, as
 * strips (at least three rows, at most four strips).
 */
export function lowConfidenceBands(
  boxes: readonly PaddleBox[],
): { top: number; bottom: number }[] {
  const heights = boxes.map((entry) => entry.box.height).sort((a, b) => a - b)
  const median = heights[Math.floor(heights.length / 2)] ?? 0
  if (median === 0) return []
  const low = boxes
    .filter((entry) => entry.confidence < 0.7)
    .sort((a, b) => centreOf(a.box).y - centreOf(b.box).y)
  const bands: { top: number; bottom: number; count: number }[] = []
  for (const entry of low) {
    const band = bands.at(-1)
    const top = entry.box.y
    const bottom = entry.box.y + entry.box.height
    if (band !== undefined && top - band.bottom < median * 1.5) {
      band.bottom = Math.max(band.bottom, bottom)
      band.count += 1
    } else {
      bands.push({ top, bottom, count: 1 })
    }
  }
  return bands
    .filter((band) => band.count >= 6 && band.bottom - band.top > median * 3)
    .slice(0, 4)
    .map((band) => ({
      top: band.top - median * 0.5,
      bottom: band.bottom + median * 0.5,
    }))
}

/** The overlap between two tiles of a tall page: a few lines of text. */
const TILE_OVERLAP = 160

/**
 * The tiles a page is read in: one for a page that is not tall, else
 * overlapping bands about as tall as the detector reads at full size. A box
 * whose centre is within `keepFrom` and `keepTo` belongs to that tile; the two
 * bounds of neighbouring tiles meet in the middle of their overlap.
 */
export function tileRanges(
  width: number,
  height: number,
  tileSize?: number,
): { top: number; bottom: number; keepFrom: number; keepTo: number }[] {
  const size = tileSize ?? Math.max(960, Math.min(width, 1600))
  if (size <= 0) {
    return [{ top: 0, bottom: height, keepFrom: -Infinity, keepTo: Infinity }]
  }
  // The detector reads at 3/4 of the page's size up to 2560 pixels and at less
  // above it (half at 3840): tile only a page it would shrink past that.
  if (height <= 2600 || height < width * 1.5) {
    return [{ top: 0, bottom: height, keepFrom: -Infinity, keepTo: Infinity }]
  }
  const tiles: {
    top: number
    bottom: number
    keepFrom: number
    keepTo: number
  }[] = []
  const step = size - TILE_OVERLAP
  for (let top = 0; ; top += step) {
    const bottom = Math.min(height, top + size)
    const first = tiles.length === 0
    const last = bottom >= height
    tiles.push({
      top,
      bottom,
      keepFrom: first ? -Infinity : top + TILE_OVERLAP / 2,
      keepTo: last ? Infinity : bottom - TILE_OVERLAP / 2,
    })
    if (last) break
  }
  return tiles
}
