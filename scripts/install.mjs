#!/usr/bin/env node

/**
 * Post-install setup for this package (name read from its own package.json)
 * Automatically adds the plugin to the Payload config.
 *
 * Usage: npx spellcheck-install
 *   or:  npx spellcheck-install --collections pages,posts --language fr
 */

import fs from 'node:fs'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { isValidSource, loadTypeScript, parse, walk } from './lib/hostSource.mjs'

/**
 * Read our own package name instead of hardcoding it. The literal used to be
 * '@consilioweb/spellcheck' (the deprecated gateway package), so the installer
 * injected an import pointing at a package the project does not depend on.
 */
function readOwnPackageName() {
  try {
    const pkgPath = new URL('../package.json', import.meta.url)
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'))
    if (typeof pkg.name === 'string' && pkg.name) return pkg.name
  } catch {
    // fall through to the literal below
  }
  return '@consilioweb/payload-spellcheck'
}

const PACKAGE_NAME = readOwnPackageName()

// ── Helpers ──────────────────────────────────────────────

function detectPackageManager(dir) {
  if (fs.existsSync(path.join(dir, 'pnpm-lock.yaml'))) return 'pnpm'
  if (fs.existsSync(path.join(dir, 'yarn.lock'))) return 'yarn'
  if (fs.existsSync(path.join(dir, 'bun.lockb')) || fs.existsSync(path.join(dir, 'bun.lock'))) return 'bun'
  return 'npm'
}

function run(cmd, cwd) {
  console.log(`  \x1b[90m$ ${cmd}\x1b[0m`)
  try {
    execSync(cmd, { cwd, stdio: 'inherit' })
    return true
  } catch {
    return false
  }
}

function findSourceFiles(dir) {
  const results = []
  if (!fs.existsSync(dir)) return results
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      results.push(...findSourceFiles(fullPath))
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      results.push(fullPath)
    }
  }
  return results
}

/**
 * Find the plugins file (src/plugins/index.ts or similar)
 */
function findPluginsFile(srcDir) {
  // Common locations
  const candidates = [
    path.join(srcDir, 'plugins', 'index.ts'),
    path.join(srcDir, 'plugins.ts'),
  ]

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }

  // Search for a file containing `Plugin[]` or `plugins:`
  const files = findSourceFiles(srcDir)
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf-8')
    if (content.includes('export const plugins') && content.includes('Plugin[]')) {
      return file
    }
  }

  return null
}

/** The local name under which this file imports `spellcheckPlugin`, if it does. */
function importedName(ts, sf) {
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== PACKAGE_NAME) continue
    const bindings = statement.importClause?.namedBindings
    if (!bindings || !ts.isNamedImports(bindings)) continue
    for (const spec of bindings.elements) {
      if ((spec.propertyName ?? spec.name).text === 'spellcheckPlugin') return spec.name.text
    }
  }
  return null
}

function isCalled(ts, sf, name) {
  let called = false
  walk(ts, sf, (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name) called = true
  })
  return called
}

/** Whether `spellcheckPlugin` already names something else in this file. */
function isNameTaken(ts, sf) {
  let taken = false
  walk(ts, sf, (node) => {
    const declares =
      ts.isImportSpecifier(node) || ts.isImportClause(node) || ts.isNamespaceImport(node) ||
      ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)
    if (declares && node.name && node.name.text === 'spellcheckPlugin') taken = true
  })
  return taken
}

/** The array literal of a top-level `export const plugins = [...]`. */
function findPluginsArray(ts, sf) {
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue
    if (!statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (declaration.name.getText(sf) !== 'plugins') continue
      let value = declaration.initializer
      while (value && (ts.isAsExpression(value) || ts.isParenthesizedExpression(value) || ts.isSatisfiesExpression?.(value))) {
        value = value.expression
      }
      return value && ts.isArrayLiteralExpression(value) ? value : null
    }
  }
  return null
}

function isInPluginsArray(ts, file, code) {
  const sf = parse(ts, file, code)
  const name = importedName(ts, sf)
  return Boolean(
    name &&
    findPluginsArray(ts, sf)?.elements.some(
      (e) => ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === name,
    ),
  )
}

