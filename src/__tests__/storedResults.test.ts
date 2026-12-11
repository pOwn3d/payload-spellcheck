/**
 * Stored results: removed with their document, produced for every published
 * document, complete whatever the path that wrote them, and never overwritten by
 * a check of something else than the document.
 *
 * `fetch` is stubbed throughout and the database is an in-memory fake.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Config } from 'payload'
import { spellcheckPlugin } from '../plugin.js'
import { invalidateDictionaryCache } from '../endpoints/dictionary.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const RESULTS = 'spellcheck-results'

const lexical = (value: string) => ({
  root: { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', text: value }] }] },
})

const page = (id: number, value: string, extra: Any = {}) => ({
  id,
  title: `Page ${id}`,
  slug: `page-${id}`,
  content: lexical(value),
  ...extra,
})

const matches = (row: Any, where: Any = {}) =>
  Object.entries(where).every(([field, rule]: [string, Any]) => {
    // Payload casts an id to the type of the column: "01" finds document 1.
    if ('equals' in rule && field === 'id') return Number(row.id) === Number(rule.equals)
    if ('equals' in rule) return String(row[field]) === String(rule.equals)
    return rule.in.map(String).includes(String(row[field]))
  })

/**
 * `main` holds what is published (or the only copy), `drafts` the newer version
 * of a document, which `find({ draft: true })` returns instead — as Payload does.
 */
function database(main: Any[], drafts: Any[] = [], versioned = false) {
  const tables: Record<string, Any[]> = { pages: main, [RESULTS]: [] }
  let sequence = 100
  const failing = new Set<string>()
  /** Ids a `draft: true` query does not return: documents with no stored version */
  const unversioned = new Set<number>()

  const payload = {
    logger: { info() {}, warn() {}, error: vi.fn() },
    config: { admin: { user: 'users' } },
    collections: { pages: { config: { versions: versioned ? { drafts: {} } : {} } } },
    find: async ({ collection, where, draft, trash, limit = 10, page: number = 1 }: Any) => {
      // 'pages:by-id' fails only the queries that look documents up by id.
      if (failing.has(collection) || (where?.id && failing.has(`${collection}:by-id`))) {
        throw new Error(`cannot read ${collection}`)
      }
      // Trashed documents are only returned on request, as Payload does.
      let rows = (tables[collection] ?? []).filter((r) => trash || !r.deletedAt)
      if (draft) {
        rows = rows.filter((r) => !unversioned.has(r.id)).map((r) => drafts.find((d) => d.id === r.id) ?? r)
      }
      rows = rows.filter((r) => matches(r, where))
      const start = (number - 1) * limit
      return {
        docs: structuredClone(rows.slice(start, start + limit)),
        totalDocs: rows.length,
        hasNextPage: start + limit < rows.length,
      }
    },
    create: async ({ collection, data }: Any) => {
      const row = { id: ++sequence, ...data }
      ;(tables[collection] ??= []).push(row)
      return row
    },
    update: async ({ collection, id, data }: Any) => {
      const row = tables[collection].find((r) => r.id === id)
      Object.assign(row, data)
      return row
    },
    delete: async ({ collection, id, where }: Any) => {
      const gone = tables[collection].filter((r) => (id !== undefined ? r.id === id : matches(r, where)))
      tables[collection] = tables[collection].filter((r) => !gone.includes(r))
      return { docs: gone, errors: [] }
    },
  }

  const result = (docId: number) => tables[RESULTS].find((r) => r.docId === String(docId))
  const seed = (docId: number, data: Any = {}) =>
    tables[RESULTS].push({ id: ++sequence, docId: String(docId), collection: 'pages', ...data })

  return { payload, tables, result, seed, failing, unversioned }
}

/** LanguageTool flags every "fote"; Claude answers `remarks`, or fails. */
function stubEngines(remarks: Any[] | 'down' = []) {
  const checked: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (String(url).includes('anthropic')) {
      if (remarks === 'down') return new Response('down', { status: 500 })
      return new Response(
        JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(remarks) }] }),
      )
    }
    const value = new URLSearchParams(String(init.body)).get('text')!
    checked.push(value)
    const at = value.indexOf('fote')
    const found =
      at < 0
        ? []
        : [
            {
              message: 'Faute de frappe',
              offset: at,
              length: 4,
              replacements: [{ value: 'faute' }],
              context: { text: value, offset: at, length: 4 },
              rule: { id: 'MORFOLOGIK_RULE', category: { id: 'TYPOS', name: 'Typos' } },
            },
          ]
    return new Response(JSON.stringify({ matches: found }))
  })
  return checked
}

