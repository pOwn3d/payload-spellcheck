/**
 * Budget shared by every outbound LanguageTool request of this process: the
 * save hook, /validate, /fix-all and the bulk scan all draw from it.
 *
 * The published limits of the free public API are applied to that API only; a
 * self-hosted instance is not throttled. A 429 from either pauses every caller.
 * https://dev.languagetool.org/public-http-api
 */

const WINDOW_MS = 60_000

export const PUBLIC_API_LIMITS = {
  requestsPerMinute: 20,
  bytesPerMinute: 75_000,
  bytesPerRequest: 20_000,
}

interface Slot {
  at: number
  bytes: number
}

interface Endpoint {
  /** Requests sent or booked within the last window, oldest first */
  slots: Slot[]
  blockedUntil: number
}

const endpoints = new Map<string, Endpoint>()

export function isPublicApi(url: string): boolean {
  try {
    return new URL(url).hostname === 'api.languagetool.org'
  } catch {
    return false
  }
}

function endpointFor(url: string): Endpoint {
  let endpoint = endpoints.get(url)
  if (!endpoint) {
    endpoint = { slots: [], blockedUntil: 0 }
    endpoints.set(url, endpoint)
  }
  return endpoint
}

/** Wait, unless the signal aborts first (rejects with the abort reason). */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal!.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Book the next slot for a request of `bytes` bytes and wait for it.
 * Returns false, without booking anything, when that slot is more than
 * `maxWaitMs` away.
 */
export async function acquireSlot(
  url: string,
  bytes: number,
  maxWaitMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  const endpoint = endpointFor(url)
  const now = Date.now()
  let at = Math.max(now, endpoint.blockedUntil)

  if (isPublicApi(url)) {
    endpoint.slots = endpoint.slots.filter((s) => s.at > now - WINDOW_MS)
    // First come, first served: never book ahead of an earlier caller.
    at = Math.max(at, endpoint.slots.at(-1)?.at ?? 0)

    for (;;) {
      const inWindow = endpoint.slots.filter((s) => s.at > at - WINDOW_MS)
      const used = inWindow.reduce((sum, s) => sum + s.bytes, 0)
      const fits =
        inWindow.length === 0 ||
        (inWindow.length < PUBLIC_API_LIMITS.requestsPerMinute &&
          used + bytes <= PUBLIC_API_LIMITS.bytesPerMinute)
      if (fits) break
      at = inWindow[0].at + WINDOW_MS
    }
  }

  if (at - now > maxWaitMs) return false
  if (isPublicApi(url)) endpoint.slots.push({ at, bytes })

  if (at > now) await sleep(at - now, signal)
  // A 429 received by someone else while we were waiting applies to us too.
  while (endpoint.blockedUntil > Date.now()) {
    await sleep(endpoint.blockedUntil - Date.now(), signal)
  }
  return true
}

/** Hold every caller of this endpoint back for `ms`. */
export function blockEndpoint(url: string, ms: number): void {
  const endpoint = endpointFor(url)
  endpoint.blockedUntil = Math.max(endpoint.blockedUntil, Date.now() + ms)
}

/**
 * Cut a text into consecutive pieces of at most `maxChars` characters and
 * `maxBytes` UTF-8 bytes, preferably after a line, a sentence or a word.
 * Joining the pieces gives the text back.
 */
export function splitText(
  text: string,
  maxChars: number,
  maxBytes: number,
): Array<{ text: string; offset: number }> {
  const parts: Array<{ text: string; offset: number }> = []
  const limit = Math.max(2, maxChars)
  let start = 0

  while (start < text.length) {
    let end = Math.min(start + limit, text.length)
    let bytes = Buffer.byteLength(text.slice(start, end))
    while (bytes > maxBytes) {
      end = start + Math.floor(((end - start) * maxBytes) / bytes)
      bytes = Buffer.byteLength(text.slice(start, end))
    }

    if (end < text.length) {
      const window = text.slice(start, end)
      for (const separator of ['\n', '. ', ' ']) {
        const cut = window.lastIndexOf(separator)
        // A break found too early would multiply the requests.
        if (cut >= window.length / 2) {
          end = start + cut + separator.length
          break
        }
      }
      // Never cut a surrogate pair in two.
      const last = text.charCodeAt(end - 1)
      if (last >= 0xd800 && last <= 0xdbff) end--
    }

    parts.push({ text: text.slice(start, end), offset: start })
    start = end
  }

  return parts
}
