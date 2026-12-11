/**
 * Text extraction from Lexical (separators, rich text blocks) with its matching
 * correction path, and the reading of Claude's answer. `fetch` is always stubbed.
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import type { Payload } from 'payload'
import { extractAllTextFromDoc, extractTextFromLexical } from '../engine/lexicalParser.js'
import { applyFix } from '../endpoints/fixCore.js'
import { runClaudeCheck } from '../engine/claude.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const text = (value: string) => ({ type: 'text', text: value })
const para = (...children: Any[]) => ({ type: 'paragraph', children })
const lexical = (...children: Any[]) => ({ root: { type: 'root', children } })
const block = (fields: Record<string, unknown>) => ({ type: 'block', fields })
const inlineBlock = (fields: Record<string, unknown>) => ({ type: 'inlineBlock', fields })

function fakePayload(doc: Any) {
  const updates: Any[] = []
  const payload = {
    find: async () => ({ docs: [doc] }),
    update: async (args: Any) => {
      updates.push(args)
      return doc
    },
  } as unknown as Payload
  return { payload, updates }
}

/** Correct `original`, locating it exactly as a scan would have. */
async function fix(doc: Any, original: string, replacement: string, extra: Record<string, unknown> = {}) {
  const offset = extractAllTextFromDoc(doc).indexOf(original)
  expect(offset, `"${original}" is not in the extracted text`).toBeGreaterThanOrEqual(0)
  const { payload, updates } = fakePayload(doc)
  const result = await applyFix(
    payload,
    { id: 1, collection: 'pages', original, replacement, offset, length: original.length, ...extra },
    {},
  )
  return { result, updates, offset }
}

describe('separators', () => {
  it.each([
    ['a line break', lexical(para(text('Bonjour'), { type: 'linebreak' }, text('Madame'))), 'Bonjour\nMadame'],
    ['a tab', lexical(para(text('Nom'), { type: 'tab', text: '\t' }, text('Prénom'))), 'Nom\tPrénom'],
    [
      'a quote',
      lexical({ type: 'quote', children: [text('Une citation')] }, para(text('Suite'))),
      'Une citation\nSuite',
    ],
    [
      'a list nested in an item',
      lexical({
        type: 'list',
        children: [
          {
            type: 'listitem',
            children: [text('Parent'), { type: 'list', children: [{ type: 'listitem', children: [text('Enfant')] }] }],
          },
        ],
      }),
      'Parent\nEnfant',
    ],
  ])('keeps words apart around %s', (_name, content, expected) => {
    expect(extractTextFromLexical(content)).toBe(expected)
  })

  it.each([
    ['a line break', lexical(para(text('Bonjour'), { type: 'linebreak' }, text('Madmae')))],
    ['a tab', lexical(para(text('Nom'), { type: 'tab', text: '\t' }, text('Madmae')))],
    ['a quote', lexical({ type: 'quote', children: [text('Une citation')] }, para(text('Chère Madmae')))],
  ])('still corrects the right word after %s', async (_name, content) => {
    const doc = { id: 1, content }

    const { result } = await fix(doc, 'Madmae', 'Madame')

    expect(result).toMatchObject({ success: true, method: 'offset' })
    expect(extractAllTextFromDoc(doc)).toContain('Madame')
    expect(extractAllTextFromDoc(doc)).not.toContain('Madmae')
  })
})

describe('blocks inside rich text', () => {
  const doc = () => ({
    id: 1,
    content: lexical(
      para(text('Avant le bloc')),
      block({
        blockType: 'banner',
        id: 'abc123',
        title: 'Un titre fotif',
        content: lexical(para(text('Le corps du blok'))),
        link: { label: 'ignored by SKIP_KEYS' },
      }),
      para(text('Voir'), inlineBlock({ blockType: 'badge', label: 'la pastile' }), text('ici')),
      para(text('Après le bloc')),
    ),
  })

  it('extracts the text of block and inline block fields, separated', () => {
    expect(extractAllTextFromDoc(doc())).toBe(
      'Avant le bloc\nUn titre fotif\nLe corps du blok\nVoir la pastile ici\nAprès le bloc',
    )
  })

  it.each([
    ['a plain field of a block', 'fotif', 'fautif', (d: Any) => d.content.root.children[1].fields.title, 'Un titre fautif'],
    [
      'the rich text of a block',
      'blok',
      'bloc',
      (d: Any) => d.content.root.children[1].fields.content.root.children[0].children[0].text,
      'Le corps du bloc',
    ],
    [
      'an inline block',
      'pastile',
      'pastille',
      (d: Any) => d.content.root.children[2].children[1].fields.label,
      'la pastille',
    ],
    ['text after the blocks', 'Après', 'Puis', (d: Any) => d.content.root.children[3].children[0].text, 'Puis le bloc'],
  ])('corrects %s', async (_name, original, replacement, read, expected) => {
    const target = doc()

    const { result, updates, offset } = await fix(target, original, replacement)

    expect(result).toMatchObject({ success: true, method: 'offset', appliedOffset: offset })
    expect(read(target)).toBe(expected)
    expect(updates[0].data.content).toBe(target.content)
  })

  it('reaches a block field without offsets too', async () => {
    const target = doc()
    const { payload } = fakePayload(target)

    const result = await applyFix(
      payload,
      { id: 1, collection: 'pages', original: 'blok', replacement: 'bloc' },
      {},
    )

    expect(result.success).toBe(true)
    expect(extractAllTextFromDoc(target)).toContain('Le corps du bloc')
  })

  it('refuses a span that runs across a block boundary', async () => {
    const target = doc()

    const { result, updates } = await fix(target, 'bloc\nUn', 'x', { strict: true })

    expect(result.success).toBe(false)
    expect(updates).toHaveLength(0)
  })

  it('refuses to rewrite a separator, which is stored nowhere', async () => {
    const target = doc()

    const { result, updates } = await fix(target, '\n', ' ', { strict: true })

    expect(result.success).toBe(false)
    expect(updates).toHaveLength(0)
  })

  it.each([
    [' ici', 'Voir la pastile ici'],
    [', puis', 'Voir la pastile, puis'],
    ['.', 'Voir la pastile.'],
  ])('adds no space after an inline block followed by %j', (after, expected) => {
    const content = lexical(para(text('Voir '), inlineBlock({ label: 'la pastile' }), text(after)))

    expect(extractTextFromLexical(content)).toBe(expected)
  })

  it('works inside a layout block as well', async () => {
    const target = {
      id: 1,
      layout: [{ blockType: 'content', richText: lexical(block({ blockType: 'banner', title: 'Titre fotif' })) }],
    }

    const { result } = await fix(target, 'fotif', 'fautif')

    expect(result.success).toBe(true)
    expect(extractAllTextFromDoc(target)).toBe('Titre fautif')
  })
})

