/**
 * LanguageTool API client.
 * Sends text to the public LanguageTool API and parses results into SpellCheckIssue[].
 *
 * A long text is checked in several requests. All requests share the outbound
 * budget of outbound.ts, and a 429 is retried.
 */

import type { SpellCheckIssue, SpellCheckPluginConfig } from '../types.js'
import { withSpellingVariant } from './language.js'
import {
  acquireSlot,
  blockEndpoint,
  isPublicApi,
  splitText,
  PUBLIC_API_LIMITS,
} from './outbound.js'

const DEFAULT_LANGUAGETOOL_API = 'https://api.languagetool.org/v2/check'
const DEFAULT_MAX_TEXT_LENGTH = 18_000
const DEFAULT_REQUEST_TIMEOUT = 30_000
const DEFAULT_MAX_WAIT = 60_000
const MAX_RETRIES = 3
const FIRST_BACKOFF = 5_000
const MAX_BACKOFF = 5 * 60_000

interface LTMatch {
  message: string
  offset: number
  length: number
  replacements: Array<{ value: string }>
  context: {
    text: string
    offset: number
    length: number
  }
  rule: {
    id: string
    category: { id: string; name: string }
    isPremium?: boolean
  }
}

interface LTResponse {
  matches: LTMatch[]
}

/**
 * Outcome of a LanguageTool call.
 *
 * A failed check MUST NOT be confused with "no mistakes found": returning an
 * empty array on a 429/timeout/5xx made calculateScore() report 100/100 and
 * that perfect score was then written over a stored result that held real
 * issues. Callers have to branch on `ok`.
 */
export type LanguageToolOutcome =
  | { ok: true; issues: SpellCheckIssue[] }
  | { ok: false; reason: string }

export interface LanguageToolCheckOptions {
  /**
   * Longest time one request may wait for its turn or for a 429 to expire
   * before the check is reported as failed (default: 60 000 ms).
   */
  maxWaitMs?: number
  /** Abandons the check: nothing more is sent once it aborts */
  signal?: AbortSignal
  /** Called before each request, for callers that track progress */
  onRequest?: () => void
}

/**
 * Check text with LanguageTool API.
 * Returns a discriminated outcome — prefer this over checkWithLanguageTool().
 * The text is checked in full: one that does not fit in a request is split, and
 * the check fails as a whole if any part of it could not be checked.
 */
export async function runLanguageToolCheck(
  text: string,
  language: string,
  config: SpellCheckPluginConfig,
  logger?: { error: (msg: string) => void },
  options: LanguageToolCheckOptions = {},
): Promise<LanguageToolOutcome> {
  if (!text.trim()) return { ok: true, issues: [] }

  const apiUrl = config.languageToolUrl || DEFAULT_LANGUAGETOOL_API
  const maxTextLength = config.timeouts?.maxTextLengthLanguageTool ?? DEFAULT_MAX_TEXT_LENGTH
  const maxBytes = isPublicApi(apiUrl) ? PUBLIC_API_LIMITS.bytesPerRequest : Number.POSITIVE_INFINITY

  // Build disabled rules param
  const disabledRules = [
    ...(config.skipRules || []),
    'WHITESPACE_RULE',
    'COMMA_PARENTHESIS_WHITESPACE',
    'UNPAIRED_BRACKETS',
  ].join(',')

  const issues: SpellCheckIssue[] = []

  try {
    for (const part of splitText(text, maxTextLength, maxBytes)) {
      if (!part.text.trim()) continue

      const params = new URLSearchParams({
        text: part.text,
        language: withSpellingVariant(language),
        disabledRules,
      })
      const response = await send(apiUrl, params, Buffer.byteLength(part.text), config, options)
      const data = (await response.json()) as LTResponse

      for (const issue of parseMatches(data.matches || [])) {
        issues.push({ ...issue, offset: issue.offset + part.offset })
      }
    }
    return { ok: true, issues }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    // A check abandoned by its own caller is not an engine error.
    if (!options.signal?.aborted) logger?.error(`[spellcheck] LanguageTool error: ${reason}`)
    return { ok: false, reason }
  }
}

/** One request, within the shared budget, retried on 429. Throws on failure. */
async function send(
  apiUrl: string,
  params: URLSearchParams,
  bytes: number,
  config: SpellCheckPluginConfig,
  { maxWaitMs = DEFAULT_MAX_WAIT, signal, onRequest }: LanguageToolCheckOptions,
): Promise<Response> {
  const requestTimeout = config.timeouts?.languageTool ?? DEFAULT_REQUEST_TIMEOUT

  for (let attempt = 0; ; attempt++) {
    if (!(await acquireSlot(apiUrl, bytes, maxWaitMs, signal))) {
      throw new Error('LanguageTool request budget exhausted, try again later')
    }
    signal?.throwIfAborted()
    onRequest?.()

    const controller = new AbortController()
    const abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true })
    const timeoutId = setTimeout(abort, requestTimeout)

    let response: Response
    try {
      response = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
        signal: controller.signal,
      })
    } catch (error) {
      if ((error as Error).name === 'AbortError' && !signal?.aborted) {
        throw new Error(`LanguageTool request timed out after ${requestTimeout}ms`)
      }
      throw error
    } finally {
      clearTimeout(timeoutId)
      signal?.removeEventListener('abort', abort)
    }

    if (response.ok) return response

    const failure = `LanguageTool API error: ${response.status} ${response.statusText}`.trim()
    if (response.status !== 429) throw new Error(failure)

    const announced = Number(response.headers.get('Retry-After')) * 1000
    const backoff = announced > 0 ? announced : FIRST_BACKOFF * 2 ** attempt
    // Others must hold back too, whether or not this caller retries.
    blockEndpoint(apiUrl, Math.min(backoff, MAX_BACKOFF))
    if (attempt >= MAX_RETRIES || backoff > Math.min(maxWaitMs, MAX_BACKOFF)) {
      throw new Error(failure)
    }
  }
}

/**
 * Backwards-compatible wrapper: returns [] when the check fails.
 *
 * @deprecated Use runLanguageToolCheck() — an empty array here is
 * indistinguishable from "the text is clean", which silently turns an API
 * outage into a perfect score.
 */
export async function checkWithLanguageTool(
  text: string,
  language: string,
  config: SpellCheckPluginConfig,
  logger?: { error: (msg: string) => void },
): Promise<SpellCheckIssue[]> {
  const outcome = await runLanguageToolCheck(text, language, config, logger)
  return outcome.ok ? outcome.issues : []
}

/**
 * Parse LanguageTool matches into SpellCheckIssue[].
 */
function parseMatches(matches: LTMatch[]): SpellCheckIssue[] {
  return matches.map((m) => ({
    ruleId: m.rule.id,
    category: m.rule.category.id,
    message: m.message,
    context: m.context.text,
    contextOffset: m.context.offset,
    offset: m.offset,
    length: m.length,
    original: m.context.text.slice(m.context.offset, m.context.offset + m.context.length),
    replacements: m.replacements.slice(0, 3).map((r) => r.value),
    source: 'languagetool' as const,
    isPremium: m.rule.isPremium ?? false,
  }))
}
