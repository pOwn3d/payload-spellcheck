// @vitest-environment happy-dom
/**
 * What the two screens do when "Corriger" is clicked: rendered with React, with
 * the plugin's real /fix and /fix-all handlers behind `fetch`, over an in-memory
 * database.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { createFixHandler } from '../endpoints/fix.js'
import { createFixAllHandler } from '../endpoints/fixAll.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

/** The state of the edit view the sidebar field is mounted in. */
const editor = {
  modified: false,
  saving: false,
  /** Set on a localized site: the locale the document is edited in */
  locale: undefined as string | undefined,
  reset: vi.fn(async (_data: unknown) => {}),
  setData: vi.fn(),
  setLastUpdateTime: vi.fn(),
}

vi.mock('@payloadcms/ui', () => ({
  useDocumentInfo: () => ({
    id: 1,
    collectionSlug: 'pages',
    setData: editor.setData,
    setLastUpdateTime: editor.setLastUpdateTime,
  }),
  useForm: () => ({ reset: editor.reset }),
  useFormModified: () => editor.modified,
  useFormBackgroundProcessing: () => editor.saving,
  useLocale: () => (editor.locale ? { code: editor.locale } : {}),
}))

const { createValidateHandler } = await import('../endpoints/validate.js')
const { SpellCheckField } = await import('../components/SpellCheckField.js')
const { SpellCheckDashboard } = await import('../components/SpellCheckDashboard.js')

const TEXT = 'Un developement et une maintenence.'

const issue = (original: string, replacement: string) => {
  const offset = TEXT.indexOf(original)
  return {
    ruleId: `RULE_${original}`,
    category: 'TYPOS',
    message: `Faute : ${original}`,
    context: TEXT,
    contextOffset: offset,
    offset,
    length: original.length,
    original,
    replacements: [replacement],
    source: 'languagetool',
  }
}

