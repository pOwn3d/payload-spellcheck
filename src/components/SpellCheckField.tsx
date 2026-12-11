/**
 * SpellCheckField — sidebar field component for the Payload editor.
 * Shows spellcheck score + issues for the current document.
 *
 * After a fix or ignore, the issue is removed from the list (optimistic update).
 * On the ignore path the change is persisted here; on the fix path the /fix
 * endpoint owns the write (it re-aligns the remaining offsets), so the client
 * updates its own state only.
 */

'use client'

import React, { useState, useEffect, useCallback, useRef } from 'react'
// @ts-ignore — peer dependency
import { useDocumentInfo, useForm, useFormBackgroundProcessing, useFormModified, useLocale } from '@payloadcms/ui'
import { IssueCard } from './IssueCard.js'
import type { SpellCheckIssue, SpellCheckResult } from '../types.js'
import type { ReadabilityResult } from '../engine/readability.js'
import { useSpellcheckI18n } from './useSpellcheckI18n.js'
import { AdminErrorBoundary } from './ErrorBoundary.js'

const styles = {
  container: {
    padding: '12px 0',
  } as React.CSSProperties,
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '12px',
  } as React.CSSProperties,
  title: {
    fontSize: '13px',
    fontWeight: 600,
    color: 'var(--theme-text)',
    textTransform: 'uppercase' as const,
    letterSpacing: '0.5px',
  } as React.CSSProperties,
  scoreBadge: (score: number) => ({
    fontSize: '14px',
    fontWeight: 700,
    padding: '3px 10px',
    borderRadius: '12px',
    color: '#fff',
    backgroundColor: score >= 95 ? 'var(--theme-success-500)'
      : score >= 80 ? '#f59e0b'
      : 'var(--theme-error-500)',
  }) as React.CSSProperties,
  checkBtn: {
    display: 'block',
    width: '100%',
    padding: '8px 12px',
    fontSize: '13px',
    fontWeight: 600,
    border: '1px solid var(--theme-elevation-200)',
    borderRadius: '4px',
    backgroundColor: 'var(--theme-elevation-0)',
    color: 'var(--theme-text)',
    cursor: 'pointer',
    textAlign: 'center' as const,
    marginBottom: '12px',
  } as React.CSSProperties,
  checkBtnDisabled: {
    opacity: 0.6,
    cursor: 'not-allowed',
  } as React.CSSProperties,
  stats: {
    display: 'flex',
    justifyContent: 'space-between',
    fontSize: '12px',
    color: 'var(--theme-elevation-500)',
    marginBottom: '12px',
    padding: '6px 8px',
    backgroundColor: 'var(--theme-elevation-50)',
    borderRadius: '4px',
  } as React.CSSProperties,
  issueList: {
    maxHeight: '400px',
    overflowY: 'auto' as const,
  } as React.CSSProperties,
  empty: {
    textAlign: 'center' as const,
    padding: '20px 0',
    fontSize: '13px',
    color: 'var(--theme-elevation-500)',
  } as React.CSSProperties,
  error: {
    padding: '8px 12px',
    fontSize: '12px',
    color: 'var(--theme-error-500)',
    backgroundColor: 'var(--theme-error-100)',
    borderRadius: '4px',
    marginBottom: '12px',
  } as React.CSSProperties,
  attribution: {
    marginTop: '8px',
    fontSize: '11px',
    color: 'var(--theme-elevation-500)',
  } as React.CSSProperties,
  attributionLink: {
    color: 'inherit',
    textDecoration: 'underline',
  } as React.CSSProperties,
  readability: {
    padding: '8px',
    marginBottom: '12px',
    borderRadius: '4px',
    backgroundColor: 'var(--theme-elevation-50)',
    border: '1px solid var(--theme-elevation-150)',
  } as React.CSSProperties,
  readabilityHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '4px',
  } as React.CSSProperties,
  readabilityLabel: {
    fontSize: '11px',
    fontWeight: 600,
    color: 'var(--theme-elevation-500)',
    textTransform: 'uppercase' as const,
    letterSpacing: '0.5px',
  } as React.CSSProperties,
  readabilityScore: (score: number) => ({
    fontSize: '13px',
    fontWeight: 700,
    padding: '2px 8px',
    borderRadius: '10px',
    color: '#fff',
    backgroundColor: score >= 60 ? 'var(--theme-success-500)'
      : score >= 40 ? '#f59e0b'
      : 'var(--theme-error-500)',
  }) as React.CSSProperties,
  readabilityGrade: {
    fontSize: '12px',
    color: 'var(--theme-text)',
    marginBottom: '4px',
  } as React.CSSProperties,
  readabilityDetails: {
    fontSize: '11px',
    color: 'var(--theme-elevation-500)',
    display: 'flex',
    justifyContent: 'space-between',
  } as React.CSSProperties,
}

