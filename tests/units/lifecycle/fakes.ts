import { vi } from 'vitest'
import type {
  CacheService,
  CredentialsService,
  Localizer,
  PluginPublicApi,
  ReaderIntegration,
  SettingsService,
  TestConnectionResult,
  TranslationController,
} from '../../../src/foundation/interfaces'
import type {
  CacheStats,
  CredentialStatus,
  SettingsSnapshot,
  ValidationResult,
} from '../../../src/foundation/types'
import type { Logger, ZoteroFacade } from '../../../src/foundation/ports'
import type {
  LifecycleFacade,
  PreferencePaneRegistrar,
} from '../../../src/units/lifecycle'
import type { PreferencePaneRegistration } from '../../../src/units/lifecycle/lifecycle'
import { FakePrefs } from '../../helpers/fake-prefs'

export const SETTINGS_SNAPSHOT: SettingsSnapshot = {
  targetLanguage: 'zh-Hans',
  ai: { protocol: 'openai-chat', baseUrl: '', model: '' },
  dictionaryPrompt: 'word {{word}}',
  plainPrompt: 'sentence {{text}}',
  version: 0,
}

export function okResult(): ValidationResult<void> {
  return { ok: true, value: undefined }
}

export function createFakeReader(order: string[] = []): ReaderIntegration {
  return {
    start: vi.fn(() => {
      order.push('reader.start')
    }),
    stop: vi.fn(() => {
      order.push('reader.stop')
    }),
    handleRenderTextSelectionPopup: vi.fn(),
  }
}

export function createFakeController(order: string[] = []): TranslationController {
  return {
    translate: vi.fn(),
    retry: vi.fn(),
    close: vi.fn(),
    isInFlight: vi.fn(() => false),
    hasActiveCard: vi.fn(() => false),
    cardContains: vi.fn(() => false),
    dispose: vi.fn(() => {
      order.push('controller.dispose')
    }),
  }
}

export function createFakeSettings(order: string[] = []): SettingsService {
  return {
    snapshot: vi.fn(() => ({ ...SETTINGS_SNAPSHOT, ai: { ...SETTINGS_SNAPSHOT.ai } })),
    saveTargetLanguage: vi.fn(okResult),
    saveAiConnection: vi.fn(okResult),
    saveDictionaryPrompt: vi.fn(okResult),
    savePlainPrompt: vi.fn(okResult),
    resetDictionaryPrompt: vi.fn(),
    resetPlainPrompt: vi.fn(),
    subscribe: vi.fn(() => () => {}),
    dispose: vi.fn(() => {
      order.push('settings.dispose')
    }),
  }
}

export function createFakeCredentials(order: string[] = []): CredentialsService {
  const status: CredentialStatus = {
    configured: false,
    backend: 'memory',
    sessionOnly: true,
  }
  return {
    get: vi.fn(async () => null),
    set: vi.fn(async () => status),
    clear: vi.fn(async () => {}),
    status: vi.fn(async () => status),
    clearAll: vi.fn(async () => {
      order.push('credentials.clearAll')
    }),
    dispose: vi.fn(() => {
      order.push('credentials.dispose')
    }),
  }
}

export function createFakeCache(order: string[] = []): CacheService {
  const emptyStats: CacheStats = {
    lookups: { entries: 0, bytes: 0 },
    audio: { entries: 0, bytes: 0 },
    available: true,
  }
  return {
    ready: vi.fn(async () => {
      order.push('cache.ready')
    }),
    getLookup: vi.fn(async () => null),
    getStaleLookup: vi.fn(async () => null),
    putLookup: vi.fn(async () => {}),
    getAudio: vi.fn(async () => null),
    putAudio: vi.fn(async () => {}),
    stats: vi.fn(async () => emptyStats),
    clearLookups: vi.fn(async () => {}),
    clearAudio: vi.fn(async () => {}),
    close: vi.fn(async () => {
      order.push('cache.close')
    }),
  }
}

export function createFakeLocalizer(locale = 'en-US'): Localizer {
  return {
    locale,
    t: vi.fn((key: string) => key === 'prefs-pane-label'
      ? 'Zotero Selection Translate'
      : key),
    languageName: vi.fn((code: string) => code),
  }
}

