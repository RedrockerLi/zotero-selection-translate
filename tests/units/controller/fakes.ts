import {
  createTranslationController,
  type TranslationControllerDeps,
} from '../../../src/units/controller'
import type {
  AudioService,
  CardPosition,
  CardStateReducer,
  CardView,
  CardViewCallbacks,
  CardViewFactory,
  CredentialsService,
  LanguageDetection,
  LanguageDetector,
  Positioning,
  SentencePipeline,
  SettingsService,
  TranslationController,
  WordPipeline,
} from '../../../src/foundation/interfaces'
import type { Logger } from '../../../src/foundation/ports'
import type {
  Branch,
  CardEvent,
  CardState,
  ClassificationResult,
  CredentialName,
  CredentialStatus,
  DictionaryResult,
  ErrorShape,
  Rect,
  SentenceInput,
  SettingsSnapshot,
  TargetLanguage,
  TranslationContext,
  ValidationResult,
  WordInput,
  WordResult,
} from '../../../src/foundation/types'

export const DEFAULT_SETTINGS: SettingsSnapshot = {
  targetLanguage: 'zh-Hans',
  ai: {
    protocol: 'openai-chat',
    baseUrl: 'https://api.example.com/v1',
    model: 'gpt-test',
  },
  dictionaryPrompt: '{{word}} {{sentence}} {{dictionary}} {{target_language}}',
  plainPrompt: '{{text}} {{target_language}}',
  version: 1,
}

export interface SettingsOptions {
  targetLanguage?: TargetLanguage
  ai?: Partial<SettingsSnapshot['ai']>
  dictionaryPrompt?: string
  plainPrompt?: string
  version?: number
}

export function makeSettings(options: SettingsOptions = {}): SettingsSnapshot {
  return {
    ...DEFAULT_SETTINGS,
    ...(options.targetLanguage ? { targetLanguage: options.targetLanguage } : {}),
    ai: { ...DEFAULT_SETTINGS.ai, ...options.ai },
    ...(options.dictionaryPrompt !== undefined ? { dictionaryPrompt: options.dictionaryPrompt } : {}),
    ...(options.plainPrompt !== undefined ? { plainPrompt: options.plainPrompt } : {}),
    ...(options.version !== undefined ? { version: options.version } : {}),
  }
}

export function rect(left: number, top: number, right: number, bottom: number): Rect {
  return { left, top, right, bottom, width: right - left, height: bottom - top }
}

export interface FakeDocumentOptions {
  popup?: Rect | null
  width?: number
  height?: number
  hasView?: boolean
  withQuerySelector?: boolean
}

/** 控制器只读取 defaultView、.selection-popup 与 range 所属文档。 */
export function createFakeDocument(options: FakeDocumentOptions = {}): Document {
  const popup = options.popup ?? null
  const doc: Record<string, unknown> = {
    defaultView: options.hasView === false
      ? null
      : {
          innerWidth: options.width ?? 1024,
          innerHeight: options.height ?? 768,
        },
  }
  if (options.withQuerySelector !== false) {
    doc.querySelector = (selector: string): unknown => {
      if (selector !== '.selection-popup' || !popup) return null
      return { getBoundingClientRect: () => ({ ...popup }) }
    }
  }
  return doc as unknown as Document
}

export interface ContextOptions {
  doc?: Document | null
  settings?: SettingsSnapshot
  kind?: 'word' | 'sentence' | 'empty'
  text?: string
  trimmed?: string
  word?: string
  displayWord?: string
  aiConfigured?: boolean
  aiKey?: string | null
  anchor?: Rect | null
  wordContext?: TranslationContext['context']
  identity?: Partial<TranslationContext['identity']>
  selection?: Partial<TranslationContext['selection']>
  range?: Range
}

