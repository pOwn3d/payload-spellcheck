/**
 * Remove the results of documents that no longer exist — the ones deleted
 * before the afterDelete hook existed, or while it could not write.
 */

import type { Payload } from 'payload'

const BATCH = 200

/**
 * Returns how many rows were removed. Throws, having removed nothing, when
 * either collection cannot be read: an unreadable document is not a deleted one.
 */
export async function purgeOrphanResults(payload: Payload, collectionSlug: string): Promise<number> {
  const orphans: Array<string | number> = []

  // Read everything first: deleting while paging would skip rows.
  for (let page = 1; ; page++) {
    const rows = await payload.find({
      collection: 'spellcheck-results',
      where: { collection: { equals: collectionSlug } },
      limit: BATCH,
      page,
      depth: 0,
      sort: 'id',
      overrideAccess: true,
    })
    if (rows.docs.length === 0) break

    const ids = rows.docs.map((row) => String((row as { docId?: unknown }).docId))
    const found = await payload.find({
      collection: collectionSlug,
      where: { id: { in: ids } },
      limit: ids.length,
      depth: 0,
      // A trashed document can be restored: it still exists.
      trash: true,
      overrideAccess: true,
    })
    const existing = new Set(found.docs.map((doc) => String(doc.id)))
    rows.docs.forEach((row, i) => {
      if (!existing.has(ids[i])) orphans.push(row.id)
    })

    if (rows.hasNextPage !== true) break
  }

  for (const id of orphans) {
    await payload.delete({ collection: 'spellcheck-results', id, overrideAccess: true })
  }
  return orphans.length
}
