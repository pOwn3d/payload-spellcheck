/**
 * Bulk endpoint — scan all documents in configured collections.
 * POST /api/spellcheck/bulk — starts scan in background, returns immediately
 * GET  /api/spellcheck/status — returns current scan progress
 *
 * A scan reads the site's collections with the permissions of whoever started it.
 * Sequential processing, one scan at a time: a forced restart aborts the scan it
 * replaces. Requests share the outbound budget of engine/outbound.ts.
 * Scan continues server-side even if the user leaves the page.
 */

import type { Payload, PayloadHandler, PayloadRequest, Where } from 'payload'
import type { SpellCheckPluginConfig } from '../types.js'
import { extractAllTextFromDoc } from '../engine/lexicalParser.js'
import { runLanguageToolCheck } from '../engine/languagetool.js'
import { sleep } from '../engine/outbound.js'
import { deletionMark } from '../utils/upsertResult.js'
import { buildCheckResult, saveCheckResult } from '../utils/storeResult.js'
import { purgeOrphanResults } from '../utils/purgeOrphans.js'
import { createAccessGuard } from './access.js'
import { asCaller } from './callerAccess.js'

const DEFAULT_RATE_LIMIT_DELAY = 3_000 // 3 seconds between LanguageTool API calls
const DEFAULT_STALE_TIMEOUT = 10 * 60 * 1000 // 10 minutes — consider job dead if no progress

/**
 * Documents fetched per query during the scan.
 *
 * The scan used to start with `payload.find({ limit: 0 })` per collection —
 * "no limit" in Payload — and kept every document, full Lexical trees included,
 * in a Map for the whole run. With a 3 s pause between documents that meant
 * holding the entire corpus in memory for roughly `docs × 3 s`: about 50
 * minutes on a thousand pages. Now a page is loaded, processed and dropped
 * before the next one is fetched, so the resident set is bounded by PAGE_SIZE.
 */
const PAGE_SIZE = 200

/** Query shape reused by both passes of a scan, per collection. */
interface CollectionScanPlan {
  hasDrafts: boolean
  /** Page through what is published, then read the latest version of each */
  publishedOnly: boolean
  where: Where
}

/**
 * The latest version of published documents. Asking for the latest versions
 * that are published would drop every document with a pending draft.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function latestVersions(
  payload: Payload,
  collectionSlug: string,
  published: any[],
  caller: PayloadRequest,
) {
  const latest = await payload.find({
    collection: collectionSlug,
    where: { id: { in: published.map((doc) => doc.id) } },
    limit: published.length,
    depth: 0,
    draft: true,
    ...asCaller(caller),
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const byId = new Map(latest.docs.map((doc: any) => [String(doc.id), doc]))
  // A document without any stored version is its own latest one.
  return published.map((doc) => byId.get(String(doc.id)) ?? doc)
}

/** In-memory scan job state (single-process Node.js) */
interface ScanJob {
  status: 'running' | 'completed' | 'error'
  current: number
  total: number
  currentDoc: string
  totalIssues: number
  totalDocuments: number
  /** Documents whose check could not run or be stored */
  failed: number
  /** Why the latest failed document could not be checked */
  lastFailure: string | null
  /** Collections that could not be queried, in whole or in part */
  failedCollections: string[]
  /** null when every attempted check failed */
  averageScore: number | null
  startedAt: string
  completedAt: string | null
  error: string | null
  lastActivity: number // timestamp of last progress update
}

// Module-level state — persists across requests
let currentJob: ScanJob | null = null
/** Stops the loop that feeds `currentJob`. Kept apart: the job is sent as JSON. */
let currentScan: AbortController | null = null

/** End the running job and stop its loop. */
function endRunningJob(reason: string): void {
  if (!currentJob) return
  currentJob.status = 'error'
  currentJob.error = reason
  currentJob.completedAt = new Date().toISOString()
  currentScan?.abort()
}

/** Check if the current job is stale (no progress for staleTimeout) */
function isJobStale(staleTimeout: number): boolean {
  if (!currentJob || currentJob.status !== 'running') return false
  return Date.now() - currentJob.lastActivity > staleTimeout
}

/** Reset the job if stale */
function resetIfStale(staleTimeout: number = DEFAULT_STALE_TIMEOUT): void {
  if (isJobStale(staleTimeout)) endRunningJob('Scan timed out (no progress)')
}

/**
 * Run the bulk scan in background. Updates `job` as it progresses, and stops
 * without writing anything more once `signal` aborts.
 */
