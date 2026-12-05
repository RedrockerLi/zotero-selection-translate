import { describe, expect, it } from 'vitest'
import { createSelectionAnalyzer } from '../../../src/units/selection'
import { boundaryCases, sentenceSamples, specCases } from './cases'

const analyzer = createSelectionAnalyzer()

describe('isTranslatable', () => {
  it.each([...specCases, ...boundaryCases])(
    '$label',
    ({ input, translatable }) => {
      expect(analyzer.isTranslatable(input)).toBe(translatable)
    },
  )
})

describe('SPEC 5.2 单词判定示例', () => {
  it.each(specCases)('$label', ({ input, result }) => {
    expect(analyzer.analyze(input)).toEqual(result)
  })
})

describe('单词判定边界', () => {
  it.each(boundaryCases)('$label', ({ input, result }) => {
    expect(analyzer.analyze(input)).toEqual(result)
  })
})

describe('句子原文保留', () => {
  it.each(sentenceSamples)('%j 只做 trim', (input) => {
    const result = analyzer.analyze(input)
    expect(result.kind).toBe('sentence')
    expect(result.text).toBe(input.trim())
    expect(result.word).toBeUndefined()
    expect(result.displayWord).toBeUndefined()
  })

  it('句子中的弯撇号不被转换为直撇号', () => {
    const result = analyzer.analyze('It’s a sentence with don’t inside.')
    expect(result.kind).toBe('sentence')
    expect(result.text).toBe('It’s a sentence with don’t inside.')
  })
})
