/**
 * Endpoints that read or write the site's collections act with the caller's
 * permissions: `access` opens the plugin, it does not grant rights on content.
 *
 * The fake database applies access rules the way Payload's Local API does: only
 * when `overrideAccess` is false, with a refusal thrown (or an empty result with
 * `disableErrors`), and the fields the caller may not update dropped silently.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Config } from 'payload'
import { spellcheckPlugin } from '../plugin.js'
import { createAccessGuard } from '../endpoints/access.js'
import { invalidateDictionaryCache } from '../endpoints/dictionary.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const RESULTS = 'spellcheck-results'

const lexical = (value: string) => ({
  root: { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', text: value }] }] },
})

const SECRET = 'Texte confidentiel avec une fote'

/** What a user may do with `pages`. */
interface Rights {
  read?: boolean | ((doc: Any) => boolean)
  update?: boolean
  /** Fields Payload would strip from an update by this user */
  lockedFields?: string[]
}

function site(rights: Rights, docs: Any[] = [{ id: 1, title: 'Page 1', content: lexical(SECRET) }]) {
  const tables: Record<string, Any[]> = { pages: docs, [RESULTS]: [] }
  let sequence = 100
  const writes: string[] = []

  const matches = (row: Any, where: Any = {}) =>
    Object.entries(where).every(([field, rule]: [string, Any]) =>
      'equals' in rule
        ? String(row[field]) === String(rule.equals)
        : rule.in.map(String).includes(String(row[field])),
    )
  const forbidden = () => Object.assign(new Error('You are not allowed to perform this action.'), { status: 403 })

  const payload = {
    logger: { info() {}, warn() {}, error() {} },
    config: { admin: { user: 'users' } },
    collections: { pages: { config: { versions: {} } } },
    find: async ({ collection, where, overrideAccess = true, disableErrors, user, limit = 10 }: Any) => {
      let rows = tables[collection] ?? []
      if (collection === 'pages' && overrideAccess === false) {
        const read = user ? (rights.read ?? false) : false
        if (read === false) {
          if (!disableErrors) throw forbidden()
          rows = []
        } else if (typeof read === 'function') rows = rows.filter(read)
      }
      rows = rows.filter((r) => matches(r, where))
      return {
        docs: structuredClone(rows.slice(0, limit || rows.length)),
        totalDocs: rows.length,
        hasNextPage: false,
      }
    },
    create: async ({ collection, data }: Any) => {
      const row = { id: ++sequence, ...data }
      ;(tables[collection] ??= []).push(row)
      return row
    },
    update: async ({ collection, id, data, overrideAccess = true, user }: Any) => {
      const row = tables[collection].find((r) => String(r.id) === String(id))
      const allowed = { ...data }
      if (collection === 'pages') {
        if (overrideAccess === false) {
          if (!user || !rights.update) throw forbidden()
          for (const field of rights.lockedFields ?? []) delete allowed[field]
        }
        writes.push(String(id))
      }
      Object.assign(row, structuredClone(allowed))
      return structuredClone(row)
    },
    delete: async ({ collection, id }: Any) => {
      tables[collection] = tables[collection].filter((r) => r.id !== id)
      return { errors: [] }
    },
  }

  return { payload, tables, writes }
}

const config = spellcheckPlugin({
  collections: ['pages'],
  access: (req) => req.user?.collection === 'users',
  languageToolUrl: 'http://lt.test/v2/check',
  timeouts: { bulkRateLimitDelay: 0 },
  rateLimits: { validate: 1000, fix: 1000, fixAll: 1000, bulk: 1000 },
})({ collections: [{ slug: 'pages', fields: [] }] } as unknown as Config)

async function call(path: string, db: ReturnType<typeof site>, body: Any = {}, method = 'post') {
  const endpoint = (config.endpoints as Any[]).find(
    (e) => e.path === `/spellcheck/${path}` && e.method === method,
  )
  const res: Response = await endpoint.handler({
    user: { id: 7, collection: 'users' },
    payload: db.payload,
    headers: new Headers(),
    json: async () => body,
  })
  return { status: res.status, body: (await res.json()) as Any }
}

/** Offset of "fote" in the extracted text: the title comes first. */
const AT = `Page 1\n${SECRET}`.indexOf('fote')

const fix = { id: 1, collection: 'pages', original: 'fote', replacement: 'faute', offset: AT, length: 4 }

const storedResult = (db: ReturnType<typeof site>) =>
  db.tables[RESULTS].push({
    id: 1,
    docId: '1',
    collection: 'pages',
    issues: [{ original: 'fote', replacements: ['faute'], offset: AT, length: 4, source: 'languagetool' }],
  })

const content = (db: ReturnType<typeof site>) => db.tables.pages[0].content.root.children[0].children[0].text

async function scan(db: ReturnType<typeof site>, body: Any = {}) {
  await call('bulk', db, { force: true, ...body })
  let status: Any
  await vi.waitFor(async () => {
    status = (await call('status', db, {}, 'get')).body
    expect(status.status).not.toBe('running')
  })
  return status
}

const sent: string[] = []

