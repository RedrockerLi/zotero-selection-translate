import { afterEach, describe, expect, it, vi } from 'vitest'
import { PANE_ID, PREF_PREFIX, PREF_SHORT_KEYS } from '../../../src/foundation/constants'
import type { PluginLifecycle } from '../../../src/foundation/interfaces'
import type { PrefsPort } from '../../../src/foundation/ports'
import {
  createLifecycle,
  type LifecycleDeps,
} from '../../../src/units/lifecycle'
import {
  createFakeCache,
  createFakeController,
  createFakeCredentials,
  createFakeFacade,
  createFakeFile,
  createFakeLogger,
  createFakePane,
  createFakePrefs,
  createFakePublicApi,
  createFakeReader,
  createFakeSettings,
  createPlainFacade,
  type FakeLogger,
} from './fakes'

const PARAMS = {
  id: 'zotero-selection-translate@example.com',
  version: '0.1.0',
  rootURI: 'file:///plugin/',
}

const DATA_DIR = '/zotero/zotero-selection-translate'
const FULL_PREF_KEYS = PREF_SHORT_KEYS.map(key => PREF_PREFIX + key)

interface Harness {
  lifecycle: PluginLifecycle
  deps: LifecycleDeps
  order: string[]
  reader: ReturnType<typeof createFakeReader>
  controller: ReturnType<typeof createFakeController>
  settings: ReturnType<typeof createFakeSettings>
  credentials: ReturnType<typeof createFakeCredentials>
  cache: ReturnType<typeof createFakeCache>
  pane: ReturnType<typeof createFakePane>
  facade: ReturnType<typeof createFakeFacade>
  prefs: ReturnType<typeof createFakePrefs>
  file: ReturnType<typeof createFakeFile>
  logger: FakeLogger
  namespace: { value: unknown }
}

function createHarness(overrides: Partial<LifecycleDeps> = {}): Harness {
  const order: string[] = []
  const reader = createFakeReader(order)
  const controller = createFakeController(order)
  const settings = createFakeSettings(order)
  const credentials = createFakeCredentials(order)
  const cache = createFakeCache(order)
  const publicApi = createFakePublicApi({ settings, credentials, cache })
  const namespace: { value: unknown } = { value: null }
  const facade = createFakeFacade({ order, namespace })
  const pane = createFakePane(order)
  const prefs = createFakePrefs({
    ...Object.fromEntries(FULL_PREF_KEYS.map(key => [key, 'configured'])),
    'extensions.zotero.unrelated': 'keep',
  })
  const file = createFakeFile(order)
  const logger = createFakeLogger()

  const deps: LifecycleDeps = {
    facade,
    pane,
    reader,
    controller,
    settings,
    credentials,
    cache,
    publicApi,
    dataDir: DATA_DIR,
    pluginId: 'zotero-selection-translate@example.com',
    logger,
    prefs,
    file,
    ...overrides,
  }
  return {
    lifecycle: createLifecycle(deps),
    deps,
    order,
    reader,
    controller,
    settings,
    credentials,
    cache,
    pane,
    facade,
    prefs,
    file,
    logger,
    namespace,
  }
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).Zotero
  delete (globalThis as Record<string, unknown>).IOUtils
})

