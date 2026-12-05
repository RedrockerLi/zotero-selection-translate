import type { LanguageDetection, LanguageDetector } from '../../foundation/interfaces'
import type { Branch, DetectedLanguage, TargetLanguage } from '../../foundation/types'
import { clamp } from '../../foundation/util'
import {
  CYRILLIC_RE,
  HAN_RE,
  HANGUL_RE,
  HIRAGANA_RE,
  KATAKANA_RE,
  LATIN_DIACRITICS,
  LATIN_LANGUAGES,
  LATIN_RE,
  LETTER_RE,
  NON_RUSSIAN_CYRILLIC,
  SIMPLIFIED_ONLY,
  TRADITIONAL_ONLY,
  type LatinLanguage,
} from './scripts'
import { LATIN_STOPWORDS } from './stopwords'

/** 拉丁词元：拉丁字母加上组合附加符号；模块内使用，避免导出全局正则。 */
const LATIN_TOKEN_RE = /[\p{Script=Latin}\p{M}]+/gu

interface ScriptCounts {
  han: number
  hiragana: number
  katakana: number
  hangul: number
  cyrillic: number
  latin: number
  other: number
}

/** 拉丁语种打分的阈值；少于 4 个 token 时要求更明确的证据。 */
const SHORT_TOKEN_LIMIT = 4
const MIN_SCORE = 0.15
const MIN_LEAD = 0.2
const SHORT_MIN_SCORE = 0.5
const SHORT_MIN_LEAD = 0.5

/** 变音符号最多贡献的分数，避免单个带符号的短词直接定语种。 */
const MAX_DIACRITIC_BONUS = 0.4

function emptyScriptCounts(): ScriptCounts {
  return {
    han: 0,
    hiragana: 0,
    katakana: 0,
    hangul: 0,
    cyrillic: 0,
    latin: 0,
    other: 0,
  }
}

/** 字母总数由各脚本桶求和，其他文字同样计入分母。 */
function scriptTotal(counts: ScriptCounts): number {
  return counts.han +
    counts.hiragana +
    counts.katakana +
    counts.hangul +
    counts.cyrillic +
    counts.latin +
    counts.other
}

/**
 * 按 Unicode script 统计字母数。
 *
 * 数字、标点、空白、符号以及组合附加符号不计入分母。
 */
function countScripts(text: string): ScriptCounts {
  const counts = emptyScriptCounts()
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    // ASCII 快路径：拉丁文本（常规英文选区）无需正则判定。
    if (code <= 0x7f) {
      if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) {
        counts.latin += 1
      }
      continue
    }
    if (!LETTER_RE.test(char)) continue
    if (HAN_RE.test(char)) counts.han += 1
    else if (HIRAGANA_RE.test(char)) counts.hiragana += 1
    else if (KATAKANA_RE.test(char)) counts.katakana += 1
    else if (HANGUL_RE.test(char)) counts.hangul += 1
    else if (CYRILLIC_RE.test(char)) counts.cyrillic += 1
    else if (LATIN_RE.test(char)) counts.latin += 1
    else counts.other += 1
  }
  return counts
}

function ratio(part: number, total: number): number {
  return total > 0 ? part / total : 0
}

function unknown(): LanguageDetection {
  return { code: 'unknown', confidence: 0 }
}

/**
 * 中文简繁判定：仅命中一类特征字才给出具体变体，其余一律返回有歧义的 zh。
 */
function detectChineseVariant(text: string): DetectedLanguage {
  let simplified = 0
  let traditional = 0
  for (const char of text) {
    if (SIMPLIFIED_ONLY.has(char)) simplified += 1
    else if (TRADITIONAL_ONLY.has(char)) traditional += 1
  }
  if (simplified > 0 && traditional === 0) return 'zh-Hans'
  if (traditional > 0 && simplified === 0) return 'zh-Hant'
  return 'zh'
}

function hasNonRussianCyrillic(text: string): boolean {
  for (const char of text) {
    if (NON_RUSSIAN_CYRILLIC.has(char)) return true
  }
  return false
}

/** 提取拉丁词元；只保留至少含一个拉丁字母的片段。 */
function tokenizeLatin(text: string): string[] {
  const matches = text.match(LATIN_TOKEN_RE) ?? []
  return matches.filter((token) => LATIN_RE.test(token))
}

function countStopwordHits(tokens: readonly string[], stopwords: ReadonlySet<string>): number {
  let hits = 0
  for (const token of tokens) {
    if (stopwords.has(token)) hits += 1
  }
  return hits
}