const AI = { enableAiFallback: true, anthropicApiKey: 'test-key' }

const remark = {
  message: 'Tournure lourde',
  context: 'une tournure bien lourde ici',
  original: 'bien lourde',
  suggestion: 'lourde',
  category: 'PHRASING',
}

function plugin(db: ReturnType<typeof database>, options: Any = {}) {
  const config = spellcheckPlugin({
    collections: ['pages'],
    languageToolUrl: 'http://languagetool.test/v2/check',
    timeouts: { bulkRateLimitDelay: 0 },
    rateLimits: { status: 10_000, bulk: 100 },
    ...options,
  })({ collections: [{ slug: 'pages', fields: [] }] } as unknown as Config)

  const collection = config.collections!.find((c) => c.slug === 'pages')!

  const call = async (path: string, method: string, body: unknown = {}) => {
    const endpoint = config.endpoints!.find((e) => e.path === `/spellcheck/${path}` && e.method === method)!
    const res = (await endpoint.handler({
      headers: new Headers(),
      user: { id: 1, collection: 'users', role: 'admin' },
      payload: db.payload,
      json: async () => body,
    } as Any)) as Response
    return (await res.json()) as Any
  }

  const scan = async () => {
    await call('bulk', 'post')
    for (let i = 0; i < 300; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5))
      const status = await call('status', 'get')
      if (status.status !== 'running') return status
    }
    throw new Error('scan never completed')
  }

  /** Delete a document the way Payload does: the row, then the afterDelete hooks. */
  const remove = async (id: number, req: Any = { payload: db.payload }) => {
    const doc = db.tables.pages.find((p) => p.id === id)
    db.tables.pages = db.tables.pages.filter((p) => p.id !== id)
    for (const hook of collection.hooks?.afterDelete ?? []) {
      await hook({ doc, id, collection, req } as Any)
    }
  }

  const save = async (id: number) => {
    const doc = db.tables.pages.find((p) => p.id === id)
    for (const hook of collection.hooks?.afterChange ?? []) {
      await hook({ doc, collection, req: { payload: db.payload }, context: {} } as Any)
    }
    // The hook does not block the save.
    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  return { call, scan, remove, save }
}

beforeEach(() => invalidateDictionaryCache())
afterEach(() => vi.unstubAllGlobals())

describe('deleted documents', () => {
  it('take their stored result with them', async () => {
    stubEngines()
    const db = database([page(1, 'Dossier de Jean avec une fote'), page(2, 'Autre page')])
    const { scan, remove } = plugin(db)
    await scan()
    expect(db.result(1)?.issues[0].context).toContain('Jean')

    await remove(1)

    expect(db.result(1)).toBeUndefined()
    expect(db.result(2)).toBeDefined()
  })

  it('lose it even with the auto-check turned off', async () => {
    stubEngines()
    const db = database([page(1, 'Une fote')])
    const { remove } = plugin(db, { checkOnSave: false })
    db.seed(1)

    await remove(1)

    expect(db.result(1)).toBeUndefined()
  })

  /** As Payload does: a failed nested operation rolls the shared transaction back. */
  const failingCleanup = (db: ReturnType<typeof database>, req: Any) => {
    db.payload.delete = async () => {
      delete req.transactionID
      throw new Error('no such column: consistency')
    }
  }

  it('fail visibly when the cleanup has rolled their transaction back', async () => {
    const db = database([page(1, 'Une page')])
    const req: Any = { payload: db.payload, transactionID: 'tx-1' }
    failingCleanup(db, req)

    await expect(plugin(db).remove(1, req)).rejects.toThrow('no such column')
  })

  it('are still deleted when there is no transaction to lose', async () => {
    const db = database([page(1, 'Une page')])
    // What initTransaction leaves on adapters without transactions.
    const req: Any = { payload: db.payload, transactionID: Promise.resolve(null) }
    failingCleanup(db, req)

    await expect(plugin(db).remove(1, req)).resolves.toBeUndefined()

    expect(db.payload.logger.error).toHaveBeenCalledWith(expect.stringContaining('pages/1'))
  })

  it('do not get it back from a check that was still running', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    vi.stubGlobal('fetch', async () => {
      await held
      return new Response(JSON.stringify({ matches: [] }))
    })
    const db = database([page(1, 'Une page en cours de vérification')])
    const { save, remove } = plugin(db)

    await save(1)
    await remove(1)
    release()
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(db.tables[RESULTS]).toEqual([])
  })

  it('left behind earlier are purged by a full scan', async () => {
    stubEngines()
    const db = database([page(1, 'Une page')])
    const { scan } = plugin(db)
    db.seed(99, { title: 'Supprimée avant la mise à jour' })

    await scan()

    expect(db.tables[RESULTS].map((r) => r.docId)).toEqual(['1'])
  })

  it('are not confused with documents in the trash', async () => {
    stubEngines()
    const db = database([page(1, 'Une page'), page(2, 'À la corbeille', { deletedAt: '2026-01-01' })])
    const { scan } = plugin(db)
    db.seed(2)

    await scan()

    expect(db.result(2)).toBeDefined()
  })

  it.each(['pages', 'pages:by-id'])('are not guessed when %s cannot be read', async (broken) => {
    stubEngines()
    const db = database([page(1, 'Une page')])
    const { scan } = plugin(db)
    db.seed(99)
    db.failing.add(broken)

    await scan()

    expect(db.result(99)).toBeDefined()
  })
})