describe('startup', () => {
  it('creates the data directory, awaits cache, registers the pane and reader, then exposes the namespace', async () => {
    const h = createHarness()

    await h.lifecycle.startup(PARAMS)

    expect(h.order).toEqual([
      'file.makeDir',
      'cache.ready',
      'pane.register',
      'reader.start',
      'facade.setNamespace',
    ])
    expect(h.file.makeDir).toHaveBeenCalledWith(DATA_DIR)
    expect(h.pane.register).toHaveBeenCalledWith({
      pluginID: PARAMS.id,
      id: PANE_ID,
      src: `${PARAMS.rootURI}content/preferences.xhtml`,
      label: 'Zotero Selection Translate',
      image: `${PARAMS.rootURI}content/icon.svg`,
      scripts: [`${PARAMS.rootURI}content/preferences.js`],
      stylesheets: [`${PARAMS.rootURI}content/preferences.css`],
    })
    expect(h.namespace.value).toBe(h.deps.publicApi)
  })

  it('is idempotent for repeated and concurrent calls', async () => {
    const h = createHarness()

    await Promise.all([
      h.lifecycle.startup(PARAMS),
      h.lifecycle.startup(PARAMS),
    ])
    await h.lifecycle.startup(PARAMS)

    expect(h.file.makeDir).toHaveBeenCalledTimes(1)
    expect(h.cache.ready).toHaveBeenCalledTimes(1)
    expect(h.pane.register).toHaveBeenCalledTimes(1)
    expect(h.reader.start).toHaveBeenCalledTimes(1)
    expect(h.facade.setNamespace).toHaveBeenCalledTimes(1)
  })

  it('falls back to the injected plugin id when params.id is empty', async () => {
    const h = createHarness({ pluginId: 'fallback@example.com' })

    await h.lifecycle.startup({ ...PARAMS, id: '' })

    expect(h.pane.register).toHaveBeenCalledWith(
      expect.objectContaining({ pluginID: 'fallback@example.com' }),
    )
  })

  it('isolates a pane registration failure and retries only the failed step', async () => {
    const h = createHarness()
    vi.mocked(h.pane.register).mockRejectedValueOnce(new Error('pane unavailable'))

    await expect(h.lifecycle.startup(PARAMS)).resolves.toBeUndefined()

    expect(h.order).toEqual([
      'file.makeDir',
      'cache.ready',
      'reader.start',
      'facade.setNamespace',
    ])
    expect(h.logger.entries).toContainEqual({
      level: 'error',
      event: 'lifecycle.step-failed',
      fields: expect.objectContaining({ step: 'pane' }),
    })

    await h.lifecycle.startup(PARAMS)

    expect(h.pane.register).toHaveBeenCalledTimes(2)
    expect(h.file.makeDir).toHaveBeenCalledTimes(1)
    expect(h.cache.ready).toHaveBeenCalledTimes(1)
    expect(h.reader.start).toHaveBeenCalledTimes(1)
    expect(h.facade.setNamespace).toHaveBeenCalledTimes(1)
  })

  it('keeps registering the reader and namespace when the reader start fails', async () => {
    const h = createHarness()
    vi.mocked(h.reader.start).mockImplementationOnce(() => {
      throw new Error('reader unavailable')
    })

    await expect(h.lifecycle.startup(PARAMS)).resolves.toBeUndefined()

    expect(h.pane.register).toHaveBeenCalledTimes(1)
    expect(h.reader.start).toHaveBeenCalledTimes(1)
    expect(h.facade.setNamespace).toHaveBeenCalledTimes(1)
    expect(h.logger.entries).toContainEqual({
      level: 'error',
      event: 'lifecycle.step-failed',
      fields: expect.objectContaining({ step: 'reader' }),
    })

    await h.lifecycle.startup(PARAMS)

    expect(h.reader.start).toHaveBeenCalledTimes(2)
    expect(h.pane.register).toHaveBeenCalledTimes(1)
  })

  it('continues startup when the cache database rejects', async () => {
    const h = createHarness()
    vi.mocked(h.cache.ready).mockRejectedValueOnce(new Error('db locked'))

    await expect(h.lifecycle.startup(PARAMS)).resolves.toBeUndefined()

    expect(h.pane.register).toHaveBeenCalledTimes(1)
    expect(h.reader.start).toHaveBeenCalledTimes(1)
    expect(h.facade.setNamespace).toHaveBeenCalledTimes(1)
    expect(h.logger.entries).toContainEqual({
      level: 'error',
      event: 'lifecycle.step-failed',
      fields: expect.objectContaining({ step: 'cache' }),
    })

    await h.lifecycle.startup(PARAMS)

    expect(h.cache.ready).toHaveBeenCalledTimes(2)
    expect(h.pane.register).toHaveBeenCalledTimes(1)
  })

  it('continues startup when the data directory cannot be created, and retries later', async () => {
    const h = createHarness()
    vi.mocked(h.file.makeDir).mockRejectedValueOnce(new Error('permission denied'))

    await expect(h.lifecycle.startup(PARAMS)).resolves.toBeUndefined()

    expect(h.cache.ready).toHaveBeenCalledTimes(1)
    expect(h.pane.register).toHaveBeenCalledTimes(1)
    expect(h.reader.start).toHaveBeenCalledTimes(1)
    expect(h.facade.setNamespace).toHaveBeenCalledTimes(1)

    await h.lifecycle.startup(PARAMS)

    expect(h.file.makeDir).toHaveBeenCalledTimes(2)
    expect(h.cache.ready).toHaveBeenCalledTimes(1)
  })

  it('uses the Zotero global for the namespace when the facade has no host helper', async () => {
    const h = createHarness({ facade: createPlainFacade() })
    const zotero: Record<string, unknown> = {}
    ;(globalThis as Record<string, unknown>).Zotero = zotero

    await h.lifecycle.startup(PARAMS)

    expect(zotero.ZoteroSelectionTranslate).toBe(h.deps.publicApi)
    expect(h.logger.entries.some(entry => entry.event === 'lifecycle.step-failed')).toBe(false)
  })

  it('logs a namespace failure without blocking the other steps and retries it', async () => {
    const h = createHarness({ facade: createPlainFacade() })
    delete (globalThis as Record<string, unknown>).Zotero

    await expect(h.lifecycle.startup(PARAMS)).resolves.toBeUndefined()

    expect(h.file.makeDir).toHaveBeenCalledTimes(1)
    expect(h.cache.ready).toHaveBeenCalledTimes(1)
    expect(h.pane.register).toHaveBeenCalledTimes(1)
    expect(h.reader.start).toHaveBeenCalledTimes(1)
    expect(h.logger.entries).toContainEqual({
      level: 'error',
      event: 'lifecycle.step-failed',
      fields: expect.objectContaining({ step: 'namespace' }),
    })

    const zotero: Record<string, unknown> = {}
    ;(globalThis as Record<string, unknown>).Zotero = zotero
    await h.lifecycle.startup(PARAMS)

    expect(zotero.ZoteroSelectionTranslate).toBe(h.deps.publicApi)
    expect(h.file.makeDir).toHaveBeenCalledTimes(1)
  })

  it('does not start after uninstall', async () => {
    const h = createHarness()
    await h.lifecycle.uninstall()

    await h.lifecycle.startup(PARAMS)

    expect(h.reader.start).not.toHaveBeenCalled()
    expect(h.pane.register).not.toHaveBeenCalled()
  })
})