export function makeContext(options: ContextOptions = {}): TranslationContext {
  const kind = options.kind ?? 'word'
  const text = options.text
    ?? (kind === 'sentence' ? 'The team went home after the match.' : 'went')
  const trimmed = options.trimmed ?? text.trim()

  let classification: ClassificationResult
  if (kind === 'word') {
    classification = {
      kind: 'word',
      text: options.word ?? 'went',
      word: options.word ?? 'went',
      displayWord: options.displayWord ?? trimmed,
    }
  }
  else if (kind === 'sentence') {
    classification = { kind: 'sentence', text: trimmed }
  }
  else {
    classification = { kind: 'empty', text: '' }
  }

  return {
    selection: { text, trimmed, ...options.selection },
    identity: {
      text: trimmed,
      positionKey: kind === 'sentence' ? 'pos-sentence' : 'pos-word',
      ...options.identity,
    },
    classification,
    context: options.wordContext ?? { sentence: 'The team went home after the match.' },
    settings: options.settings ?? makeSettings(),
    aiConfigured: options.aiConfigured ?? true,
    aiKey: options.aiKey === undefined ? 'ai-secret' : options.aiKey,
    doc: options.doc === undefined ? createFakeDocument() : options.doc,
    range: options.range,
    reader: null,
    anchor: options.anchor === undefined ? null : options.anchor,
  }
}

export function makeDictionaryResult(
  overrides: Partial<DictionaryResult> = {},
): DictionaryResult {
  return {
    status: 'hit',
    available: true,
    lookup: {
      query: 'went',
      candidates: [],
      fetchedAt: 1,
    },
    retryable: false,
    source: 'network',
    messageKey: 'note-dictionary-no-entry',
    ...overrides,
  }
}

export function makeWordResult(overrides: Partial<WordResult> = {}): WordResult {
  return {
    word: 'went',
    displayWord: 'went',
    lemma: 'go',
    meaningInContext: '去',
    englishDefinition: 'to move or travel',
    dictionaryStatus: 'hit',
    usedDictionary: true,
    diagnostics: [],
    ...overrides,
  }
}

export function makeError(overrides: Partial<ErrorShape> = {}): ErrorShape {
  return {
    stage: 'ai',
    code: 'ai-network',
    retryable: true,
    retryScope: 'ai',
    messageKey: 'error-ai-network',
    ...overrides,
  }
}

export class FakeSettings implements SettingsService {
  current: SettingsSnapshot
  snapshotCalls = 0
  throwOnSnapshot = false
  disposed = false

  constructor(initial: SettingsSnapshot = makeSettings()) {
    this.current = initial
  }

  snapshot(): SettingsSnapshot {
    this.snapshotCalls += 1
    if (this.throwOnSnapshot) throw new Error('settings unavailable')
    return this.current
  }

  saveTargetLanguage(value: TargetLanguage): ValidationResult<void> {
    this.current = { ...this.current, targetLanguage: value }
    return { ok: true, value: undefined }
  }

  saveAiConnection(value: SettingsSnapshot['ai']): ValidationResult<void> {
    this.current = { ...this.current, ai: { ...value } }
    return { ok: true, value: undefined }
  }

  saveDictionaryPrompt(value: string): ValidationResult<void> {
    this.current = { ...this.current, dictionaryPrompt: value }
    return { ok: true, value: undefined }
  }

  savePlainPrompt(value: string): ValidationResult<void> {
    this.current = { ...this.current, plainPrompt: value }
    return { ok: true, value: undefined }
  }

  resetDictionaryPrompt(): void {}

  resetPlainPrompt(): void {}

  subscribe(_callback: (snapshot: SettingsSnapshot) => void): () => void {
    return () => {}
  }

  dispose(): void {
    this.disposed = true
  }
}

interface PendingCredentialRead {
  resolve(value: string | null): void
  reject(reason: unknown): void
}

export class FakeCredentials implements CredentialsService {
  key: string | null
  getCalls: CredentialName[] = []
  getError: unknown = null
  manual = false
  disposed = false
  private pending: PendingCredentialRead[] = []

  constructor(key: string | null = 'ai-secret') {
    this.key = key
  }

  get(name: CredentialName): Promise<string | null> {
    this.getCalls.push(name)
    if (this.manual) {
      return new Promise<string | null>((resolve, reject) => {
        this.pending.push({ resolve, reject })
      })
    }
    if (this.getError) return Promise.reject(this.getError)
    return Promise.resolve(name === 'ai' ? this.key : null)
  }

  resolvePending(value: string | null): void {
    this.pending.shift()?.resolve(value)
  }

  rejectPending(reason: unknown): void {
    this.pending.shift()?.reject(reason)
  }

  pendingCount(): number {
    return this.pending.length
  }

  async set(name: CredentialName, secret: string): Promise<CredentialStatus> {
    if (name === 'ai') this.key = secret
    return this.status(name)
  }