describe('bulk scan of a collection with drafts', () => {
  it('checks every published document, in its latest version', async () => {
    const checked = stubEngines()
    const db = database(
      [
        page(1, 'Publiée sans brouillon', { _status: 'published' }),
        page(2, 'Ancienne version en ligne', { _status: 'published' }),
        page(3, 'Jamais publiée', { _status: 'draft' }),
      ],
      [page(2, 'Brouillon en attente avec une fote', { _status: 'draft' })],
      true,
    )
    const { scan } = plugin(db)

    const status = await scan()

    expect(checked).toEqual([
      'Page 1\nPubliée sans brouillon',
      'Page 2\nBrouillon en attente avec une fote',
    ])
    expect(status).toMatchObject({ total: 2, totalDocuments: 2, totalIssues: 1 })
    expect(db.result(2)).toMatchObject({ issueCount: 1, title: 'Page 2' })
    expect(db.result(2).issues[0].original).toBe('fote')
    expect(db.result(3)).toBeUndefined()
  })
})

describe('bulk scan, other cases', () => {
  it('still checks a published document that has no stored version', async () => {
    const checked = stubEngines()
    const db = database([page(1, 'Créée avant les brouillons', { _status: 'published' })], [], true)
    db.unversioned.add(1)

    await plugin(db).scan()

    expect(checked).toEqual(['Page 1\nCréée avant les brouillons'])
  })

  it('purges nothing when only selected documents are scanned', async () => {
    stubEngines()
    const db = database([page(1, 'Une page')])
    const { call } = plugin(db)
    db.seed(99)

    await call('bulk', 'post', { ids: [{ id: '1', collection: 'pages' }] })
    await new Promise((resolve) => setTimeout(resolve, 30))

    expect(db.result(99)).toBeDefined()
  })
})

