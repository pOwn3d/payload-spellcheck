/**
 * AI remarks are only produced by /validate. The other paths run LanguageTool
 * alone, so they carry the stored remarks over to the new text instead of
 * dropping them.
 */

import type { SpellCheckIssue } from '../types.js'
import { isWholeAt, straightApostrophes } from '../engine/wordMatch.js'

/**
 * Keep the remarks that still apply to `text`: one with a position follows its
 * phrase (the occurrence closest to where it was), one without position stays as
 * long as the excerpt it quotes is there.
 */
export function carryAiRemarks(previous: SpellCheckIssue[], text: string): SpellCheckIssue[] {
  const kept: SpellCheckIssue[] = []
  const haystack = straightApostrophes(text)

  for (const issue of previous) {
    if (issue.source !== 'claude') continue

    if (!issue.length) {
      if (issue.context && haystack.includes(straightApostrophes(issue.context))) kept.push(issue)
      continue
    }

    let best = -1
    const needle = straightApostrophes(issue.original)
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
