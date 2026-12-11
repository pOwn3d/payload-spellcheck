import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import ts from 'typescript'

// The two CLI scripts are run as a user runs them, on a throwaway project in the
// temporary directory, with the package managers and sqlite3 replaced by stubs
// that only record how they were called.

const here = path.dirname(fileURLToPath(import.meta.url))
const INSTALL = path.resolve(here, '../../scripts/install.mjs')
const UNINSTALL = path.resolve(here, '../../scripts/uninstall.mjs')
const TYPESCRIPT = path.dirname(createRequire(import.meta.url).resolve('typescript/package.json'))
const PKG = '@consilioweb/payload-spellcheck'

const created: string[] = []
afterEach(() => {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

interface Project {
  dir: string
  read: (file: string) => string
  calls: () => string
  run: (script: string, args?: string[], env?: Record<string, string>) => { code: number | null; out: string }
}

function project(files: Record<string, string>, options: { typescript?: boolean } = {}): Project {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spellcheck-scripts-'))
  created.push(root)
  const dir = path.join(root, 'app')
  const bin = path.join(root, 'bin')
  const log = path.join(root, 'calls.log')
  fs.mkdirSync(bin, { recursive: true })
  for (const name of ['npm', 'npx', 'pnpm', 'sqlite3']) {
    fs.writeFileSync(
      path.join(bin, name),
      `#!/bin/sh\necho "${name} $*" >> "${log}"\ncase "$*" in *"$FAIL_ON"*) [ -n "$FAIL_ON" ] && exit 1;; esac\nexit 0\n`,
      { mode: 0o755 },
    )
  }
  const all = {
    'package.json': JSON.stringify({ name: 'host', dependencies: { [PKG]: '^0.18.1' } }),
    ...files,
  }
  for (const [file, content] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), content)
  }
  if (options.typescript !== false) {
    fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true })
    fs.symlinkSync(TYPESCRIPT, path.join(dir, 'node_modules', 'typescript'))
  }
  return {
    dir,
    read: (file) => fs.readFileSync(path.join(dir, file), 'utf-8'),
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf-8') : ''),
    run: (script, args = [], env = {}) => {
      const result = spawnSync(process.execPath, [script, ...args], {
        cwd: dir,
        encoding: 'utf-8',
        env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, INIT_CWD: dir, ...env },
      })
      return { code: result.status, out: `${result.stdout}${result.stderr}` }
    },
  }
}

function syntaxErrors(code: string): string[] {
  const result = ts.transpileModule(code, { fileName: 'x.ts', reportDiagnostics: true })
  return (result.diagnostics ?? []).map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' '))
}

const PLUGINS = 'src/plugins/index.ts'
const HEAD = `import { seoPlugin } from '@payloadcms/plugin-seo'\nimport type { Plugin } from 'payload'\n`

