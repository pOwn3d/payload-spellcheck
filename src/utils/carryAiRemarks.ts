/**
 * AI remarks are only produced by /validate. The other paths run LanguageTool
 * alone, so they carry the stored remarks over to the new text instead of
 * dropping them.
 */

import type { SpellCheckIssue } from '../types.js'

const WORD_CHARACTER = /[\p{L}\p{N}]/u
/** Scripts that put no space between words, so any position may start one */
const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u

/** Models often straighten apostrophes. One character for one: offsets hold. */
const comparable = (value: string) => value.replace(/[\u2018\u2019\u02BC]/g, "'")

/** Does `needle` sit at `at` without cutting into a longer word? */
function isWholeAt(text: string, needle: string, at: number): boolean {
  const spaced = (c: string) => WORD_CHARACTER.test(c) && !UNSPACED_SCRIPT.test(c)
  const joins = (a: string, b: string) => spaced(a) && spaced(b)
  return (
    !joins(text.charAt(at - 1), needle.charAt(0)) &&
    !joins(needle.charAt(needle.length - 1), text.charAt(at + needle.length))
  )
}

/**
 * Keep the remarks that still apply to `text`: one with a position follows its
 * phrase (the occurrence closest to where it was), one without position stays as
 * long as the excerpt it quotes is there.
 */
export function carryAiRemarks(previous: SpellCheckIssue[], text: string): SpellCheckIssue[] {
  const kept: SpellCheckIssue[] = []
  const haystack = comparable(text)

  for (const issue of previous) {
    if (issue.source !== 'claude') continue

    if (!issue.length) {
      if (issue.context && haystack.includes(comparable(issue.context))) kept.push(issue)
      continue
    }

    let best = -1
    const needle = comparable(issue.original)
    for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) {
      if (!isWholeAt(haystack, needle, at)) continue
      if (best < 0 || Math.abs(at - issue.offset) < Math.abs(best - issue.offset)) best = at
    }
    // `original` is read back from the text: /fix compares it character for character.
    if (best >= 0) {
      kept.push({ ...issue, offset: best, original: text.slice(best, best + needle.length) })
    }
  }

  return kept
}
