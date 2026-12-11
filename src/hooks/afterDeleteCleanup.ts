/**
 * afterDelete hook — a stored result holds the title and excerpts of its
 * document, so it goes away with it.
 */

import type { CollectionAfterDeleteHook } from 'payload'
import { deleteSpellcheckResults } from '../utils/upsertResult.js'

export function createAfterDeleteHook(): CollectionAfterDeleteHook {
  return async ({ doc, id, collection, req }) => {
    try {
      await deleteSpellcheckResults(req, String(id), collection.slug)
    } catch (err) {
      // Never fail the deletion of the host's document: the next full scan
      // purges what is left behind.
      req.payload.logger.error(
        `[spellcheck] Could not delete the result of ${collection.slug}/${id}: ${err instanceof Error ? err.message : err}`,
      )
    }
    return doc
  }
}
