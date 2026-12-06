import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_AI_PROTOCOL,
  DEFAULT_TARGET_LANGUAGE,
} from '../../../src/foundation/constants'
import {
  DEFAULT_PLAIN_PROMPT,
  DEFAULT_DICTIONARY_PROMPT,
} from '../../../src/foundation/defaults'
import type {
  DictionaryTestConnectionInput,
  PluginPublicApi,
  TestConnectionInput,
  TestConnectionResult,
} from '../../../src/foundation/interfaces'
import type { L10nKey } from '../../../src/foundation/l10n'
import type {
  AiProtocol,
  CacheStats,
  CredentialName,
  CredentialStatus,
  FieldError,
  SettingsSnapshot,
  TargetLanguage,
  ValidationResult,
} from '../../../src/foundation/types'

type SupportedTestLocale = 'zh-CN' | 'en-US'

const LANGUAGE_NAMES: Record<TargetLanguage, string> = {
  'zh-Hans': '简体中文',
  'zh-Hant': '繁體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  fr: 'Français',
  de: 'Deutsch',
  es: 'Español',
  ru: 'Русский',
}

const messageCache = new Map<SupportedTestLocale, Record<string, string>>()

/** Test-only fixture reader so the fake does not import another unit. */
function loadMessages(locale: SupportedTestLocale): Record<string, string> {
  const cached = messageCache.get(locale)
  if (cached) return cached
  const file = fileURLToPath(new URL(
    `../../../locale/${locale}/zotero-selection-translate.ftl`,
    import.meta.url,
  ))
  const messages: Record<string, string> = {}
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Za-z0-9_-]+)\s*=\s?(.*)$/.exec(line)
    if (match) messages[match[1]] = match[2]
  }
  messageCache.set(locale, messages)
  return messages
}

export interface FakeCalls {
  saveTargetLanguage: TargetLanguage[]
  saveAiConnection: Array<{
    protocol: AiProtocol
    baseUrl: string
    model: string
  }>
  saveDictionaryPrompt: string[]
  savePlainPrompt: string[]
  resetDictionaryPrompt: number
  resetPlainPrompt: number
  credentialGet: CredentialName[]
  credentialSet: Array<{ name: CredentialName; secret: string }>
  credentialClear: CredentialName[]
  credentialStatus: CredentialName[]
  cacheStats: number
  cacheClearLookups: number
  cacheClearAudio: number
  testConnection: TestConnectionInput[]
  testDictionaryConnection: DictionaryTestConnectionInput[]
  openPreferences: number
}

export interface FakePreferencesApi extends PluginPublicApi {
  calls: FakeCalls
  getSnapshot(): SettingsSnapshot
  setSnapshot(snapshot: SettingsSnapshot): void
  setCredentialStatus(name: CredentialName, status: CredentialStatus): void
  getCredentialStatus(name: CredentialName): CredentialStatus
  setCacheStats(stats: CacheStats): void
  setTestConnectionResult(
    result: TestConnectionResult
      | ((input: TestConnectionInput) => Promise<TestConnectionResult>),
  ): void
  setTestDictionaryConnectionResult(
    result: TestConnectionResult
      | ((input: DictionaryTestConnectionInput) => Promise<TestConnectionResult>),
  ): void
  setSaveAiErrors(errors: FieldError[] | null): void
  setSaveTargetErrors(errors: FieldError[] | null): void
  setSaveDictionaryPromptErrors(errors: FieldError[] | null): void
  setSavePlainPromptErrors(errors: FieldError[] | null): void
  setCredentialSetError(value: boolean): void
  setCredentialClearError(value: boolean): void
  setCredentialStatusError(value: boolean): void
  setCacheStatsError(value: boolean): void
  setCacheClearError(value: boolean): void
}

export interface FakeApiOptions {
  snapshot?: SettingsSnapshot
  locale?: string
  version?: string
  aiStatus?: CredentialStatus
  mwStatus?: CredentialStatus
  cacheStats?: CacheStats
  testResult?: TestConnectionResult
  dictionaryTestResult?: TestConnectionResult
}

