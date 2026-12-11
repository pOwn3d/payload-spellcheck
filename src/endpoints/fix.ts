/**
 * Fix endpoint — apply a spelling correction at a precise offset in the document.
 *
 * POST /api/spellcheck/fix
 * Body: { id, collection, original, replacement, offset?, length?, context?, contextOffset?, field? }
 * `field` may only name the configured content field.
 *
 * Delegates to fixCore.applyFix() for the actual fix logic.
 */

import type { PayloadHandler } from 'payload'
import type { SpellCheckPluginConfig } from '../types.js'
import { applyFix } from './fixCore.js'
import { realignStoredResult } from '../utils/realignIssues.js'
import { createAccessGuard } from './access.js'
import { isForbidden } from './callerAccess.js'
import { refuseOtherLocale } from '../utils/locale.js'

export function createFixHandler(
  pluginConfig: SpellCheckPluginConfig,
): PayloadHandler {
  const guard = createAccessGuard(pluginConfig)
  return async (req) => {
    try {
      // RBAC: check access (default: admin only)
      if (!guard.isAllowed(req)) return guard.forbidden()

      const refused = refuseOtherLocale(req)
      if (refused) return refused

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const body = await (req as any).json()
      const { id, collection, original, replacement, offset, length, context, contextOffset, field } = body as {
        id: string | number
        collection: string
        original: string
        replacement: string
        offset?: number
        length?: number
        context?: string
        contextOffset?: number
        field?: string
      }

      if (!id || !collection || !original || replacement === undefined) {
        return Response.json(
          { error: 'Missing required fields: id, collection, original, replacement' },
          { status: 400 },
        )
      }

      // Validate collection against allowed list to prevent injection
      const allowedCollections = pluginConfig.collections ?? ['pages', 'posts']
      if (!allowedCollections.includes(collection)) {
        return Response.json({ error: 'Collection not allowed' }, { status: 403 })
      }

      // Input validation
      if (typeof collection !== 'string' || !collection.trim()) {
        return Response.json({ error: 'collection must be a non-empty string' }, { status: 400 })
      }
      if (typeof id !== 'string' && typeof id !== 'number' || !String(id).trim()) {
        return Response.json({ error: 'id must be a non-empty string' }, { status: 400 })
      }

      const contentField = pluginConfig.contentField || 'content'
      if (field && field !== contentField) {
        return Response.json({ error: `field must be "${contentField}"` }, { status: 400 })
      }

      const result = await applyFix(
        req.payload,
        { id, collection, original, replacement, offset, length, context, contextOffset },
        pluginConfig,
        req.payload.logger,
        req,
      )

      // The write above carries `context: { skipSpellcheck: true }`, so the
      // afterChange hook will NOT refresh the stored result: every issue still
      // recorded for this document keeps an offset computed before this
      // correction. Left alone, the next "Fix all" — which is strict on
      // purpose — rejects all of them. Re-align them from the applied span
      // instead of paying a full LanguageTool round-trip per clicked word.
      if (result.success && typeof result.appliedOffset === 'number') {
        try {
          await realignStoredResult(req.payload, collection, String(id), {
            offset: result.appliedOffset,
            length: result.appliedLength ?? original.length,
            replacementLength: replacement.length,
          })
        } catch (err) {
          req.payload.logger.warn(
            `[spellcheck/fix] Could not re-align stored issues: ${err instanceof Error ? err.message : err}`,
          )
        }
      }

      return Response.json(result)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error'
      if (isForbidden(error)) return Response.json({ error: message }, { status: 403 })
      req.payload.logger.error(`[spellcheck/fix] Error: ${message}`)
      return Response.json({ error: message }, { status: 500 })
    }
  }
}
