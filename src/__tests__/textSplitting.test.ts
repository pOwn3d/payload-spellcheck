import { describe, expect, it } from 'vitest'
import { filterFalsePositives } from '../engine/filters.js'
import { analyzeReadability } from '../engine/readability.js'
import type { SpellCheckIssue } from '../types.js'

describe('sentence splitting', () => {
  const count = (text: string) => analyzeReadability(text, 'fr').sentenceCount

  it('ends a sentence only where whitespace or the end follows the punctuation', () => {
    expect(count('La version 3.5 est là! Vraiment?! Oui... Bien sûr.')).toBe(4)
    expect(count('Un titre\n\nUn texte sans point')).toBe(2)
    expect(count('Voir le site example.com pour la suite')).toBe(1)
  })

  it('stays fast on a long run of punctuation', () => {
    const start = performance.now()
    count(`Un deux trois ${'!'.repeat(100_000)}x`)

    expect(performance.now() - start).toBeLessThan(1000)
  })
})

describe('number filter', () => {
  const issue = (original: string) =>
    ({
      ruleId: 'X',
      category: 'GRAMMAR',
      message: '',
      context: '',
      offset: 0,
      length: original.length,
      original,
      replacements: [],
    }) as unknown as SpellCheckIssue

  it('skips numbers and nothing that merely starts like one', async () => {
    expect(await filterFalsePositives([issue('1.250,50')], {})).toHaveLength(0)
    expect(await filterFalsePositives([issue('12 chose')], {})).toHaveLength(1)
  })

  it('stays fast on a long number followed by something else', async () => {
    const start = performance.now()
    await filterFalsePositives([issue(`9${'0'.repeat(100_000)}!`)], {})

    expect(performance.now() - start).toBeLessThan(1000)
  })
})
