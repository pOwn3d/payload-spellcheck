/**
 * Locating a flagged phrase in a text that may have changed since it was checked,
 * without ever landing inside another word.
 */

/** Marks count: a decomposed accent belongs to the letter before it. */
const WORD_CHARACTER = /[\p{L}\p{M}\p{N}]/u
/** Scripts that put no space between words, so any position may start one */
const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u

/**
 * How many characters around a moved phrase must still read as they did, shared
 * between both sides so that an edit on one side does not hide the other.
 */
const MIN_AGREEMENT = 12

/** Models often straighten apostrophes. One character for one: offsets hold. */
export const straightApostrophes = (value: string) => value.replace(/[‘’ʼ]/g, "'")

/** Excerpts also flatten line breaks. One character for one here too. */
const comparable = (value: string) => straightApostrophes(value).replace(/\s/g, ' ')

function joins(a: string, b: string): boolean {
  const spaced = (c: string) => WORD_CHARACTER.test(c) && !UNSPACED_SCRIPT.test(c)
  return spaced(a) && spaced(b)
}

const joinsBefore = (text: string, needle: string, at: number) =>
  joins(text.charAt(at - 1), needle.charAt(0))
const joinsAfter = (text: string, needle: string, at: number) =>
  joins(needle.charAt(needle.length - 1), text.charAt(at + needle.length))

/** Does `needle` sit at `at` without cutting into a longer word? */
export function isWholeAt(text: string, needle: string, at: number): boolean {
  return !joinsBefore(text, needle, at) && !joinsAfter(text, needle, at)
}

/** What the check saw on each side of the phrase it flagged. */
export interface Quote {
  before: string
  after: string
}

/**
 * Read the excerpt stored with an alert. Null when it does not hold the phrase at
 * the announced place. The `...` of a cut excerpt sits too far from the phrase to
 * matter: surroundings are compared from the phrase outwards.
 */
export function quoteAround(
  original: string,
  context?: string,
  contextOffset?: number,
): Quote | null {
  if (typeof context !== 'string' || typeof contextOffset !== 'number' || contextOffset < 0) {
    return null
  }
  const end = contextOffset + original.length
  if (comparable(context.slice(contextOffset, end)) !== comparable(original)) return null

  const before = context.slice(0, contextOffset)
  const after = context.slice(end)
  return before || after ? { before, after } : null
}

/**
 * May `original` at `at` be replaced? It must not be glued to a longer word,
 * except on a side where the check itself saw it glued (the "x" of "3x4").
 */
export function cutsNoWord(
  text: string,
  original: string,
  at: number,
  quote: Quote | null,
): boolean {
  const seen = quote ? quote.before + original + quote.after : original
  const seenAt = quote ? quote.before.length : 0
  return (
    (!joinsBefore(text, original, at) || joinsBefore(seen, original, seenAt)) &&
    (!joinsAfter(text, original, at) || joinsAfter(seen, original, seenAt))
  )
}

/** Do the surroundings of `original` at `at` still read like the excerpt? */
function agrees(text: string, original: string, at: number, quote: Quote): boolean {
  const left = comparable(text.slice(0, at))
  const right = comparable(text.slice(at + original.length))
  const before = comparable(quote.before)
  const after = comparable(quote.after)

  let same = 0
  for (let i = 1; i <= before.length && left.at(-i) === before.at(-i); i++) same++
  for (let i = 0; i < after.length && right[i] === after[i]; i++) same++

  return same >= Math.min(MIN_AGREEMENT, before.length + after.length)
}

/**
 * Where a phrase that is no longer at its position went: the occurrence closest
 * to `expected` among those that cut no word and, when the alert came with an
 * excerpt, still sit in the same surroundings. -1 when there is none.
 */
export function findMovedMatch(
  text: string,
  original: string,
  expected: number,
  quote: Quote | null,
): number {
  if (!original) return -1

  let best = -1
  for (let at = text.indexOf(original); at >= 0; at = text.indexOf(original, at + 1)) {
    if (!cutsNoWord(text, original, at, quote)) continue
    if (quote && !agrees(text, original, at, quote)) continue
    if (best < 0 || Math.abs(at - expected) < Math.abs(best - expected)) best = at
  }
  return best
}
