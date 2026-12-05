import { describe, expect, it } from 'vitest'
import type { Branch, DetectedLanguage, TargetLanguage } from '../../../src/foundation/types'
import { createLanguageDetector } from '../../../src/units/language'

interface LanguageCase {
  name: string
  text: string
  expected: DetectedLanguage
  branch: Branch
  target: TargetLanguage
  same: boolean
}

/**
 * 覆盖 TECHNICAL 8 全部规则的单元级 e2e 表。
 *
 * 每行同时断言 detect 的代码与 isSameLanguage 的结果。
 */
const CASES: readonly LanguageCase[] = [
  // 规则 1：出现 Kana → ja。
  {
    name: '日语：平假名与片假名',
    text: 'これは日本語のテストです。',
    expected: 'ja',
    branch: 'sentence',
    target: 'ja',
    same: true,
  },
  {
    name: '日语：假名优先于汉字',
    text: '漢字漢字漢字カナ',
    expected: 'ja',
    branch: 'sentence',
    target: 'zh-Hans',
    same: false,
  },
  // 规则 2：Hangul ≥60% → ko。
  {
    name: '韩语：Hangul 恰好 60%',
    text: '한국어테스트abcd',
    expected: 'ko',
    branch: 'sentence',
    target: 'ko',
    same: true,
  },
  {
    name: '韩语：Hangul 不足 60% 视为 unknown',
    text: '한국어테스트abcde',
    expected: 'unknown',
    branch: 'sentence',
    target: 'ko',
    same: false,
  },
  // 规则 3：Cyrillic ≥80% 且无特征字母 → ru，否则 unknown。
  {
    name: '俄语：Cyrillic 恰好 80%',
    text: 'Это тестыab',
    expected: 'ru',
    branch: 'sentence',
    target: 'ru',
    same: true,
  },
  {
    name: '俄语：Cyrillic 不足 80% 视为 unknown',
    text: 'Это тест abcde',
    expected: 'unknown',
    branch: 'sentence',
    target: 'ru',
    same: false,
  },
  {
    name: '俄语：乌克兰特征字母 → unknown',
    text: 'Це їхній тест українською',
    expected: 'unknown',
    branch: 'sentence',
    target: 'ru',
    same: false,
  },
  {
    name: '俄语：白俄罗斯特征字母 → unknown',
    text: 'Гэта ўсё',
    expected: 'unknown',
    branch: 'sentence',
    target: 'ru',
    same: false,
  },
  // 规则 4：Han ≥60% 且无 Kana → 中文简繁判定。
  {
    name: '中文：仅简体特征字 → zh-Hans',
    text: '这是一个用于测试的中文句子。',
    expected: 'zh-Hans',
    branch: 'sentence',
    target: 'zh-Hans',
    same: true,
  },
  {
    name: '中文：简体结果不等于 zh-Hant',
    text: '这是一个用于测试的中文句子。',
    expected: 'zh-Hans',
    branch: 'sentence',
    target: 'zh-Hant',
    same: false,
  },
  {
    name: '中文：仅繁体特征字 → zh-Hant',
    text: '這是一個用於測試的中文句子。',
    expected: 'zh-Hant',
    branch: 'sentence',
    target: 'zh-Hant',
    same: true,
  },
  {
    name: '中文：简繁混合 → zh（ambiguous）',
    text: '這個简体混合文本',
    expected: 'zh',
    branch: 'sentence',
    target: 'zh-Hans',
    same: false,
  },
  {
    name: '中文：无特征字 → zh（ambiguous）',
    text: '中文句子在此。',
    expected: 'zh',
    branch: 'sentence',
    target: 'zh-Hant',
    same: false,
  },
  {
    name: '中文：Han 占比恰好 60%',
    text: '中文句ab',
    expected: 'zh',
    branch: 'sentence',
    target: 'zh-Hans',
    same: false,
  },
  // 规则 5：Latin ≥60% → en/fr/de/es 打分。
  {
    name: '英文：停用词与领先优势满足阈值',
    text: 'The quick brown fox jumps over the lazy dog.',
    expected: 'en',
    branch: 'sentence',
    target: 'en',
    same: true,
  },
  {
    name: '英文：不等于其他拉丁目标语言',
    text: 'The quick brown fox jumps over the lazy dog.',
    expected: 'en',
    branch: 'sentence',
    target: 'de',
    same: false,
  },
  {
    name: '法文：停用词命中',
    text: 'Le chat est sur la table avec les livres.',
    expected: 'fr',
    branch: 'sentence',
    target: 'fr',
    same: true,
  },
  {
    name: '德文：停用词与 ß 变音符号',
    text: 'Der Hund ist auf der Straße und spielt.',
    expected: 'de',
    branch: 'sentence',
    target: 'de',
    same: true,
  },
  {
    name: '西班牙文：停用词与重音符号',
    text: 'El gato está sobre la mesa y duerme.',
    expected: 'es',
    branch: 'sentence',
    target: 'es',
    same: true,
  },
  {
    name: '拉丁文：低于 15% 阈值 → unknown',
    text: 'the alpha bravo charlie delta echo foxtrot',
    expected: 'unknown',
    branch: 'sentence',
    target: 'en',
    same: false,
  },
  {
    name: '拉丁文：少于 4 token 的弱证据 → unknown',
    text: 'bonjour monde',
    expected: 'unknown',
    branch: 'sentence',
    target: 'fr',
    same: false,
  },
  // 规则 6：其他情况 → unknown。
  {
    name: '其他文字：希腊文 → unknown',
    text: 'Καλημέρα κόσμε',
    expected: 'unknown',
    branch: 'sentence',
    target: 'en',
    same: false,
  },
  {
    name: '纯数字与标点 → unknown',
    text: '12345 !? ...',
    expected: 'unknown',
    branch: 'sentence',
    target: 'en',
    same: false,
  },
  {
    name: '空串 → unknown',
    text: '',
    expected: 'unknown',
    branch: 'sentence',
    target: 'zh-Hans',
    same: false,
  },
  // 单词分支：源语言固定 en，与文本内容无关。
  {
    name: 'word 分支：目标 en 恒相等',
    text: 'bonjour',
    expected: 'unknown',
    branch: 'word',
    target: 'en',
    same: true,
  },
  {
    name: 'word 分支：目标非 en 不相等',
    text: 'bonjour',
    expected: 'unknown',
    branch: 'word',
    target: 'fr',
    same: false,
  },
]

describe('language detector 单元级 e2e', () => {
  const detector = createLanguageDetector()

  it.each(CASES)('$name', ({ text, expected, branch, target, same }) => {
    const detection = detector.detect(text)
    expect(detection.code).toBe(expected)
    expect(detection.confidence).toBeGreaterThanOrEqual(0)
    expect(detection.confidence).toBeLessThanOrEqual(1)
    expect(detector.isSameLanguage(text, branch, target)).toBe(same)
  })
})