  async clear(name: CredentialName): Promise<void> {
    if (name === 'ai') this.key = null
  }

  async status(name: CredentialName): Promise<CredentialStatus> {
    return {
      configured: name === 'ai' ? this.key !== null : false,
      backend: 'memory',
      sessionOnly: false,
    }
  }

  async clearAll(): Promise<void> {
    this.key = null
  }

  dispose(): void {
    this.disposed = true
  }
}

export interface LanguageCall {
  text: string
  branch: Branch
  target: TargetLanguage
}

export class FakeLanguage implements LanguageDetector {
  same = false
  /** 按 branch 覆盖 same 结果；未设置的 branch 使用 same。 */
  sameByBranch: Partial<Record<Branch, boolean>> = {}
  throwOnCheck = false
  calls: LanguageCall[] = []

  detect(_text: string): LanguageDetection {
    return { code: 'unknown', confidence: 0 }
  }

  isSameLanguage(text: string, branch: Branch, target: TargetLanguage): boolean {
    this.calls.push({ text, branch, target })
    if (this.throwOnCheck) throw new Error('detector failed')
    return this.sameByBranch[branch] ?? this.same
  }
}

export class FakePositioning implements Positioning {
  anchor: Rect | null = null
  position: CardPosition = { left: 12, top: 34, maxHeight: 480 }
  resolveCalls: Array<Parameters<Positioning['resolveAnchor']>[0]> = []
  computeCalls: Array<Parameters<Positioning['compute']>[0]> = []

  resolveAnchor(input: Parameters<Positioning['resolveAnchor']>[0]): Rect | null {
    this.resolveCalls.push(input)
    return this.anchor
  }

  compute(input: Parameters<Positioning['compute']>[0]): CardPosition {
    this.computeCalls.push(input)
    return this.position
  }
}

export class FakeCard implements CardView {
  readonly doc: Document
  readonly callbacks: CardViewCallbacks
  mounted = 0
  destroyed = 0
  updates: CardState[] = []
  positions: CardPosition[] = []
  containsNodes = new Set<Node>()
  size = { width: 360, height: 180 }

  constructor(doc: Document, callbacks: CardViewCallbacks) {
    this.doc = doc
    this.callbacks = callbacks
  }

  mount(): void {
    this.mounted += 1
  }

  setPosition(position: CardPosition): void {
    this.positions.push(position)
  }

  measure(): { width: number; height: number } {
    return { ...this.size }
  }

  update(state: CardState): void {
    this.updates.push(state)
  }

  getElement(): HTMLElement {
    return {} as HTMLElement
  }

  contains(node: Node): boolean {
    return this.containsNodes.has(node)
  }

  destroy(): void {
    this.destroyed += 1
  }
}

export class FakeCardFactory implements CardViewFactory {
  cards: FakeCard[] = []

  create(doc: Document, callbacks: CardViewCallbacks): CardView {
    const card = new FakeCard(doc, callbacks)
    this.cards.push(card)
    return card
  }

  get latest(): FakeCard | undefined {
    return this.cards[this.cards.length - 1]
  }
}

export interface DeferredCall<Input> {
  input: Input
  events: { emit(event: CardEvent): void }
  signal: AbortSignal
  settled: boolean
  resolve(): void
  reject(error: unknown): void
}

function deferredCall<Input>(
  calls: Array<DeferredCall<Input>>,
  input: Input,
  events: { emit(event: CardEvent): void },
  signal: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const call: DeferredCall<Input> = {
      input,
      events,
      signal,
      settled: false,
      resolve: () => {
        call.settled = true
        resolve()
      },
      reject: (error: unknown) => {
        call.settled = true
        reject(error)
      },
    }
    calls.push(call)
  })
}

export class FakeWordPipeline implements WordPipeline {
  calls: Array<DeferredCall<WordInput>> = []

  run(
    input: WordInput,
    events: { emit(event: CardEvent): void },
    signal: AbortSignal,
  ): Promise<void> {
    return deferredCall(this.calls, input, events, signal)
  }

  emit(index: number, event: CardEvent): void {
    this.calls[index]?.events.emit(event)
  }

  finish(index = this.calls.length - 1): void {
    this.calls[index]?.resolve()
  }

  fail(index: number, error: unknown): void {
    this.calls[index]?.reject(error)
  }
}

