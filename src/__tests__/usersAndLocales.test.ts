/**
 * Hosts whose admin accounts are not in `users`, and localized sites.
 *
 * The configurations go through Payload's own `buildConfig`, which is what
 * refuses to start on a relationship to a collection that does not exist. The
 * database is an in-memory fake that picks the locale of a read the way the
 * Local API does: the `locale` option, then the request's, then the default.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { buildConfig, type Config } from 'payload'
import { spellcheckPlugin } from '../plugin.js'
import { invalidateDictionaryCache } from '../endpoints/dictionary.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const RESULTS = 'spellcheck-results'
const DICTIONARY = 'spellcheck-dictionary'

const lexical = (value: string) => ({
  root: { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', text: value }] }] },
})

const FRENCH = 'Une page en français avec une fote'
const ENGLISH = 'An English page'

const build = (config: Any) =>
  buildConfig({ secret: 'test', telemetry: false, db: {} as Any, ...config, plugins: [spellcheckPlugin({ collections: [] })] })

const relationOf = (config: Any) =>
  config.collections.find((c: Any) => c.slug === DICTIONARY).fields.find((f: Any) => f.name === 'addedBy').relationTo

describe('admin accounts outside `users`', () => {
  const admins = { slug: 'admins', auth: true, fields: [] }

  it('starts with `admins` alone, and takes a word into the dictionary', async () => {
    const config = await build({ admin: { user: 'admins' }, collections: [admins] })
    expect(relationOf(config)).toBe('admins')

    const created: Any[] = []
    const add = config.endpoints!.find((e) => e.path === '/spellcheck/dictionary' && e.method === 'post')!
    const res = (await add.handler({
      headers: new Headers(),
      user: { id: 7, collection: 'admins', role: 'admin' },
      payload: {
        config,
        logger: { info() {}, warn() {}, error() {} },
        find: async () => ({ docs: [] }),
        create: async ({ data }: Any) => (created.push(data), data),
      },
      json: async () => ({ word: 'Consilio' }),
    } as Any)) as Response

    expect(await res.json()).toMatchObject({ added: ['consilio'] })
    expect(created).toEqual([{ word: 'consilio', addedBy: 7 }])
  })

  it('names the authors from `admins`, never from a `users` account with the same id', async () => {
    const config = await build({
      admin: { user: 'admins' },
      collections: [admins, { slug: 'users', auth: true, fields: [] }],
    })
    const list = config.endpoints!.find((e) => e.path === '/spellcheck/dictionary' && e.method === 'get')!
    const accounts: Any = {
      admins: [{ id: 7, name: 'Ada Admin', email: 'ada@example.test' }],
      users: [{ id: 7, name: 'Front Visitor', email: 'visitor@example.test' }],
    }
    const res = (await list.handler({
      headers: new Headers(),
      user: { id: 7, collection: 'admins', role: 'admin' },
      payload: {
        config,
        logger: { info() {}, warn() {}, error() {} },
        find: async ({ collection }: Any) => {
          const docs = accounts[collection] ?? [{ id: 1, word: 'consilio', addedBy: 7 }]
          return { docs, totalDocs: docs.length }
        },
      },
    } as Any)) as Response

    expect((await res.json()).words[0].addedBy).toEqual({ id: 7, name: 'Ada Admin', email: 'ada@example.test' })
  })

  it('picks the collection Payload picks when `admin.user` is not set', async () => {
    const config = await build({
      collections: [{ slug: 'media', fields: [] }, admins, { slug: 'users', auth: true, fields: [] }],
    })
    expect(config.admin.user).toBe('admins')
    expect(relationOf(config)).toBe('admins')
  })

  it('keeps `users` on a project that declares no auth collection', async () => {
    const config = await build({ collections: [] })
    expect(relationOf(config)).toBe('users')
  })
})

/** One page whose title and content exist in French (default) and English. */
function site() {
  const page: Any = {
    id: 1,
    title: { fr: 'Accueil', en: 'Home' },
    content: { fr: lexical(FRENCH), en: lexical(ENGLISH) },
  }
  const results: Any[] = []
  const writes: string[] = []

  const read = (locale: string) => structuredClone({ id: 1, title: page.title[locale], content: page.content[locale] })
  /** As createLocalReq does, which also leaves the locale on the request. */
  const localeOf = (args: Any) => {
    const locale = args.locale || args.req?.locale || 'fr'
    if (args.req) args.req.locale = locale
    return locale
  }

  const payload = {
    logger: { info() {}, warn() {}, error() {} },
    config: { admin: { user: 'users' }, localization: { defaultLocale: 'fr', localeCodes: ['fr', 'en'] } },
    collections: { pages: { config: { versions: {} } } },
    find: async (args: Any) => {
      if (args.collection === RESULTS) return { docs: structuredClone(results), totalDocs: results.length }
      if (args.collection !== 'pages') return { docs: [], totalDocs: 0 }
      return { docs: [read(localeOf(args))], totalDocs: 1, hasNextPage: false }
    },
    create: async ({ data }: Any) => {
      const row = { id: 100, ...data }
      results.push(row)
      return row
    },
    update: async (args: Any) => {
      if (args.collection === RESULTS) return Object.assign(results[0], args.data)
      const locale = localeOf(args)
      writes.push(locale)
      for (const [field, value] of Object.entries(args.data)) page[field][locale] = value
      return read(locale)
    },
    delete: async () => ({ docs: [] }),
  }

  return { payload, page, results, writes }
}

