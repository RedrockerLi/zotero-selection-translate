import type { L10nKey } from './l10n'

export type TargetLanguage =
  | 'zh-Hans'
  | 'zh-Hant'
  | 'en'
  | 'ja'
  | 'ko'
  | 'fr'
  | 'de'
  | 'es'
  | 'ru'

export type DetectedLanguage = TargetLanguage | 'zh' | 'unknown'

export type AiProtocol =
  | 'openai-chat'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'gemini'

export type Branch = 'word' | 'sentence'

export type RetryScope = 'none' | 'ai' | 'sentence' | 'dictionary+ai'

export type Stage =
  | 'dictionary'
  | 'ai'
  | 'stream'
  | 'cache'
  | 'credentials'
  | 'settings'
  | 'selection'
  | 'transport'
  | 'lifecycle'
  | 'ui'

export type CredentialName = 'ai' | 'mw'

export type CredentialBackend = 'os-key-store' | 'login-manager' | 'memory' | 'none'

export interface Rect {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export interface SettingsSnapshot {
  targetLanguage: TargetLanguage
  ai: {
    protocol: AiProtocol
    baseUrl: string
    model: string
  }
  dictionaryPrompt: string
  plainPrompt: string
  version: number
}

export interface AiConfig {
  protocol: AiProtocol
  baseUrl: string
  model: string
  apiKey: string
}

export interface SelectionInput {
  text: string
  trimmed: string
  /** Reader UI viewport coordinates (popup/card document), not the nested viewer iframe. */
  rect?: Rect
  anchorPoint?: readonly [number, number]
  pageLabel?: string
  position?: unknown
  readOnly?: boolean
}

export interface SelectionIdentity {
  text: string
  positionKey: string
  pageLabel?: string
}

export type WordContextReason =
  | 'range-invalid'
  | 'no-block'
  | 'not-found'
  | 'excluded'
  | 'segmenter-failed'

export interface WordContext {
  sentence: string | null
  wordStart?: number
  wordEnd?: number
  reason?: WordContextReason
}

/** 阅读器 PDF 页字符表中的最小字段；spaceAfter/lineBreakAfter 用于还原词间空格。 */
export interface PdfPageChar {
  c: string
  ignorable?: boolean
  spaceAfter?: boolean
  lineBreakAfter?: boolean
  paragraphBreakAfter?: boolean
}

/**
 * PDF 选区：字符数组中的 [start, end) 区间。
 * 数组通常是当前页；选区靠近页边时，前后相邻页的字符会拼在两侧，
 * 页之间插入一个空格，使跨页句子可以完整提取。
 */
export interface PdfSelection {
  chars: readonly PdfPageChar[]
  start: number
  end: number
}

export interface ClassificationResult {
  kind: 'empty' | 'word' | 'sentence'
  /** Sentence text (trimmed original) or normalized word. */
  text: string
  /** Normalized word for dictionary/classification, absent for sentences. */
  word?: string
  /** Original trimmed selection, preserved for display. */
  displayWord?: string
}

export interface DictionarySense {
  id: string
  definition: string
}

export interface DictionaryCandidate {
  entryId: string
  lemma: string
  partOfSpeech?: string
  ipa?: string
  audio?: string
  senses: DictionarySense[]
}

export interface DictionaryLookup {
  query: string
  candidates: DictionaryCandidate[]
  fetchedAt: number
}

export type DictionaryStatus =
  | 'hit'
  | 'not-configured'
  | 'no-entry'
  | 'stale-cache'
  | 'timeout'
  | 'network'
  | 'auth'
  | 'rate-limit'
  | 'invalid-response'
  | 'cache-error'

export interface DictionaryResult {
  status: DictionaryStatus
  available: boolean
  lookup: DictionaryLookup | null
  retryable: boolean
  source: 'cache' | 'network' | 'stale-cache' | 'none'
  messageKey: L10nKey
}

export interface DictionaryAiPayload {
  lemma: string
  context_sense_id: string
  meaning_in_context: string
}

export interface WordResult {
  word: string
  displayWord: string
  lemma: string
  partOfSpeech?: string
  ipa?: string
  audioUrl?: string
  meaningInContext: string
  englishDefinition?: string
  dictionaryStatus: DictionaryStatus
  dictionaryNote?: L10nKey
  usedDictionary: boolean
  diagnostics: string[]
}

export interface CacheStats {
  lookups: { entries: number; bytes: number }
  audio: { entries: number; bytes: number }
  available: boolean
}

export interface CredentialStatus {
  configured: boolean
  masked?: string
  backend: CredentialBackend
  sessionOnly: boolean
  error?: string
}

export interface FieldError {
  field: string
  code: string
  messageKey: L10nKey
  params?: Record<string, string | number>
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: FieldError[] }

/** Structural error shared by the runtime, card state, and stream decoders. */
export interface ErrorShape {
  stage: Stage
  code: string
  retryable: boolean
  retryScope: RetryScope
  messageKey: L10nKey
  detail?: string
  cancelled?: boolean
}

export interface SseEvent {
  event?: string
  data: string
  id?: string
  retry?: number
}

export interface RequestSpec {
  method: 'GET' | 'POST'
  url: string
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  maxResponseBytes?: number
  responseType?: 'text' | 'arraybuffer'
  signal?: AbortSignal
}

export interface StreamRequestSpec extends RequestSpec {
  connectTimeoutMs?: number
  idleTimeoutMs?: number
  totalTimeoutMs?: number
}

export type WordPhase =
  | 'word-gate-no-ai'
  | 'word-dict-loading'
  | 'word-ai-pending'
  | 'word-complete'
  | 'word-ai-error'
  | 'word-dict-degraded'
  | 'same-language'

export type SentencePhase =
  | 'sentence-connecting'
  | 'sentence-streaming'
  | 'sentence-complete'
  | 'sentence-error-empty'
  | 'sentence-error-partial'
  | 'same-language'

export interface CardNote {
  key: L10nKey
  params?: Record<string, string | number>
  tone?: 'info' | 'warning'
}

export interface CardState {
  branch: Branch
  phase: WordPhase | SentencePhase
  titleKey: L10nKey
  titleText?: string
  originalWord?: string
  showOriginal: boolean
  partOfSpeech?: string
  ipa?: string
  audioUrl?: string
  meaningInContext?: string
  englishDefinition?: string
  translation: string
  notes: CardNote[]
  statusKey?: L10nKey
  error?: ErrorShape
  canRetry: boolean
  canOpenSettings: boolean
  busy: boolean
  streaming: boolean
  usedDictionary: boolean
}

export type CardEvent =
  | { type: 'word-gate-no-ai' }
  | { type: 'same-language' }
  | { type: 'word-dict-loading'; word: string; displayWord: string }
  | {
      type: 'word-dict-ready'
      result: WordResult
      dictionaryResult: DictionaryResult
      retryable: boolean
      retryScope: RetryScope
    }
  | { type: 'word-ai-pending'; result: WordResult }
  | { type: 'word-complete'; result: WordResult }
  | {
      type: 'word-error'
      result?: WordResult
      dictionaryResult?: DictionaryResult
      error: ErrorShape
    }
  | { type: 'sentence-connecting' }
  | { type: 'sentence-delta'; text: string }
  | { type: 'sentence-complete'; text: string }
  | { type: 'sentence-error'; text: string; error: ErrorShape; partial: boolean }
  | { type: 'cancelled' }

export interface TranslationContext {
  selection: SelectionInput
  identity: SelectionIdentity
  classification: ClassificationResult
  context: WordContext
  settings: SettingsSnapshot
  aiConfigured: boolean
  aiKey: string | null
  doc: Document | null
  range?: Range
  reader: unknown
  anchor: Rect | null
}

export interface WordInput {
  selection: SelectionInput
  classification: ClassificationResult
  context: WordContext
  settings: SettingsSnapshot
  aiConfig: AiConfig
  /** Reuse a previous dictionary result on AI-only retry. */
  dictionaryResult?: DictionaryResult
}

export interface SentenceInput {
  selection: SelectionInput
  settings: SettingsSnapshot
  aiConfig: AiConfig
}

export interface ReaderPopupEvent {
  reader: unknown
  doc: Document
  params: {
    annotation: {
      text?: string
      position?: unknown
      pageLabel?: string
    }
  }
  append: (...nodes: Node[]) => void
}

export interface PromptVariableMap {
  [key: string]: string
}