const lexical = (text: string) => ({
  root: { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', text }] }] },
})

let page: Any
let stored: Any
let requests: { url: string; method: string; body: Any }[]

const payload = {
  logger: { info() {}, warn() {}, error() {} },
  find: async ({ collection }: Any) => ({
    docs: [structuredClone(collection === 'pages' ? page : stored)],
  }),
  update: async ({ collection, data }: Any) => {
    const row = collection === 'pages' ? page : stored
    Object.assign(row, structuredClone(data))
    return structuredClone(row)
  },
  create: async ({ data }: Any) => data,
}

/** `locale` comes from `?locale=`, on a site whose default locale is French. */
const server = (handler: Any, body: unknown, locale?: string) =>
  handler({
    user: { id: 1, role: 'admin' },
    payload: locale ? { ...payload, config: { localization: { defaultLocale: 'fr' } } } : payload,
    locale,
    headers: new Headers(),
    json: async () => body,
  })

const pageText = () => page.content.root.children[0].children[0].text

beforeEach(() => {
  page = { id: 1, content: lexical(TEXT) }
  stored = {
    id: 9,
    docId: '1',
    collection: 'pages',
    title: 'Page 1',
    score: 50,
    issueCount: 2,
    wordCount: 5,
    issues: [issue('developement', 'développement'), issue('maintenence', 'maintenance')],
    lastChecked: '2026-01-01T00:00:00.000Z',
  }
  requests = []
  Object.assign(editor, { modified: false, saving: false, locale: undefined })
  editor.reset.mockClear()
  editor.setData.mockClear()
  editor.setLastUpdateTime.mockClear()

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      requests.push({ url, method, body })

      if (url.startsWith('/api/spellcheck-results')) {
        if (method === 'PATCH') Object.assign(stored, body)
        return Response.json(url.includes('/9') ? structuredClone(stored) : { docs: [structuredClone(stored)] })
      }
      const { pathname, searchParams } = new URL(url, 'http://admin.test')
      const locale = searchParams.get('locale') ?? undefined
      if (pathname === '/api/spellcheck/fix') return server(createFixHandler({ collections: ['pages'] }), body, locale)
      if (pathname === '/api/spellcheck/validate') {
        return server(createValidateHandler({ collections: ['pages'] }), body, locale)
      }
      if (url.startsWith('/api/pages/1')) return Response.json(structuredClone(page))
      if (url === '/api/spellcheck/collections') return Response.json({ collections: ['pages'] })
      if (url === '/api/spellcheck/status') return Response.json({ status: 'idle' })
      return Response.json({ docs: [], words: [] })
    }),
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** The sidebar follows the browser's language; the dashboard is in French only. */
const FIX = /^(Corriger|Fix)$/

const fixRequests = () => requests.filter((r) => r.url === '/api/spellcheck/fix')
const patches = () => requests.filter((r) => r.method === 'PATCH')

async function openField() {
  render(React.createElement(SpellCheckField))
  await screen.findByText('Faute : developement')
}

async function openDashboard() {
  render(React.createElement(SpellCheckDashboard))
  fireEvent.click(await screen.findByRole('button', { name: /problème\(s\)/ }))
  await screen.findByText('Faute : developement')
}

const clickFix = () => fireEvent.click(screen.getAllByRole('button', { name: FIX })[0])

describe.each([
  ['the sidebar field', openField],
  ['the dashboard', openDashboard],
])('"Corriger" in %s', (_label, open) => {
  it('sends the context of the alert, so the server can tell the word apart', async () => {
    await open()
    clickFix()

    await waitFor(() => expect(fixRequests()).toHaveLength(1))
    expect(fixRequests()[0].body).toMatchObject({
      original: 'developement',
      offset: 3,
      context: TEXT,
      contextOffset: 3,
    })
  })

  it('keeps the alert and says why when the server did not apply the correction', async () => {
    page.content = lexical('Un texte sans la faute.')
    await open()
    clickFix()

    expect((await screen.findByRole('alert')).textContent).toContain('Could not locate the text to fix')
    expect(screen.getByText('Faute : developement')).toBeTruthy()
    expect(patches()).toEqual([])
    expect(editor.reset).not.toHaveBeenCalled()
  })

  it('shows the refusal of an account without the permission', async () => {
    await open()
    vi.mocked(fetch).mockImplementationOnce(async () =>
      Response.json({ error: 'You are not allowed to perform this action.' }, { status: 403 }),
    )
    clickFix()

    expect((await screen.findByRole('alert')).textContent).toContain('You are not allowed')
    expect(screen.getByText('Faute : developement')).toBeTruthy()
  })

  it('leaves the stored issues to the server, and shows them as it re-aligned them', async () => {
    await open()
    clickFix()

    await waitFor(() => expect(screen.queryByText('Faute : developement')).toBeNull())
    expect(screen.getByText('Faute : maintenence')).toBeTruthy()
    expect(patches()).toEqual([])
    // "développement" is one character longer than "developement".
    expect(stored.issues).toMatchObject([{ original: 'maintenence', offset: TEXT.indexOf('maintenence') + 1 }])

    // The remaining alert is still good for the strict batch.
    const batch = await server(createFixAllHandler({ collections: ['pages'] }), { id: 1, collection: 'pages' })
    expect(await batch.json()).toMatchObject({ applied: 1, failed: 0 })
    expect(pageText()).toBe('Un développement et une maintenance.')
  })

  it('sends the re-aligned position with the next correction', async () => {
    await open()
    clickFix()
    await waitFor(() => expect(screen.queryByText('Faute : developement')).toBeNull())
    // Clicks are ignored until the first correction is over.
    await waitFor(() => {
      clickFix()
      expect(fixRequests()).toHaveLength(2)
    })
    expect(fixRequests()[1].body.offset).toBe(TEXT.indexOf('maintenence') + 1)
  })
})

describe('two clicks on "Corriger"', () => {
  it.each([
    ['the sidebar field', openField],
    ['the dashboard', openDashboard],
  ])('send one correction at a time in %s', async (_label, open) => {
    await open()
    clickFix()
    clickFix()

    await waitFor(() => expect(screen.queryByText('Faute : developement')).toBeNull())
    expect(fixRequests()).toHaveLength(1)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('the form open next to the sidebar field', () => {
  const warning = /Enregistrez vos modifications|Save your changes/

  it.each([
    ['holds unsaved changes', { modified: true }],
    ['is being autosaved', { saving: true }],
  ])('blocks "Corriger" while it %s', async (_label, state) => {
    Object.assign(editor, state)
    await openField()
    clickFix()

    expect((await screen.findByRole('alert')).textContent).toMatch(warning)
    expect(fixRequests()).toEqual([])
    expect(pageText()).toBe(TEXT)
  })

  it('is reloaded with the corrected document', async () => {
    await openField()
    clickFix()

    await waitFor(() => expect(editor.reset).toHaveBeenCalledTimes(1))
    expect(editor.reset.mock.calls[0][0]).toEqual(page)
    expect(pageText()).toContain('développement')
    // The edit view must not take its own correction for someone else's change.
    expect(editor.setData).toHaveBeenCalledWith(page)
  })

  it('keeps what was typed while the correction was running, and says to reload', async () => {
    await openField()
    const answer = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const res = await answer(url, init)
      if (url === '/api/spellcheck/fix') {
        editor.modified = true
        // Re-render, as typing in the form would.
        fireEvent.click(screen.getByRole('button', { name: /Vérifier|Check/ }))
      }
      return res
    })
    clickFix()

    expect((await screen.findByRole('alert')).textContent).toMatch(/[Rr]echargez|[Rr]eload/)
    expect(editor.reset).not.toHaveBeenCalled()
  })
})

describe('the sidebar field on a localized site', () => {
  beforeEach(() => {
    editor.locale = 'en'
  })

  it('says why "Corriger" does nothing from another locale', async () => {
    await openField()
    clickFix()

    expect((await screen.findByRole('alert')).textContent).toContain('default locale ("fr")')
    expect(pageText()).toBe(TEXT)
    expect(screen.getByText('Faute : developement')).toBeTruthy()
  })

  it('says why "Vérifier" does nothing from another locale', async () => {
    await openField()
    fireEvent.click(screen.getByRole('button', { name: 'Vérifier' }))

    expect(await screen.findByText(/default locale \("fr"\)/)).toBeTruthy()
    expect(patches()).toEqual([])
  })
})