const SpellCheckFieldInner: React.FC = () => {
  const { id, collectionSlug, setData, setLastUpdateTime } = useDocumentInfo()
  const { reset } = useForm()
  const modified = useFormModified()
  const autosaving = useFormBackgroundProcessing()
  // Sent with the requests so the server knows which locale is being edited
  const locale: string | undefined = useLocale()?.code
  const inLocale = locale ? `?locale=${encodeURIComponent(locale)}` : ''
  const t = useSpellcheckI18n()
  const [fixError, setFixError] = useState<string | null>(null)
  const [result, setResult] = useState<SpellCheckResult | null>(null)
  const [readability, setReadability] = useState<ReadabilityResult | null>(null)
  const [resultDbId, setResultDbId] = useState<string | number | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Refs for stable callback access
  const resultRef = useRef(result)
  resultRef.current = result
  const resultDbIdRef = useRef(resultDbId)
  resultDbIdRef.current = resultDbId
  /** The form holds something the server does not have yet */
  const unsavedRef = useRef(false)
  unsavedRef.current = modified || autosaving
  const fixingRef = useRef(false)

  // Read the stored result: on mount, and after the server re-aligned it
  const loadStored = useCallback(async () => {
    if (!id || !collectionSlug) return

    await fetch(`/api/spellcheck-results?where[docId][equals]=${id}&where[collection][equals]=${collectionSlug}&limit=1`)
      .then((res) => res.json())
      .then((data) => {
        if (data.docs?.[0]) {
          setResultDbId(data.docs[0].id)
          setResult({
            docId: String(id),
            collection: collectionSlug,
            score: data.docs[0].score,
            issueCount: data.docs[0].issueCount,
            wordCount: data.docs[0].wordCount || 0,
            issues: (data.docs[0].issues || []) as SpellCheckIssue[],
            lastChecked: data.docs[0].lastChecked,
          })
          if (data.docs[0].readability) {
            setReadability(data.docs[0].readability as ReadabilityResult)
          }
        }
      })
      .catch(() => { /* ignore */ })
  }, [id, collectionSlug])

  useEffect(() => {
    void loadStored()
  }, [loadStored])

  const handleCheck = useCallback(async () => {
    if (!id || !collectionSlug || loading) return

    setLoading(true)
    setError(null)

    try {
      const res = await fetch(`/api/spellcheck/validate${inLocale}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, collection: collectionSlug }),
      })

      if (!res.ok) {
        const err = await res.json()
        throw new Error(err.error || `HTTP ${res.status}`)
      }

      const data = (await res.json()) as SpellCheckResult & { readability?: ReadabilityResult }
      setResult(data)
      if (data.readability) {
        setReadability(data.readability)
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [id, collectionSlug, loading, inLocale])

  // Remove an ignored issue from the result (optimistic UI + persist to DB)
  const removeIssue = useCallback((
    matcher: { offset?: number; original?: string; ruleId?: string },
  ) => {
    const prev = resultRef.current
    if (!prev) return

    const updatedIssues = prev.issues.filter((issue) => {
      if (typeof matcher.offset === 'number' && issue.offset === matcher.offset) {
        if (matcher.original && issue.original !== matcher.original) return true
        if (matcher.ruleId && issue.ruleId !== matcher.ruleId) return true
        return false // Remove this issue
      }
      return true
    })

    const updatedCount = updatedIssues.length
    // Score formula must mirror calculateScore() in engine/filters.ts:
    // score = 100 - (issuesPerHundredWords * 10), clamped to [0, 100]
    const updatedScore = prev.wordCount > 0 && updatedCount > 0
      ? Math.min(100, Math.max(0, Math.round(100 - (updatedCount / prev.wordCount) * 100 * 10)))
      : 100

    setResult({ ...prev, issues: updatedIssues, issueCount: updatedCount, score: updatedScore })

    // Persist to DB (fire-and-forget)
    if (resultDbIdRef.current) {
      fetch(`/api/spellcheck-results/${resultDbIdRef.current}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issues: updatedIssues, issueCount: updatedCount, score: updatedScore }),
      }).catch(() => {})
    }
  }, [])

  /**
   * Replace the values of the open form with the corrected document, so that the
   * next save does not put the mistake back. False when that could not be done.
   */
  const reloadForm = useCallback(async () => {
    const res = await fetch(`/api/${collectionSlug}/${id}?depth=0&draft=true`)
    if (!res.ok) return false
    const doc = await res.json()
    // Never overwrite what was typed in the meantime.
    if (unsavedRef.current) return false

    await reset(doc)
    // Tells the edit view that this newer version is the one it shows.
    setData?.(doc)
    if (doc.updatedAt) setLastUpdateTime?.(new Date(doc.updatedAt).getTime())
    return true
  }, [id, collectionSlug, reset, setData, setLastUpdateTime])

  const handleFix = useCallback(async (issue: SpellCheckIssue, replacement: string) => {
    if (!id || !collectionSlug || fixingRef.current) return

    setFixError(null)
    // /fix rewrites the saved document: saving the form afterwards would undo it.
    if (unsavedRef.current) {
      setFixError(t.saveBeforeFix!)
      return
    }

    // The context lets the server refuse rather than correct another word.
    const { original, offset, length, context, contextOffset } = issue
    const refused = (reason: string) => setFixError(`${t.fixNotApplied} (${reason})`)
    fixingRef.current = true
    try {
      const res = await fetch(`/api/spellcheck/fix${inLocale}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, collection: collectionSlug, original, replacement, offset, length, context, contextOffset }),
      })
      const outcome = await res.json().catch(() => null)
      // A correction the server could not apply is answered 200, success: false.
      if (!res.ok || !outcome?.success) {
        refused(outcome?.error ?? `HTTP ${res.status}`)
        return
      }

      // No PATCH: /fix already re-aligned the stored issues on the corrected text.
      await loadStored()
      if (!(await reloadForm().catch(() => false))) setFixError(t.reloadAfterFix!)
    } catch (err) {
      refused((err as Error).message)
    } finally {
      fixingRef.current = false
    }
  }, [id, collectionSlug, inLocale, loadStored, reloadForm, t])

  return (
    <div style={styles.container}>
      <div style={styles.header}>
        <span style={styles.title}>Orthographe</span>
        {result && (
          <span style={styles.scoreBadge(result.score)}>{result.score}</span>
        )}
      </div>

      <button
        type="button"
        style={{
          ...styles.checkBtn,
          ...(loading ? styles.checkBtnDisabled : {}),
        }}
        onClick={handleCheck}
        disabled={loading}
      >
        {loading ? 'Vérification...' : 'Vérifier'}
      </button>

      {error && <div style={styles.error}>{error}</div>}

      {readability && (
        <div style={styles.readability}>
          <div style={styles.readabilityHeader}>
            <span style={styles.readabilityLabel}>Lisibilité</span>
            <span style={styles.readabilityScore(readability.score)}>{readability.score}</span>
          </div>
          <div style={styles.readabilityGrade}>{readability.grade}</div>
          <div style={styles.readabilityDetails}>
            <span>{readability.avgSentenceLength} mots/phrase</span>
            <span>{readability.avgSyllablesPerWord} syll./mot</span>
          </div>
        </div>
      )}

      {result && (
        <>
          <div style={styles.stats}>
            <span>{result.wordCount} mots</span>
            <span>{result.issueCount} problème{result.issueCount !== 1 ? 's' : ''}</span>
            {result.lastChecked && (
              <span>
                {new Date(result.lastChecked).toLocaleTimeString('fr-FR', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            )}
          </div>

          {fixError && <div role="alert" style={styles.error}>{fixError}</div>}

          {result.issues.length > 0 ? (
            <div style={styles.issueList}>
              {result.issues.map((issue, i) => (
                <IssueCard
                  key={`${issue.ruleId}-${issue.offset}-${i}`}
                  issue={issue}
                  t={t}
                  onFix={(_original, replacement) => handleFix(issue, replacement)}
                  onIgnore={() => {
                    removeIssue({ offset: issue.offset, ruleId: issue.ruleId })
                    // Persist to ignoredIssues (survives rescans)
                    if (resultDbIdRef.current) {
                      fetch(`/api/spellcheck-results/${resultDbIdRef.current}?depth=0`)
                        .then((res) => res.json())
                        .then((data) => {
                          const existing: Array<{ ruleId: string; original: string }> = Array.isArray(data.ignoredIssues) ? data.ignoredIssues : []
                          const alreadyIgnored = existing.some((e) => e.ruleId === issue.ruleId && e.original === issue.original)
                          if (!alreadyIgnored) {
                            fetch(`/api/spellcheck-results/${resultDbIdRef.current}`, {
                              method: 'PATCH',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ ignoredIssues: [...existing, { ruleId: issue.ruleId, original: issue.original }] }),
                            }).catch(() => {})
                          }
                        })
                        .catch(() => {})
                    }
                  }}
                  onAddToDict={(word) => {
                    fetch('/api/spellcheck/dictionary', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ word }),
                    }).catch(() => {})
                    removeIssue({ offset: issue.offset, ruleId: issue.ruleId })
                  }}
                />
              ))}
            </div>
          ) : (
            <div style={styles.empty}>Aucun problème détecté ✓</div>
          )}
        </>
      )}

      {!result && !loading && (
        <div style={styles.empty}>
          Cliquez sur "Vérifier" pour analyser le contenu
        </div>
      )}

      <div style={styles.attribution}>
        {t.poweredBy ?? 'Vérification par'}{' '}
        <a href="https://languagetool.org" target="_blank" rel="noopener" style={styles.attributionLink}>
          LanguageTool
        </a>
      </div>
    </div>
  )
}

/**
 * Mounted by Payload in the sidebar of every document of every targeted
 * collection, straight from the import map — so, like the list Cell, it has no
 * ancestor the plugin controls. A throw here would unmount the whole edit
 * screen and lock the editor out of a document the plugin merely annotates.
 *
 * `fallback={null}`: losing the spellcheck panel must not put an error block in
 * the middle of the sidebar of every document.
 */
export const SpellCheckField: React.FC = () => (
  <AdminErrorBoundary viewName="SpellCheckField" fallback={null}>
    <SpellCheckFieldInner />
  </AdminErrorBoundary>
)

export default SpellCheckField