function copySnapshot(snapshot: SettingsSnapshot): SettingsSnapshot {
  return { ...snapshot, ai: { ...snapshot.ai } }
}

function missingStatus(): CredentialStatus {
  return { configured: false, backend: 'os-key-store', sessionOnly: false }
}

export function makeSnapshot(
  overrides: Partial<SettingsSnapshot> = {},
): SettingsSnapshot {
  const { ai: aiOverride, ...rest } = overrides
  return {
    targetLanguage: DEFAULT_TARGET_LANGUAGE,
    ai: {
      protocol: DEFAULT_AI_PROTOCOL,
      baseUrl: 'https://api.example.com/v1',
      model: 'test-model',
      ...(aiOverride ?? {}),
    },
    dictionaryPrompt: DEFAULT_DICTIONARY_PROMPT,
    plainPrompt: DEFAULT_PLAIN_PROMPT,
    version: 3,
    ...rest,
  }
}

function emptyStats(): CacheStats {
  return {
    lookups: { entries: 0, bytes: 0 },
    audio: { entries: 0, bytes: 0 },
    available: true,
  }
}

function formatMessage(
  template: string,
  params?: Record<string, string | number>,
): string {
  return template.replace(
    /\{\s*\$([A-Za-z][A-Za-z0-9_-]*)\s*\}/g,
    (_match, name: string) =>
      params && Object.prototype.hasOwnProperty.call(params, name)
        ? String(params[name])
        : '',
  )
}

