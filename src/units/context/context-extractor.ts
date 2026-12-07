import type { ContextExtractor } from '../../foundation/interfaces'
import type { Logger } from '../../foundation/ports'
import type {
  PdfPageChar,
  PdfSelection,
  WordContext,
  WordContextReason,
} from '../../foundation/types'
import {
  collectBlockText,
  findBlockCandidates,
  isRangeStartExcluded,
  offsetForBoundary,
  type BlockText,
} from './dom-context'
import {
  CONTEXT_WINDOW_RADIUS,
  locateSentence,
  markSentence,
  resolveLocale,
  truncateAroundWord,
  type SentenceSegmenterLike,
} from './sentences'
import { locateWordInBlock, type WordLocation } from './word-position'

export interface ContextExtractorDeps {
  /** 传给 Intl.Segmenter 的 locale；缺省取文档 lang / navigator.language。 */
  locale?: string
  /** 失败诊断；只接收 reason，不接收选区文本。 */
  logger?: Pick<Logger, 'debug'>
  /** undefined 使用 Intl.Segmenter；null 强制走标点回退；也可注入测试实现。 */
  segmenter?: SentenceSegmenterLike | null
}

type DocumentLike = Document & {
  contains?: (node: Node) => boolean
  createTreeWalker?: (...args: unknown[]) => TreeWalker
}

function failure(reason: WordContextReason, deps: ContextExtractorDeps): WordContext {
  try {
    // The reason is a fixed enum and carries no selection text; the logger
    // prints only field names, so it belongs in the event name.
    deps.logger?.debug(`context-extraction-failed:${reason}`)
  }
  catch {
    // 诊断输出失败不影响软失败返回。
  }
  return { sentence: null, reason }
}

function debugEvent(deps: ContextExtractorDeps, event: string): void {
  try {
    deps.logger?.debug(event)
  }
  catch {
    // 诊断输出失败不影响软失败返回。
  }
}

function isUsableDocument(doc: Document | null | undefined): doc is Document {
  if (!doc || typeof doc !== 'object') return false
  const candidate = doc as unknown as DocumentLike
  return (
    typeof candidate.contains === 'function'
    && typeof candidate.createTreeWalker === 'function'
  )
}

function belongsToDocument(doc: Document, node: Node | null | undefined): boolean {
  if (!node) return false
  if (node === doc) return true
  try {
    if (node.ownerDocument && node.ownerDocument !== doc) return false
    return doc.contains(node)
  }
  catch {
    return false
  }
}

function isValidRange(doc: Document, range: Range | null | undefined): range is Range {
  if (!range || typeof range !== 'object') return false
  try {
    if (range.collapsed) return false
    const start = range.startContainer
    const end = range.endContainer
    if (!belongsToDocument(doc, start)) return false
    if (!belongsToDocument(doc, end)) return false
    if (!Number.isInteger(range.startOffset) || range.startOffset < 0) return false
    if (!Number.isInteger(range.endOffset) || range.endOffset < 0) return false
    return true
  }
  catch {
    return false
  }
}

function collectFirstUsableBlock(
  doc: Document,
  range: Range,
): BlockText | null {
  const candidates = findBlockCandidates(doc, range)
  for (const candidate of candidates) {
    const blockText = collectBlockText(doc, candidate)
    if (blockText.text.trim().length > 0) return blockText
  }
  return null
}

function extractContext(
  doc: Document,
  range: Range,
  word: string,
  deps: ContextExtractorDeps,
): WordContext {
  if (!isUsableDocument(doc) || !isValidRange(doc, range)) {
    return failure('range-invalid', deps)
  }

  if (isRangeStartExcluded(range)) {
    return failure('excluded', deps)
  }

  if (typeof word !== 'string' || !word.trim()) {
    return failure('not-found', deps)
  }

  const blockText = collectFirstUsableBlock(doc, range)
  if (!blockText) {
    return failure('no-block', deps)
  }

  const selectionStart = offsetForBoundary(
    blockText,
    range.startContainer,
    range.startOffset,
    'start',
  )
  if (selectionStart === null) {
    debugEvent(deps, 'context-start-unmapped')
    return failure('not-found', deps)
  }

  const mappedEnd = offsetForBoundary(
    blockText,
    range.endContainer,
    range.endOffset,
    'end',
  )
  const selectionEnd = mappedEnd !== null && mappedEnd >= selectionStart
    ? mappedEnd
    : null

  const located = locateWordInBlock(
    blockText.text,
    word,
    selectionStart,
    selectionEnd,
  )
  if (!located) {
    debugEvent(deps, 'context-word-missing')
    return failure('not-found', deps)
  }

  return buildSentenceContext(
    blockText.text,
    located,
    resolveLocale(doc, deps.locale),
    deps,
  )
}

