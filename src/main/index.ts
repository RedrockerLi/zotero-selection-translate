/**
 * Composition root. This is the only module allowed to import every concrete
 * unit and the Zotero runtime adapters.
 */
import { DATA_DIR_NAME, PANE_ID, PLUGIN_ID } from '../foundation/constants'
import type {
  PluginLifecycle,
  PluginPublicApi,
} from '../foundation/interfaces'
import { createAiClient } from '../units/ai-client'
import { createAudioService } from '../units/audio'
import { createCacheService } from '../units/cache'
import { createCardStateReducer } from '../units/card-state'
import { createCardViewFactory } from '../units/card-view'
import { createContextExtractor } from '../units/context'
import { createTranslationController } from '../units/controller'
import { createCredentialsService } from '../units/credentials'
import { createDictionaryService } from '../units/dictionary'
import { createLocalizer } from '../units/i18n'
import { createLanguageDetector } from '../units/language'
import { createLifecycle } from '../units/lifecycle'
import { createMwTools } from '../units/mw-tools'
import { createPositioning } from '../units/positioning'
import { createPromptEngine } from '../units/prompt'
import { createProtocolRegistry } from '../units/protocols'
import { createReaderIntegration } from '../units/reader'
import { createSelectionAnalyzer } from '../units/selection'
import { createSentencePipeline } from '../units/sentence-pipeline'
import { createSettingsService } from '../units/settings'
import { createSseParser } from '../units/sse'
import { createHttpTransport } from '../units/transport'
import { createWordPipeline } from '../units/word-pipeline'
import {
  createAudioPlayerFactory,
  createClock,
  createDatabasePort,
  createFilePort,
  createLocalizationFactory,
  createLogger,
  createLoginManager,
  createPrefsPort,
  createSecureStore,
  createZoteroFacade,
  createZoteroHttpApi,
} from './adapters'
import { registerPreferencePane } from './preferences-pane'
import { createPluginPublicApi } from './public-api'
import {
  createDictionaryTestConnection,
  createTestConnection,
} from './test-connection'

interface StartupParams {
  id: string
  version: string
  rootURI: string
}

interface Runtime {
  lifecycle: PluginLifecycle
}

let runtime: Runtime | null = null

/**
 * Resolves the fetch implementation available to the plugin sandbox. The
 * hidden window fallback exists because some Zotero builds do not expose
 * fetch on the plugin global.
 */
function resolveFetch(): typeof fetch | undefined {
  const scope = globalThis as unknown as { fetch?: typeof fetch }
  if (typeof scope.fetch === 'function') return scope.fetch.bind(globalThis)
  const hidden = (Services as unknown as {
    appShell?: { hiddenDOMWindow?: { fetch?: typeof fetch } }
  }).appShell?.hiddenDOMWindow
  if (hidden && typeof hidden.fetch === 'function') return hidden.fetch.bind(hidden)
  return undefined
}

async function buildRuntime(params: StartupParams): Promise<Runtime> {
  const logger = createLogger()
  const clock = createClock()
  const facade = createZoteroFacade()
  const prefs = createPrefsPort()
  const file = createFilePort()
  const localizer = createLocalizer({
    localization: createLocalizationFactory(),
    locale: facade.getLocale(),
  })

  const prompt = createPromptEngine()
  const settings = createSettingsService({ prefs, promptEngine: prompt, logger })

  const dataDir = file.join(facade.getDataDirectory(), DATA_DIR_NAME)
  // The cache database is opened when its connection is constructed, so the
  // directory must exist before the cache service is built.
  await file.makeDir(dataDir)
  const credentials = createCredentialsService({
    dataDir,
    file,
    secureStore: createSecureStore(),
    loginManager: createLoginManager(),
    logger,
  })

  const dbPath = file.join(dataDir, 'cache.sqlite')
  const cache = createCacheService({
    db: createDatabasePort(dbPath),
    file,
    dataDir,
    dbPath,
    clock,
    logger,
    reopenDb: path => createDatabasePort(path),
  })

  const language = createLanguageDetector()
  const selection = createSelectionAnalyzer()
  const context = createContextExtractor({ locale: facade.getLocale(), logger })
  const mw = createMwTools()

  const registry = createProtocolRegistry()
  const transport = createHttpTransport({
    zoteroHttp: createZoteroHttpApi(),
    fetchImpl: resolveFetch(),
    clock,
    logger,
  })

  const dictionary = createDictionaryService({
    http: transport,
    cache,
    credentials,
    mw,
    clock,
    logger,
  })

  const audio = createAudioService({
    http: transport,
    cache,
    players: createAudioPlayerFactory(),
    mw,
    clock,
    logger,
  })

  const ai = createAiClient({
    registry,
    transport,
    sse: createSseParser,
    clock,
    logger,
  })

  const reducer = createCardStateReducer()
  const views = createCardViewFactory({ localizer })
  const positioning = createPositioning()

  const word = createWordPipeline({
    dictionary,
    ai,
    prompt,
    mw,
    language,
    logger,
  })
  const sentence = createSentencePipeline({ ai, prompt, language, logger })

  const controller = createTranslationController({
    settings,
    credentials,
    language,
    reducer,
    views,
    word,
    sentence,
    positioning,
    audio,
    openSettings: () => facade.openPreferences(PANE_ID),
    logger,
  })

  const reader = createReaderIntegration({
    facade,
    controller,
    selection,
    context,
    positioning,
    settings,
    credentials,
    localizer,
    pluginId: params.id,
    logger,
  })

  const testConnection = createTestConnection({ ai, prompt, credentials, logger })
  const testDictionaryConnection = createDictionaryTestConnection({ dictionary, logger })
  const publicApi: PluginPublicApi = createPluginPublicApi({
    version: params.version,
    settings,
    credentials,
    cache,
    testConnection,
    testDictionaryConnection,
    facade,
    localizer,
  })

  const lifecycle = createLifecycle({
    facade,
    pane: { register: registerPreferencePane },
    reader,
    controller,
    settings,
    credentials,
    cache,
    publicApi,
    dataDir,
    pluginId: params.id,
    logger,
    prefs,
    file,
  })

  return { lifecycle }
}

export async function start(params: StartupParams): Promise<void> {
  if (runtime) {
    try {
      await runtime.lifecycle.shutdown()
    }
    catch {
      // A stale instance must not block a fresh startup.
    }
    runtime = null
  }
  const next = await buildRuntime(params)
  runtime = next
  await next.lifecycle.startup(params)
}

export async function shutdown(): Promise<void> {
  if (!runtime) return
  // Keep the runtime so a later uninstall can still clear prefs, credentials
  // and the data directory.
  await runtime.lifecycle.shutdown()
}

export async function uninstall(): Promise<void> {
  const current = runtime
  runtime = null
  if (current) {
    await current.lifecycle.uninstall()
    return
  }
  // Uninstall may run without a prior startup in this session. Build a
  // runtime whose services can clean up without registering anything.
  const fallback = await buildRuntime({
    id: PLUGIN_ID,
    version: createZoteroFacade().getVersion(),
    rootURI: '',
  })
  await fallback.lifecycle.uninstall()
}
