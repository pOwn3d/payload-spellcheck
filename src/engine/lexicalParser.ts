/**
 * Extract plain text from Lexical JSON nodes.
 * Recursively traverses the Lexical AST, extracting text nodes
 * and skipping code blocks.
 *
 * v0.9.8: Single source of truth for text extraction.
 * extractAllTextFromDocWithSources() returns both the text AND source
 * references, used by scan (validate/bulk) and fix endpoints.
 * This eliminates offset divergence between scan and fix.
 */

import { type LexicalNode, SKIP_TYPES, SKIP_KEYS, PLAIN_TEXT_KEYS, isLexicalJson } from './shared.js'

// ─── Types ──────────────────────────────────────────────────────────────

export interface TextSegment {
  /** Segment text as it appears in `fullText` (Lexical segments are trimmed) */
  text: string
  /**
   * Number of characters trimmed off the FRONT of the raw extraction to produce
   * `text`. Lexical extraction emits a newline after every block, so a leading
   * empty paragraph (or any leading whitespace) shifts every offset inside the
   * tree by this much. The fix path walks the RAW tree, so it must add this back
   * to a `text`-relative offset — otherwise the correction lands one or more
   * characters early and silently mangles the content.
   * Always 0 for `title` and `plain` segments (their text is used verbatim).
   */
  leadingTrim: number
  source:
    | { type: 'title' }
    | { type: 'lexical'; data: LexicalNode; topField: string }
    | { type: 'plain'; parent: Record<string, unknown>; key: string; topField: string }
}

export interface ExtractedDoc {
  /** Full text sent to LanguageTool (segments joined by \n, trimmed) */
  fullText: string
  /** Individual text segments with source references (for fix mutation) */
  segments: TextSegment[]
}

// ─── Unified extraction ─────────────────────────────────────────────────

/**
 * Extract all text from a document with source tracking.
 * Single source of truth — used by scan (validate/bulk) and fix endpoints.
 */
export function extractAllTextFromDocWithSources(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  doc: any,
  contentField = 'content',
): ExtractedDoc {
  const rawSegments: TextSegment[] = []
  const visited = new WeakSet<object>()

  // 1. Title
  if (doc.title && typeof doc.title === 'string') {
    rawSegments.push({ text: doc.title, leadingTrim: 0, source: { type: 'title' } })
  }

  // 2. Hero richText
  if (doc.hero?.richText) {
    rawSegments.push(buildLexicalSegment(doc.hero.richText, 'hero'))
  }

  // 3. Content field
  if (doc[contentField] && isLexicalJson(doc[contentField])) {
    rawSegments.push(buildLexicalSegment(doc[contentField], contentField))
  }

  // 4. Layout blocks
  if (Array.isArray(doc.layout)) {
    for (const block of doc.layout) {
      extractBlockSegments(block, rawSegments, visited, 'layout')
    }
  }

  // Filter empty segments + build fullText (identical logic for scan and fix)
  const segments = rawSegments.filter((s) => Boolean(s.text))
  const fullText = segments.map((s) => s.text).join('\n').trim()

  return { fullText, segments }
}

/**
 * Build a Lexical text segment, recording how much leading whitespace the trim
 * removed so the fix path can translate offsets back to raw tree coordinates.
 */
function buildLexicalSegment(value: unknown, topField: string): TextSegment {
  const raw = extractTextFromLexicalRaw(value)
  return {
    text: raw.trim(),
    leadingTrim: raw.length - raw.trimStart().length,
    source: { type: 'lexical', data: value as LexicalNode, topField },
  }
}

/**
 * Extract all plain text from a document (convenience wrapper).
 * Delegates to extractAllTextFromDocWithSources for consistency.
 */
export function extractAllTextFromDoc(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  doc: any,
  contentField = 'content',
): string {
  return extractAllTextFromDocWithSources(doc, contentField).fullText
}

/** A text-bearing value found in a block structure */
type BlockContent =
  | { lexical: LexicalNode }
  | { parent: Record<string, unknown>; key: string; value: string }

function isPopulatedDocument(record: Record<string, unknown>): boolean {
  if (typeof record.id === 'number') return true
  return 'id' in record && ('createdAt' in record || 'updatedAt' in record)
}

/**
 * Visit the rich text and plain text fields of a block structure, nested arrays
 * and objects included. Shared by layout blocks and blocks inside rich text.
 */
