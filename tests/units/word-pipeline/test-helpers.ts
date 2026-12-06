import { DEFAULT_DICTIONARY_PROMPT } from '../../../src/foundation/defaults'
import type {
  AiClient,
  DictionaryService,
  LanguageDetector,
  MwTools,
  PromptEngine,
  WordPipeline,
} from '../../../src/foundation/interfaces'
import type { Logger } from '../../../src/foundation/ports'
import type {
  AiConfig,
  Branch,
  CardEvent,
  ClassificationResult,
  DictionaryCandidate,
  DictionaryResult,
  DictionaryStatus,
  SelectionInput,
  SettingsSnapshot,
  TargetLanguage,
  ValidationResult,
  DictionaryAiPayload,
  WordContext,
  WordInput,
  WordResult,
} from '../../../src/foundation/types'
import { createWordPipeline } from '../../../src/units/word-pipeline'

export const defaultSettings: SettingsSnapshot = {
  targetLanguage: 'zh-Hans',
  ai: {
    protocol: 'openai-chat',
    baseUrl: 'https://api.example.com/v1',
    model: 'test-model',
  },
  dictionaryPrompt: DEFAULT_DICTIONARY_PROMPT,
  plainPrompt: 'Translate {{selection}} into {{target_language}}.\nContext: {{context}}',
  version: 1,
}

export const defaultAiConfig: AiConfig = {
  ...defaultSettings.ai,
  apiKey: 'test-key',
}

export const defaultPayload: DictionaryAiPayload = {
  lemma: 'go',
  context_sense_id: 'go:1#0',
  meaning_in_context: '去；前往',
}

export function makeInput(overrides: {
  selection?: Partial<SelectionInput>
  classification?: Partial<ClassificationResult>
  context?: Partial<WordContext>
  settings?: Partial<SettingsSnapshot>
  aiConfig?: Partial<AiConfig>
  dictionaryResult?: DictionaryResult
} = {}): WordInput {
  const selection: SelectionInput = {
    text: 'went',
    trimmed: 'went',
    ...overrides.selection,
  }
  const classification: ClassificationResult = {
    kind: 'word',
    text: 'went',
    word: 'went',
    displayWord: 'went',
    ...overrides.classification,
  }
  return {
    selection,
    classification,
    context: {
      sentence: 'We went home after the lecture.',
      ...overrides.context,
    },
    settings: { ...defaultSettings, ...overrides.settings },
    aiConfig: { ...defaultAiConfig, ...overrides.aiConfig },
    ...(overrides.dictionaryResult
      ? { dictionaryResult: overrides.dictionaryResult }
      : {}),
  }
}

export function makeCandidate(
  overrides: Partial<DictionaryCandidate> = {},
): DictionaryCandidate {
  return {
    entryId: 'go:1',
    lemma: 'go',
    partOfSpeech: 'verb',
    ipa: '/ˈɡoʊ/',
    audio: 'go001',
    senses: [
      { id: 'go:1#0', definition: 'to move or travel to a place' },
      { id: 'go:1#1', definition: 'to leave a place' },
    ],
    ...overrides,
  }
}

export const hitLookup = {
  query: 'went',
  candidates: [makeCandidate()],
  fetchedAt: 1700000000000,
}

export function makeDictionaryResult(
  overrides: Partial<DictionaryResult> = {},
): DictionaryResult {
  return {
    status: 'hit',
    available: true,
    lookup: hitLookup,
    retryable: false,
    source: 'network',
    messageKey: 'card-attribution',
    ...overrides,
  }
}

export function makeWordResult(overrides: Partial<WordResult> = {}): WordResult {
  return {
    word: 'went',
    displayWord: 'went',
    lemma: 'go',
    partOfSpeech: 'verb',
    ipa: '/ˈɡoʊ/',
    audioUrl: 'go001',
    meaningInContext: '去；前往',
    englishDefinition: 'to move or travel to a place',
    dictionaryStatus: 'hit',
    usedDictionary: true,
    diagnostics: [],
    ...overrides,
  }
}

interface FakeDictionary extends DictionaryService {
  calls: Array<{ word: string; signal: AbortSignal }>
}

function fakeDictionary(
  handler?: (word: string, signal: AbortSignal) => Promise<DictionaryResult>,
): FakeDictionary {
  const calls: FakeDictionary['calls'] = []
  return {
    calls,
    lookup: (word, signal) => {
      calls.push({ word, signal })
      return handler ? handler(word, signal) : Promise.resolve(makeDictionaryResult())
    },
    async testConnection() {
      return { elapsedMs: 1 }
    },
  }
}

