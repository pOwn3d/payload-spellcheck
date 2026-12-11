/**
 * AI remarks are only produced by /validate. The other paths run LanguageTool
 * alone, so they carry the stored remarks over to the new text instead of
 * dropping them.
 */

import type { SpellCheckIssue } from '../types.js'

const WORD_CHARACTER = /[\p{L}\p{N}]/u

/** Does `needle` sit at `at` without cutting into a longer word? */
function isWholeAt(text: string, needle: string, at: number): boolean {
  const joins = (a: string, b: string) => WORD_CHARACTER.test(a) && WORD_CHARACTER.test(b)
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

  for (const issue of previous) {
    if (issue.source !== 'claude') continue

    if (!issue.length) {
      if (issue.context && text.includes(issue.context)) kept.push(issue)
      continue
    }

    let best = -1
    for (let at = text.indexOf(issue.original); at >= 0; at = text.indexOf(issue.original, at + 1)) {
      if (!isWholeAt(text, issue.original, at)) continue
      if (best < 0 || Math.abs(at - issue.offset) < Math.abs(best - issue.offset)) best = at
    }
    if (best >= 0) kept.push({ ...issue, offset: best })
  }

  return kept
}
