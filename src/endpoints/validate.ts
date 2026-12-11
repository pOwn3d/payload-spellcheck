/**
 * Validate endpoint — check a single document for spelling/grammar issues.
 * POST /api/spellcheck/validate
 * Body: { id, collection } or { text, language }
 * Only the check of a stored document is saved: raw text never is.
 */

import type { PayloadHandler } from 'payload'
import type { SpellCheckPluginConfig, SpellCheckIssue } from '../types.js'
import { extractAllTextFromDoc } from '../engine/lexicalParser.js'
import { runLanguageToolCheck } from '../engine/languagetool.js'
import { runClaudeCheck } from '../engine/claude.js'
import { deletionMark } from '../utils/upsertResult.js'
import { buildCheckResult, saveCheckResult } from '../utils/storeResult.js'
import { createAccessGuard } from './access.js'
import { asCaller } from './callerAccess.js'
import { refuseOtherLocale } from '../utils/locale.js'

/** Maximum text length accepted for validation (characters) */
const MAX_TEXT_LENGTH = 50_000

export function createValidateHandler(
  pluginConfig: SpellCheckPluginConfig,
): PayloadHandler {
  const guard = createAccessGuard(pluginConfig)
  return async (req) => {
    try {
      // RBAC: check access (default: admin only)
      if (!guard.isAllowed(req)) return guard.forbidden()

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const body = await (req as any).json().catch(() => ({}))
      const {
        id,
        collection,
        text: rawText,
        language: bodyLanguage,
      } = body as {
        id?: string | number
        collection?: string
        text?: string
        language?: string
      }

      // Validate collection against allowed list to prevent injection
      const allowedCollections = pluginConfig.collections ?? ['pages', 'posts']
      if (collection && !allowedCollections.includes(collection)) {
        return Response.json({ error: 'Collection not allowed' }, { status: 403 })
      }

      const language =
        (typeof bodyLanguage === 'string' && bodyLanguage) || pluginConfig.language || 'fr'
      const contentField = pluginConfig.contentField || 'content'
      let textToCheck: string

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let fetchedDoc: any = null
      const mark = deletionMark()

      if (rawText) {
        // Input validation: reject overly long raw text
        if (rawText.length > MAX_TEXT_LENGTH) {
          return Response.json(
            { error: `Text exceeds maximum length of ${MAX_TEXT_LENGTH} characters (received ${rawText.length})` },
            { status: 400 },
          )
        }
        // Direct text check (no doc lookup)
        textToCheck = rawText
      } else if (id && collection) {
        const refused = refuseOtherLocale(req)
        if (refused) return refused

        // Input validation
        if (typeof collection !== 'string' || !collection.trim()) {
          return Response.json({ error: 'collection must be a non-empty string' }, { status: 400 })
        }
        if (id !== undefined && (typeof id !== 'string' && typeof id !== 'number' || !String(id).trim())) {
          return Response.json({ error: 'id must be a non-empty string' }, { status: 400 })
        }

        // Use payload.find() — NOT findByID() — to match bulk.ts exactly.
        const findResult = await req.payload.find({
          collection,
          where: { id: { equals: id } },
          limit: 1,
          depth: 0,
          draft: true,
          ...asCaller(req),
          // A document the caller may not read is answered like a missing one.
          disableErrors: true,
        })
        if (!findResult.docs.length) {
          return Response.json({ error: 'Document not found' }, { status: 404 })
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        fetchedDoc = findResult.docs[0] as any
        textToCheck = extractAllTextFromDoc(fetchedDoc, contentField)

        // Input validation: reject documents with overly long extracted text
        if (textToCheck.length > MAX_TEXT_LENGTH) {
          return Response.json(
            { error: `Extracted text exceeds maximum length of ${MAX_TEXT_LENGTH} characters (got ${textToCheck.length})` },
            { status: 400 },
          )
        }
      } else {
        return Response.json(
          { error: 'Provide { id, collection } or { text }' },
          { status: 400 },
        )
      }

      // Check with LanguageTool.
      // A failed call must NOT be reported as "0 issue / score 100" and stored
      // over a previous result that held real mistakes — fail loudly instead.
      const ltOutcome = await runLanguageToolCheck(textToCheck, language, pluginConfig, req.payload.logger)
      if (!ltOutcome.ok) {
        return Response.json(
          {
            error: `Spellcheck engine unavailable: ${ltOutcome.reason}`,
            checkFailed: true,
          },
          { status: 502 },
        )
      }
      let issues: SpellCheckIssue[] = ltOutcome.issues

      // Optional Claude fallback for semantic issues.
      // Non-fatal: Claude only enriches the LanguageTool result, so a failure
      // degrades the answer instead of invalidating it.
      const aiEnabled = Boolean(pluginConfig.enableAiFallback && pluginConfig.anthropicApiKey)
      let aiAnswered = false
      if (aiEnabled) {
        const claudeOutcome = await runClaudeCheck(
          textToCheck,
          language,
          pluginConfig.anthropicApiKey!,
          pluginConfig,
          req.payload.logger,
        )
        if (claudeOutcome.ok) {
          aiAnswered = true
          issues = [...issues, ...claudeOutcome.issues]
        } else {
          req.payload.logger.warn(
            `[spellcheck/validate] Claude fallback skipped: ${claudeOutcome.reason}`,
          )
        }
      }

      const checked = await buildCheckResult(req.payload, pluginConfig, {
        // The document's own id: "01" finds document 1 and must not make a second row.
        docId: fetchedDoc ? String(fetchedDoc.id) : id ? String(id) : '',
        collection: collection || '',
        text: textToCheck,
        language,
        issues,
        keepAiRemarks: Boolean(fetchedDoc) && aiEnabled && !aiAnswered,
      })

      // Store only what was read from the document itself
      if (fetchedDoc) {
        try {
          await saveCheckResult(req.payload, fetchedDoc, checked, mark)
        } catch (err) {
          req.payload.logger.error(`[spellcheck] Failed to store result: ${err instanceof Error ? err.message : err}`)
        }
      }

      const { result } = checked

      return Response.json(result)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error'
      req.payload.logger.error(`[spellcheck/validate] Error: ${message}`)
      return Response.json({ error: message }, { status: 500 })
    }
  }
}