describe('relationships populated inside a block', () => {
  // What a save with the default depth hands to the hook, against depth: 0.
  const other = {
    id: 7,
    title: 'AUTRE maisson',
    content: lexical(para(text('texte privé d’une autre note'))),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
  const withRef = (ref: unknown) => ({
    id: 1,
    content: lexical(block({ blockType: 'banner', id: 'a', title: 'Titre', ref }), para(text('apres fautte'))),
    layout: [{ blockType: 'cta', id: 'b', heading: 'Accroche', ref, many: [ref], nested: { ref } }],
  })

  it('reads only the document itself, at the offsets of a depth 0 read', () => {
    expect(extractAllTextFromDoc(withRef(other))).toBe(extractAllTextFromDoc(withRef(7)))
    expect(extractAllTextFromDoc(withRef(other))).toBe('Titre\napres fautte\nAccroche')
  })

  it('skips a populated document of a collection without timestamps', () => {
    const bare = { id: 3, title: 'SANS horodatage' }

    expect(extractAllTextFromDoc(withRef(bare))).toBe(extractAllTextFromDoc(withRef(3)))
  })

  it('still reads array rows, which carry an id but are no document', () => {
    const doc = { id: 1, layout: [{ blockType: 'list', columns: [{ id: 'c1', heading: 'Une colonne' }] }] }

    expect(extractAllTextFromDoc(doc)).toBe('Une colonne')
  })
})

describe('reading Claude’s answer', () => {
  const issue = { message: 'm', context: 'un texte', original: 'texte', suggestion: 'écrit', category: 'TONE' }

  function stubAnswer(body: unknown) {
    const requests: Any[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)))
      return new Response(JSON.stringify(body))
    })
    return requests
  }
  const check = (config = {}) => runClaudeCheck('Voici un texte', 'fr', 'test-key', config)

  afterEach(() => vi.unstubAllGlobals())

  it.each([
    ['cut at max_tokens', { stop_reason: 'max_tokens', content: [{ type: 'text', text: '[{"message":' }] }],
    ['cut after a complete array', { stop_reason: 'max_tokens', content: [{ type: 'text', text: '[]' }] }],
    ['a refusal', { stop_reason: 'refusal', content: [{ type: 'text', text: 'I cannot help with that.' }] }],
    ['an empty refusal', { stop_reason: 'refusal', content: [] }],
    ['no text block', { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'hmm' }] }],
    ['prose without any array', { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Looks fine to me.' }] }],
  ])('reports %s as a failure, not as a clean text', async (_name, body) => {
    stubAnswer(body)

    expect(await check()).toMatchObject({ ok: false })
  })

  it('reads the text block that follows a thinking block', async () => {
    stubAnswer({
      stop_reason: 'end_turn',
      content: [
        { type: 'thinking', thinking: 'Let me look at [this].' },
        { type: 'text', text: JSON.stringify([issue]) },
      ],
    })

    const outcome = await check()

    expect(outcome.ok && outcome.issues.map((i) => i.original)).toEqual(['texte'])
  })

  it('accepts an empty array as a clean text', async () => {
    stubAnswer({ stop_reason: 'end_turn', content: [{ type: 'text', text: '[]' }] })

    expect(await check()).toEqual({ ok: true, issues: [] })
  })

  it('uses claudeModel when set, and the previous model otherwise', async () => {
    const requests = stubAnswer({ stop_reason: 'end_turn', content: [{ type: 'text', text: '[]' }] })

    await check()
    await check({ claudeModel: 'claude-test-model' })

    expect(requests.map((r) => r.model)).toEqual(['claude-haiku-4-5-20251001', 'claude-test-model'])
  })
})
