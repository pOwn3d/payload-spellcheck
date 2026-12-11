/**
 * Regression tests for the published contract in package.json.
 *
 * The peer range used to be `payload: ^3.0.0`, which let a consumer satisfy the
 * plugin with a Payload older than 3.79.1 — the first release free of the
 * pre-authentication account takeover GHSA-hp5w-3hxx-vmwf (and of an SQL
 * injection). The plugin runs its dashboard on Payload's own `initPageResult`
 * and writes documents through the Local API, so a vulnerable core is a
 * vulnerable plugin: the floor belongs in the peer range, where the package
 * manager can enforce it, not in the README.
 *
 * The range was also plainly false: `AdminViewServerProps` (src/views) does not
 * exist in Payload < 3.2x, and the `req` prop the dashboard passes to
 * `DefaultTemplate` only appears in @payloadcms/next >= 3.44.
 *
 * The floor has since moved to 3.90.0: every Payload advisory published as high
 * or critical on 2026-12-11 is fixed there and nowhere below.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf-8')) as {
  peerDependencies: Record<string, string>
  peerDependenciesMeta: Record<string, { optional?: boolean }>
  engines: { node: string }
  exports: Record<string, Record<string, unknown>>
}

/** Lowest version a `^x.y.z` range accepts, as a comparable tuple. */
function caretFloor(range: string): [number, number, number] {
  const match = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range)
  if (!match) throw new Error(`Not a simple caret range: ${range}`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function gte(a: [number, number, number], b: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i]
  }
  return true
}

/** The first Payload release without a known high or critical advisory. */
const SECURITY_FLOOR: [number, number, number] = [3, 90, 0]

const PAYLOAD_PEERS = ['payload', '@payloadcms/next', '@payloadcms/ui']

describe('peer dependency ranges', () => {
  for (const name of PAYLOAD_PEERS) {
    it(`${name} cannot resolve to a Payload older than 3.90.0`, () => {
      const range = pkg.peerDependencies[name]
      expect(range, `${name} must stay a declared peer`).toBeTruthy()

      const floor = caretFloor(range)
      expect(
        gte(floor, SECURITY_FLOOR),
        `${name} is declared as ${range}, which allows a core older than 3.90.0`,
      ).toBe(true)

      // A caret range on a 3.x floor already excludes 4.x; assert the major so
      // that widening it back to `>=3` or `*` fails here rather than in the wild.
      expect(floor[0]).toBe(3)
    })
  }

  it('asks for the React that @payloadcms/ui asks for, as an optional peer', () => {
    // React 18 was announced here while @payloadcms/ui already required 19.
    expect(pkg.peerDependencies.react).toBe('^19.0.1 || ^19.1.2 || ^19.2.1')
    expect(pkg.peerDependenciesMeta.react?.optional).toBe(true)
  })

  it('declares next, which the dashboard view imports, as an optional peer', () => {
    expect(pkg.peerDependencies.next).toBeTruthy()
    expect(pkg.peerDependenciesMeta.next?.optional).toBe(true)
    // On Next 16, nothing below the first release without a high advisory.
    expect(pkg.peerDependencies.next).toContain('>=16.4.1 <17.0.0')
  })

  it('does not announce a Node that Payload and Next refuse', () => {
    expect(pkg.engines.node).toBe('>=20.9.0')
  })
})

describe('entries that load the admin UI', () => {
  // They import @payloadcms/ui and @payloadcms/next, which are ESM only, and the
  // CommonJS build of ./client required ES modules it had emitted itself.
  it.each(['./client', './views'])('%s has no CommonJS build of its own', (entry) => {
    expect(pkg.exports[entry]).toEqual({
      types: `./dist/${entry.slice(2)}.d.ts`,
      default: `./dist/${entry.slice(2)}.js`,
    })
  })
})

describe('publication', () => {
  it('only starts from a version tag', () => {
    const workflow = readFileSync(join(packageRoot, '.github/workflows/publish.yml'), 'utf-8')
    const triggers = workflow.slice(workflow.indexOf('\non:'), workflow.indexOf('\njobs:'))

    expect(triggers.trim()).toBe("on:\n  push:\n    tags:\n      - 'v*'")
  })
})

describe('lockfile', () => {
  it('records the same peer specifiers as package.json', () => {
    // `autoInstallPeers` writes the peer ranges into the importers block, so a
    // peer bump that skips `pnpm install` makes CI's
    // `pnpm install --frozen-lockfile` fail with ERR_PNPM_OUTDATED_LOCKFILE.
    const lock = readFileSync(join(packageRoot, 'pnpm-lock.yaml'), 'utf-8')
    const importers = lock.slice(lock.indexOf('importers:'), lock.indexOf('\npackages:'))

    for (const name of [...PAYLOAD_PEERS, 'next', 'react']) {
      const key = name.startsWith('@') ? `'${name}':` : `${name}:`
      const entry = importers.indexOf(`      ${key}\n`)
      expect(entry, `${name} missing from the lockfile importers block`).toBeGreaterThan(-1)

      // A range with spaces is quoted in the YAML.
      const specifier = /specifier: (.+)/.exec(importers.slice(entry))?.[1].replace(/^'(.*)'$/, '$1')
      expect(specifier, `lockfile specifier for ${name}`).toBe(pkg.peerDependencies[name])
    }
  })
})
