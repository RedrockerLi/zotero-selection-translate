import type {
  ContextExtractor,
  CredentialsService,
  Localizer,
  Positioning,
  SelectionAnalyzer,
  SettingsService,
  TranslationController,
} from '../../../src/foundation/interfaces'
import type { Logger, ZoteroFacade } from '../../../src/foundation/ports'
import type {
  ClassificationResult,
  CredentialName,
  CredentialStatus,
  PdfSelection,
  ReaderPopupEvent,
  Rect,
  SelectionIdentity,
  SelectionInput,
  SettingsSnapshot,
  TargetLanguage,
  TranslationContext,
  ValidationResult,
  WordContext,
} from '../../../src/foundation/types'
import { createReaderIntegration } from '../../../src/units/reader'
import type { ReaderIntegrationDeps } from '../../../src/units/reader'
import { createFakeLocalizer } from '../../helpers/fake-localizer'
import {
  createNestedReaderFixture,
  createPopupAppend,
  createReaderDoc,
  type PopupAppend,
  type ReaderFixture,
  type ViewerFixture,
  rect,
  standardReaderHtml,
  standardReaderPopupHtml,
  standardViewerHtml,
  stubFrameRect,
  stubRangeRects,
  selectText,
} from '../../helpers/reader-dom'

export {
  createNestedReaderFixture,
  createPopupAppend,
  createReaderDoc,
  rect,
  selectText,
  standardReaderHtml,
  standardReaderPopupHtml,
  standardViewerHtml,
  stubFrameRect,
  stubRangeRects,
} from '../../helpers/reader-dom'
export type { ReaderFixture, ViewerFixture } from '../../helpers/reader-dom'

