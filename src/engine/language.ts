/**
 * Language code helpers shared by the engines. A configured code may be bare
 * ('en') or regional ('en-US'), and each consumer needs a different part of it.
 */

/**
 * LanguageTool only switches spell checking on for these languages when the
 * code names a variant: a bare 'en' reports grammar and not a single typo.
 */
const DEFAULT_VARIANTS: Record<string, string> = {
  en: 'en-US',
  de: 'de-DE',
  pt: 'pt-PT',
}

/** 'en-US' → 'en' */
export function primaryLanguage(code: string): string {
  return code.split(/[-_]/)[0].toLowerCase()
}

/** The code to send to LanguageTool: an explicit variant is kept as is. */
export function withSpellingVariant(code: string): string {
  return DEFAULT_VARIANTS[code.toLowerCase()] ?? code
}

/** Only two readability formulas exist; everything but English uses the French one. */
export function readabilityLanguage(code: string): 'fr' | 'en' {
  return primaryLanguage(code) === 'en' ? 'en' : 'fr'
}

/**
 * English name of a language ('de-DE' → 'German'), or '' when the code does not
 * name one. The code can come from a request body, so it is never echoed back.
 */
export function englishLanguageName(code: string): string {
  const primary = primaryLanguage(code)
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }).of(primary)
    return name ?? ''
  } catch {
    return ''
  }
}
