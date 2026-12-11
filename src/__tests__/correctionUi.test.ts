// @vitest-environment happy-dom
/**
 * What the two screens do when "Corriger" is clicked, rendered with React against
 * a fake REST API.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

vi.mock('@payloadcms/ui', () => ({
  useDocumentInfo: () => ({ id: 1, collectionSlug: 'pages' }),
}))

const { SpellCheckField } = await import('../components/SpellCheckField.js')
const { SpellCheckDashboard } = await import('../components/SpellCheckDashboard.js')

const issue = {
  ruleId: 'FR_SPELL',
  category: 'TYPOS',
  message: 'Faute possible',
  context: 'Une fote ici',
  contextOffset: 4,
  offset: 4,
  length: 4,
  original: 'fote',
  replacements: ['faute'],
  source: 'languagetool',
}

const storedResult = () => ({
  id: 9,
  docId: '1',
  collection: 'pages',
  title: 'Page 1',
  score: 50,
  issueCount: 1,
  wordCount: 3,
  issues: [issue],
  lastChecked: '2026-01-01T00:00:00.000Z',
})

/** The sidebar follows the browser's language; the dashboard is in French only. */
const FIX = /^(Corriger|Fix)$/

let requests: { url: string; method: string; body: Any }[]

beforeEach(() => {
  requests = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      requests.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined })

      if (url.startsWith('/api/spellcheck-results')) return Response.json({ docs: [storedResult()] })
      if (url === '/api/spellcheck/fix') return Response.json({ success: true })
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

const fixRequest = () => requests.find((r) => r.url === '/api/spellcheck/fix')

async function openField() {
  render(React.createElement(SpellCheckField))
  return screen.findByRole('button', { name: FIX })
}

async function openDashboard() {
  render(React.createElement(SpellCheckDashboard))
  fireEvent.click(await screen.findByRole('button', { name: /1 problème\(s\)/ }))
  return screen.findByRole('button', { name: FIX })
}

describe.each([
  ['the sidebar field', openField],
  ['the dashboard', openDashboard],
])('"Corriger" in %s', (_label, open) => {
  it('sends the context of the alert, so the server can tell the word apart', async () => {
    fireEvent.click(await open())

    await waitFor(() => expect(fixRequest()).toBeDefined())
    expect(fixRequest()!.body).toMatchObject({
      original: 'fote',
      offset: 4,
      context: 'Une fote ici',
      contextOffset: 4,
    })
  })
})