describe('shutdown', () => {
  it('stops reader, controller, cache, services and namespace in order without deleting data', async () => {
    const h = createHarness()
    await h.lifecycle.startup(PARAMS)
    h.order.length = 0

    await h.lifecycle.shutdown()

    expect(h.order).toEqual([
      'reader.stop',
      'controller.dispose',
      'cache.close',
      'settings.dispose',
      'credentials.dispose',
      'facade.clearNamespace',
    ])
    for (const key of FULL_PREF_KEYS) expect(h.prefs.has(key)).toBe(true)
    expect(h.prefs.has('extensions.zotero.unrelated')).toBe(true)
    expect(h.credentials.clearAll).not.toHaveBeenCalled()
    expect(h.cache.clearLookups).not.toHaveBeenCalled()
    expect(h.cache.clearAudio).not.toHaveBeenCalled()
    expect(h.file.removeTree).not.toHaveBeenCalled()
  })

  it('is idempotent and safe before startup', async () => {
    const h = createHarness()

    await expect(h.lifecycle.shutdown()).resolves.toBeUndefined()
    await expect(h.lifecycle.shutdown()).resolves.toBeUndefined()

    expect(h.reader.stop).toHaveBeenCalledTimes(1)
    expect(h.controller.dispose).toHaveBeenCalledTimes(1)
    expect(h.cache.close).toHaveBeenCalledTimes(1)
    expect(h.settings.dispose).toHaveBeenCalledTimes(1)
    expect(h.credentials.dispose).toHaveBeenCalledTimes(1)
    expect(h.facade.clearNamespace).toHaveBeenCalledTimes(1)
  })

  it('continues cleanup when individual disposals throw', async () => {
    const h = createHarness()
    vi.mocked(h.reader.stop).mockImplementation(() => {
      throw new Error('stop failed')
    })
    vi.mocked(h.controller.dispose).mockImplementation(() => {
      throw new Error('dispose failed')
    })
    vi.mocked(h.cache.close).mockRejectedValue(new Error('close failed'))
    vi.mocked(h.settings.dispose).mockImplementation(() => {
      throw new Error('settings failed')
    })
    vi.mocked(h.credentials.dispose).mockImplementation(() => {
      throw new Error('credentials failed')
    })
    vi.mocked(h.facade.clearNamespace!).mockImplementation(() => {
      throw new Error('namespace failed')
    })

    await expect(h.lifecycle.shutdown()).resolves.toBeUndefined()

    expect(h.reader.stop).toHaveBeenCalledTimes(1)
    expect(h.controller.dispose).toHaveBeenCalledTimes(1)
    expect(h.cache.close).toHaveBeenCalledTimes(1)
    expect(h.settings.dispose).toHaveBeenCalledTimes(1)
    expect(h.credentials.dispose).toHaveBeenCalledTimes(1)
    expect(h.facade.clearNamespace).toHaveBeenCalledTimes(1)
    expect(h.logger.entries.filter(entry => entry.event === 'lifecycle.cleanup-failed'))
      .toHaveLength(6)
  })

  it('removes the namespace from the Zotero global when the facade has no host helper', async () => {
    const zotero: Record<string, unknown> = {}
    ;(globalThis as Record<string, unknown>).Zotero = zotero
    const h = createHarness({ facade: createPlainFacade() })
    await h.lifecycle.startup(PARAMS)
    expect(zotero.ZoteroSelectionTranslate).toBe(h.deps.publicApi)

    await h.lifecycle.shutdown()

    expect(Object.prototype.hasOwnProperty.call(zotero, 'ZoteroSelectionTranslate')).toBe(false)
  })

  it('restarts when startup is requested while shutdown is still running', async () => {
    const h = createHarness()
    await h.lifecycle.startup(PARAMS)

    const shuttingDown = h.lifecycle.shutdown()
    const restarting = h.lifecycle.startup(PARAMS)
    await Promise.all([shuttingDown, restarting])

    expect(h.reader.stop).toHaveBeenCalledTimes(1)
    expect(h.reader.start).toHaveBeenCalledTimes(2)
    expect(h.pane.register).toHaveBeenCalledTimes(2)
    expect(h.facade.setNamespace).toHaveBeenCalledTimes(2)
  })

  it('allows startup again after shutdown', async () => {
    const h = createHarness()
    await h.lifecycle.startup(PARAMS)
    await h.lifecycle.shutdown()

    await h.lifecycle.startup(PARAMS)

    expect(h.file.makeDir).toHaveBeenCalledTimes(2)
    expect(h.cache.ready).toHaveBeenCalledTimes(2)
    expect(h.pane.register).toHaveBeenCalledTimes(2)
    expect(h.reader.start).toHaveBeenCalledTimes(2)
    expect(h.facade.setNamespace).toHaveBeenCalledTimes(2)
  })
})

