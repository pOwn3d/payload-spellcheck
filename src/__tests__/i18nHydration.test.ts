import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Just enough of React to tell a first render from a mounted one: a server
// render runs no effect.
const react = vi.hoisted(() => ({ state: undefined as unknown, effects: [] as (() => void)[] }))
vi.mock('react', () => ({
  useState: (initial: unknown) => [react.state ?? initial, (value: unknown) => (react.state = value)],
  useEffect: (effect: () => void) => react.effects.push(effect),
  useMemo: (compute: () => unknown) => compute(),
}))

const { useSpellcheckI18n } = await import('../components/useSpellcheckI18n.js')

const render = (language: string) => {
  vi.stubGlobal('navigator', { language })
  return useSpellcheckI18n().poweredBy
}

beforeEach(() => {
  react.state = undefined
  react.effects = []
})
afterEach(() => vi.unstubAllGlobals())

describe('translations during hydration', () => {
  it('renders the same text on the server (Node says en-US) and first in a French browser', () => {
    expect(render('en-US')).toBe(render('fr-FR'))
  })

  it('follows the language of the browser once mounted', () => {
    render('en-GB')
    for (const effect of react.effects) effect()

    expect(render('en-GB')).toBe('Checked by')
  })
})
