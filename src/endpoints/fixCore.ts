/**
 * Core fix logic — extracted for reuse by both fix.ts and fixAll.ts.
 * Applies a spelling correction to a document at a given offset.
 */

import type { Payload, PayloadRequest } from 'payload'
import type { SpellCheckPluginConfig } from '../types.js'
import {
  collectLexicalPieces,
  extractAllTextFromDocWithSources,
  type TextSegment,
} from '../engine/lexicalParser.js'
import type { LexicalNode } from '../engine/shared.js'
import { cutsNoWord, findMovedMatch, quoteAround } from '../engine/wordMatch.js'
import { asCaller } from './callerAccess.js'

// ─── Offset-based Lexical tree fix ──────────────────────────────────────

function fixInLexicalTree(
  data: LexicalNode,
  targetOffset: number,
  targetLength: number,
  replacement: string,
): boolean {
  let pos = 0
  for (const piece of collectLexicalPieces(data)) {
    if (targetOffset < pos + piece.text.length) {
      const at = targetOffset - pos
      // Refuse a separator, and a span that reaches past its piece: slice()
      // would silently clamp, replacing less than intended and leaving the tail
      // of the match behind in the next node (duplicated word). Better to fail
      // than to corrupt — the caller reports success: false.
      if (!piece.write || at + targetLength > piece.text.length) return false
      piece.write(piece.text.slice(0, at) + replacement + piece.text.slice(at + targetLength))
      return true
    }
    pos += piece.text.length
  }
  return false
}

// ─── Offset-based fix using unified extraction ──────────────────────────

function applyFixAtOffset(
  segments: TextSegment[],
  fullText: string,
  targetOffset: number,
  targetLength: number,
  replacement: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  docClone: any,
): { fixed: boolean; modifiedField: string | null } {
  const rawJoined = segments.map((s) => s.text).join('\n')
  const trimOffset = rawJoined.length - rawJoined.trimStart().length
  const rawTargetOffset = targetOffset + trimOffset

  let pos = 0
  for (const segment of segments) {
    const segEnd = pos + segment.text.length
    if (rawTargetOffset >= pos && rawTargetOffset < segEnd) {
      // `segment.text` is the TRIMMED extraction; the mutation walks the raw
      // tree, so add back whatever the trim removed at the front.
      const localOffset = rawTargetOffset - pos + segment.leadingTrim
      return applyFixToSegment(segment, localOffset, targetLength, replacement, docClone)
    }
    pos = segEnd + 1
  }

  return { fixed: false, modifiedField: null }
}

function applyFixToSegment(
  segment: TextSegment,
  localOffset: number,
  targetLength: number,
  replacement: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  docClone: any,
): { fixed: boolean; modifiedField: string | null } {
  const { source } = segment

  switch (source.type) {
    case 'title': {
      const title = docClone.title as string
      docClone.title = title.slice(0, localOffset) + replacement + title.slice(localOffset + targetLength)
      return { fixed: true, modifiedField: 'title' }
    }
    case 'lexical': {
      return fixInLexicalTree(source.data, localOffset, targetLength, replacement)
        ? { fixed: true, modifiedField: source.topField }
        : { fixed: false, modifiedField: null }
    }
    case 'plain': {
      const currentVal = source.parent[source.key] as string
      source.parent[source.key] = currentVal.slice(0, localOffset) + replacement + currentVal.slice(localOffset + targetLength)
      return { fixed: true, modifiedField: source.topField }
    }
  }
}

// ─── Public API ─────────────────────────────────────────────────────────

export interface FixParams {
  id: string | number
  collection: string
  original: string
  replacement: string
  offset?: number
  length?: number
  /** Excerpt stored with the alert, and where `original` sits in it */
  context?: string
  contextOffset?: number
  /**
   * Never look for the phrase elsewhere: only apply the fix when
   * `fullText.slice(offset, offset + length)` really equals `original`. Used by /fix-all, where a stale offset must not
   * silently rewrite some other occurrence in a batch nobody reviews.
   */
  strict?: boolean
}

export interface FixResult {
  success: boolean
  fixesApplied: number
  original: string
  replacement: string
  method?: string
  error?: string
  /** The document does not exist, or the caller may not read it. */
  notFound?: boolean
  /**
   * Where the correction was written: 'draft' when the document had a pending
   * draft (the published version is left untouched), 'published' otherwise.
   */
  target?: 'draft' | 'published'
  /**
   * Offset in the extracted text where the replacement was written, and the
   * length of the span it replaced. Only set on success. Callers use them to
   * re-align the offsets of the issues still stored for this document — the
   * update carries `skipSpellcheck`, so nothing else will.
   */
  appliedOffset?: number
  appliedLength?: number
}

/**
 * Apply a single fix to a document. Core logic used by both fix and fixAll endpoints.
 * Fetches the document, applies the fix, and saves it, with the permissions of
 * `caller`: a refused update throws Payload's Forbidden error.
 */
