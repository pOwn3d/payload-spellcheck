/**
 * The one way a check becomes a result: /validate, the save hook, /fix-all and
 * the bulk scan all go through here, so a stored row is complete whatever wrote
 * it.
 */

import type { Payload } from 'payload'
import type { SpellCheckPluginConfig, SpellCheckIssue, SpellCheckResult } from '../types.js'
import { countWords } from '../engine/lexicalParser.js'
import { filterFalsePositives, calculateScore } from '../engine/filters.js'
import { analyzeReadability } from '../engine/readability.js'
import { checkConsistency } from '../engine/consistency.js'
import { readabilityLanguage } from '../engine/language.js'
import { findSpellcheckResult, upsertSpellcheckResult } from './upsertResult.js'
import { filterIgnoredIssues, type IgnoredIssue } from './filterIgnored.js'
import { carryAiRemarks } from './carryAiRemarks.js'

export interface CheckInput {
  /** Empty when the text belongs to no document */
  docId: string
  collection: string
  text: string
  language: string
  /** What the engines just found */
  issues: SpellCheckIssue[]
  /** The AI pass is on but did not answer: keep its previous remarks */
  keepAiRemarks: boolean
}

export interface CheckedText {
  result: SpellCheckResult
  ignoredIssues: IgnoredIssue[]
}

export async function buildCheckResult(
  payload: Payload,
  pluginConfig: SpellCheckPluginConfig,
  { docId, collection, text, language, issues, keepAiRemarks }: CheckInput,
): Promise<CheckedText> {
  const existing = docId && collection ? await findSpellcheckResult(payload, docId, collection) : null
  const ignoredIssues: IgnoredIssue[] = Array.isArray(existing?.ignoredIssues)
    ? existing.ignoredIssues
    : []
  const carried =
    keepAiRemarks && Array.isArray(existing?.issues) ? carryAiRemarks(existing.issues, text) : []

  const filtered = await filterFalsePositives([...issues, ...carried], pluginConfig, payload)
  // Filter out user-ignored issues (persistent across rescans)
  const remaining = filterIgnoredIssues(filtered, ignoredIssues)
  const wordCount = countWords(text)

  return {
    ignoredIssues,
    result: {
      docId,
      collection,
      score: calculateScore(wordCount, remaining.length),
      issueCount: remaining.length,
      wordCount,
      issues: remaining,
      readability: analyzeReadability(text, readabilityLanguage(language)),
      consistency: checkConsistency(text),
      lastChecked: new Date().toISOString(),
    },
  }
}

/**
 * Write the result of a document. `mark` is the deletionMark() taken before the
 * document was read: nothing is written if it was deleted in the meantime.
 */
export async function saveCheckResult(
  payload: Payload,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  doc: any,
  { result, ignoredIssues }: CheckedText,
  mark: number,
): Promise<void> {
  await upsertSpellcheckResult(
    payload,
    String(result.docId),
    result.collection,
    {
      title: doc?.title || '',
      slug: doc?.slug || '',
      score: result.score,
      issueCount: result.issueCount,
      wordCount: result.wordCount,
      issues: result.issues as unknown as Record<string, unknown>[],
      ignoredIssues: ignoredIssues as unknown as Record<string, unknown>[],
      readability: result.readability as unknown as Record<string, unknown>,
      consistency: result.consistency as unknown as Record<string, unknown>[],
      lastChecked: result.lastChecked,
    },
    mark,
  )
}