describe('uninstall', () => {
  it('clears prefs, credentials and the data directory without a prior startup', async () => {
    const h = createHarness()

    await expect(h.lifecycle.uninstall()).resolves.toBeUndefined()

    for (const key of FULL_PREF_KEYS) expect(h.prefs.has(key)).toBe(false)
    expect(h.prefs.has('extensions.zotero.unrelated')).toBe(true)
    expect(h.credentials.clearAll).toHaveBeenCalledTimes(1)
    expect(h.file.removeTree).toHaveBeenCalledWith(DATA_DIR)
    expect(h.reader.start).not.toHaveBeenCalled()
  })

  it('shuts down before removing prefs, credentials and the data directory', async () => {
    const h = createHarness()
    await h.lifecycle.startup(PARAMS)
    h.order.length = 0

    await h.lifecycle.uninstall()

    expect(h.order).toEqual([
      'reader.stop',
      'controller.dispose',
      'cache.close',
      'settings.dispose',
      'credentials.dispose',
      'facade.clearNamespace',
      'credentials.clearAll',
      'file.removeTree',
    ])
    expect(h.prefs.snapshot()).toEqual({ 'extensions.zotero.unrelated': 'keep' })
  })

  it('continues cleanup when prefs, credentials and the data directory fail', async () => {
    const prefs: PrefsPort = {
      get: vi.fn(),
      set: vi.fn(),
      clear: vi.fn(() => {
        throw new Error('prefs locked')
      }),
    }
    const h = createHarness({ prefs })
    vi.mocked(h.credentials.clearAll).mockRejectedValue(new Error('clear failed'))
    vi.mocked(h.file.removeTree).mockRejectedValue(new Error('remove failed'))

    await expect(h.lifecycle.uninstall()).resolves.toBeUndefined()

    expect(prefs.clear).toHaveBeenCalledTimes(PREF_SHORT_KEYS.length)
    expect(h.credentials.clearAll).toHaveBeenCalledTimes(1)
    expect(h.file.removeTree).toHaveBeenCalledTimes(1)
    const failures = h.logger.entries.filter(entry => entry.event === 'lifecycle.cleanup-failed')
    expect(failures.length).toBe(PREF_SHORT_KEYS.length + 2)
  })

  it('is idempotent', async () => {
    const h = createHarness()

    await h.lifecycle.uninstall()
    await h.lifecycle.uninstall()

    expect(h.credentials.clearAll).toHaveBeenCalledTimes(1)
    expect(h.file.removeTree).toHaveBeenCalledTimes(1)
  })

  it('refuses to remove the Zotero data root', async () => {
    const h = createHarness({
      facade: createFakeFacade({ baseDir: DATA_DIR }),
    })

    await expect(h.lifecycle.uninstall()).resolves.toBeUndefined()

    expect(h.file.removeTree).not.toHaveBeenCalled()
    expect(h.credentials.clearAll).toHaveBeenCalledTimes(1)
    expect(h.logger.entries).toContainEqual({
      level: 'error',
      event: 'lifecycle.cleanup-failed',
      fields: expect.objectContaining({ step: 'data-dir-remove' }),
    })
  })

  it('uses facade host helpers when no explicit ports are provided', async () => {
    const h = createHarness({ prefs: undefined, file: undefined })

    await h.lifecycle.startup(PARAMS)
    expect(h.order.slice(0, 2)).toEqual(['facade.makeDir', 'cache.ready'])

    h.order.length = 0
    await h.lifecycle.uninstall()

    expect(h.order).toEqual([
      'reader.stop',
      'controller.dispose',
      'cache.close',
      'settings.dispose',
      'credentials.dispose',
      'facade.clearNamespace',
      ...PREF_SHORT_KEYS.map(key => `facade.clearPref:${PREF_PREFIX}${key}`),
      'credentials.clearAll',
      'facade.removeTree',
    ])
  })

  it('clears prefs through the Zotero global when no prefs port is provided', async () => {
    const clear = vi.fn()
    const zotero: Record<string, unknown> = { Prefs: { clear } }
    ;(globalThis as Record<string, unknown>).Zotero = zotero
    const h = createHarness({
      facade: createPlainFacade(),
      prefs: undefined,
      file: undefined,
    })
    const remove = vi.fn(async () => {})
    ;(globalThis as Record<string, unknown>).IOUtils = { remove }

    await h.lifecycle.uninstall()

    expect(clear).toHaveBeenCalledTimes(PREF_SHORT_KEYS.length)
    for (let index = 0; index < PREF_SHORT_KEYS.length; index += 1) {
      expect(clear).toHaveBeenNthCalledWith(index + 1, PREF_PREFIX + PREF_SHORT_KEYS[index])
    }
    expect(remove).toHaveBeenCalledWith(DATA_DIR, { recursive: true, ignoreAbsent: true })
    expect(zotero.ZoteroSelectionTranslate).toBeUndefined()
  })
})
