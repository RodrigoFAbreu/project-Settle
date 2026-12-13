/**
 * Two repairs to an item line's text, read from a photo, before it is
 * tokenised. Both are checked by arithmetic, so a repair that does not
 * close is never made. Pure.
 *
 * - A unit price that lost its leading zero before a multiplication sign:
 *   `,75 X 4` is `0,75 X 4`.
 * - A line total that lost its decimal separator: `11,69 2 2338` is
 *   `11,69 2 23,38`, because 11,69 times 2 is 23,38. The same for
 *   `11,69 x 2 2338`.
 */

const UNIT_PRICE = String.raw`(\d{1,4}[.,]\d{2})`
const QUANTITY = String.raw`(\d{1,3})`
/** `unit [x] quantity total-without-separator`, then at most a tax code. */
const LOST_SEPARATOR = new RegExp(
  String.raw`(^|\s)${UNIT_PRICE}\s+(?:[x×*]\s*)?${QUANTITY}\s+(\d{3,7})(?=\s*(?:\(?[A-Za-z]\)?)?\s*$)`,
  'i',
)
const LOST_ZERO = /(^|\s)([,.]\d{2})(?=\s*[x×*]\s*\d)/i

function centsOf(amount: string): number {
  return Math.round(Number(amount.replace(',', '.')) * 100)
}

function formatCents(total: number): string {
  const text = String(total).padStart(3, '0')
  return `${text.slice(0, -2)},${text.slice(-2)}`
}

/** `unit [x] quantity total`, the total with its separator. */
const WITH_TOTAL = new RegExp(
  String.raw`(^|[\s.])${UNIT_PRICE}\s+(?:[x×*]\s*)?${QUANTITY}\s+(\d{1,6}[.,]\d{2}|\d{1,7})(?=\s*(?:\(?[A-Za-z]\)?)?\s*$)`,
  'i',
)

/** Whether `short` is `long` with at least one digit removed. */
function isSubsequence(short: string, long: string): boolean {
  if (short.length >= long.length) return false
  let at = 0
  for (const char of long) {
    if (char === short[at]) at += 1
  }
  return at === short.length
}

/**
 * A line total that lost a digit (`11,69 x 2 2,38`): when unit price times
 * quantity gives a number the printed one is a part of, the product is the
 * total.
 */
function mendTotal(text: string): string {
  return text.replace(
    WITH_TOTAL,
    (match, _lead: string, unit: string, quantity: string, total: string) => {
      const product = centsOf(unit) * Number(quantity)
      const printed = total.replace(/[.,]/g, '')
      return Number(printed) !== product &&
        isSubsequence(printed, String(product))
        ? match.replace(total, formatCents(product))
        : match
    },
  )
}

/** A discount line whose amount lost its separator: `Promoção 078`. */
const DISCOUNT_LINE =
  /^(\s*(?:promo|desc|poupan|desconto)\p{L}*\b.*?\s)(-?)(\d{1,2})(\d{2})$/iu

function mendDiscount(text: string): string {
  return text.replace(
    DISCOUNT_LINE,
    (_match, label: string, sign: string, whole: string, cents: string) =>
      `${label}${sign}${Number(whole)},${cents}`,
  )
}

export function repairLineText(text: string): string {
  // `Total2 …`: a digit read against the label.
  const labelled = text.replace(/^(\s*(?:sub)?total)\d+(?=\s)/i, '$1')
  const zero = labelled.replace(
    LOST_ZERO,
    (_match, space: string, rest: string) => {
      return `${space}0${rest}`
    },
  )
  return mendDiscount(mendTotal(zero)).replace(
    LOST_SEPARATOR,
    (match, space: string, unit: string, quantity: string, whole: string) =>
      centsOf(unit) * Number(quantity) === Number(whole)
        ? `${space}${unit} x ${quantity} ${formatCents(Number(whole))}`
        : match,
  )
}

// --- Noise at the end of a name ---------------------------------------------

/**
 * Show-through: the back of thermal paper prints through, and the OCR reads
 * it mirrored, between a name and its price (`Coca Cola Zero 02 teis msboq
 * 2ot`). A noise run is the tail of a name made only of tokens that are
 * noise or probably noise, and holding at least one that is surely noise.
 */

const UNIT_SUFFIX = /^\d+(?:[.,]\d+)?(?:kg|g|l|ml|cl|dl|un|und|x)$/i

/** A pack size, `4x120g`, `6x33cl`. */
const PACK_SIZE = /^\d+x\d+(?:[.,]\d+)?\p{L}*$/iu

/** Surely not a word of a product name. */
function isSureNoise(token: string): boolean {
  // A lower-case start and then capitals with no vowel: `bSTS`. A word with a
  // letter mis-cased (`cUBOS`, `qqAB`) has a vowel and may be a real word.
  if (/^\p{Ll}+(?:(?![AEIOUÁÀÂÃÉÊÍÓÔÕÚ])\p{Lu}){2,}$/u.test(token)) return true
  if (/\d\p{L}+\d/u.test(token) && !PACK_SIZE.test(token)) return true // `7L9`
  if (/^\d+\p{L}{2,}$/u.test(token) && !UNIT_SUFFIX.test(token)) return true // `2ot`
  if (/\p{L}\d\p{L}/u.test(token)) return true // `O2stoisv`
  if (/[Ā-ɏ]/.test(token)) return true // `ošinigo`
  return false
}

/** Possibly noise, but only beside a token that is surely noise. */
function isProbableNoise(token: string): boolean {
  if (/^\p{Ll}{1,6}$/u.test(token)) return true // `teis`, `msboq`, `bi`
  if (/^\d{1,3}$/.test(token)) return true // `02`
  if (/^\p{Ll}{2,}\d+$/u.test(token)) return true // `su2`
  if (/^\p{Ll}{1,3}\p{Lu}{1,3}$/u.test(token)) return true // `qqA`, `qqAB`
  if (/^\d{1,3}[.,]\d{1,2}$/.test(token)) return true // `0.20`
  return false
}

/**
 * The name without its noise tail, or the name unchanged. At least one
 * token always stays.
 */
export function trimNoiseTail(tokens: readonly string[]): string[] {
  let start = tokens.length
  let sure = false
  while (start > 1) {
    const token = tokens[start - 1] ?? ''
    if (isSureNoise(token)) sure = true
    else if (!isProbableNoise(token)) break
    start -= 1
  }
  return sure ? tokens.slice(0, start) : [...tokens]
}
