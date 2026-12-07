/**
 * 句子切分与标记。
 *
 * 优先使用 Intl.Segmenter 的 sentence granularity；不可用或抛错时，
 * 使用针对英文缩写、数字小数、闭合引号、省略号和直接引语的标点回退规则。
 */

import { CONTEXT } from '../../foundation/constants'

export const CONTEXT_WINDOW_RADIUS = CONTEXT.windowRadius
/** 返回的句子（含 `[word]` 两个方括号）的最大长度。 */
export const MAX_CONTEXT_SENTENCE_LENGTH = 600
export const CONTEXT_TRUNCATE_RADIUS = 300

/** 标记插入的 `[` 与 `]`。 */
const MARKER_LENGTH = 2
const RAW_SENTENCE_BUDGET = MAX_CONTEXT_SENTENCE_LENGTH - MARKER_LENGTH

export interface SentencePart {
  segment: string
  index: number
}

export interface SentenceSegmenterLike {
  segment(input: string): Iterable<SentencePart>
}

export interface SentenceRange {
  start: number
  end: number
}

export interface MarkedSentence {
  sentence: string
  /** `[word]` 内单词首字符在 sentence 中的下标（不含 `[`）。 */
  wordStart: number
  /** `[word]` 内单词末尾之后的下标（不含 `]`）。 */
  wordEnd: number
}

type IntlSegmenterConstructor = new (
  locales?: string | string[],
  options?: { granularity: 'sentence' },
) => SentenceSegmenterLike

interface IntlWithSegmenter {
  Segmenter?: IntlSegmenterConstructor
  getCanonicalLocales?: (locales: string) => string[]
}