export function createFakePublicApi(options: {
  settings: SettingsService
  credentials: CredentialsService
  cache: CacheService
  locale?: string
}): PluginPublicApi {
  const localizer = createFakeLocalizer(options.locale)
  return {
    version: '0.1.0',
    settings: options.settings,
    credentials: options.credentials,
    cache: options.cache,
    testConnection: vi.fn(async (): Promise<TestConnectionResult> => ({
      ok: true,
      elapsedMs: 1,
    })),
    testDictionaryConnection: vi.fn(async (): Promise<TestConnectionResult> => ({
      ok: true,
      elapsedMs: 1,
    })),
    openPreferences: vi.fn(),
    t: localizer.t,
    languageName: localizer.languageName,
  }
}

export function createFakeFacade(options: {
  order?: string[]
  baseDir?: string
  locale?: string
  clearPref?: (key: string) => void
  namespace?: { value: unknown }
} = {}): LifecycleFacade {
  const order = options.order ?? []
  const baseDir = options.baseDir ?? '/zotero'
  const namespace = options.namespace ?? { value: null }
  const facade: LifecycleFacade = {
    openPreferences: vi.fn(),
    launchURL: vi.fn(),
    registerReaderListener: vi.fn(),
    unregisterReaderListener: vi.fn(),
    registerNotifierObserver: vi.fn(() => 1),
    unregisterNotifierObserver: vi.fn(),
    getDataDirectory: vi.fn(() => baseDir),
    getLocale: vi.fn(() => options.locale ?? 'en-US'),
    getVersion: vi.fn(() => '0.1.0'),
    makeDir: vi.fn(async () => {
      order.push('facade.makeDir')
    }),
    removeTree: vi.fn(async () => {
      order.push('facade.removeTree')
    }),
    clearPref: vi.fn((key: string) => {
      order.push(`facade.clearPref:${key}`)
      options.clearPref?.(key)
    }),
    setNamespace: vi.fn((api: PluginPublicApi) => {
      order.push('facade.setNamespace')
      namespace.value = api
    }),
    clearNamespace: vi.fn(() => {
      order.push('facade.clearNamespace')
      namespace.value = null
    }),
  }
  return facade
}

/** Facade with only the mandatory ZoteroFacade surface (no host helpers). */
export function createPlainFacade(baseDir = '/zotero'): ZoteroFacade {
  return {
    openPreferences: vi.fn(),
    launchURL: vi.fn(),
    registerReaderListener: vi.fn(),
    unregisterReaderListener: vi.fn(),
    registerNotifierObserver: vi.fn(() => 1),
    unregisterNotifierObserver: vi.fn(),
    getDataDirectory: vi.fn(() => baseDir),
    getLocale: vi.fn(() => 'en-US'),
    getVersion: vi.fn(() => '0.1.0'),
  }
}

export function createFakePane(order: string[] = []): PreferencePaneRegistrar {
  return {
    register: vi.fn(async (params: PreferencePaneRegistration) => {
      order.push('pane.register')
      return params.id
    }),
  }
}

export function createFakePrefs(initial: Record<string, unknown> = {}): FakePrefs {
  return new FakePrefs(initial)
}

export function createFakeFile(order: string[] = []): {
  makeDir: ReturnType<typeof vi.fn>
  removeTree: ReturnType<typeof vi.fn>
} {
  return {
    makeDir: vi.fn(async () => {
      order.push('file.makeDir')
    }),
    removeTree: vi.fn(async () => {
      order.push('file.removeTree')
    }),
  }
}

export interface LogEntry {
  level: 'debug' | 'info' | 'warn' | 'error'
  event: string
  fields?: Record<string, unknown>
}

export interface FakeLogger extends Logger {
  entries: LogEntry[]
}

export function createFakeLogger(): FakeLogger {
  const entries: LogEntry[] = []
  const record = (level: LogEntry['level']) => (
    event: string,
    fields?: Record<string, unknown>,
  ): void => {
    entries.push({ level, event, fields })
  }
  return {
    entries,
    debug: vi.fn(record('debug')),
    info: vi.fn(record('info')),
    warn: vi.fn(record('warn')),
    error: vi.fn(record('error')),
  }
}
