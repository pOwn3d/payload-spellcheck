/**
 * Wording of the dashboard progress line, built from a /status answer.
 * Kept out of the component so that it can be tested without a DOM.
 */

export interface ScanStatus {
  current?: number
  total?: number
  currentDoc?: string
  totalDocuments?: number
  totalIssues?: number
  averageScore?: number | null
  failed?: number
  lastFailure?: string | null
  failedCollections?: string[]
}

const plural = (count: number, word: string) => `${word}${count > 1 ? 's' : ''}`

export function hasScanFailures(status: ScanStatus): boolean {
  return Boolean(status.failed) || Boolean(status.failedCollections?.length)
}

function failures(status: ScanStatus): string {
  const parts: string[] = []
  const failed = status.failed ?? 0
  if (failed > 0) {
    const reason = status.lastFailure ? ` (dernière erreur : ${status.lastFailure})` : ''
    parts.push(
      `⚠ ${failed} ${plural(failed, 'document')} non ${plural(failed, 'vérifié')}${reason}`,
    )
  }
  if (status.failedCollections?.length) {
    parts.push(`⚠ lecture impossible : ${status.failedCollections.join(', ')}`)
  }
  return parts.map((part) => ` — ${part}`).join('')
}

export function formatScanProgress(status: ScanStatus): string {
  return `Analyse en cours... ${status.current}/${status.total} — ${status.currentDoc || ''}${failures(status)}`
}

export function formatScanSummary(status: ScanStatus): string {
  const documents = status.totalDocuments ?? 0
  const issues = status.totalIssues ?? 0
  return (
    `Terminé — ${documents} ${plural(documents, 'document')}, ${issues} ${plural(issues, 'problème')}, ` +
    `score moyen ${status.averageScore ?? '—'}${failures(status)}`
  )
}