export class FakeSentencePipeline implements SentencePipeline {
  calls: Array<DeferredCall<SentenceInput>> = []

  run(
    input: SentenceInput,
    events: { emit(event: CardEvent): void },
    signal: AbortSignal,
  ): Promise<void> {
    return deferredCall(this.calls, input, events, signal)
  }

  emit(index: number, event: CardEvent): void {
    this.calls[index]?.events.emit(event)
  }

  finish(index = this.calls.length - 1): void {
    this.calls[index]?.resolve()
  }

  fail(index: number, error: unknown): void {
    this.calls[index]?.reject(error)
  }
}

export class FakeAudio implements AudioService {
  plays: Array<{ url: string; doc: Document }> = []
  stopCount = 0
  disposeCount = 0
  failure: unknown = null

  play(url: string, doc: Document): Promise<void> {
    this.plays.push({ url, doc })
    return this.failure ? Promise.reject(this.failure) : Promise.resolve()
  }

  stop(): void {
    this.stopCount += 1
  }

  dispose(): void {
    this.disposeCount += 1
  }
}

export interface LogEntry {
  level: 'debug' | 'info' | 'warn' | 'error'
  event: string
  fields?: Record<string, unknown>
}

export class FakeLogger implements Logger {
  entries: LogEntry[] = []

  debug(event: string, fields?: Record<string, unknown>): void {
    this.entries.push({ level: 'debug', event, ...(fields ? { fields } : {}) })
  }

  info(event: string, fields?: Record<string, unknown>): void {
    this.entries.push({ level: 'info', event, ...(fields ? { fields } : {}) })
  }

  warn(event: string, fields?: Record<string, unknown>): void {
    this.entries.push({ level: 'warn', event, ...(fields ? { fields } : {}) })
  }

  error(event: string, fields?: Record<string, unknown>): void {
    this.entries.push({ level: 'error', event, ...(fields ? { fields } : {}) })
  }

  serialize(): string {
    return JSON.stringify(this.entries)
  }
}

function baseState(branch: Branch): CardState {
  return {
    branch,
    phase: branch === 'word' ? 'word-dict-loading' : 'sentence-connecting',
    titleKey: 'card-title-translate',
    showOriginal: false,
    translation: '',
    notes: [],
    canRetry: false,
    canOpenSettings: false,
    busy: false,
    streaming: false,
    usedDictionary: false,
  }
}

function canRetryError(error: ErrorShape): boolean {
  return !error.cancelled && error.retryable && error.retryScope !== 'none'
}

function dictionaryComplete(result: DictionaryResult | undefined): boolean {
  return result?.status === 'hit' || result?.status === 'stale-cache'
}

/**
 * 测试 reducer：镜像真实 reducer 控制器关心的相位、busy、canRetry 与
 * canOpenSettings 语义，并记录每一次 reduce 调用。
 */
export class FakeReducer implements CardStateReducer {
  initialCalls: Branch[] = []
  reduceEvents: CardEvent[] = []

  initial(branch: Branch): CardState {
    this.initialCalls.push(branch)
    return baseState(branch)
  }