export async function applyFix(
  payload: Payload,
  params: FixParams,
  pluginConfig: SpellCheckPluginConfig,
  logger?: { info: (msg: string) => void; warn: (msg: string) => void },
  caller?: PayloadRequest,
): Promise<FixResult> {
  const { id, collection, original, replacement, offset, length, strict = false } = params
  const contentField = pluginConfig.contentField || 'content'

  const findResult = await payload.find({
    collection,
    where: { id: { equals: id } },
    limit: 1,
    depth: 0,
    draft: true,
    ...asCaller(caller),
    // A document the caller may not read is not found.
    disableErrors: true,
  })

  if (!findResult.docs.length) {
    return {
      success: false,
      fixesApplied: 0,
      original,
      replacement,
      error: 'Document not found',
      notFound: true,
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const doc = findResult.docs[0] as any
  const { fullText, segments } = extractAllTextFromDocWithSources(doc, contentField)

  const positioned = typeof offset === 'number' && typeof length === 'number'

  // Strict callers (batch fix-all) must say where: a batch nobody reviews never
  // goes looking for the word.
  if (strict && !positioned) {
    return {
      success: false,
      fixesApplied: 0,
      original,
      replacement,
      error: 'Strict mode requires offset and length',
    }
  }

  // The phrase must be at its position or, if the text moved since the check,
  // somewhere that is provably the same place. Otherwise nothing is written:
  // checking the document again gives a fresh alert.
  const quote = quoteAround(original, params.context, params.contextOffset)
  const exact =
    positioned &&
    fullText.slice(offset, offset + length) === original &&
    cutsNoWord(fullText, original, offset, quote)
  const appliedOffset = exact
    ? offset!
    : strict
      ? -1
      : findMovedMatch(fullText, original, offset ?? 0, quote)
  const appliedLength = exact ? length! : original.length
  const method = exact ? 'offset' : 'search'

  const result =
    appliedOffset >= 0
      ? applyFixAtOffset(segments, fullText, appliedOffset, appliedLength, replacement, doc)
      : { fixed: false, modifiedField: null }

  if (!result.fixed || !result.modifiedField) {
    logger?.warn(
      `[spellcheck/fix] "${original}" not found where the check saw it (offset ${offset}) — not saving`,
    )
    return {
      success: false,
      fixesApplied: 0,
      original,
      replacement,
      error: 'Could not locate the text to fix',
    }
  }
  if (!exact && positioned) {
    logger?.info(
      `[spellcheck/fix] Offset drift corrected: "${original}" at ${appliedOffset} (stored: ${offset})`,
    )
  }

  // Post-mutation verification. The Lexical tree is mutated in place; a
  // mis-aligned offset used to write garbage into the document and still report
  // success: true. Re-extract from the mutated doc and refuse to persist unless
  // the replacement really landed where it was supposed to.
  const { fullText: verifyText } = extractAllTextFromDocWithSources(doc, contentField)
  const written = verifyText.slice(appliedOffset, appliedOffset + replacement.length)
  if (written !== replacement) {
    logger?.warn(
      `[spellcheck/fix] Verification failed at offset ${appliedOffset}: expected "${replacement}", got "${written}" — not saving`,
    )
    return {
      success: false,
      fixesApplied: 0,
      original,
      replacement,
      error: 'Fix verification failed — document left untouched',
    }
  }

  // Save only the modified field
  const updateData: Record<string, unknown> = {}

  switch (result.modifiedField) {
    case 'title':
      updateData.title = doc.title
      break
    case 'hero':
      updateData.hero = doc.hero
      break
    case 'layout':
      updateData.layout = doc.layout
      break
    default:
      updateData[result.modifiedField] = doc[result.modifiedField]
      break
  }

  // The document was READ with draft: true (needed for offset alignment with the
  // scan). Writing it back WITHOUT draft: true takes the draft content we just
  // read and saves it as the main row: a page with a pending draft loses its
  // published version, and the rest of the draft overwrites what was online.
  // Mirror the state we read instead.
  const isPendingDraft = doc._status === 'draft'

  const saved = await payload.update({
    collection,
    id,
    data: updateData,
    depth: 0,
    ...asCaller(caller),
    ...(isPendingDraft ? { draft: true } : {}),
    // Anti-loop: this update must not re-trigger the afterChange spellcheck,
    // which would fire a full LanguageTool request per corrected word.
    context: { skipSpellcheck: true },
  })

  // Payload drops, without an error, the fields this caller may not update.
  if (
    replacement !== original &&
    extractAllTextFromDocWithSources(saved, contentField).fullText === fullText
  ) {
    return {
      success: false,
      fixesApplied: 0,
      original,
      replacement,
      error: 'The correction was not saved: this field cannot be changed with your permissions',
    }
  }

  return {
    success: true,
    fixesApplied: 1,
    original,
    replacement,
    method,
    target: isPendingDraft ? 'draft' : 'published',
    appliedOffset,
    appliedLength,
  }
}
