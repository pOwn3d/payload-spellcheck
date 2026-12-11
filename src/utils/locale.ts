/**
 * A document has one stored result, in one language: on a localized site the
 * plugin checks and corrects the default locale only.
 */

import type { PayloadRequest } from 'payload'

type LocalizedRequest = Partial<Pick<PayloadRequest, 'locale' | 'payload'>>

/** The default locale of a localized site, `undefined` on any other. */
export function defaultLocaleOf(req: LocalizedRequest | undefined): string | undefined {
  const localization = req?.payload?.config?.localization
  return localization ? localization.defaultLocale : undefined
}

/**
 * The locale the request works in, when it is not the default one (`all`
 * included). Read it before any Local API call, which writes on `req.locale`.
 */
export function otherLocale(req: LocalizedRequest): string | undefined {
  const fallback = defaultLocaleOf(req)
  return fallback && req.locale && req.locale !== fallback ? req.locale : undefined
}

/** The refusal of an endpoint called from another locale, `null` otherwise. */
export function refuseOtherLocale(req: LocalizedRequest): Response | null {
  if (!otherLocale(req)) return null
  const fallback = defaultLocaleOf(req)
  return Response.json(
    {
      error: `Spellcheck only handles the default locale ("${fallback}"). Switch to it to check or correct this document.`,
    },
    { status: 400 },
  )
}
