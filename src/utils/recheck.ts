/**
 * Shared "check this document and store the result" pipeline.
 *
 * Used by the afterChange hook and by /fix-all (one single re-check after the
 * whole batch, instead of one full LanguageTool round-trip per corrected word).
 */

import type { Payload } from 'payload'
import type { SpellCheckPluginConfig } from '../types.js'
import { extractAllTextFromDoc } from '../engine/lexicalParser.js'
import { runLanguageToolCheck, type LanguageToolCheckOptions } from '../engine/languagetool.js'
import { deletionMark } from './upsertResult.js'
import { buildCheckResult, saveCheckResult } from './storeResult.js'

export type RecheckOutcome =
  | { ok: true; score: number; issueCount: number; skipped?: 'empty' }
  | { ok: false; reason: string }

/**
 * Run the spellcheck pipeline on an already-loaded document and persist the
 * result. Returns `ok: false` when the engine could not be reached — in that
 * case NOTHING is written, so a previous result holding real mistakes is never
 * replaced by a fake "100/100, 0 issue".
 */
export async function recheckDocument(
  payload: Payload,
  collectionSlug: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  doc: any,
  pluginConfig: SpellCheckPluginConfig,
  options?: LanguageToolCheckOptions,
): Promise<RecheckOutcome> {
  const mark = deletionMark()
  const contentField = pluginConfig.contentField || 'content'
  const language = pluginConfig.language || 'fr'

  const text = extractAllTextFromDoc(doc, contentField)
  if (!text.trim()) return { ok: true, score: 100, issueCount: 0, skipped: 'empty' }

  const outcome = await runLanguageToolCheck(text, language, pluginConfig, payload.logger, options)
  if (!outcome.ok) return { ok: false, reason: outcome.reason }

  const checked = await buildCheckResult(payload, pluginConfig, {
    docId: String(doc.id),
    collection: collectionSlug,
    text,
    language,
    issues: outcome.issues,
    keepAiRemarks: Boolean(pluginConfig.enableAiFallback && pluginConfig.anthropicApiKey),
  })
  await saveCheckResult(payload, doc, checked, mark)

  return { ok: true, score: checked.result.score, issueCount: checked.result.issueCount }
}