const TRANSLATABLE = /[\p{L}\p{N}]/u
const WORD = /^[A-Za-z]+(?:['-][A-Za-z]+)*$/

export interface FakeSelectionAnalyzer {
  analyzer: SelectionAnalyzer
  translatableCalls: string[]
  analyzeCalls: string[]
}

export function createFakeSelectionAnalyzer(): FakeSelectionAnalyzer {
  const translatableCalls: string[] = []
  const analyzeCalls: string[] = []
  const analyzer: SelectionAnalyzer = {
    isTranslatable(text: string): boolean {
      translatableCalls.push(text)
      return typeof text === 'string' && TRANSLATABLE.test(text.trim())
    },
    analyze(text: string): ClassificationResult {
      analyzeCalls.push(text)
      const trimmed = text.trim()
      if (!TRANSLATABLE.test(trimmed)) return { kind: 'empty', text: '' }
      if (WORD.test(trimmed)) {
        return { kind: 'word', text: trimmed, word: trimmed, displayWord: trimmed }
      }
      return { kind: 'sentence', text: trimmed }
    },
  }
  return { analyzer, translatableCalls, analyzeCalls }
}

export interface FakeContextExtractor {
  extractor: ContextExtractor
  calls: Array<{ doc: Document; range: Range; word: string }>
  pdfCalls: Array<{ selection: PdfSelection; word: string }>
  setImplementation(fn: (doc: Document, range: Range, word: string) => WordContext): void
  setPdfImplementation(fn: (selection: PdfSelection, word: string) => WordContext): void
}

export function createFakeContextExtractor(): FakeContextExtractor {
  const calls: Array<{ doc: Document; range: Range; word: string }> = []
  const pdfCalls: Array<{ selection: PdfSelection; word: string }> = []
  const defaultContext = (): WordContext => ({
    sentence: 'The team went home after the match.',
    wordStart: 9,
    wordEnd: 13,
  })
  let implementation = (doc: Document, range: Range, word: string): WordContext => {
    void doc
    void range
    void word
    return defaultContext()
  }
  let pdfImplementation = (selection: PdfSelection, word: string): WordContext => {
    void selection
    void word
    return defaultContext()
  }
  const extractor: ContextExtractor = {
    extract(doc, range, word): WordContext {
      calls.push({ doc, range, word })
      return implementation(doc, range, word)
    },
    extractPdf(selection, word): WordContext {
      pdfCalls.push({ selection, word })
      return pdfImplementation(selection, word)
    },
  }
  return {
    extractor,
    calls,
    pdfCalls,
    setImplementation(fn) {
      implementation = fn
    },
    setPdfImplementation(fn) {
      pdfImplementation = fn
    },
  }
}

export interface FakePositioning {
  positioning: Positioning
  resolveCalls: Array<{ doc: Document; selection: SelectionInput; range?: Range }>
  anchor: Rect | null
}

export function createFakePositioning(anchor: Rect | null = rect(100, 80, 220, 100)): FakePositioning {
  const resolveCalls: Array<{ doc: Document; selection: SelectionInput; range?: Range }> = []
  const fake: FakePositioning = {
    positioning: {
      resolveAnchor(input) {
        resolveCalls.push(input)
        return fake.anchor
      },
      compute(input) {
        return {
          left: input.anchor.left,
          top: input.anchor.bottom + 8,
          maxHeight: 300,
        }
      },
    },
    resolveCalls,
    anchor,
  }
  return fake
}

export const defaultSettings: SettingsSnapshot = {
  targetLanguage: 'zh-Hans',
  ai: {
    protocol: 'openai-chat',
    baseUrl: 'https://api.example.com/v1',
    model: 'test-model',
  },
  dictionaryPrompt: 'word prompt',
  plainPrompt: 'sentence prompt',
  version: 4,
}

export interface FakeSettingsService {
  service: SettingsService
  snapshotCalls: number
  settings: SettingsSnapshot
  failSnapshot: boolean
}

export function createFakeSettings(
  overrides: Partial<SettingsSnapshot> = {},
): FakeSettingsService {
  const fake: FakeSettingsService = {
    snapshotCalls: 0,
    settings: {
      ...defaultSettings,
      ...overrides,
      ai: { ...defaultSettings.ai, ...(overrides.ai ?? {}) },
    },
    failSnapshot: false,
    service: {
      snapshot(): SettingsSnapshot {
        fake.snapshotCalls += 1
        if (fake.failSnapshot) throw new Error('settings unavailable')
        return fake.settings
      },
      saveTargetLanguage(_value: TargetLanguage): ValidationResult<void> {
        return { ok: true, value: undefined }
      },
      saveAiConnection(_value: {
        protocol: SettingsSnapshot['ai']['protocol']
        baseUrl: string
        model: string
      }): ValidationResult<void> {
        return { ok: true, value: undefined }
      },
      saveDictionaryPrompt(_value: string): ValidationResult<void> {
        return { ok: true, value: undefined }
      },
      savePlainPrompt(_value: string): ValidationResult<void> {
        return { ok: true, value: undefined }
      },
      resetDictionaryPrompt(): void {},
      resetPlainPrompt(): void {},
      subscribe(): () => void {
        return () => {}
      },
      dispose(): void {},
    },
  }
  return fake
}

export interface FakeCredentialsService {
  service: CredentialsService
  getCalls: CredentialName[]
  resolveAi(value: string | null): void
  rejectAi(reason: unknown): void
}

export function createFakeCredentials(options: {
  aiKey?: string | null
  failAi?: boolean
  deferAi?: boolean
  mwKey?: string | null
} = {}): FakeCredentialsService {
  const getCalls: CredentialName[] = []
  let resolveAi: ((value: string | null) => void) | null = null
  let rejectAi: ((reason: unknown) => void) | null = null
  let deferred = options.deferAi === true

  const service: CredentialsService = {
    get(name: CredentialName): Promise<string | null> {
      getCalls.push(name)
      if (name === 'mw') return Promise.resolve(options.mwKey ?? null)
      if (options.failAi) return Promise.reject(new Error('credential backend failed'))
      if (deferred) {
        deferred = false
        return new Promise<string | null>((resolve, reject) => {
          resolveAi = resolve
          rejectAi = reject
        })
      }
      return Promise.resolve(options.aiKey ?? 'test-ai-key')
    },
    async set(_name: CredentialName, _secret: string): Promise<CredentialStatus> {
      return { configured: true, backend: 'memory', sessionOnly: true }
    },
    async clear(_name: CredentialName): Promise<void> {},
    async status(name: CredentialName): Promise<CredentialStatus> {
      return { configured: name === 'ai', backend: 'memory', sessionOnly: true }
    },
    async clearAll(): Promise<void> {},
    dispose(): void {},
  }

  return {
    service,
    getCalls,
    resolveAi(value: string | null): void {
      resolveAi?.(value)
      resolveAi = null
    },
    rejectAi(reason: unknown): void {
      rejectAi?.(reason)
      rejectAi = null
    },
  }
}

export interface FakeControllerState {
  translations: TranslationContext[]
  closes: string[]
  retries: number
  active: boolean
  cardNode: Node | null
  inFlight: (identity: SelectionIdentity) => boolean
  disposed: boolean
}

export interface FakeController {
  controller: TranslationController
  state: FakeControllerState
}

export function createFakeController(): FakeController {
  const state: FakeControllerState = {
    translations: [],
    closes: [],
    retries: 0,
    active: false,
    cardNode: null,
    inFlight: () => false,
    disposed: false,
  }
  const controller: TranslationController = {
    translate(context: TranslationContext): void {
      state.translations.push(context)
      state.active = true
    },
    retry(): void {
      state.retries += 1
    },
    close(reason: string): void {
      state.closes.push(reason)
      state.active = false
    },
    isInFlight(identity: SelectionIdentity): boolean {
      return state.inFlight(identity)
    },
    hasActiveCard(): boolean {
      return state.active
    },
    cardContains(node: Node): boolean {
      return !!state.cardNode && state.cardNode.contains(node)
    },
    dispose(): void {
      state.disposed = true
    },
  }
  return { controller, state }
}

export interface FakeFacade {
  facade: ZoteroFacade
  listeners: Array<{
    type: string
    handler: (event: ReaderPopupEvent) => void
    pluginId?: string
  }>
}

export function createFakeFacade(): FakeFacade {
  const listeners: FakeFacade['listeners'] = []
  const facade: ZoteroFacade = {
    openPreferences(): void {},
    launchURL(): void {},
    registerReaderListener(type, handler, pluginId): void {
      listeners.push({ type, handler, pluginId })
    },
    unregisterReaderListener(type, handler): void {
      for (let index = listeners.length - 1; index >= 0; index -= 1) {
        if (listeners[index].type === type && listeners[index].handler === handler) {
          listeners.splice(index, 1)
        }
      }
    },
    registerNotifierObserver(): number {
      return 1
    },
    unregisterNotifierObserver(): void {},
    getDataDirectory(): string {
      return '/tmp/ztr'
    },
    getLocale(): string {
      return 'en-US'
    },
    getVersion(): string {
      return '0.1.0'
    },
  }
  return { facade, listeners }
}

export interface LoggedEvent {
  level: 'debug' | 'info' | 'warn' | 'error'
  event: string
  fields?: Record<string, unknown>
}

export interface FakeLogger {
  logger: Logger
  events: LoggedEvent[]
}

export function createFakeLogger(): FakeLogger {
  const events: LoggedEvent[] = []
  const make = (level: LoggedEvent['level']) => (
    event: string,
    fields?: Record<string, unknown>,
  ): void => {
    events.push({ level, event, fields })
  }
  return {
    logger: {
      debug: make('debug'),
      info: make('info'),
      warn: make('warn'),
      error: make('error'),
    },
    events,
  }
}

export interface PopupOptions {
  needle?: string
  text?: string
  position?: unknown
  pageLabel?: string
  reader?: unknown
  rects?: Rect[]
  anchorPoint?: readonly [number, number]
  rectParam?: [number, number, number, number]
}

export interface Harness {
  fixture: ReaderFixture
  /** Outer reader UI document hosting the popup, button, and card. */
  doc: Document
  /** Nested viewer document holding the text layer, when the fixture models one. */
  viewer: ViewerFixture | null
  /** Document that owns the live selection (viewer doc, or popup doc in same-doc mode). */
  selectionDoc: Document
  append: PopupAppend
  integration: ReturnType<typeof createReaderIntegration>
  analyzer: FakeSelectionAnalyzer
  context: FakeContextExtractor
  positioning: FakePositioning
  settings: FakeSettingsService
  credentials: FakeCredentialsService
  controller: FakeController
  facade: FakeFacade
  logger: FakeLogger
  localizer: Localizer
  deltas: {
    render(options?: PopupOptions): RenderResult
    buttons(): HTMLButtonElement[]
    lastButton(): HTMLButtonElement
    click(button?: HTMLButtonElement): void
  }
}

export interface RenderResult {
  range: Range
  event: ReaderPopupEvent
  button: HTMLButtonElement | null
}

export function makePopupEvent(
  doc: Document,
  append: PopupAppend,
  options: PopupOptions = {},
): ReaderPopupEvent {
  const annotation: Record<string, unknown> = {
    text: options.text ?? 'went',
  }
  if (options.position !== undefined) annotation.position = options.position
  if (options.pageLabel !== undefined) annotation.pageLabel = options.pageLabel
  const params: Record<string, unknown> = { annotation }
  if (options.rectParam) params.rect = options.rectParam
  if (options.anchorPoint) params.anchorPoint = options.anchorPoint
  return {
    reader: options.reader ?? {},
    doc,
    params,
    append: append.append,
  } as unknown as ReaderPopupEvent
}

export interface HarnessOptions {
  cloneNodes?: boolean
  html?: string
  viewerHtml?: string
  /** Model content rendered directly in the popup document (snapshot-like). */
  sameDoc?: boolean
  anchor?: Rect | null
  settings?: Partial<SettingsSnapshot>
  aiKey?: string | null
  failAi?: boolean
  deferAi?: boolean
  deps?: Partial<ReaderIntegrationDeps>
}

export function createHarness(options: HarnessOptions = {}): Harness {
  const sameDoc = options.sameDoc === true
  const fixture = sameDoc
    ? createReaderDoc(options.html ?? standardReaderHtml())
    : createReaderDoc(
        options.html ?? standardReaderPopupHtml(),
        options.viewerHtml ?? standardViewerHtml(),
      )
  if (!sameDoc && !fixture.viewer) throw new Error('nested viewer fixture is unavailable')
  const selectionDoc = fixture.viewer?.doc ?? fixture.doc
  const append = createPopupAppend(fixture.doc, { cloneNodes: options.cloneNodes })
  const analyzer = createFakeSelectionAnalyzer()
  const context = createFakeContextExtractor()
  const positioning = createFakePositioning(
    options.anchor === undefined ? rect(100, 80, 220, 100) : options.anchor,
  )
  const settings = createFakeSettings(options.settings)
  const credentials = createFakeCredentials({
    aiKey: options.aiKey,
    failAi: options.failAi,
    deferAi: options.deferAi,
    mwKey: null,
  })
  const controller = createFakeController()
  const facade = createFakeFacade()
  const logger = createFakeLogger()
  const localizer = createFakeLocalizer({ 'translate-button': 'Translate' })

  const integration = createReaderIntegration({
    facade: facade.facade,
    controller: controller.controller,
    selection: analyzer.analyzer,
    context: context.extractor,
    positioning: positioning.positioning,
    settings: settings.service,
    credentials: credentials.service,
    localizer,
    logger: logger.logger,
    ...options.deps,
  })

  const harness: Harness = {
    fixture,
    doc: fixture.doc,
    viewer: fixture.viewer,
    selectionDoc,
    append,
    integration,
    analyzer,
    context,
    positioning,
    settings,
    credentials,
    controller,
    facade,
    logger,
    localizer,
    deltas: {
      render(renderOptions: PopupOptions = {}): RenderResult {
        const needle = renderOptions.needle ?? renderOptions.text ?? 'went'
        const range = selectText(harness.selectionDoc, needle)
        if (renderOptions.rects) stubRangeRects(range, renderOptions.rects)
        const event = makePopupEvent(harness.doc, harness.append, renderOptions)
        harness.integration.handleRenderTextSelectionPopup(event)
        const buttons = harness.deltas.buttons()
        return {
          range,
          event,
          button: buttons.length ? buttons[buttons.length - 1] : null,
        }
      },
      buttons(): HTMLButtonElement[] {
        return Array.from(
          harness.doc.querySelectorAll<HTMLButtonElement>('[data-ztr-translate]'),
        )
      },
      lastButton(): HTMLButtonElement {
        const buttons = harness.deltas.buttons()
        if (!buttons.length) throw new Error('no translate button injected')
        return buttons[buttons.length - 1]
      },
      click(button?: HTMLButtonElement): void {
        ;(button ?? harness.deltas.lastButton()).click()
      },
    },
  }
  return harness
}

export async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

export function firePointerDown(node: Node): Event {
  const view = node.ownerDocument?.defaultView
  const Ctor = (view as unknown as { Event: typeof Event } | null)?.Event ?? Event
  const event = new Ctor('pointerdown', { bubbles: true, cancelable: true })
  node.dispatchEvent(event)
  return event
}

export function fireScroll(node: Node): Event {
  const view = node.ownerDocument?.defaultView
  const Ctor = (view as unknown as { Event: typeof Event } | null)?.Event ?? Event
  const event = new Ctor('scroll', { bubbles: true, cancelable: false })
  node.dispatchEvent(event)
  return event
}

export function fireEscape(doc: Document): KeyboardEvent {
  const view = doc.defaultView
  if (!view) throw new Error('missing window')
  const event = new view.KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
  })
  ;(doc.body ?? doc).dispatchEvent(event)
  return event
}

export function fireWindowEvent(doc: Document, type: string): Event {
  const view = doc.defaultView
  if (!view) throw new Error('missing window')
  const event = new view.Event(type, { bubbles: false, cancelable: false })
  view.dispatchEvent(event)
  return event
}

export function fireDocumentEvent(doc: Document, type: string): Event {
  const view = doc.defaultView
  if (!view) throw new Error('missing window')
  const event = new view.Event(type, { bubbles: false, cancelable: false })
  doc.dispatchEvent(event)
  return event
}