/**
 * What to do with the plugins file: `present` (nothing to do), `code` (the new
 * content) or `refusal` (why it is left alone).
 */
function planInstall(ts, file, content, pluginCall) {
  if (!isValidSource(ts, file, content)) return { refusal: 'the file has a syntax error' }
  const sf = parse(ts, file, content)

  const name = importedName(ts, sf)
  if (name) {
    return isCalled(ts, sf, name)
      ? { present: true }
      : { refusal: `${name} is imported but never called` }
  }
  if (isNameTaken(ts, sf)) return { refusal: 'the name spellcheckPlugin is already used for something else' }

  const array = findPluginsArray(ts, sf)
  if (!array) return { refusal: 'no `export const plugins = [...]` array was found' }

  // The array first: it sits after the imports, so their positions do not move.
  const close = array.getEnd() - 1
  const lineStart = content.lastIndexOf('\n', close) + 1
  const ownLine = !content.slice(lineStart, close).trim()
  const at = ownLine ? lineStart : close
  let code = content.slice(0, at) + `${ownLine ? '' : '\n'}${pluginCall}\n` + content.slice(at)
  const last = array.elements[array.elements.length - 1]
  if (last && !array.elements.hasTrailingComma) {
    code = code.slice(0, last.getEnd()) + ',' + code.slice(last.getEnd())
  }

  const importLine = `import { spellcheckPlugin } from '${PACKAGE_NAME}'`
  const imports = sf.statements.filter((s) => ts.isImportDeclaration(s))
  if (imports.length === 0) {
    code = `${importLine}\n${code}`
  } else {
    // After the line of the last import, so that a comment on it stays with it.
    let end = imports[imports.length - 1].getEnd()
    const newline = code.indexOf('\n', end)
    if (newline !== -1 && /^[ \t]*(\/\/.*)?\r?$/.test(code.slice(end, newline))) end = newline
    code = `${code.slice(0, end)}\n${importLine}${code.slice(end)}`
  }

  if (!isValidSource(ts, file, code) || !isInPluginsArray(ts, file, code)) {
    return { refusal: 'the edited file would not be valid' }
  }
  return { code }
}

/**
 * Parse CLI args for --collections and --language
 */
function parseArgs() {
  const args = process.argv.slice(2)
  const config = {
    collections: ['pages', 'posts'],
    language: 'fr',
  }

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--collections' && args[i + 1]) {
      config.collections = args[++i].split(',').map(s => s.trim())
    }
    if (args[i] === '--language' && args[i + 1]) {
      config.language = args[++i].trim()
    }
  }

  return config
}

// ── Main ──────────────────────────────────────────────

