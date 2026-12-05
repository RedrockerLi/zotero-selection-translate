import type { SelectionAnalyzer } from '../../foundation/interfaces'
import type { ClassificationResult } from '../../foundation/types'

/** 单词判定可剥离的首尾标点（含全角形式）。 */
const EDGE_PUNCTUATION: ReadonlySet<string> = new Set([
  ',', '.', ';', ':', '?', '!',
  '，', '。', '；', '：', '？', '！',
])

/** 可成对剥离的括号。 */
const BRACKET_PAIRS: ReadonlyMap<string, string> = new Map([
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
  ['（', '）'],
  ['【', '】'],
  ['〔', '〕'],
  ['〈', '〉'],
  ['《', '》'],
])

/**
 * 首尾成对引号：开头字符 → 允许的结尾字符。
 * 弯撇号 ’ 已提前转为直撇号，因此 ‘ 的结尾为 '。
 */
const QUOTE_PAIRS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['"', new Set(['"'])],
  ["'", new Set(["'"])],
  ['“', new Set(['”'])],
  ['‘', new Set(["'"])],
  ['„', new Set(['“', '”'])],
  ['‚', new Set(['‘', "'"])],
  ['«', new Set(['»'])],
  ['»', new Set(['«'])],
  ['‹', new Set(['›'])],
  ['›', new Set(['‹'])],
  ['「', new Set(['」'])],
  ['『', new Set(['』'])],
  ['＂', new Set(['＂'])],
  ['〝', new Set(['〞', '〟'])],
])

/** 单词判定：仅 ASCII 字母，允许内部撇号与连字符。 */
const WORD_PATTERN = /^[A-Za-z]+(?:['\-][A-Za-z]+)*$/

/** Unicode 字母、数字（含 CJK）均视为可翻译内容。 */
const TRANSLATABLE_PATTERN = /[\p{L}\p{N}]/u

/**
 * 判断选区文本是否可翻译：trim 后非空且至少包含一个 Unicode 字母或数字。
 * 纯空白、纯标点、纯符号均不可翻译。
 */
export function isTranslatable(text: string): boolean {
  return TRANSLATABLE_PATTERN.test(text.trim())
}

/**
 * 生成单词判定用的规范化文本：
 * trim；将弯撇号 ’ 转为 '；重复剥离首尾成对引号/括号与首尾标点。
 */
function normalizeWordCandidate(trimmed: string): string {
  let value = trimmed.replace(/’/g, "'")

  for (;;) {
    const before = value
    value = value.trim()

    if (value.length >= 2) {
      const first = value[0]
      const last = value[value.length - 1]
      const isBracketPair = BRACKET_PAIRS.get(first) === last
      const isQuotePair = QUOTE_PAIRS.get(first)?.has(last) ?? false
      if (isBracketPair || isQuotePair) {
        value = value.slice(1, -1)
        continue
      }
    }

    let start = 0
    let end = value.length
    while (start < end && EDGE_PUNCTUATION.has(value[start])) start += 1
    while (end > start && EDGE_PUNCTUATION.has(value[end - 1])) end -= 1
    value = value.slice(start, end)

    if (value === before) break
  }

  return value
}

/**
 * 分析选区文本：
 * - 不可翻译返回 empty；
 * - 规范化后匹配单词模式返回 word；
 * - 其余返回 sentence，text 始终为 trim 后的原选区文本。
 */
export function analyze(text: string): ClassificationResult {
  const trimmed = text.trim()
  if (!isTranslatable(trimmed)) {
    return { kind: 'empty', text: '' }
  }

  const normalized = normalizeWordCandidate(trimmed)
  if (WORD_PATTERN.test(normalized)) {
    return {
      kind: 'word',
      text: normalized,
      word: normalized,
      displayWord: trimmed,
    }
  }

  return { kind: 'sentence', text: trimmed }
}

/** 创建选区分析器。 */
export function createSelectionAnalyzer(): SelectionAnalyzer {
  return { isTranslatable, analyze }
}