type AiCompleteInput = Parameters<AiClient['complete']>[0]
type AiCompleteOutput = Awaited<ReturnType<AiClient['complete']>>

interface FakeAi extends AiClient {
  calls: AiCompleteInput[]
}

function fakeAi(
  handler?: (input: AiCompleteInput) => Promise<AiCompleteOutput>,
): FakeAi {
  const calls: FakeAi['calls'] = []
  return {
    calls,
    complete: input => {
      calls.push(input)
      return handler
        ? handler(input)
        : Promise.resolve({ text: JSON.stringify(defaultPayload), truncated: false })
    },
    async stream() {
      throw new Error('word pipeline must not stream')
    },
    async testConnection() {
      return { elapsedMs: 1 }
    },
  }
}

type BuildWordInput = Parameters<PromptEngine['buildDictionaryPrompt']>[0]
type BuildPlainInput = Parameters<PromptEngine['buildPlainPrompt']>[0]

function invalidWordResponse(): ValidationResult<DictionaryAiPayload> {
  return {
    ok: false,
    errors: [
      {
        field: 'response',
        code: 'ai-invalid-json',
        messageKey: 'error-ai-invalid-json',
      },
    ],
  }
}

function defaultParseDictionaryResponse(text: string): ValidationResult<DictionaryAiPayload> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  }
  catch {
    return invalidWordResponse()
  }
  if (!parsed || typeof parsed !== 'object') return invalidWordResponse()
  const value = parsed as DictionaryAiPayload
  if (
    typeof value.lemma !== 'string'
    || typeof value.context_sense_id !== 'string'
    || typeof value.meaning_in_context !== 'string'
    || !value.meaning_in_context.trim()
  ) {
    return invalidWordResponse()
  }
  return { ok: true, value }
}

interface FakePrompt extends PromptEngine {
  buildInputs: BuildWordInput[]
  plainBuildInputs: BuildPlainInput[]
  parseTexts: string[]
}

function fakePrompt(options: {
  build?: (input: BuildWordInput) => string
  buildPlain?: (input: BuildPlainInput) => string
  parse?: (text: string) => ValidationResult<DictionaryAiPayload>
} = {}): FakePrompt {
  const buildInputs: BuildWordInput[] = []
  const plainBuildInputs: BuildPlainInput[] = []
  const parseTexts: string[] = []
  return {
    buildInputs,
    plainBuildInputs,
    parseTexts,
    validateDictionaryPrompt: () => ({ ok: true, value: undefined }),
    validatePlainPrompt: () => ({ ok: true, value: undefined }),
    buildDictionaryPrompt: input => {
      buildInputs.push(input)
      return options.build ? options.build(input) : `PROMPT:${input.word}`
    },
    buildPlainPrompt: input => {
      plainBuildInputs.push(input)
      return options.buildPlain ? options.buildPlain(input) : `PLAIN:${input.selection}`
    },
    renderTestPrompt: () => '',
    parseDictionaryResponse: text => {
      parseTexts.push(text)
      return (options.parse ?? defaultParseDictionaryResponse)(text)
    },
  }
}

type AssembleInput = {
  payload: DictionaryAiPayload
  result: DictionaryResult
  originalWord: string
}

type AssemblePlainInput = {
  meaning: string
  result: DictionaryResult
  originalWord: string
}

interface FakeMw extends MwTools {
  referenceCalls: Array<{
    result: DictionaryResult
    word: string
    reference: unknown
  }>
  assembleCalls: AssembleInput[]
  assemblePlainCalls: AssemblePlainInput[]
}

const defaultReference = {
  available: false,
  word: 'went',
  reason: 'dictionary-no-entry',
}

