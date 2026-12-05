import { describe, expect, it } from 'vitest'
import { createSelectionAnalyzer } from '../../../src/units/selection'
import { selectionCases, sentenceSamples } from './cases'

describe('selection analysis 单元级 e2e', () => {
  it.each(selectionCases)(
    '$label',
    ({ input, translatable, result }) => {
      // 每行使用全新实例，覆盖创建与连续调用的组合流程。
      const analyzer = createSelectionAnalyzer()

      expect(analyzer.isTranslatable(input)).toBe(translatable)
      const classification = analyzer.analyze(input)
      expect(classification).toEqual(result)

      // 分类结果再次进入分析器：单词规范化幂等，句子文本保持稳定。
      const again = analyzer.analyze(classification.text)
      if (classification.kind === 'empty') {
        expect(again.kind).toBe('empty')
      }
      else {
        expect(again.kind).toBe(classification.kind)
        expect(again.text).toBe(classification.text)
      }
    },
  )
})

describe('句子文本逐字保留（只 trim）', () => {
  it.each(sentenceSamples)('%j', (input) => {
    const analyzer = createSelectionAnalyzer()
    expect(analyzer.analyze(input)).toEqual({
      kind: 'sentence',
      text: input.trim(),
    })
  })
})
