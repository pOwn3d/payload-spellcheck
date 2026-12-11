/**
 * Hook to get spellcheck translations based on Payload's active locale.
 * Tries useTranslation from @payloadcms/ui first, falls back to browser locale.
 */

'use client'

import { useEffect, useMemo, useState } from 'react'
import { getTranslations, type SpellcheckTranslations, type SpellcheckLocale } from '../i18n.js'

// Try to detect locale from Payload's useTranslation hook
let usePayloadLocale: (() => string) | null = null

try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ui = require('@payloadcms/ui')
  if (ui.useTranslation) {
    usePayloadLocale = () => {
      const { i18n } = ui.useTranslation()
      return i18n?.language || 'fr'
    }
  }
} catch {
  // @payloadcms/ui not available — use browser locale
}

/** The admin's language, when Payload's hook can be reached. */
function detectPayloadLocale(): SpellcheckLocale | null {
  if (!usePayloadLocale) return null
  try {
    return usePayloadLocale().startsWith('en') ? 'en' : 'fr'
  } catch {
    // Hook called outside provider — fallback
    return null
  }
}

/**
 * React hook returning spellcheck translations for the active locale.
 */
export function useSpellcheckI18n(): SpellcheckTranslations {
  // The browser's language is only read after mount: Node has a `navigator` too
  // (en-US), and a first render that differs from the server's breaks hydration.
  const [browserLocale, setBrowserLocale] = useState<SpellcheckLocale>('fr')
  useEffect(() => {
    if (navigator.language?.startsWith('en')) setBrowserLocale('en')
  }, [])
  const locale = detectPayloadLocale() ?? browserLocale
  return useMemo(() => getTranslations(locale), [locale])
}