async function runBulkScan(
  payload: Payload,
  collectionsToScan: string[],
  idsFilter: Array<{ id: string; collection: string }> | null,
  pluginConfig: SpellCheckPluginConfig,
  job: ScanJob,
  signal: AbortSignal,
  caller: PayloadRequest,
): Promise<void> {
  const language = pluginConfig.language || 'fr'
  const contentField = pluginConfig.contentField || 'content'
  const rateLimitDelay = pluginConfig.timeouts?.bulkRateLimitDelay ?? DEFAULT_RATE_LIMIT_DELAY
  // Running average only: keeping every SpellCheckResult (issues included) for
  // the whole run was the second half of the memory problem.
  let scoreSum = 0
  let scoredDocs = 0

  const recordFailure = (reason: string) => {
    job.failed++
    job.lastFailure = reason
  }
  const recordFailedCollection = (slug: string) => {
    if (!job.failedCollections.includes(slug)) job.failedCollections.push(slug)
  }

  const configuredMaxDocs = pluginConfig.maxDocs
  const maxDocs =
    typeof configuredMaxDocs === 'number' && configuredMaxDocs > 0
      ? configuredMaxDocs
      : Number.POSITIVE_INFINITY

  try {
    // First pass: count total documents (one `limit: 1` query per collection —
    // only `totalDocs` is read, no document is materialised here).
    let totalToScan = 0
    const plans: Map<string, CollectionScanPlan> = new Map()

    for (const collectionSlug of collectionsToScan) {
      // Isolate each collection: a single bad query used to abort the whole scan
      // (status 'error', zero document processed). Same pattern as the per-doc
      // try/catch further down.
      try {
        const idsForCollection = idsFilter
          ? idsFilter.filter((i) => i.collection === collectionSlug).map((i) => i.id)
          : null

        // `_status` only exists on collections with versions.drafts enabled.
        // Querying it elsewhere throws a QueryError from validateQueryPaths —
        // which access rules do not change — and a collection without drafts
        // is a perfectly ordinary configuration.
        const hasDrafts = Boolean(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (payload.collections as any)?.[collectionSlug]?.config?.versions?.drafts,
        )

        const where: Where = idsForCollection
          ? { id: { in: idsForCollection } }
          : hasDrafts
            ? { _status: { equals: 'published' } }
            : {}

        const publishedOnly = hasDrafts && !idsForCollection

        const countResult = await payload.find({
          collection: collectionSlug,
          limit: 1,
          depth: 0,
          ...(hasDrafts && !publishedOnly ? { draft: true } : {}),
          ...asCaller(caller),
          where,
        })

        plans.set(collectionSlug, { hasDrafts, publishedOnly, where })
        // `totalDocs` is what the counting query is for, but it is an optional
        // field of the adapter's answer: adding an `undefined` to the running
        // total turns it into NaN, and the dashboard then shows a progress bar
        // out of NaN for the whole scan. The scan itself is driven by the pages,
        // not by this number.
        totalToScan +=
          typeof countResult.totalDocs === 'number' && Number.isFinite(countResult.totalDocs)
            ? countResult.totalDocs
            : 0
      } catch (collErr) {
        recordFailedCollection(collectionSlug)
        payload.logger.error(
          `[spellcheck/bulk] Skipping collection "${collectionSlug}": ${collErr instanceof Error ? collErr.message : collErr}`,
        )
      }
    }

    if (totalToScan > maxDocs) {
      payload.logger.warn(
        `[spellcheck/bulk] ${totalToScan} documents match, capping the scan at maxDocs=${maxDocs}`,
      )
      totalToScan = maxDocs
    }

    job.total = totalToScan
    job.lastActivity = Date.now()

    // Second pass: scan each document
    let processed = 0
    let totalIssues = 0
    let skipped = 0

    for (const collectionSlug of collectionsToScan) {
      const plan = plans.get(collectionSlug)
      if (!plan) continue

      let page = 1
      let done = false

      while (!done && processed < maxDocs) {
        if (signal.aborted) return
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let pageResult: { docs?: any[]; hasNextPage?: boolean }
        const mark = deletionMark()
        try {
          pageResult = (await payload.find({
            collection: collectionSlug,
            limit: PAGE_SIZE,
            page,
            depth: 0, // depth:0 — must match fix.ts for offset alignment
            // Read latest version (including unpublished edits)
            ...(plan.hasDrafts && !plan.publishedOnly ? { draft: true } : {}),
            ...asCaller(caller),
            where: plan.where,
            // Deterministic paging: without an explicit sort a document saved
            // mid-scan can shift between pages and be skipped or scanned twice.
            sort: 'id',
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
          })) as any
          if (plan.publishedOnly && pageResult.docs?.length) {
            pageResult.docs = await latestVersions(payload, collectionSlug, pageResult.docs, caller)
          }
        } catch (pageErr) {
          recordFailedCollection(collectionSlug)
          payload.logger.error(
            `[spellcheck/bulk] Stopping collection "${collectionSlug}" at page ${page}: ${pageErr instanceof Error ? pageErr.message : pageErr}`,
          )
          break
        }

        const pageDocs = Array.isArray(pageResult?.docs) ? pageResult.docs : []

        // Stop on what the page actually contains, not only on `hasNextPage`.
        // Replacing `limit: 0` with paging made the scan depend on a field the
        // caller does not control: an adapter (or a wrapper around
        // `payload.find`) that omits `hasNextPage` would end the scan after the
        // first 200 documents — a silent half-scan, invisible in the UI, which
        // the unbounded version could not produce. A short page is the end of
        // the collection everywhere; an empty one always is, which also rules
        // out the mirror failure (a permanently `true` flag looping forever).
        if (pageDocs.length === 0) done = true
        else if (pageResult.hasNextPage === false) done = true
        else if (pageResult.hasNextPage === undefined && pageDocs.length < PAGE_SIZE) done = true
        page++

        for (const doc of pageDocs) {
          if (signal.aborted) return
          if (processed >= maxDocs) {
            done = true
            break
          }
          processed++
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const docAny = doc as any
          const docTitle = docAny.title || docAny.slug || String(doc.id)

          // Update progress
          job.current = processed
          job.currentDoc = docTitle
          job.lastActivity = Date.now()

          // Wrap each doc in try/catch — one failure doesn't kill the scan
          try {
            const text = extractAllTextFromDoc(docAny, contentField)

            if (!text.trim()) {
              skipped++
              continue
            }

            // Check with LanguageTool. On failure, count the document as failed
            // and move on: writing a 0-issue / score-100 result would overwrite a
            // previous result that held real mistakes.
            const outcome = await runLanguageToolCheck(text, language, pluginConfig, payload.logger, {
              // A scan runs in the background: it waits for its turn.
              maxWaitMs: Number.POSITIVE_INFINITY,
              signal,
              onRequest: () => {
                job.lastActivity = Date.now()
              },
            })
            if (signal.aborted) return
            if (!outcome.ok) {
              recordFailure(outcome.reason)
              payload.logger.warn(
                `[spellcheck/bulk] Check failed for "${docTitle}": ${outcome.reason} — result left untouched`,
              )
              await sleep(rateLimitDelay, signal)
              continue
            }
            const checked = await buildCheckResult(payload, pluginConfig, {
              docId: String(doc.id),
              collection: collectionSlug,
              text,
              language,
              issues: outcome.issues,
              keepAiRemarks: Boolean(pluginConfig.enableAiFallback && pluginConfig.anthropicApiKey),
            })
            totalIssues += checked.result.issueCount
            scoreSum += checked.result.score
            scoredDocs++

            // Store/update result in collection (preserve ignoredIssues)
            if (signal.aborted) return
            try {
              await saveCheckResult(payload, docAny, checked, mark)
            } catch (err) {
              recordFailure(err instanceof Error ? err.message : String(err))
              payload.logger.error(`[spellcheck/bulk] Failed to store result for ${docTitle}: ${err instanceof Error ? err.message : err}`)
            }
          } catch (docErr) {
            if (signal.aborted) return
            recordFailure(docErr instanceof Error ? docErr.message : String(docErr))
            payload.logger.error(`[spellcheck/bulk] Error processing "${docTitle}": ${docErr instanceof Error ? docErr.message : docErr}`)
            // Continue to next doc instead of crashing the entire scan
          }

          // Update running totals
          job.totalIssues = totalIssues
          job.totalDocuments = processed
          job.lastActivity = Date.now()

          // Rate limit delay
          await sleep(rateLimitDelay, signal)
        }
      }
    }

    // A full scan also drops the results of documents that are gone.
    if (!idsFilter) {
      for (const collectionSlug of plans.keys()) {
        if (signal.aborted) return
        try {
          const purged = await purgeOrphanResults(payload, collectionSlug)
          if (purged > 0) {
            payload.logger.info(`[spellcheck/bulk] Removed ${purged} result(s) of deleted "${collectionSlug}" documents`)
          }
        } catch (purgeErr) {
          payload.logger.warn(
            `[spellcheck/bulk] Could not purge the results of "${collectionSlug}": ${purgeErr instanceof Error ? purgeErr.message : purgeErr}`,
          )
        }
      }
    }

    if (signal.aborted) return

    // Mark completed
    const averageScore =
      scoredDocs > 0 ? Math.round(scoreSum / scoredDocs) : job.failed > 0 ? null : 100

    job.status = 'completed'
    job.completedAt = new Date().toISOString()
    job.averageScore = averageScore
    job.totalDocuments = processed
    job.totalIssues = totalIssues
    job.lastActivity = Date.now()

    payload.logger.info(`[spellcheck/bulk] Scan completed: ${processed} docs (${skipped} skipped, ${job.failed} failed), ${totalIssues} issues, avg score ${averageScore}`)
  } catch (error) {
    // The pause between two documents rejects when the scan is superseded.
    if (signal.aborted) return
    payload.logger.error(`[spellcheck/bulk] Scan error: ${error instanceof Error ? error.message : error}`)
    job.status = 'error'
    job.error = (error as Error).message
    job.completedAt = new Date().toISOString()
    job.lastActivity = Date.now()
  }
}

