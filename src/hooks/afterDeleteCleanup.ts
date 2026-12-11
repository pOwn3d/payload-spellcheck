/**
 * afterDelete hook — a stored result holds the title and excerpts of its
 * document, so it goes away with it.
 */

import type { CollectionAfterDeleteHook } from 'payload'
import { deleteSpellcheckResults } from '../utils/upsertResult.js'

export function createAfterDeleteHook(): CollectionAfterDeleteHook {
  return async ({ doc, id, collection, req }) => {
    // Read before the cleanup: a failed operation takes it off `req`.
    const inTransaction = Boolean(await req.transactionID)
    try {
      await deleteSpellcheckResults(req, String(id), collection.slug)
    } catch (err) {
      req.payload.logger.error(
        `[spellcheck] Could not delete the result of ${collection.slug}/${id}: ${err instanceof Error ? err.message : err}`,
      )
      // The failed cleanup rolled back the transaction, and the deletion of the
      // document with it: reporting success would be a lie. Without a
      // transaction the document is gone, and the next full scan purges the rest.
      if (inTransaction) throw err
    }
    return doc
  }
}
