import type { AppError } from '../errors'
import type { L10nKey } from '../l10n'
import type {
  AiConfig,
  AiProtocol,
  Branch,
  CacheStats,
  CardEvent,
  CardState,
  ClassificationResult,
  CredentialName,
  CredentialStatus,
  DetectedLanguage,
  DictionaryAiPayload,
  DictionaryLookup,
  DictionaryResult,
  ErrorShape,
  PdfSelection,
  ReaderPopupEvent,
  Rect,
  RequestSpec,
  SelectionInput,
  SelectionIdentity,
  SentenceInput,
  SettingsSnapshot,
  SseEvent,
  StreamRequestSpec,
  TargetLanguage,
  TranslationContext,
  ValidationResult,
  WordContext,
  WordInput,
  WordResult,
} from '../types'

export interface Localizer {
  readonly locale: string
  t(key: L10nKey, params?: Record<string, string | number>): string
  languageName(code: TargetLanguage): string
}

export interface SettingsService {
  snapshot(): SettingsSnapshot
  saveTargetLanguage(value: TargetLanguage): ValidationResult<void>
  saveAiConnection(value: {
    protocol: AiProtocol
    baseUrl: string
    model: string
  }): ValidationResult<void>
  saveDictionaryPrompt(value: string): ValidationResult<void>
  savePlainPrompt(value: string): ValidationResult<void>
  resetDictionaryPrompt(): void
  resetPlainPrompt(): void
  subscribe(callback: (snapshot: SettingsSnapshot) => void): () => void
  dispose(): void
}

export interface CredentialsService {
  get(name: CredentialName): Promise<string | null>
  set(name: CredentialName, secret: string): Promise<CredentialStatus>
  clear(name: CredentialName): Promise<void>
  status(name: CredentialName): Promise<CredentialStatus>
  clearAll(): Promise<void>
  dispose(): void
}

export interface CacheService {
  ready(): Promise<void>
  getLookup(query: string): Promise<DictionaryLookup | null>
  getStaleLookup(query: string): Promise<DictionaryLookup | null>
  putLookup(
    query: string,
    lookup: DictionaryLookup,
    ttlMs: number | null,
  ): Promise<void>
  getAudio(url: string): Promise<{ mime: string; bytes: Uint8Array } | null>
  putAudio(url: string, mime: string, bytes: Uint8Array): Promise<void>
  stats(): Promise<CacheStats>
  clearLookups(): Promise<void>
  clearAudio(): Promise<void>
  close(): Promise<void>
}

export interface LanguageDetection {
  code: DetectedLanguage
  confidence: number
}

export interface LanguageDetector {
  detect(text: string): LanguageDetection
  isSameLanguage(
    text: string,
    branch: Branch,
    target: TargetLanguage,
  ): boolean
}

export interface SelectionAnalyzer {
  isTranslatable(text: string): boolean
  analyze(text: string): ClassificationResult
}

export interface ContextExtractor {
  extract(doc: Document, range: Range, word: string): WordContext
  extractPdf(selection: PdfSelection, word: string): WordContext
}

export interface MwTools {
  normalize(query: string, raw: unknown): DictionaryLookup
  buildReference(result: DictionaryResult, word: string): unknown
  assemble(
    payload: DictionaryAiPayload,
    result: DictionaryResult,
    originalWord: string,
  ): WordResult
  assemblePlain(
    meaning: string,
    result: DictionaryResult,
    originalWord: string,
  ): WordResult
  pronunciationUrl(id: string): string | undefined
  isPronunciationUrl(url: string): boolean
}

export interface DictionaryService {
  lookup(word: string, signal: AbortSignal): Promise<DictionaryResult>
  testConnection(
    input: DictionaryTestConnectionInput,
  ): Promise<{ elapsedMs: number }>
}

export interface AudioService {
  play(url: string, doc: Document): Promise<void>
  stop(): void
  dispose(): void
}

export interface PromptEngine {
  validateDictionaryPrompt(template: string): ValidationResult<void>
  validatePlainPrompt(template: string): ValidationResult<void>
  buildDictionaryPrompt(input: {
    template: string
    word: string
    sentence: string | null
    dictionary: unknown
    targetLanguage: TargetLanguage
  }): string
  buildPlainPrompt(input: {
    template: string
    selection: string
    context: string | null
    targetLanguage: TargetLanguage
  }): string
  renderTestPrompt(template: string, targetLanguage: TargetLanguage): string
  parseDictionaryResponse(text: string): ValidationResult<DictionaryAiPayload>
}

export interface SseParser {
  feed(chunk: string): SseEvent[]
  end(): SseEvent[]
}