/**
 * POST handler — start a bulk scan in background.
 * Body: { collection?, ids?, force? }
 * - force: true — reset any stuck scan and start fresh
 */
export function createBulkHandler(
  targetCollections: string[],
  pluginConfig: SpellCheckPluginConfig,
): PayloadHandler {
  const guard = createAccessGuard(pluginConfig)
  return async (req) => {
    try {
      // RBAC: check access (default: admin only)
      if (!guard.isAllowed(req)) return guard.forbidden()

      const staleTimeout = pluginConfig.timeouts?.bulkStaleTimeout ?? DEFAULT_STALE_TIMEOUT

      // Auto-reset stale jobs
      resetIfStale(staleTimeout)

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const body = await (req as any).json().catch(() => ({}))
      const { collection: targetCollection, ids, force } = body as {
        collection?: string
        ids?: Array<{ id: string; collection: string }>
        force?: boolean
      }

      // Collection allowlist. /bulk was the only endpoint the 0.13.0 hardening
      // missed: `collection` and every `ids[].collection` went straight into
      // payload.find(), so any allowed caller could scan
      // an arbitrary collection and ship its text to api.languagetool.org.
      if (targetCollection !== undefined && !targetCollections.includes(targetCollection)) {
        return Response.json({ error: 'Collection not allowed' }, { status: 403 })
      }
      if (Array.isArray(ids)) {
        const hasForbidden = ids.some(
          (entry) =>
            !entry ||
            typeof entry.collection !== 'string' ||
            !targetCollections.includes(entry.collection),
        )
        if (hasForbidden) {
          return Response.json({ error: 'Collection not allowed' }, { status: 403 })
        }
      }

      // If a scan is already running, reject (unless force=true). Done after the
      // allowlist, so that a refused request does not stop the running scan.
      if (currentJob?.status === 'running') {
        if (force) {
          req.payload.logger.warn('[spellcheck/bulk] Force-resetting stuck scan')
          endRunningJob('Force reset by user')
        } else {
          return Response.json({
            ...currentJob,
            error: 'Scan already in progress',
          }, { status: 409 })
        }
      }

      const scanSpecificIds = Array.isArray(ids) && ids.length > 0

      const collectionsToScan = scanSpecificIds
        ? [...new Set(ids!.map((i) => i.collection))]
        : targetCollection
          ? [targetCollection]
          : targetCollections

      const idsFilter = scanSpecificIds ? ids! : null

      // Initialize job
      currentJob = {
        status: 'running',
        current: 0,
        total: 0,
        currentDoc: '',
        totalIssues: 0,
        totalDocuments: 0,
        failed: 0,
        lastFailure: null,
        failedCollections: [],
        averageScore: 0,
        startedAt: new Date().toISOString(),
        completedAt: null,
        error: null,
        lastActivity: Date.now(),
      }

      // Fire-and-forget — scan runs in background
      currentScan = new AbortController()
      runBulkScan(req.payload, collectionsToScan, idsFilter, pluginConfig, currentJob, currentScan.signal, req)

      return Response.json({
        message: 'Scan started',
        status: 'running',
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error'
      req.payload.logger.error(`[spellcheck/bulk] Error: ${message}`)
      return Response.json({ error: message }, { status: 500 })
    }
  }
}

/**
 * GET handler — return current scan status/progress.
 */
export function createStatusHandler(pluginConfig?: SpellCheckPluginConfig): PayloadHandler {
  const guard = createAccessGuard(pluginConfig)
  return async (req) => {
    // RBAC: check access (default: admin only)
    if (!guard.isAllowed(req)) return guard.forbidden()

    const staleTimeout = pluginConfig?.timeouts?.bulkStaleTimeout ?? DEFAULT_STALE_TIMEOUT

    // Auto-reset stale jobs
    resetIfStale(staleTimeout)

    if (!currentJob) {
      return Response.json({ status: 'idle' })
    }

    return Response.json({ ...currentJob })
  }
}