/** 从整段文本中围绕目标词取完整句子并标记。 */
function buildSentenceContext(
  text: string,
  located: WordLocation,
  locale: string | undefined,
  deps: ContextExtractorDeps,
): WordContext {
  // 先取目标词前后各 800 字符窗口，再在窗口内找完整句子。
  const windowStart = Math.max(0, located.start - CONTEXT_WINDOW_RADIUS)
  const windowEnd = Math.min(
    text.length,
    located.start + located.length + CONTEXT_WINDOW_RADIUS,
  )
  const windowText = text.slice(windowStart, windowEnd)
  const relativeWordStart = located.start - windowStart
  const relativeWordEnd = relativeWordStart + located.length

  const sentenceRange = locateSentence(windowText, relativeWordStart, relativeWordEnd, {
    locale,
    segmenter: deps.segmenter,
  })
  if (!sentenceRange) {
    return failure('segmenter-failed', deps)
  }

  const absoluteSentenceStart = windowStart + sentenceRange.start
  const rawSentence = windowText.slice(sentenceRange.start, sentenceRange.end)
  const rawWordStart = located.start - absoluteSentenceStart
  const rawWordEnd = rawWordStart + located.length
  if (rawWordStart < 0 || rawWordEnd > rawSentence.length) {
    return failure('segmenter-failed', deps)
  }

  const truncated = truncateAroundWord(rawSentence, rawWordStart, rawWordEnd)
  if (!truncated) {
    return failure('segmenter-failed', deps)
  }

  const marked = markSentence(truncated.text, truncated.wordStart, truncated.wordEnd)
  if (!marked) {
    debugEvent(deps, 'context-mark-missing')
    return failure('not-found', deps)
  }

  return {
    sentence: marked.sentence,
    wordStart: marked.wordStart,
    wordEnd: marked.wordEnd,
  }
}

/**
 * 把 PDF 页字符表还原为文本，并记录每个字符下标对应的文本 offset。
 * 空格/换行按 Zotero 的 getTextFromChars 规则插入；不做 trim，保持 offset 一致。
 */
function buildPdfText(chars: readonly PdfPageChar[]): { text: string; offsets: number[] } {
  const parts: string[] = []
  const offsets: number[] = []
  let length = 0

  for (const char of chars) {
    offsets.push(length)
    if (char.ignorable) continue
    const value = typeof char.c === 'string' ? char.c : ''
    parts.push(value)
    length += value.length
    if (char.spaceAfter || char.lineBreakAfter) {
      parts.push(' ')
      length += 1
    }
    if (char.paragraphBreakAfter) {
      parts.push(' ')
      length += 1
    }
  }
  offsets.push(length)
  return { text: parts.join(''), offsets }
}

/**
 * PDF 分支：选区 offset 直接索引页字符表，目标词位置来自源数据，
 * 不依赖 DOM Selection/Range 是否精确覆盖目标词。
 */
function extractPdfContext(
  selection: PdfSelection,
  word: string,
  deps: ContextExtractorDeps,
): WordContext {
  if (typeof word !== 'string' || !word.trim()) {
    return failure('not-found', deps)
  }

  const chars = selection?.chars
  if (!Array.isArray(chars) || chars.length === 0) {
    return failure('no-block', deps)
  }

  const { start, end } = selection
  if (
    !Number.isInteger(start)
    || !Number.isInteger(end)
    || start < 0
    || end > chars.length
    || start >= end
  ) {
    return failure('range-invalid', deps)
  }

  const { text, offsets } = buildPdfText(chars)
  if (!text.trim()) {
    return failure('no-block', deps)
  }

  let from = offsets[start]
  let to = offsets[end]
  while (from < to && /\s/.test(text[from])) from += 1
  while (to > from && /\s/.test(text[to - 1])) to -= 1

  const located = locateWordInBlock(text, word, from, to, { requireOverlap: true })
  if (!located) {
    debugEvent(deps, 'context-word-missing')
    return failure('not-found', deps)
  }

  return buildSentenceContext(text, located, deps.locale, deps)
}

function guarded(
  deps: ContextExtractorDeps,
  run: () => WordContext,
): WordContext {
  try {
    return run()
  }
  catch {
    try {
      deps.logger?.debug('context-extraction-crashed')
    }
    catch {
      // 诊断输出失败不影响软失败返回。
    }
    return failure('not-found', deps)
  }
}

/**
 * 创建单词上下文提取器。
 * extract/extractPdf 永不抛到调用方；任何失败都返回 `{ sentence: null, reason }`。
 */
export function createContextExtractor(
  deps: ContextExtractorDeps = {},
): ContextExtractor {
  const options: ContextExtractorDeps = deps && typeof deps === 'object' ? deps : {}

  return {
    extract(doc: Document, range: Range, word: string): WordContext {
      return guarded(options, () => extractContext(doc, range, word, options))
    },
    extractPdf(selection: PdfSelection, word: string): WordContext {
      return guarded(options, () => extractPdfContext(selection, word, options))
    },
  }
}