function fakeMw(options: {
  reference?: unknown
  assemble?: (
    payload: DictionaryAiPayload,
    result: DictionaryResult,
    originalWord: string,
  ) => WordResult
  assemblePlain?: (
    meaning: string,
    result: DictionaryResult,
    originalWord: string,
  ) => WordResult
} = {}): FakeMw {
  const referenceCalls: FakeMw['referenceCalls'] = []
  const assembleCalls: AssembleInput[] = []
  const assemblePlainCalls: AssemblePlainInput[] = []
  return {
    referenceCalls,
    assembleCalls,
    assemblePlainCalls,
    normalize: () => hitLookup,
    buildReference: (result, word) => {
      const reference = options.reference ?? defaultReference
      referenceCalls.push({ result, word, reference })
      return reference
    },
    assemble: (payload, result, originalWord) => {
      assembleCalls.push({ payload, result, originalWord })
      if (options.assemble) return options.assemble(payload, result, originalWord)
      return makeWordResult({
        word: originalWord,
        displayWord: originalWord,
        lemma: payload.lemma || originalWord,
        meaningInContext: payload.meaning_in_context,
        dictionaryStatus: result.status,
        usedDictionary: result.available,
      })
    },
    assemblePlain: (meaning, result, originalWord) => {
      assemblePlainCalls.push({ meaning, result, originalWord })
      if (options.assemblePlain) return options.assemblePlain(meaning, result, originalWord)
      return makeWordResult({
        word: originalWord,
        displayWord: originalWord,
        lemma: originalWord,
        partOfSpeech: undefined,
        ipa: undefined,
        audioUrl: undefined,
        meaningInContext: meaning,
        englishDefinition: undefined,
        dictionaryStatus: result.status,
        usedDictionary: false,
      })
    },
    pronunciationUrl: () => undefined,
    isPronunciationUrl: () => false,
  }
}

interface LanguageCall {
  text: string
  branch: Branch
  target: TargetLanguage
}

interface FakeLanguage extends LanguageDetector {
  calls: LanguageCall[]
}

function fakeLanguage(same: boolean): FakeLanguage {
  const calls: LanguageCall[] = []
  return {
    calls,
    detect: () => ({ code: 'en', confidence: 1 }),
    isSameLanguage: (text, branch, target) => {
      calls.push({ text, branch, target })
      return same
    },
  }
}

export class RecordingLogger implements Logger {
  readonly entries: Array<{
    level: 'debug' | 'info' | 'warn' | 'error'
    event: string
    fields?: Record<string, unknown>
  }> = []

  debug(event: string, fields?: Record<string, unknown>): void {
    this.entries.push({ level: 'debug', event, fields })
  }

  info(event: string, fields?: Record<string, unknown>): void {
    this.entries.push({ level: 'info', event, fields })
  }

  warn(event: string, fields?: Record<string, unknown>): void {
    this.entries.push({ level: 'warn', event, fields })
  }

  error(event: string, fields?: Record<string, unknown>): void {
    this.entries.push({ level: 'error', event, fields })
  }
}

export interface Harness {
  pipeline: WordPipeline
  events: CardEvent[]
  emitter: { emit(event: CardEvent): void }
  dictionary: FakeDictionary
  ai: FakeAi
  prompt: FakePrompt
  mw: FakeMw
  language: FakeLanguage
  logger: RecordingLogger
}

export function createHarness(options: {
  sameLanguage?: boolean
  dictionary?: (word: string, signal: AbortSignal) => Promise<DictionaryResult>
  ai?: (input: AiCompleteInput) => Promise<AiCompleteOutput>
  prompt?: {
    build?: (input: BuildWordInput) => string
    buildPlain?: (input: BuildPlainInput) => string
    parse?: (text: string) => ValidationResult<DictionaryAiPayload>
  }
  mw?: {
    reference?: unknown
    assemble?: (
      payload: DictionaryAiPayload,
      result: DictionaryResult,
      originalWord: string,
    ) => WordResult
    assemblePlain?: (
      meaning: string,
      result: DictionaryResult,
      originalWord: string,
    ) => WordResult
  }
} = {}): Harness {
  const events: CardEvent[] = []
  const dictionary = fakeDictionary(options.dictionary)
  const ai = fakeAi(options.ai)
  const prompt = fakePrompt(options.prompt)
  const mw = fakeMw(options.mw)
  const language = fakeLanguage(options.sameLanguage ?? false)
  const logger = new RecordingLogger()
  const pipeline = createWordPipeline({
    dictionary,
    ai,
    prompt,
    mw,
    language,
    logger,
  })
  return {
    pipeline,
    events,
    emitter: {
      emit(event: CardEvent): void {
        events.push(event)
      },
    },
    dictionary,
    ai,
    prompt,
    mw,
    language,
    logger,
  }
}

type EventOf<T extends CardEvent['type']> = Extract<CardEvent, { type: T }>

export function pickEvent<T extends CardEvent['type']>(
  events: CardEvent[],
  type: T,
): EventOf<T> {
  const event = events.find((item): item is EventOf<T> => item.type === type)
  if (!event) throw new Error(`expected event ${type}`)
  return event
}

export function eventTypes(events: CardEvent[]): CardEvent['type'][] {
  return events.map(event => event.type)
}