export type StreamSignal =
  | { kind: 'delta'; text: string }
  | { kind: 'done' }
  | { kind: 'truncated' }
  | { kind: 'refused' }
  | { kind: 'error'; error: ErrorShape }

export interface StreamDecoder {
  push(event: SseEvent): StreamSignal[]
  end(): StreamSignal[]
}

export interface AiProtocolAdapter {
  readonly protocol: AiProtocol
  buildRequest(
    config: AiConfig,
    prompt: string,
    purpose: 'word' | 'sentence' | 'test',
    stream: boolean,
  ): RequestSpec
  extractText(outer: unknown): { text: string; truncated: boolean }
  createStreamDecoder(): StreamDecoder
}

export interface AiProtocolRegistry {
  get(protocol: AiProtocol): AiProtocolAdapter
}

export interface HttpTransport {
  request(spec: RequestSpec): Promise<{
    status: number
    headers: Record<string, string>
    text?: string
    bytes?: Uint8Array
  }>
  stream(
    spec: StreamRequestSpec,
    handlers: {
      onChunk(text: string): void
      onFirstByte?(): void
      onStatus?(status: number): void
    },
  ): { cancel(): void; done: Promise<void> }
}

export interface AiClient {
  complete(input: {
    config: AiConfig
    prompt: string
    purpose: 'word' | 'test'
    signal?: AbortSignal
  }): Promise<{ text: string; truncated: boolean }>
  stream(
    input: { config: AiConfig; prompt: string; signal?: AbortSignal },
    handlers: { onFirstDelta?(): void; onDelta(text: string): void },
  ): Promise<{ text: string; truncated: boolean }>
  testConnection(input: {
    config: AiConfig
    prompt: string
  }): Promise<{ elapsedMs: number }>
}

export interface CardStateReducer {
  initial(branch: Branch): CardState
  reduce(state: CardState, event: CardEvent): CardState
}

export interface CardViewCallbacks {
  onClose(): void
  onRetry(): void
  onOpenSettings(): void
  onPronounce(url: string): void
}

export interface CardPosition {
  left: number
  top: number
  maxHeight: number
}

export interface CardView {
  mount(): void
  setPosition(position: CardPosition): void
  measure(): { width: number; height: number }
  update(state: CardState): void
  getElement(): HTMLElement
  contains(node: Node): boolean
  destroy(): void
}

export interface CardViewFactory {
  create(doc: Document, callbacks: CardViewCallbacks): CardView
}

export interface WordPipeline {
  run(
    input: WordInput,
    events: { emit(event: CardEvent): void },
    signal: AbortSignal,
  ): Promise<void>
}

export interface SentencePipeline {
  run(
    input: SentenceInput,
    events: { emit(event: CardEvent): void },
    signal: AbortSignal,
  ): Promise<void>
}

export interface TranslationController {
  translate(context: TranslationContext): void
  retry(): void
  close(reason: string): void
  isInFlight(identity: SelectionIdentity): boolean
  hasActiveCard(): boolean
  cardContains(node: Node): boolean
  dispose(): void
}

export interface Positioning {
  resolveAnchor(input: {
    doc: Document
    selection: SelectionInput
    range?: Range
  }): Rect | null
  compute(input: {
    anchor: Rect
    popup?: Rect | null
    viewport: { width: number; height: number }
    card: { width: number; height: number }
  }): CardPosition
}

export interface ReaderIntegration {
  start(): void
  stop(): void
  handleRenderTextSelectionPopup(event: ReaderPopupEvent): void
}

export interface TestConnectionInput {
  settings: SettingsSnapshot
  apiKey?: string
}

export interface DictionaryTestConnectionInput {
  /** Unsaved MW API key; when empty the saved `mw` credential is used. */
  apiKey?: string
}

export type TestConnectionResult =
  | { ok: true; elapsedMs: number }
  | { ok: false; error: AppError }

export interface PluginPublicApi {
  version: string
  settings: SettingsService
  credentials: CredentialsService
  cache: CacheService
  testConnection(input: TestConnectionInput): Promise<TestConnectionResult>
  testDictionaryConnection(
    input: DictionaryTestConnectionInput,
  ): Promise<TestConnectionResult>
  openPreferences(): void
  t(key: L10nKey, params?: Record<string, string | number>): string
  languageName(code: TargetLanguage): string
}

export interface PluginLifecycle {
  startup(params: {
    id: string
    version: string
    rootURI: string
  }): Promise<void>
  shutdown(): Promise<void>
  uninstall(): Promise<void>
}