describe('spellcheck-install', () => {
  const added = (code: string) => {
    expect(syntaxErrors(code)).toEqual([])
    expect(code).toContain(`import { spellcheckPlugin } from '${PKG}'`)
    expect(code).toMatch(/spellcheckPlugin\(\{/)
  }

  it('adds the call after a last plugin that has no trailing comma', () => {
    const app = project({ [PLUGINS]: `${HEAD}\nexport const plugins: Plugin[] = [\n  seoPlugin({})\n]\n` })
    const { code, out } = app.run(INSTALL)
    added(app.read(PLUGINS))
    expect(out).toContain('Plugin added')
    expect(code).toBe(0)
  })

  it('does not put its import inside a multiline one', () => {
    const app = project({
      [PLUGINS]: `import type { Plugin } from 'payload'\nimport {\n  seoPlugin,\n} from '@payloadcms/plugin-seo'\n\nexport const plugins: Plugin[] = [\n  seoPlugin({}),\n]\n`,
    })
    app.run(INSTALL)
    added(app.read(PLUGINS))
  })

  it('adds the call to a plugins array that has no type', () => {
    const app = project({ [PLUGINS]: `import { seoPlugin } from '@payloadcms/plugin-seo'\n\nexport const plugins = [\n  seoPlugin({}),\n]\n` })
    app.run(INSTALL)
    added(app.read(PLUGINS))
  })

  it.each([
    ['no plugins array', `${HEAD}\nexport const plugins: Plugin[] = makePlugins()\n`],
    ['a syntax error', `${HEAD}\nexport const plugins: Plugin[] = [\n  seoPlugin({}) seoPlugin({})\n]\n`],
    [
      'another spellcheckPlugin already imported',
      `${HEAD}import { spellcheckPlugin } from '@consilioweb/spellcheck'\n\nexport const plugins: Plugin[] = [spellcheckPlugin()]\n`,
    ],
    ['an import that is never called', `${HEAD}import { spellcheckPlugin } from '${PKG}'\n\nexport const plugins: Plugin[] = []\n`],
  ])('refuses a file with %s and leaves it untouched', (_label, source) => {
    const app = project({ [PLUGINS]: source })
    const { code, out } = app.run(INSTALL)
    expect(app.read(PLUGINS)).toBe(source)
    expect(code).toBe(1)
    expect(out).not.toContain('Plugin added')
    expect(out).not.toContain('Install complete')
    expect(out).toContain('spellcheckPlugin({ collections: ["pages","posts"]')
    expect(app.calls()).toBe('')
  })

  it('refuses when there is no plugins file, without claiming success', () => {
    const app = project({ 'src/payload.config.ts': 'export default {}\n' })
    const { code, out } = app.run(INSTALL)
    expect(code).toBe(1)
    expect(out).not.toContain('Install complete')
  })

  it('writes nothing when the project has no TypeScript to read the file with', () => {
    const source = `${HEAD}\nexport const plugins: Plugin[] = [\n  seoPlugin({}),\n]\n`
    const app = project({ [PLUGINS]: source }, { typescript: false })
    const { code, out } = app.run(INSTALL)
    expect(app.read(PLUGINS)).toBe(source)
    expect(code).toBe(1)
    expect(out).toContain('TypeScript')
  })

  it('is not fooled by the package name in a comment', () => {
    const app = project({ [PLUGINS]: `${HEAD}\n// later: ${PKG}\nexport const plugins: Plugin[] = [\n  seoPlugin({}),\n]\n` })
    app.run(INSTALL)
    added(app.read(PLUGINS))
  })

  it('leaves an already configured file as it is', () => {
    const source = `${HEAD}import { spellcheckPlugin } from '${PKG}'\n\nexport const plugins: Plugin[] = [spellcheckPlugin()]\n`
    const app = project({ [PLUGINS]: source })
    const { code, out } = app.run(INSTALL)
    expect(app.read(PLUGINS)).toBe(source)
    expect(out).toContain('already configured')
    expect(code).toBe(0)
  })

  it('does not claim a complete install when the import map was not regenerated', () => {
    const app = project({ [PLUGINS]: `${HEAD}\nexport const plugins: Plugin[] = [\n  seoPlugin({}),\n]\n` })
    const { code, out } = app.run(INSTALL, [], { FAIL_ON: 'generate:importmap' })
    expect(out).toContain('Plugin added')
    expect(out).not.toContain('Install complete')
    expect(code).toBe(1)
  })
})

describe('spellcheck-install, once the file is written', () => {
  it('does not say the plugin was added when the file on disk does not hold it', () => {
    const app = project({ [PLUGINS]: `${HEAD}\nexport const plugins: Plugin[] = [\n  seoPlugin({}),\n]\n` })
    // A write that silently does nothing, as on a file another tool puts back.
    const preload = path.join(app.dir, 'lost-write.mjs')
    fs.writeFileSync(
      preload,
      `import fs from 'node:fs'\nconst write = fs.writeFileSync\nfs.writeFileSync = (file, ...rest) => (String(file).endsWith('index.ts') ? undefined : write(file, ...rest))\n`,
    )
    const { code, out } = app.run(INSTALL, [], { NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` })
    expect(out).not.toContain('Plugin added')
    expect(out).not.toContain('Install complete')
    expect(code).toBe(1)
  })

  it('keeps the comment of the last import on its own line', () => {
    const app = project({ [PLUGINS]: `import type { Plugin } from 'payload' // types only\n\nexport const plugins: Plugin[] = []\n` })
    app.run(INSTALL)
    expect(app.read(PLUGINS)).toContain(`import type { Plugin } from 'payload' // types only\nimport { spellcheckPlugin } from '${PKG}'\n`)
  })
})

const CONFIG = 'src/payload.config.ts'
const IMPORT = `import { spellcheckPlugin } from '${PKG}'\n`

describe('spellcheck-uninstall', () => {
  it('removes only its own call from a single-line plugins array', () => {
    const app = project({
      [CONFIG]: `import { buildConfig } from 'payload'\n${IMPORT}\nexport default buildConfig({\n  plugins: [seoPlugin({}), spellcheckPlugin({ collections: ['pages'] })],\n})\n`,
    })
    const { code, out } = app.run(UNINSTALL)
    expect(app.read(CONFIG)).toBe(
      `import { buildConfig } from 'payload'\n\nexport default buildConfig({\n  plugins: [seoPlugin({})],\n})\n`,
    )
    expect(out).toContain('Uninstall complete')
    expect(code).toBe(0)
    expect(app.calls()).toContain(`npm uninstall ${PKG}`)
  })

  it.each([
    ['first', '[spellcheckPlugin(), seoPlugin()]', '[seoPlugin()]'],
    ['middle', '[a(), spellcheckPlugin(), b()]', '[a(), b()]'],
    ['only', '[spellcheckPlugin()]', '[]'],
    ['twice', '[spellcheckPlugin(), spellcheckPlugin()]', '[]'],
    ['multiline', "[\n    a(),\n    spellcheckPlugin({\n      collections: ['pages'],\n    }),\n  ]", '[\n    a(),\n  ]'],
  ])('removes the call when it is %s in the array', (_label, before, after) => {
    const app = project({ [CONFIG]: `${IMPORT}export default {\n  plugins: ${before},\n}\n` })
    app.run(UNINSTALL)
    expect(app.read(CONFIG)).toBe(`export default {\n  plugins: ${after},\n}\n`)
  })

  it.each([
    ['assigned to a variable', `${IMPORT}const spell = spellcheckPlugin()\nexport default { plugins: [spell] }\n`],
    ['behind a condition', `${IMPORT}export default { plugins: [process.env.SPELL && spellcheckPlugin()] }\n`],
    ['re-exported', `export { spellcheckPlugin } from '${PKG}'\n`],
    ['loaded with import()', `export const load = () => import('${PKG}')\n`],
    ['named as a component path', `export default { admin: { components: { Nav: '${PKG}/client#SpellCheckDashboard' } } }\n`],
  ])('changes nothing at all when the plugin is %s', (_label, source) => {
    const other = `${IMPORT}export default { plugins: [spellcheckPlugin()] }\n`
    const app = project({ [CONFIG]: source, 'src/other.ts': other })
    const { code, out } = app.run(UNINSTALL)
    expect(app.read(CONFIG)).toBe(source)
    expect(app.read('src/other.ts')).toBe(other)
    expect(app.calls()).toBe('')
    expect(out).toContain('src/payload.config.ts')
    expect(out).toContain('nothing was changed')
    expect(out).not.toContain('Uninstall complete')
    expect(code).toBe(1)
  })

  it('leaves the generated import map to be regenerated', () => {
    const importMap = `import { SpellCheckField as F } from '${PKG}/client'\nexport const importMap = { '${PKG}/client#SpellCheckField': F }\n`
    const app = project({
      [CONFIG]: `${IMPORT}export default { plugins: [spellcheckPlugin()] }\n`,
      'src/app/(payload)/admin/importMap.js': importMap,
    })
    const { code } = app.run(UNINSTALL)
    expect(code).toBe(0)
    expect(app.read('src/app/(payload)/admin/importMap.js')).toBe(importMap)
    expect(app.calls()).toContain('generate:importmap')
  })

  it.each([[[]], [['--force-db']]])('never touches a database (%j)', (args) => {
    const app = project({
      [CONFIG]: `${IMPORT}export default { plugins: [spellcheckPlugin()] }\n`,
      'host.db': 'not to be touched',
      'data/$(touch pwned).db': 'not to be touched either',
    })
    const { out } = app.run(UNINSTALL, args as string[])
    expect(app.calls()).not.toContain('sqlite3')
    expect(app.read('host.db')).toBe('not to be touched')
    expect(app.read('data/$(touch pwned).db')).toBe('not to be touched either')
    expect(fs.existsSync(path.join(app.dir, 'pwned'))).toBe(false)
    expect(out).toMatch(/back up/i)
    expect(out).toContain('DELETE FROM `spellcheck_results`;')
    expect(out).toContain('DELETE FROM `spellcheck_dictionary`;')
    expect(out).toContain('DELETE FROM `payload_locked_documents_rels` WHERE `spellcheck_results_id` IS NOT NULL;')
    // Dropping them by hand on SQLite breaks the lock table: the screen says so.
    expect(out).not.toContain('DROP TABLE IF EXISTS `spellcheck_results`')
    expect(out).toContain('PRAGMA foreign_keys=OFF')
    expect(out).not.toContain('Dropped')
  })

  it.each([
    ['it has a syntax error', `${IMPORT}export default { plugins: [spellcheckPlugin() spellcheckPlugin()] }\n`, true],
    ['there is no TypeScript to read it with', `${IMPORT}export default { plugins: [spellcheckPlugin()] }\n`, false],
  ])('changes nothing when %s', (_label, source, typescript) => {
    const app = project({ [CONFIG]: source }, { typescript })
    const { code, out } = app.run(UNINSTALL)
    expect(app.read(CONFIG)).toBe(source)
    expect(app.calls()).toBe('')
    expect(out).toContain('nothing was changed')
    expect(code).toBe(1)
  })

  it('also cleans a config kept at the root of the project', () => {
    const app = project({ 'payload.config.ts': `${IMPORT}export default { plugins: [spellcheckPlugin()] }\n` })
    app.run(UNINSTALL)
    expect(app.read('payload.config.ts')).toBe('export default { plugins: [] }\n')
  })

  it('removes the nav entry that pointed at the dashboard', () => {
    const app = project({
      [CONFIG]: `${IMPORT}export const nav = [{ href: '/admin', label: 'Home' }, { href: '/admin/spellcheck', label: 'Spelling' }]\nexport default { plugins: [spellcheckPlugin()] }\n`,
    })
    app.run(UNINSTALL)
    expect(app.read(CONFIG)).toBe(`export const nav = [{ href: '/admin', label: 'Home' }]\nexport default { plugins: [] }\n`)
  })

  it('does not ask the package manager to remove what package.json does not declare', () => {
    const app = project({ 'package.json': '{"name":"host"}', [CONFIG]: 'export default {}\n' })
    const { code } = app.run(UNINSTALL, [], { FAIL_ON: 'uninstall' })
    expect(app.calls()).not.toContain('npm uninstall')
    expect(code).toBe(0)
  })

  it('does not claim success when the package could not be removed', () => {
    const app = project({ [CONFIG]: `${IMPORT}export default { plugins: [spellcheckPlugin()] }\n` })
    const { code, out } = app.run(UNINSTALL, [], { FAIL_ON: 'uninstall' })
    expect(out).not.toContain('Uninstall complete')
    expect(code).toBe(1)
  })
})