function countDiacritics(text: string, diacritics: ReadonlySet<string>): number {
  let count = 0
  for (const char of text) {
    if (diacritics.has(char)) count += 1
  }
  return count
}

interface LatinScore {
  code: LatinLanguage
  score: number
  /** 停用词命中数；变音符号只是辅助证据，不能单独支撑判定。 */
  hits: number
}

/**
 * 单个拉丁语种得分：停用词命中率 + 变音符号密度奖励。
 *
 * 分数只用于排序与阈值判断，不要求是概率。
 */
function scoreLatinLanguage(
  code: LatinLanguage,
  tokens: readonly string[],
  text: string,
): LatinScore {
  const hits = countStopwordHits(tokens, LATIN_STOPWORDS[code])
  const hitRate = ratio(hits, tokens.length)
  const diacriticCount = countDiacritics(text, LATIN_DIACRITICS[code])
  const diacriticDensity = ratio(diacriticCount, Math.max(tokens.length, 1))
  const bonus = Math.min(MAX_DIACRITIC_BONUS, diacriticDensity * 0.8)
  return { code, score: hitRate + bonus, hits }
}

function detectLatin(text: string): LanguageDetection {
  const lowered = text.toLowerCase()
  const tokens = tokenizeLatin(lowered)
  if (tokens.length === 0) return unknown()

  // 至少命中一个停用词才具备参评资格；只有变音符号的文本按不确定处理。
  const scored = LATIN_LANGUAGES
    .map((code) => scoreLatinLanguage(code, tokens, lowered))
    .filter((entry) => entry.hits > 0)
  if (scored.length === 0) return unknown()
  scored.sort((left, right) => right.score - left.score)

  const best = scored[0]
  const secondScore = scored[1]?.score ?? 0
  const isShort = tokens.length < SHORT_TOKEN_LIMIT
  const minScore = isShort ? SHORT_MIN_SCORE : MIN_SCORE
  const minLead = isShort ? SHORT_MIN_LEAD : MIN_LEAD
  if (best.score < minScore) return unknown()

  // best.score 已达到 minScore（> 0），不存在除零。
  const lead = (best.score - secondScore) / best.score
  if (lead < minLead) return unknown()

  return { code: best.code, confidence: clamp(best.score, 0, 1) }
}

/**
 * 本地语言检测。
 *
 * 只用于同语种判断，不改变发送给 AI 的文本或目标语言。
 */
export function detectLanguage(text: string): LanguageDetection {
  // NFC 让分解形式的变音符号并入基本字母，保持脚本统计与词元提取稳定。
  const normalized = text.normalize('NFC')
  const counts = countScripts(normalized)
  const total = scriptTotal(counts)
  if (total === 0) return unknown()

  const kanaCount = counts.hiragana + counts.katakana
  if (kanaCount > 0) {
    // 任何假名都视为日语，即便汉字占多数（规则优先于 Han 判定）。
    const kanaRatio = ratio(kanaCount, total)
    return { code: 'ja', confidence: clamp(0.8 + kanaRatio * 0.2, 0, 1) }
  }

  const hangulRatio = ratio(counts.hangul, total)
  if (hangulRatio >= 0.6) {
    return { code: 'ko', confidence: hangulRatio }
  }

  const cyrillicRatio = ratio(counts.cyrillic, total)
  if (cyrillicRatio >= 0.8) {
    return hasNonRussianCyrillic(normalized) ? unknown() : { code: 'ru', confidence: cyrillicRatio }
  }

  const hanRatio = ratio(counts.han, total)
  if (hanRatio >= 0.6) {
    const code = detectChineseVariant(normalized)
    // 简繁混合/无特征时降低置信度，提示这是有歧义的 zh。
    const confidence = code === 'zh' ? hanRatio * 0.5 : hanRatio
    return { code, confidence }
  }

  const latinRatio = ratio(counts.latin, total)
  if (latinRatio >= 0.6) {
    return detectLatin(normalized)
  }

  return unknown()
}

class LocalLanguageDetector implements LanguageDetector {
  /**
   * 单词分支的源语言固定为英文（上游正则已限定 ASCII 英文单词）；
   * 句子分支才使用本地检测结果。
   */
  isSameLanguage(text: string, branch: Branch, target: TargetLanguage): boolean {
    if (branch === 'word') return target === 'en'
    return detectLanguage(text).code === target
  }

  detect(text: string): LanguageDetection {
    return detectLanguage(text)
  }
}

export function createLanguageDetector(): LanguageDetector {
  return new LocalLanguageDetector()
}