/** What LanguageTool was sent. It flags every "fote". */
function stubLanguageTool() {
  const checked: string[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const value = new URLSearchParams(String(init.body)).get('text')!
    checked.push(value)
    const at = value.indexOf('fote')
    return new Response(
      JSON.stringify({
        matches:
          at < 0
            ? []
            : [{ message: 'Faute', offset: at, length: 4, replacements: [{ value: 'faute' }], context: { text: value, offset: at, length: 4 }, rule: { id: 'MORFOLOGIK_RULE', category: { id: 'TYPOS', name: 'Typos' } } }],
      }),
    )
  })
  return checked
}

function plugin(db: ReturnType<typeof site>) {
  const config = spellcheckPlugin({
    collections: ['pages'],
    languageToolUrl: 'http://languagetool.test/v2/check',
    timeouts: { bulkRateLimitDelay: 0 },
  })({ collections: [{ slug: 'pages', fields: [] }] } as unknown as Config)

  /** `locale` is what Payload puts on the request from `?locale=`. */
  const call = async (path: string, locale: string, body: unknown = {}, method = 'post') => {
    const endpoint = config.endpoints!.find((e) => e.path === `/spellcheck/${path}` && e.method === method)!
    const res = (await endpoint.handler({
      headers: new Headers(),
      user: { id: 1, collection: 'users', role: 'admin' },
      locale,
      payload: db.payload,
      json: async () => body,
    } as Any)) as Response
    return { status: res.status, body: (await res.json()) as Any }
  }

  const save = async (locale: string) => {
    const collection = config.collections!.find((c) => c.slug === 'pages')!
    const doc = { id: 1, title: db.page.title[locale], content: db.page.content[locale] }
    for (const hook of collection.hooks?.afterChange ?? []) {
      await hook({ doc, collection, req: { payload: db.payload, locale }, context: {} } as Any)
    }
    // The hook does not block the save.
    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  return { call, save }
}

describe('localized sites', () => {
  beforeEach(() => invalidateDictionaryCache())
  afterEach(() => vi.unstubAllGlobals())

  it('leaves the result of the default locale alone when another locale is saved', async () => {
    const checked = stubLanguageTool()
    const db = site()
    const { save } = plugin(db)
    await save('fr')
    const french = structuredClone(db.results)
    expect(french[0].issueCount).toBe(1)

    await save('en')
    await save('all')

    expect(db.results).toEqual(french)
    expect(checked).toHaveLength(1)
  })

  const FIX = { id: 1, collection: 'pages', original: 'fote', replacement: 'faute' }

  it.each([
    ['fix', FIX],
    ['fix-all', { id: 1, collection: 'pages' }],
    ['validate', { id: 1, collection: 'pages' }],
  ])('refuses /%s from another locale, and changes nothing', async (path, body) => {
    const checked = stubLanguageTool()
    const db = site()
    const { call, save } = plugin(db)
    await save('fr')
    const before = structuredClone({ page: db.page, results: db.results })

    const answer = await call(path, 'en', body)

    expect(answer.status).toBe(400)
    expect(answer.body.error).toContain('default locale ("fr")')
    expect({ page: db.page, results: db.results }).toEqual(before)
    expect(checked).toHaveLength(1)
  })

  it('still corrects the default locale', async () => {
    stubLanguageTool()
    const db = site()
    const { call } = plugin(db)
    const answer = await call('fix', 'fr', FIX)
    expect(answer.body.success).toBe(true)
    expect(db.writes).toEqual(['fr'])
    expect(JSON.stringify(db.page.content.fr)).toContain('une faute')
  })

  it('scans the default locale whatever locale the scan is asked from', async () => {
    const checked = stubLanguageTool()
    const db = site()
    const { call } = plugin(db)
    await call('bulk', 'en')
    for (let i = 0; i < 100 && (await call('status', 'en', {}, 'get')).body.status === 'running'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(checked).toHaveLength(1)
    expect(checked[0]).toContain('français')
  })
})