describe('what a check stores, whatever the path', () => {
  const text = 'Voici une tournure bien lourde ici. Une fote aussi.'

  it.each(['save', 'scan'] as const)('keeps the AI remarks and computes readability on %s', async (path) => {
    stubEngines([remark])
    const db = database([page(1, text)])
    const tools = plugin(db, AI)
    await tools.call('validate', 'post', { id: 1, collection: 'pages' })
    expect(db.result(1).issues.map((i: Any) => i.source).sort()).toEqual(['claude', 'languagetool'])

    // The text moves; the remarked phrase is still there.
    db.tables.pages[0].content = lexical(`Un ajout en tête. ${text}`)
    Object.assign(db.result(1), { readability: null, consistency: null })
    if (path === 'save') await tools.save(1)
    else await tools.scan()

    const stored = db.result(1)
    const kept = stored.issues.find((i: Any) => i.source === 'claude')
    const full = `Page 1\nUn ajout en tête. ${text}`
    expect(full.slice(kept.offset, kept.offset + kept.length)).toBe('bien lourde')
    expect(stored.issueCount).toBe(2)
    expect(stored.readability.wordCount).toBeGreaterThan(5)
    // The text writes both "une" and "Une".
    expect(stored.consistency.map((c: Any) => c.term)).toEqual(['une'])
  })

  it('drops an AI remark once its phrase is gone, without matching part of a word', async () => {
    stubEngines([{ ...remark, original: 'ici', suggestion: 'là' }])
    const db = database([page(1, text)])
    const { call, save } = plugin(db, AI)
    await call('validate', 'post', { id: 1, collection: 'pages' })

    db.tables.pages[0].content = lexical('Voici une autre phrase.')
    await save(1)

    expect(db.result(1).issues).toEqual([])
  })

  it('keeps the previous AI remarks when Claude fails on a new check', async () => {
    const db = database([page(1, text)])
    const { call } = plugin(db, AI)
    stubEngines([remark])
    await call('validate', 'post', { id: 1, collection: 'pages' })

    stubEngines('down')
    const answer = await call('validate', 'post', { id: 1, collection: 'pages' })

    expect(answer.issues.map((i: Any) => i.source)).toContain('claude')
    expect(db.result(1).issues.map((i: Any) => i.source)).toContain('claude')
  })

  it('replaces them when Claude answers again', async () => {
    const db = database([page(1, text)])
    const { call } = plugin(db, AI)
    stubEngines([remark])
    await call('validate', 'post', { id: 1, collection: 'pages' })

    stubEngines([])
    await call('validate', 'post', { id: 1, collection: 'pages' })

    expect(db.result(1).issues.map((i: Any) => i.source)).toEqual(['languagetool'])
  })

  it('forgets them once the AI pass is turned off', async () => {
    const db = database([page(1, text)])
    stubEngines([remark])
    await plugin(db, AI).call('validate', 'post', { id: 1, collection: 'pages' })

    await plugin(db).save(1)

    expect(db.result(1).issues.map((i: Any) => i.source)).toEqual(['languagetool'])
  })
})

describe('AI remarks across writing systems', () => {
  it.each([
    ['a curly apostrophe the model straightened', 'Voyez l’offre du moment.', "l'offre du moment", "l'offre"],
    ['a remark quoting only its excerpt', 'Voyez l’offre du moment.', "l'offre du moment", 'phrase absente'],
    ['a phrase in Japanese, written without spaces', 'これは長すぎる文章です。', 'これは長すぎる文章', '長すぎる'],
    ['a phrase in Chinese, written without spaces', '这是一个很长的句子。', '一个很长的句子', '很长'],
  ])('keeps one with %s after a save without change', async (_name, value, context, original) => {
    stubEngines([{ ...remark, context, original }])
    const db = database([page(1, value)])
    const { call, save } = plugin(db, AI)
    await call('validate', 'post', { id: 1, collection: 'pages' })
    const before = db.result(1).issues
    expect(before).toHaveLength(1)

    await save(1)

    expect(db.result(1).issues).toEqual(before)
  })
})

describe('an AI remark whose phrase changes apostrophe style', () => {
  it('quotes the text as it now is, so that /fix can find it', async () => {
    stubEngines([{ ...remark, context: "voyez l'offre", original: "l'offre" }])
    const db = database([page(1, "Voyez l'offre.")])
    const { call, save } = plugin(db, AI)
    await call('validate', 'post', { id: 1, collection: 'pages' })

    db.tables.pages[0].content = lexical('Voyez l’offre.')
    await save(1)

    expect(db.result(1).issues[0].original).toBe('l’offre')
  })
})

describe('/validate by id', () => {
  it('stores under the id of the document, however the caller spelled it', async () => {
    stubEngines()
    const db = database([page(1, 'Une fote')])
    const { call } = plugin(db)
    await call('validate', 'post', { id: 1, collection: 'pages' })

    const answer = await call('validate', 'post', { id: '01', collection: 'pages' })

    expect(answer.docId).toBe('1')
    expect(db.tables[RESULTS].map((r) => r.docId)).toEqual(['1'])
  })
})

describe('/validate with raw text', () => {
  it('answers about the text and leaves the stored result of the document alone', async () => {
    stubEngines()
    const db = database([page(1, 'Une fote')])
    const { call } = plugin(db)
    await call('validate', 'post', { id: 1, collection: 'pages' })
    const before = structuredClone(db.tables[RESULTS])

    const answer = await call('validate', 'post', { id: 1, collection: 'pages', text: 'rien à signaler' })

    expect(answer).toMatchObject({ score: 100, issueCount: 0 })
    expect(db.tables[RESULTS]).toEqual(before)
  })

  it('creates no row for a document that does not exist', async () => {
    stubEngines()
    const db = database([])
    const { call } = plugin(db)

    await call('validate', 'post', { id: 404, collection: 'pages', text: 'du texte' })

    expect(db.tables[RESULTS]).toEqual([])
  })
})