function main() {
  const projectDir = process.env.INIT_CWD || process.cwd()
  const srcDir = path.join(projectDir, 'src')
  const pm = detectPackageManager(projectDir)
  const config = parseArgs()

  console.log('')
  console.log(`  \x1b[36m${PACKAGE_NAME}\x1b[0m — Install`)
  console.log('  ─────────────────────────────────────────────')
  console.log(`  Project: \x1b[33m${projectDir}\x1b[0m`)
  console.log(`  Package manager: \x1b[33m${pm}\x1b[0m`)
  console.log(`  Collections: \x1b[33m${config.collections.join(', ')}\x1b[0m`)
  console.log(`  Language: \x1b[33m${config.language}\x1b[0m`)
  console.log('')

  // ── Step 1: Find plugins file ──
  console.log('  \x1b[36m[1/3]\x1b[0m Finding plugins configuration...')

  const stop = (reason) => {
    console.log(`  \x1b[33m⚠\x1b[0m  ${reason}. No file was changed.`)
    console.log('  \x1b[33m⚠\x1b[0m  Add the plugin to your Payload config yourself:')
    console.log('')
    console.log(`  \x1b[90mimport { spellcheckPlugin } from '${PACKAGE_NAME}'\x1b[0m`)
    console.log(`  \x1b[90mspellcheckPlugin({ collections: ${JSON.stringify(config.collections)}, language: ${JSON.stringify(config.language)} })\x1b[0m`)
    console.log('')
    console.log('  \x1b[90mThen run: payload generate:importmap\x1b[0m')
    console.log('')
    console.log('  \x1b[33m✗ Install not done.\x1b[0m')
    console.log('')
    process.exitCode = 1
  }

  const pluginsFile = findPluginsFile(srcDir)
  if (!pluginsFile) return stop('No plugins file found in src/')

  const relPath = path.relative(projectDir, pluginsFile)
  console.log(`  \x1b[32m✓\x1b[0m  Found: ${relPath}`)

  const ts = loadTypeScript(projectDir)
  if (!ts) return stop('TypeScript is not installed in this project, so the file cannot be edited safely')

  const quote = (value) => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
  const pluginCall = `  spellcheckPlugin({
    collections: [${config.collections.map(quote).join(', ')}],
    language: ${quote(config.language)},
    checkOnSave: true,
    addSidebarField: true,
    addDashboardView: true,
    // Do NOT add spelling rules/categories here (FR_SPELLING_RULE, TYPOS,
    // MORFOLOGIK_*): they carry the misspellings this plugin exists to report.
    // Use customDictionary for legitimate proper nouns instead.
    customDictionary: ['Next.js', 'Payload', 'TypeScript', 'SEO'],
  }),`

  const plan = planInstall(ts, pluginsFile, fs.readFileSync(pluginsFile, 'utf-8'), pluginCall)
  if (plan.refusal) return stop(`${relPath}: ${plan.refusal}`)

  if (plan.present) {
    console.log(`  \x1b[32m✓\x1b[0m  Plugin already configured — skipping.`)
  } else {
    fs.writeFileSync(pluginsFile, plan.code, 'utf-8')
    // Announced only once the file on disk is seen to hold the import and the call.
    if (!isInPluginsArray(ts, pluginsFile, fs.readFileSync(pluginsFile, 'utf-8'))) {
      console.log(`  \x1b[33m✗ ${relPath} does not hold the plugin after writing. Check it.\x1b[0m`)
      process.exitCode = 1
      return
    }
    console.log(`  \x1b[32m✓\x1b[0m  Plugin added to ${relPath}`)
  }

  console.log('')

  // ── Step 2: Regenerate importmap ──
  console.log('  \x1b[36m[2/3]\x1b[0m Regenerating importmap...')
  const importmapCmd = pm === 'npm' ? 'npx payload' : `${pm} payload`
  if (!run(`${importmapCmd} generate:importmap`, projectDir)) {
    console.log('')
    console.log('  \x1b[33m✗ The plugin is configured, but the import map was not regenerated.\x1b[0m')
    console.log(`  Run it before starting the admin: \x1b[90m${importmapCmd} generate:importmap\x1b[0m`)
    console.log('')
    process.exitCode = 1
    return
  }

  console.log('')

  // ── Step 3: Summary ──
  console.log('  \x1b[36m[3/3]\x1b[0m What to expect...')
  console.log('  \x1b[32m✓\x1b[0m  Collection \x1b[33mspellcheck-results\x1b[0m will be auto-created on first boot')
  console.log('  \x1b[32m✓\x1b[0m  Endpoints registered: /api/spellcheck/validate, /api/spellcheck/fix, /api/spellcheck/bulk')
  console.log('  \x1b[32m✓\x1b[0m  Sidebar field added to editor')
  console.log('  \x1b[32m✓\x1b[0m  Dashboard view at /admin/spellcheck')

  console.log('')
  console.log('  \x1b[32m✓ Install complete!\x1b[0m')
  console.log('')
  console.log('  \x1b[36mNext steps:\x1b[0m')
  console.log('  1. Start your dev server to create the DB table')
  console.log('  2. Visit /admin/spellcheck to scan your content')
  console.log('  3. (Optional) Add "Correcteur" to your admin nav')
  console.log('')
  console.log('  \x1b[36mTo uninstall:\x1b[0m npx spellcheck-uninstall')
  console.log('')
}

main()