export function createFakeApi(options: FakeApiOptions = {}): FakePreferencesApi {
  const locale: SupportedTestLocale = options.locale === 'en-US' ? 'en-US' : 'zh-CN'
  const strings = loadMessages(locale)
  let snapshotValue = copySnapshot(options.snapshot ?? makeSnapshot())
  const credentialStatusValue: Record<CredentialName, CredentialStatus> = {
    ai: { ...(options.aiStatus ?? missingStatus()) },
    mw: { ...(options.mwStatus ?? missingStatus()) },
  }
  let cacheStatsValue = {
    ...(options.cacheStats ?? emptyStats()),
    lookups: { ...(options.cacheStats?.lookups ?? { entries: 0, bytes: 0 }) },
    audio: { ...(options.cacheStats?.audio ?? { entries: 0, bytes: 0 }) },
  }
  let testResult: TestConnectionResult
    | ((input: TestConnectionInput) => Promise<TestConnectionResult>) =
    options.testResult ?? { ok: true, elapsedMs: 42 }
  let dictionaryTestResult: TestConnectionResult
    | ((input: DictionaryTestConnectionInput) => Promise<TestConnectionResult>) =
    options.dictionaryTestResult ?? { ok: true, elapsedMs: 42 }
  let saveAiErrors: FieldError[] | null = null
  let saveTargetErrors: FieldError[] | null = null
  let saveDictionaryPromptErrors: FieldError[] | null = null
  let savePlainPromptErrors: FieldError[] | null = null
  let credentialSetError = false
  let credentialClearError = false
  let credentialStatusError = false
  let cacheStatsError = false
  let cacheClearError = false

  const calls: FakeCalls = {
    saveTargetLanguage: [],
    saveAiConnection: [],
    saveDictionaryPrompt: [],
    savePlainPrompt: [],
    resetDictionaryPrompt: 0,
    resetPlainPrompt: 0,
    credentialGet: [],
    credentialSet: [],
    credentialClear: [],
    credentialStatus: [],
    cacheStats: 0,
    cacheClearLookups: 0,
    cacheClearAudio: 0,
    testConnection: [],
    testDictionaryConnection: [],
    openPreferences: 0,
  }

  const ok = (): ValidationResult<void> => ({ ok: true, value: undefined })

  const settings: PluginPublicApi['settings'] = {
    snapshot: () => copySnapshot(snapshotValue),
    saveTargetLanguage: (value: TargetLanguage): ValidationResult<void> => {
      calls.saveTargetLanguage.push(value)
      if (saveTargetErrors) return { ok: false, errors: saveTargetErrors }
      snapshotValue = { ...snapshotValue, targetLanguage: value, version: snapshotValue.version + 1 }
      return ok()
    },
    saveAiConnection: (value): ValidationResult<void> => {
      calls.saveAiConnection.push({ ...value })
      if (saveAiErrors) return { ok: false, errors: saveAiErrors }
      snapshotValue = {
        ...snapshotValue,
        ai: { ...value },
        version: snapshotValue.version + 1,
      }
      return ok()
    },
    saveDictionaryPrompt: (value: string): ValidationResult<void> => {
      calls.saveDictionaryPrompt.push(value)
      if (saveDictionaryPromptErrors) return { ok: false, errors: saveDictionaryPromptErrors }
      snapshotValue = { ...snapshotValue, dictionaryPrompt: value, version: snapshotValue.version + 1 }
      return ok()
    },
    savePlainPrompt: (value: string): ValidationResult<void> => {
      calls.savePlainPrompt.push(value)
      if (savePlainPromptErrors) return { ok: false, errors: savePlainPromptErrors }
      snapshotValue = {
        ...snapshotValue,
        plainPrompt: value,
        version: snapshotValue.version + 1,
      }
      return ok()
    },
    resetDictionaryPrompt: (): void => {
      calls.resetDictionaryPrompt += 1
      snapshotValue = {
        ...snapshotValue,
        dictionaryPrompt: DEFAULT_DICTIONARY_PROMPT,
        version: snapshotValue.version + 1,
      }
    },
    resetPlainPrompt: (): void => {
      calls.resetPlainPrompt += 1
      snapshotValue = {
        ...snapshotValue,
        plainPrompt: DEFAULT_PLAIN_PROMPT,
        version: snapshotValue.version + 1,
      }
    },
    subscribe: () => () => {},
    dispose: () => {},
  }

  const credentials: PluginPublicApi['credentials'] = {
    get: async (name: CredentialName): Promise<string | null> => {
      calls.credentialGet.push(name)
      return null
    },
    set: async (name: CredentialName, secret: string): Promise<CredentialStatus> => {
      calls.credentialSet.push({ name, secret })
      if (credentialSetError) throw new Error('credential set failed')
      const trimmed = secret.trim()
      const status: CredentialStatus = {
        configured: true,
        masked: Array.from(trimmed).length > 4
          ? Array.from(trimmed).slice(-4).join('')
          : '…',
        backend: 'os-key-store',
        sessionOnly: false,
      }
      credentialStatusValue[name] = status
      return { ...status }
    },
    clear: async (name: CredentialName): Promise<void> => {
      calls.credentialClear.push(name)
      if (credentialClearError) throw new Error('credential clear failed')
      credentialStatusValue[name] = missingStatus()
    },
    status: async (name: CredentialName): Promise<CredentialStatus> => {
      calls.credentialStatus.push(name)
      if (credentialStatusError) throw new Error('credential status failed')
      return { ...credentialStatusValue[name] }
    },
    clearAll: async (): Promise<void> => {
      credentialStatusValue.ai = missingStatus()
      credentialStatusValue.mw = missingStatus()
    },
    dispose: () => {},
  }

  const cache: PluginPublicApi['cache'] = {
    ready: async () => {},
    getLookup: async () => null,
    getStaleLookup: async () => null,
    putLookup: async () => {},
    getAudio: async () => null,
    putAudio: async () => {},
    stats: async (): Promise<CacheStats> => {
      calls.cacheStats += 1
      if (cacheStatsError) throw new Error('cache stats failed')
      return {
        ...cacheStatsValue,
        lookups: { ...cacheStatsValue.lookups },
        audio: { ...cacheStatsValue.audio },
      }
    },
    clearLookups: async (): Promise<void> => {
      calls.cacheClearLookups += 1
      if (cacheClearError) throw new Error('cache clear failed')
      cacheStatsValue = { ...cacheStatsValue, lookups: { entries: 0, bytes: 0 } }
    },
    clearAudio: async (): Promise<void> => {
      calls.cacheClearAudio += 1
      if (cacheClearError) throw new Error('cache clear failed')
      cacheStatsValue = { ...cacheStatsValue, audio: { entries: 0, bytes: 0 } }
    },
    close: async () => {},
  }

  const api: FakePreferencesApi = {
    version: options.version ?? '9.9.9',
    settings,
    credentials,
    cache,
    testConnection: async (
      input: TestConnectionInput,
    ): Promise<TestConnectionResult> => {
      calls.testConnection.push({
        settings: copySnapshot(input.settings),
        ...(input.apiKey !== undefined ? { apiKey: input.apiKey } : {}),
      })
      if (typeof testResult === 'function') return testResult(input)
      return testResult
    },
    testDictionaryConnection: async (
      input: DictionaryTestConnectionInput,
    ): Promise<TestConnectionResult> => {
      calls.testDictionaryConnection.push({
        ...(input.apiKey !== undefined ? { apiKey: input.apiKey } : {}),
      })
      if (typeof dictionaryTestResult === 'function') {
        return dictionaryTestResult(input)
      }
      return dictionaryTestResult
    },
    openPreferences: () => {
      calls.openPreferences += 1
    },
    t: (key: L10nKey, params?: Record<string, string | number>): string => {
      return formatMessage(strings[key] ?? key, params)
    },
    languageName: (code: TargetLanguage): string => LANGUAGE_NAMES[code] ?? code,
    calls,
    getSnapshot: () => copySnapshot(snapshotValue),
    setSnapshot: (snapshot: SettingsSnapshot) => {
      snapshotValue = copySnapshot(snapshot)
    },
    setCredentialStatus: (name: CredentialName, status: CredentialStatus) => {
      credentialStatusValue[name] = { ...status }
    },
    getCredentialStatus: (name: CredentialName) => ({ ...credentialStatusValue[name] }),
    setCacheStats: (stats: CacheStats) => {
      cacheStatsValue = {
        ...stats,
        lookups: { ...stats.lookups },
        audio: { ...stats.audio },
      }
    },
    setTestConnectionResult: result => {
      testResult = result
    },
    setTestDictionaryConnectionResult: result => {
      dictionaryTestResult = result
    },
    setSaveAiErrors: errors => {
      saveAiErrors = errors
    },
    setSaveTargetErrors: errors => {
      saveTargetErrors = errors
    },
    setSaveDictionaryPromptErrors: errors => {
      saveDictionaryPromptErrors = errors
    },
    setSavePlainPromptErrors: errors => {
      savePlainPromptErrors = errors
    },
    setCredentialSetError: value => {
      credentialSetError = value
    },
    setCredentialClearError: value => {
      credentialClearError = value
    },
    setCredentialStatusError: value => {
      credentialStatusError = value
    },
    setCacheStatsError: value => {
      cacheStatsError = value
    },
    setCacheClearError: value => {
      cacheClearError = value
    },
  }

  return api
}

export interface FakeL10nCalls {
  addResourceIds: string[][]
  translateFragment: Node[]
}

export function createFakeL10n(): {
  l10n: {
    ready: Promise<void>
    addResourceIds(resourceIds: string[]): Promise<void>
    translateFragment(fragment: Node): Promise<void>
  }
  calls: FakeL10nCalls
} {
  const calls: FakeL10nCalls = { addResourceIds: [], translateFragment: [] }
  return {
    l10n: {
      ready: Promise.resolve(),
      addResourceIds: async (resourceIds: string[]) => {
        calls.addResourceIds.push([...resourceIds])
      },
      translateFragment: async (fragment: Node) => {
        calls.translateFragment.push(fragment)
      },
    },
    calls,
  }
}
