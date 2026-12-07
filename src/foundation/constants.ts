import type { L10nKey } from './l10n'
import type { AiProtocol, TargetLanguage } from './types'

export const PLUGIN_ID = 'zotero-selection-translate@example.com'
export const PANE_ID = 'zotero-selection-translate-pane'
export const DATA_DIR_NAME = 'zotero-selection-translate'
export const SETTINGS_VERSION = 1

export const PREF_PREFIX = 'extensions.zotero.'
export const PREF_SHORT_KEYS = [
  'zoteroSelectionTranslate.targetLanguage',
  'zoteroSelectionTranslate.ai.protocol',
  'zoteroSelectionTranslate.ai.baseUrl',
  'zoteroSelectionTranslate.ai.model',
  'zoteroSelectionTranslate.ai.prompt.dictionary',
  'zoteroSelectionTranslate.ai.prompt.plain',
] as const
export const PREF_KEYS = {
  targetLanguage: PREF_SHORT_KEYS[0],
  protocol: PREF_SHORT_KEYS[1],
  baseUrl: PREF_SHORT_KEYS[2],
  model: PREF_SHORT_KEYS[3],
  dictionaryPrompt: PREF_SHORT_KEYS[4],
  plainPrompt: PREF_SHORT_KEYS[5],
} as const

export const TARGET_LANGUAGES: readonly TargetLanguage[] = [
  'zh-Hans',
  'zh-Hant',
  'en',
  'ja',
  'ko',
  'fr',
  'de',
  'es',
  'ru',
]

export const AI_PROTOCOLS: readonly AiProtocol[] = [
  'openai-chat',
  'openai-responses',
  'anthropic-messages',
  'gemini',
]

export const DEFAULT_TARGET_LANGUAGE: TargetLanguage = 'zh-Hans'
export const DEFAULT_AI_PROTOCOL: AiProtocol = 'openai-chat'

export const CONTEXT = {
  /** 单词上下文在源文本中向前/向后读取的字符数。 */
  windowRadius: 800,
} as const

export const TIME = {
  dictionaryTimeoutMs: 8_000,
  wordAiTimeoutMs: 60_000,
  sentenceConnectTimeoutMs: 20_000,
  sentenceIdleTimeoutMs: 30_000,
  sentenceTotalTimeoutMs: 5 * 60_000,
  testConnectionTimeoutMs: 20_000,
  audioTimeoutMs: 15_000,
} as const

export const LIMITS = {
  maxResponseBytes: 1024 * 1024,
  maxStreamBytes: 1024 * 1024,
  maxAudioBytes: 1024 * 1024,
  maxDictionaryReferenceBytes: 32 * 1024,
  maxPromptBytes: 32 * 1024,
  maxSelectionBytes: 1024 * 1024,
  maxMeaningChars: 2000,
  maxDefinitionChars: 400,
  maxBaseUrlLength: 2048,
  maxModelLength: 200,
  maxKeyLength: 4096,
  maxDetailChars: 200,
  lookupsCacheBytes: 16 * 1024 * 1024,
  audioCacheBytes: 50 * 1024 * 1024,
  maxWordCandidates: 8,
  maxSensesPerEntry: 6,
  maxTotalSenses: 24,
} as const

export const MAX_TOKENS = {
  word: 1024,
  sentence: 8192,
  test: 64,
} as const

export const DICTIONARY = {
  endpoint: 'https://www.dictionaryapi.com/api/v3/references/learners/json',
  product: 'learners',
  schemaVersion: 1,
  audioBase: 'https://media.merriam-webster.com/audio/prons/en/us/mp3',
  attributionUrl: 'https://www.merriam-webster.com/',
} as const

export const CARD = {
  width: 360,
  maxHeightPx: 480,
  maxHeightRatio: 0.6,
  gap: 8,
  margin: 12,
  zIndex: 10_000,
  minFallbackWidth: 360,
  minFallbackHeight: 240,
} as const

export const DOM = {
  cardAttr: 'data-ztr-card',
  roleAttr: 'data-ztr-role',
  actionAttr: 'data-ztr-action',
  phaseAttr: 'data-ztr-phase',
  translateButtonAttr: 'data-ztr-translate',
  selectionIdAttr: 'data-ztr-selection',
  cardSelector: '[data-ztr-card]',
  roleSelector: (role: string) => `[data-ztr-role="${role}"]`,
  actionSelector: (action: string) => `[data-ztr-action="${action}"]`,
} as const

export const PROTOCOL_LABEL_KEYS: Record<AiProtocol, L10nKey> = {
  'openai-chat': 'protocol-openai-chat',
  'openai-responses': 'protocol-openai-responses',
  'anthropic-messages': 'protocol-anthropic-messages',
  gemini: 'protocol-gemini',
}

export const LANGUAGE_LABEL_KEYS: Record<TargetLanguage, L10nKey> = {
  'zh-Hans': 'language-zh-Hans',
  'zh-Hant': 'language-zh-Hant',
  en: 'language-en',
  ja: 'language-ja',
  ko: 'language-ko',
  fr: 'language-fr',
  de: 'language-de',
  es: 'language-es',
  ru: 'language-ru',
}

export const ERROR_CODES = {
  cancelled: 'cancelled',
  aiAuth: 'ai-auth',
  aiRateLimit: 'ai-rate-limit',
  aiServer: 'ai-server',
  aiNetwork: 'ai-network',
  aiInvalidJson: 'ai-invalid-json',
  aiTruncated: 'ai-truncated',
  aiRefused: 'ai-refused',
  aiStreamUnavailable: 'ai-stream-unavailable',
  aiResponseTooLarge: 'ai-response-too-large',
  textTooLarge: 'text-too-large',
  requestTooLarge: 'request-too-large',
  credentialUnavailable: 'credential-unavailable',
  settingsIncomplete: 'settings-incomplete',
  settingsInvalid: 'settings-invalid',
  cacheUnavailable: 'cache-unavailable',
  unknown: 'unknown',
} as const