/** 英文常见缩写，后接句点时不应分句。 */
const ABBREVIATION_PATTERN =
  /(?:\b(?:dr|mr|mrs|ms|prof|sr|jr|st|mt|vs|etc|fig|figs|no|nos|vol|vols|pp|cf|al|inc|ltd|co|corp|dept|univ|approx|est|min|max|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.)$/i

/** 逐字母缩写（U.S.、J. K.）、学位缩写（Ph.D./M.S.）与 e.g./i.e.。 */
const INITIALISM_PATTERN =
  /(?:\b(?:[A-Za-z]\.){2,}|\b(?:Ph|M|B|D|Ed)\.D\.|\b(?:M|B)\.S\.|(?:^|\s)[A-Za-z]\.)$/i
const E_G_I_E_PATTERN = /\b(?:e\.g|i\.e)\.$/i

/** 直接引语后的报告语，问号/感叹号不应在此分句。 */
const REPORTED_SPEECH_PATTERN =
  /^\s+(?:he|she|they|we|i|it)\s+(?:said|asked|shouted|whispered|replied|cried|yelled|exclaimed)\b/i

/** 英文句子终止符及其后的闭合引号/括号；另含 CJK 终止符。 */
const TERMINATOR_PATTERN = /(?:[.!?]+|…+|。|！|？)["'”’»)\]]*/g

function isAsciiWhitespace(char: string | undefined): boolean {
  return !!char && /\s/.test(char)
}

function nextNonWhitespace(text: string, from: number): { index: number; char: string | undefined } {
  let index = from
  while (index < text.length && isAsciiWhitespace(text[index])) index += 1
  return { index, char: text[index] }
}

function previousNonWhitespace(text: string, from: number): string | undefined {
  let index = from
  while (index >= 0 && isAsciiWhitespace(text[index])) index -= 1
  return index >= 0 ? text[index] : undefined
}

function hasCjkTerminator(punctuation: string): boolean {
  return /[。！？]/.test(punctuation)
}

function isLowercaseLetter(char: string | undefined): boolean {
  return !!char && /\p{Ll}/u.test(char)
}

function isUppercaseLetter(char: string | undefined): boolean {
  return !!char && /\p{Lu}/u.test(char)
}

function isCjkLetter(char: string | undefined): boolean {
  return !!char && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(char)
}

function isOpeningQuoteOrBracket(char: string | undefined): boolean {
  return !!char && /["'“‘«‹「『(（\[【]/.test(char)
}

/**
 * 判断一个 terminator 是否构成合法句子结尾。
 * 规则覆盖：小数、常见缩写、逐字母缩写、URL/域名（无空格）、
 * 闭合引号、省略号后小写续写、直接引语后的报告语。
 */
function isSentenceTerminator(text: string, match: RegExpExecArray): boolean {
  const punctuation = match[0]
  const terminatorStart = match.index ?? 0
  const end = terminatorStart + punctuation.length

  // CJK 句子终止符后通常没有空格，直接视为边界。
  if (hasCjkTerminator(punctuation)) return true

  // 终止符后必须是空白或文本结束；否则是小数、域名、缩写内部点等。
  if (end < text.length && !isAsciiWhitespace(text[end])) return false

  const { char: next } = nextNonWhitespace(text, end)
  const before = text.slice(0, terminatorStart + 1)

  const hasEllipsis = punctuation.includes('…') || punctuation.startsWith('...')
  const questionOrExclamation = /[!?]/.test(punctuation)

  if (punctuation.endsWith('.') && !hasEllipsis) {
    if (ABBREVIATION_PATTERN.test(before)) return false
    if (E_G_I_E_PATTERN.test(before)) return false
    if (INITIALISM_PATTERN.test(before)) return false
    const previous = previousNonWhitespace(text, terminatorStart - 1)
    if (previous && /\d/.test(previous) && next && /\d/.test(next)) return false
  }

  const tail = text.slice(end)
  if (questionOrExclamation && REPORTED_SPEECH_PATTERN.test(tail)) return false
  if (hasEllipsis && isLowercaseLetter(next)) return false

  if (questionOrExclamation || hasEllipsis || hasCjkTerminator(punctuation)) {
    return true
  }

  // 普通句点：后接大写字母、数字、CJK、开引号/括号或文本结束时分句；
  // 后接小写字母时按缩写/续写处理，避免 English. next 之类误切。
  if (next === undefined) return true
  if (isLowercaseLetter(next)) return false
  return isUppercaseLetter(next) || /\d/.test(next) || isCjkLetter(next) || isOpeningQuoteOrBracket(next)
}

function sentenceBoundaryEnds(text: string): number[] {
  const ends = new Set<number>()
  TERMINATOR_PATTERN.lastIndex = 0
  for (;;) {
    const match = TERMINATOR_PATTERN.exec(text)
    if (!match) break
    if (isSentenceTerminator(text, match)) {
      ends.add(match.index + match[0].length)
    }
    if (match[0].length === 0) TERMINATOR_PATTERN.lastIndex += 1
  }
  return [...ends].sort((a, b) => a - b)
}

/**
 * 标点回退分句：返回包含 [wordStart, wordEnd) 的完整句子范围。
 * 找不到前/后边界时使用窗口边界。
 */
export function findSentenceRangeFallback(
  text: string,
  wordStart: number,
  wordEnd: number,
): SentenceRange | null {
  if (wordStart < 0 || wordEnd > text.length || wordStart >= wordEnd) return null

  const boundaries = sentenceBoundaryEnds(text)

  let start = 0
  for (const boundary of boundaries) {
    if (boundary <= wordStart) start = boundary
    else break
  }
  while (start < wordStart && isAsciiWhitespace(text[start])) start += 1

  let end = text.length
  for (const boundary of boundaries) {
    if (boundary >= wordEnd) {
      end = boundary
      break
    }
  }

  if (end <= start || end < wordEnd || start > wordStart) return null
  return { start, end }
}

/**
 * HTML 源码软换行、PDF textLayer 逐行文本中的换行不是句子边界。
 * 将其余空白字符替换为普通空格且保持长度不变，使 Segmenter 的 offset
 * 仍能直接用于原始窗口文本。
 */
function toSegmentationInput(text: string): string {
  return text.replace(/[\t\n\r\f\v\u0085\u2028\u2029]/g, ' ')
}

function getIntlSegmenter(locale: string | undefined): SentenceSegmenterLike | null {
  const intl = (globalThis as { Intl?: IntlWithSegmenter }).Intl
  const Segmenter = intl?.Segmenter
  if (typeof Segmenter !== 'function') return null
  for (const candidate of [locale, undefined]) {
    try {
      return new Segmenter(candidate, { granularity: 'sentence' })
    }
    catch {
      // 无效 locale 时尝试运行时默认 locale。
    }
  }
  return null
}

/**
 * 从窗口文本中取包含目标词的句子。
 * Segmenter 的结果必须同时覆盖词尾；失败或结果不可信时改用标点回退。
 */
export function locateSentence(
  text: string,
  wordStart: number,
  wordEnd: number,
  options: {
    locale?: string
    /** undefined 使用 Intl.Segmenter；null 强制使用标点回退。 */
    segmenter?: SentenceSegmenterLike | null
  },
): SentenceRange | null {
  if (wordStart < 0 || wordEnd > text.length || wordStart >= wordEnd) return null

  const segmenter = options.segmenter === undefined
    ? getIntlSegmenter(options.locale)
    : options.segmenter

  if (segmenter) {
    try {
      const segmentationInput = toSegmentationInput(text)
      for (const part of segmenter.segment(segmentationInput)) {
        if (!part || typeof part.segment !== 'string') continue
        if (!Number.isFinite(part.index)) continue
        const index = Math.trunc(part.index)
        if (index < 0 || index > text.length) continue
        const end = index + part.segment.length
        if (end > text.length) continue
        if (index <= wordStart && wordStart < end && end >= wordEnd) {
          return { start: index, end }
        }
      }
    }
    catch {
      // Segmenter 不可用或输入异常：继续走标点回退。
    }
  }

  return findSentenceRangeFallback(text, wordStart, wordEnd)
}

/** 解析文档/依赖提供的 locale，非法值返回 undefined 交给运行时默认值。 */
export function resolveLocale(doc: Document, override?: string): string | undefined {
  const documentLanguage = doc.documentElement?.getAttribute('lang')
    ?? doc.documentElement?.lang
    ?? undefined
  const navigatorLanguage = doc.defaultView?.navigator?.language
  const raw = override || documentLanguage || navigatorLanguage
  if (!raw) return undefined
  const intl = (globalThis as { Intl?: IntlWithSegmenter }).Intl
  if (typeof intl?.getCanonicalLocales === 'function') {
    try {
      const canonical = intl.getCanonicalLocales(raw)
      return canonical[0]
    }
    catch {
      return undefined
    }
  }
  return raw
}

function isWordCharacter(char: string | undefined): boolean {
  return !!char && /[\p{L}\p{N}]/u.test(char)
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

/**
 * 超长句子围绕词截断，使最终带 `[word]` 标记的句子不超过 600 字符。
 * 原始文本预算为 598 字符（600 减去两个方括号）。先尝试词前后各 300 字符；
 * 不足时向另一侧平移。截断点落在单词内部时向句内收缩到最近空白，
 * 避免切出半个词。
 */
export function truncateAroundWord(
  text: string,
  wordStart: number,
  wordEnd: number,
): { text: string; wordStart: number; wordEnd: number } | null {
  if (wordStart < 0 || wordEnd > text.length || wordStart >= wordEnd) return null

  if (text.length <= RAW_SENTENCE_BUDGET) {
    return { text, wordStart, wordEnd }
  }

  const wordLength = wordEnd - wordStart
  if (wordLength > RAW_SENTENCE_BUDGET) return null

  let start = Math.max(0, wordStart - CONTEXT_TRUNCATE_RADIUS)
  let end = Math.min(text.length, start + RAW_SENTENCE_BUDGET)
  if (end < wordEnd) {
    end = Math.min(text.length, wordEnd + CONTEXT_TRUNCATE_RADIUS)
    start = Math.max(0, end - RAW_SENTENCE_BUDGET)
  }

  // 起点落在单词内部时向后收缩到该词之后的空白。
  if (start > 0 && isWordCharacter(text[start - 1]) && isWordCharacter(text[start])) {
    let cursor = start
    while (cursor < wordStart && !isAsciiWhitespace(text[cursor])) cursor += 1
    if (cursor < wordStart) start = cursor + 1
  }

  // 终点落在单词内部时向前收缩到该词之前的空白。
  if (end < text.length && isWordCharacter(text[end - 1]) && isWordCharacter(text[end])) {
    let cursor = end - 1
    while (cursor >= wordEnd && !isAsciiWhitespace(text[cursor])) cursor -= 1
    if (cursor >= wordEnd) end = cursor
  }

  // 避免切出孤立的 UTF-16 代理项。
  if (
    start > 0
    && start < text.length
    && isLowSurrogate(text.charCodeAt(start))
    && isHighSurrogate(text.charCodeAt(start - 1))
  ) {
    start += 1
  }
  if (
    end > 0
    && end < text.length
    && isLowSurrogate(text.charCodeAt(end))
    && isHighSurrogate(text.charCodeAt(end - 1))
  ) {
    end -= 1
  }

  if (start > wordStart || end < wordEnd || end <= start) return null
  return {
    text: text.slice(start, end),
    wordStart: wordStart - start,
    wordEnd: wordEnd - start,
  }
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ')
}

/**
 * 归一化空白并用 `[word]` 标出目标词。
 * wordStart/wordEnd 指向方括号内的单词本身。
 */
export function markSentence(
  text: string,
  wordStart: number,
  wordEnd: number,
): MarkedSentence | null {
  if (wordStart < 0 || wordEnd > text.length || wordStart >= wordEnd) return null

  const rawWord = text.slice(wordStart, wordEnd)
  const word = collapseWhitespace(rawWord)
  if (!word) return null

  const prefix = collapseWhitespace(text.slice(0, wordStart)).replace(/^\s+/, '')
  const suffix = collapseWhitespace(text.slice(wordEnd)).replace(/\s+$/, '')
  const sentence = `${prefix}[${word}]${suffix}`
  const markedStart = prefix.length + 1
  return {
    sentence,
    wordStart: markedStart,
    wordEnd: markedStart + word.length,
  }
}