beforeEach(() => {
  sent.length = 0
  invalidateDictionaryCache()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: Any) => {
      sent.push(new URLSearchParams(String(init?.body)).get('text') ?? '')
      return Response.json({ matches: [] })
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('/fix follows the permissions of the collection', () => {
  it('refuses a correction from an account without update access', async () => {
    const db = site({ read: true, update: false })

    const res = await call('fix', db, fix)

    expect(res.status).toBe(403)
    expect(content(db)).toBe(SECRET)
    expect(db.writes).toEqual([])
  })

  it('does not find a document the account may not read', async () => {
    const db = site({ read: false, update: false })

    const res = await call('fix', db, fix)

    expect(res.body.success).toBe(false)
    expect(content(db)).toBe(SECRET)
    expect(db.writes).toEqual([])
  })

  it('corrects for an account with update access', async () => {
    const db = site({ read: true, update: true })

    const res = await call('fix', db, fix)

    expect(res).toMatchObject({ status: 200, body: { success: true } })
    expect(content(db)).toBe('Texte confidentiel avec une faute')
  })

  it('refuses a `field` other than the configured content field', async () => {
    const db = site({ read: true, update: true }, [
      { id: 1, title: 'Page 1', content: lexical('Bonjour'), internal: lexical('Une fote') },
    ])

    const res = await call('fix', db, { ...fix, offset: undefined, length: undefined, field: 'internal' })

    expect(res.status).toBe(400)
    expect(db.tables.pages[0].internal).toEqual(lexical('Une fote'))
  })

  it('accepts the configured content field when it is named', async () => {
    const db = site({ read: true, update: true })

    const res = await call('fix', db, { ...fix, field: 'content' })

    expect(res.body.success).toBe(true)
  })

  it('does not report a success when the field is locked for this account', async () => {
    const db = site({ read: true, update: true, lockedFields: ['content'] })

    const res = await call('fix', db, fix)

    expect(res.body.success).toBe(false)
    expect(content(db)).toBe(SECRET)
  })
})

describe('/fix-all follows the permissions of the collection', () => {
  it('refuses an account without update access', async () => {
    const db = site({ read: true, update: false })
    storedResult(db)

    const res = await call('fix-all', db, { id: 1, collection: 'pages' })

    expect(res.status).toBe(403)
    expect(content(db)).toBe(SECRET)
  })

  it('quotes nothing of a document the account may not read', async () => {
    const db = site({ read: false, update: false })
    storedResult(db)

    const res = await call('fix-all', db, { id: 1, collection: 'pages' })

    expect(res.body).toMatchObject({ applied: 0, failed: 1 })
    expect(JSON.stringify(res.body)).not.toMatch(/fote|faute/)
    expect(content(db)).toBe(SECRET)
  })

  it('corrects for an account with update access', async () => {
    const db = site({ read: true, update: true })
    storedResult(db)

    const res = await call('fix-all', db, { id: 1, collection: 'pages' })

    expect(res.body).toMatchObject({ applied: 1, failed: 0 })
    expect(content(db)).toBe('Texte confidentiel avec une faute')
  })
})

describe('/validate follows the permissions of the collection', () => {
  it('returns no text and stores nothing for a document the account may not read', async () => {
    const db = site({ read: false })

    const res = await call('validate', db, { id: 1, collection: 'pages' })

    expect(res).toEqual({ status: 404, body: { error: 'Document not found' } })
    expect(sent).toEqual([])
    expect(db.tables[RESULTS]).toEqual([])
  })

  it('checks a document the account may read', async () => {
    const db = site({ read: true })

    const res = await call('validate', db, { id: 1, collection: 'pages' })

    expect(res.status).toBe(200)
    expect(db.tables[RESULTS]).toHaveLength(1)
  })
})

describe('/bulk follows the permissions of the collection', () => {
  const pages = () => [
    { id: 1, title: 'Page 1', content: lexical('Page ouverte') },
    { id: 2, title: 'Page 2', content: lexical('Page reservee') },
  ]

  it('reports a collection the account may not read, and checks nothing in it', async () => {
    const db = site({ read: false }, pages())

    const status = await scan(db)

    expect(status.failedCollections).toEqual(['pages'])
    expect(sent).toEqual([])
    expect(db.tables[RESULTS]).toEqual([])
  })

  it('checks only the documents the account may read', async () => {
    const db = site({ read: (doc: Any) => doc.id === 1 }, pages())

    await scan(db)

    expect(sent.join()).toContain('Page ouverte')
    expect(sent.join()).not.toContain('Page reservee')
    expect(db.tables[RESULTS].map((r) => r.docId)).toEqual(['1'])
  })

  it('applies the same rule to a list of ids', async () => {
    const db = site({ read: (doc: Any) => doc.id === 1 }, pages())

    await scan(db, { ids: [{ id: '2', collection: 'pages' }] })

    expect(sent).toEqual([])
    expect(db.tables[RESULTS]).toEqual([])
  })

  it('keeps the results of documents the account cannot see', async () => {
    const db = site({ read: (doc: Any) => doc.id === 1 }, pages())
    db.tables[RESULTS].push({ id: 5, docId: '2', collection: 'pages', score: 100 })

    await scan(db)

    expect(db.tables[RESULTS].map((r) => r.docId).sort()).toEqual(['1', '2'])
  })
})

describe('a custom `access` must answer exactly `true`', () => {
  const req = { user: { id: 1, collection: 'users' } }

  it.each([
    ['an async true', async () => true],
    ['an async false', async () => false],
    ['a truthy value', () => 'yes'],
  ])('refuses %s', (_label, access) => {
    const guard = createAccessGuard({ access: access as Any })

    expect(guard.isAllowed(req)).toBe(false)
    expect(guard.forbidden().status).toBe(403)
  })

  it('accepts true', () => {
    expect(createAccessGuard({ access: () => true }).isAllowed(req)).toBe(true)
  })
})
