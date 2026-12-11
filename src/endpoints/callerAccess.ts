/**
 * The plugin's `access` option says who may use spellcheck. What that account may
 * read or change in the site's collections is decided by those collections, so
 * every Local API call on them is made on the caller's behalf. The plugin's own
 * collections are internal storage and keep `overrideAccess: true`.
 */

import type { PayloadRequest } from 'payload'

/**
 * Local API options for a call made for `req`'s user. Without a request there is
 * no user, so the collection's rules apply to an anonymous caller.
 */
export function asCaller(req: PayloadRequest | undefined) {
  return { req, user: req?.user, overrideAccess: false as const }
}

/** True for Payload's refusal of an operation, as opposed to a failure. */
export function isForbidden(error: unknown): boolean {
  return (error as { status?: unknown } | null)?.status === 403
}