function walkBlock(
  obj: unknown,
  visit: (found: BlockContent) => void,
  visited: WeakSet<object>,
  depth = 0,
): void {
  if (!obj || typeof obj !== 'object' || depth > 10) return
  if (visited.has(obj as object)) return
  visited.add(obj as object)

  if (Array.isArray(obj)) {
    for (const item of obj) {
      walkBlock(item, visit, visited, depth + 1)
    }
    return
  }

  const record = obj as Record<string, unknown>

  // A relationship or upload populated by the read (depth > 0) is another
  // document: its text is not part of this one, and a depth 0 read has only its
  // id there. Array rows and blocks carry an id too, but a string one and no
  // timestamp. The numeric id catches collections with `timestamps: false`.
  if (depth > 0 && isPopulatedDocument(record)) return

  for (const [key, value] of Object.entries(record)) {
    if (SKIP_KEYS.has(key)) continue

    // Lexical JSON field
    if (isLexicalJson(value)) {
      visit({ lexical: value })
      continue
    }

    // Plain text fields (title, description, heading, quote, etc.)
    if (typeof value === 'string' && value.length > 2 && value.length < 5000) {
      // Skip things that look like IDs, URLs, dates, or code
      if (/^(https?:|\/|#|\d{4}-\d{2}|[0-9a-f-]{36}|data:|mailto:)/i.test(value)) continue
      if (/^\{.*\}$/.test(value) || /^\[.*\]$/.test(value)) continue
      // Only include fields that look like natural language
      if (PLAIN_TEXT_KEYS.has(key)) {
        visit({ parent: record, key, value })
      }
    }

    // Recurse into nested objects/arrays
    if (typeof value === 'object' && value !== null) {
      walkBlock(value, visit, visited, depth + 1)
    }
  }
}

/** Turn the content of a layout block into text segments. */
function extractBlockSegments(
  block: unknown,
  segments: TextSegment[],
  visited: WeakSet<object>,
  topField: string,
): void {
  walkBlock(
    block,
    (found) => {
      segments.push(
        'lexical' in found
          ? buildLexicalSegment(found.lexical, topField)
          : {
              text: found.value,
              leadingTrim: 0,
              source: { type: 'plain', parent: found.parent, key: found.key, topField },
            },
      )
    },
    visited,
  )
}

// ─── Lexical extraction ─────────────────────────────────────────────────

/**
 * Extract all plain text from a Lexical JSON structure.
 * Returns a single string with text nodes separated by newlines.
 */
export function extractTextFromLexical(
  node: unknown,
  maxDepth = 50,
): string {
  return extractTextFromLexicalRaw(node, maxDepth).trim()
}

/**
 * Same as extractTextFromLexical but WITHOUT the final trim — these are the
 * coordinates the fix path walks the tree in.
 */
export function extractTextFromLexicalRaw(
  node: unknown,
  maxDepth = 50,
): string {
  return collectLexicalPieces(node, maxDepth).map((piece) => piece.text).join('')
}

/** One run of the extracted text of a Lexical tree */
export interface LexicalPiece {
  text: string
  /** Rewrites the stored string. Absent on separators, which are stored nowhere */
  write?: (next: string) => void
  /** A space that is dropped when what follows already separates the words */
  soft?: boolean
}

/** Nodes whose content stands on its own line */
const LINE_NODES = new Set(['paragraph', 'heading', 'listitem', 'quote'])

/**
 * Flatten a Lexical tree into the pieces of its extracted text, in order.
 * Extraction and correction both read this list, so their offsets cannot drift.
 */
export function collectLexicalPieces(node: unknown, maxDepth = 50): LexicalPiece[] {
  const pieces: LexicalPiece[] = []
  walkLexical(node as LexicalNode, pieces, 0, maxDepth)
  return pieces.filter(
    (piece, i) => !piece.soft || !/^[\s.,;:!?)\]]/.test(pieces.slice(i + 1).find((p) => p.text)?.text ?? '\n'),
  )
}

/** Add a separator unless the text so far is empty or already ends with one. */
function separate(pieces: LexicalPiece[], separator: '\n' | ' '): void {
  let i = pieces.length - 1
  while (i >= 0 && !pieces[i].text) i--
  const previous = pieces[i]?.text
  if (previous === undefined) return
  if (separator === '\n' ? !previous.endsWith('\n') : !/\s$/.test(previous)) {
    pieces.push({ text: separator })
  }
}

function walkLexical(
  node: LexicalNode | LexicalNode[] | null | undefined,
  pieces: LexicalPiece[],
  depth: number,
  maxDepth: number,
): void {
  if (!node || depth > maxDepth) return

  // Handle arrays
  if (Array.isArray(node)) {
    for (const item of node) walkLexical(item, pieces, depth + 1, maxDepth)
    return
  }

  if (typeof node !== 'object') return

  // Skip code blocks
  if (node.type && SKIP_TYPES.has(node.type)) return

  // Extract text from text nodes (no extra space — Lexical text nodes already contain spaces)
  if ((node.type === 'text' || node.type === 'tab') && typeof node.text === 'string') {
    const leaf = node
    pieces.push({ text: node.text, write: (next) => { leaf.text = next } })
  }

  if (node.type === 'linebreak') pieces.push({ text: '\n' })

  // Blocks of the rich text editor keep their content in `fields`
  if (node.type === 'block' || node.type === 'inlineBlock') {
    walkEmbeddedBlock(node, pieces, depth, maxDepth)
    return
  }

  const ownLine = Boolean(node.type && LINE_NODES.has(node.type))
  if (ownLine) separate(pieces, '\n')

  // Recurse into children
  if (Array.isArray(node.children)) {
    for (const child of node.children) walkLexical(child, pieces, depth + 1, maxDepth)
  }

  // Add line breaks after block-level elements
  if (ownLine) pieces.push({ text: '\n' })

  // Handle root node
  if (node.root) walkLexical(node.root, pieces, depth + 1, maxDepth)
}

/** A block takes lines of its own; an inline block stays within its sentence. */
function walkEmbeddedBlock(
  node: LexicalNode,
  pieces: LexicalPiece[],
  depth: number,
  maxDepth: number,
): void {
  const inline = node.type === 'inlineBlock'

  walkBlock(
    node.fields,
    (found) => {
      separate(pieces, inline ? ' ' : '\n')
      if ('lexical' in found) {
        walkLexical(found.lexical, pieces, depth + 1, maxDepth)
      } else {
        const { parent, key } = found
        pieces.push({ text: found.value, write: (next) => { parent[key] = next } })
      }
      if (inline) pieces.push({ text: ' ', soft: true })
      else separate(pieces, '\n')
    },
    new WeakSet(),
  )
}

// ─── Utilities ──────────────────────────────────────────────────────────

/**
 * Count words in extracted text.
 */
export function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => w.length > 0).length
}
