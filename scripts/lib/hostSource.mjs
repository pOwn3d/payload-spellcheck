/**
 * Reading and editing the host project's source files, shared by the two scripts.
 *
 * Edits go through the syntax tree of the TypeScript the host project already
 * has: this package declares no runtime dependency. Anything these functions do
 * not recognise is refused, so that the caller writes nothing.
 */

import path from 'node:path'
import { createRequire } from 'node:module'

export const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs)$/

export function loadTypeScript(projectDir) {
  try {
    const ts = createRequire(path.join(projectDir, 'package.json'))('typescript')
    return typeof ts?.createSourceFile === 'function' ? ts : null
  } catch {
    return null
  }
}

const virtualName = (file) => (/\.ts$/.test(file) ? 'file.ts' : 'file.tsx')

export function parse(ts, file, code) {
  const name = virtualName(file)
  return ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
}

export function isValidSource(ts, file, code) {
  const result = ts.transpileModule(code, {
    fileName: virtualName(file),
    reportDiagnostics: true,
    compilerOptions: { jsx: ts.JsxEmit.Preserve, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
  })
  return (result.diagnostics ?? []).length === 0
}

export function walk(ts, node, visit) {
  visit(node)
  ts.forEachChild(node, (child) => walk(ts, child, visit))
}

export const lineOf = (sf, node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1

/** Remove [start, end), taking the whole lines with it when nothing else is on them. */
export function cut(code, start, end) {
  const lineStart = code.lastIndexOf('\n', start - 1) + 1
  const newline = code.indexOf('\n', end)
  const lineEnd = newline === -1 ? code.length : newline + 1
  if (!code.slice(lineStart, start).trim() && !code.slice(end, lineEnd).trim()) {
    return code.slice(0, lineStart) + code.slice(lineEnd)
  }
  return code.slice(0, start) + code.slice(end)
}

/** Remove one element of an array literal, with the comma that goes with it. */
export function removeElement(ts, sf, element) {
  const code = sf.text
  const elements = element.parent.elements
  const index = elements.indexOf(element)
  const start = element.getStart(sf)
  const end = element.getEnd()
  const next = ts.skipTrivia(code, end)
  if (code[next] === ',') {
    let after = next + 1
    while (code[after] === ' ') after++
    // Keep the newline for cut() to decide whether the whole line goes.
    return cut(code, start, code[after] === '\n' || after >= code.length ? next + 1 : after)
  }
  if (index > 0) return code.slice(0, elements[index - 1].getEnd()) + code.slice(end)
  return cut(code, start, end)
}