  reduce(state: CardState, event: CardEvent): CardState {
    this.reduceEvents.push(event)
    const next: CardState = { ...state, error: undefined }

    switch (event.type) {
      case 'word-gate-no-ai':
        next.phase = 'word-gate-no-ai'
        next.statusKey = 'card-status-config-required'
        next.titleText = undefined
        next.translation = ''
        next.busy = false
        next.streaming = false
        next.usedDictionary = false
        next.canRetry = false
        next.canOpenSettings = true
        break
      case 'same-language':
        next.phase = 'same-language'
        next.statusKey = 'same-language-message'
        next.titleText = undefined
        next.translation = ''
        next.busy = false
        next.streaming = false
        next.usedDictionary = false
        next.canRetry = false
        next.canOpenSettings = false
        break
      case 'word-dict-loading':
        next.phase = 'word-dict-loading'
        next.titleText = event.word
        next.originalWord = event.displayWord !== event.word ? event.displayWord : undefined
        next.showOriginal = event.displayWord !== event.word
        next.translation = ''
        next.busy = true
        next.streaming = false
        next.usedDictionary = false
        next.canRetry = false
        next.canOpenSettings = false
        break
      case 'word-dict-ready':
        next.phase = 'word-ai-pending'
        next.titleText = event.result.lemma
        next.partOfSpeech = event.result.partOfSpeech
        next.ipa = event.result.ipa
        next.audioUrl = event.result.audioUrl
        next.englishDefinition = event.result.englishDefinition
        next.usedDictionary = event.result.usedDictionary
        next.busy = true
        next.streaming = false
        next.canRetry = false
        next.canOpenSettings = false
        break
      case 'word-ai-pending':
        next.phase = 'word-ai-pending'
        next.meaningInContext = event.result.meaningInContext
        next.englishDefinition = event.result.englishDefinition
        next.busy = true
        next.streaming = false
        next.canRetry = false
        next.canOpenSettings = false
        break
      case 'word-complete':
        next.phase = 'word-complete'
        next.meaningInContext = event.result.meaningInContext
        next.englishDefinition = event.result.englishDefinition
        next.usedDictionary = event.result.usedDictionary
        next.busy = false
        next.streaming = false
        next.canRetry = false
        next.canOpenSettings = false
        break
      case 'word-error': {
        next.phase = dictionaryComplete(event.dictionaryResult)
          || event.result !== undefined
          || state.usedDictionary
          ? 'word-ai-error'
          : 'word-dict-degraded'
        next.error = event.error
        next.busy = false
        next.streaming = false
        next.canRetry = canRetryError(event.error)
        next.canOpenSettings = false
        break
      }
      case 'sentence-connecting':
        next.phase = 'sentence-connecting'
        next.translation = ''
        next.busy = true
        next.streaming = false
        next.canRetry = false
        next.canOpenSettings = false
        break
      case 'sentence-delta':
        next.phase = 'sentence-streaming'
        next.translation = state.translation + event.text
        next.busy = true
        next.streaming = true
        next.canRetry = false
        next.canOpenSettings = false
        break
      case 'sentence-complete':
        next.phase = 'sentence-complete'
        next.translation = event.text.trim()
        next.busy = false
        next.streaming = false
        next.canRetry = false
        next.canOpenSettings = false
        break
      case 'sentence-error':
        next.phase = event.partial ? 'sentence-error-partial' : 'sentence-error-empty'
        next.translation = event.text
        next.error = event.error
        next.busy = false
        next.streaming = false
        next.canRetry = canRetryError(event.error)
        next.canOpenSettings = false
        break
      case 'cancelled':
        next.busy = false
        next.streaming = false
        next.canRetry = false
        break
    }

    return next
  }
}

export interface HarnessOptions {
  settings?: SettingsSnapshot
  key?: string | null
  manualCredentials?: boolean
}

export interface Harness {
  controller: TranslationController
  settings: FakeSettings
  credentials: FakeCredentials
  language: FakeLanguage
  cardViews: FakeCardFactory
  positioning: FakePositioning
  audio: FakeAudio
  word: FakeWordPipeline
  sentence: FakeSentencePipeline
  reducer: FakeReducer
  logger: FakeLogger
  openedSettings: string[]
  deps: TranslationControllerDeps
}

export function createHarness(options: HarnessOptions = {}): Harness {
  const settings = new FakeSettings(options.settings ?? makeSettings())
  const credentials = new FakeCredentials(
    options.key === undefined ? 'ai-secret' : options.key,
  )
  credentials.manual = options.manualCredentials ?? false
  const language = new FakeLanguage()
  const cardViews = new FakeCardFactory()
  const positioning = new FakePositioning()
  const audio = new FakeAudio()
  const word = new FakeWordPipeline()
  const sentence = new FakeSentencePipeline()
  const reducer = new FakeReducer()
  const logger = new FakeLogger()
  const openedSettings: string[] = []

  const deps: TranslationControllerDeps = {
    settings,
    credentials,
    language,
    reducer,
    views: cardViews,
    word,
    sentence,
    positioning,
    audio,
    openSettings: () => {
      openedSettings.push('settings')
    },
    logger,
  }

  return {
    controller: createTranslationController(deps),
    settings,
    credentials,
    language,
    cardViews,
    positioning,
    audio,
    word,
    sentence,
    reducer,
    logger,
    openedSettings,
    deps,
  }
}

/** 等待凭据读取、pipeline then/finally 等微任务完成。 */
export async function flush(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve()
}
