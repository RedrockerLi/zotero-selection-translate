import {
  PANE_ID,
  PREF_PREFIX,
  PREF_SHORT_KEYS,
} from '../../foundation/constants'
import { sanitizeDetail } from '../../foundation/errors'
import type {
  CacheService,
  CredentialsService,
  PluginLifecycle,
  PluginPublicApi,
  ReaderIntegration,
  SettingsService,
  TranslationController,
} from '../../foundation/interfaces'
import type { FilePort, Logger, PrefsPort, ZoteroFacade } from '../../foundation/ports'
import { messageOf } from '../../foundation/util'

/**
 * Optional host operations the lifecycle needs in addition to
 * {@link ZoteroFacade}. They are optional so the production facade can stay
 * unchanged; the chrome-sandbox globals (`Zotero`, `IOUtils`) provide the
 * default implementation. Tests and alternative hosts may implement them
 * directly.
 */
export interface LifecycleFacade extends ZoteroFacade {
  makeDir?(path: string): void | Promise<void>
  removeTree?(path: string): void | Promise<void>
  clearPref?(key: string): void
  setNamespace?(api: PluginPublicApi): void
  clearNamespace?(): void
}

/** Parameters passed to `Zotero.PreferencePanes.register`. */
export interface PreferencePaneRegistration {
  pluginID: string
  id: string
  src: string
  label: string
  image: string
  scripts: string[]
  stylesheets: string[]
}

/**
 * Registers a preference pane. `Zotero.PreferencePanes.register` is wrapped by
 * the composition root so this unit never imports `src/main/**` or another
 * unit's concrete implementation.
 */
export interface PreferencePaneRegistrar {
  register(params: PreferencePaneRegistration): unknown | Promise<unknown>
}

export interface LifecycleDeps {
  facade: LifecycleFacade
  pane: PreferencePaneRegistrar
  reader: ReaderIntegration
  controller: TranslationController
  settings: SettingsService
  credentials: CredentialsService
  cache: CacheService
  publicApi: PluginPublicApi
  /** Plugin data directory; the directory itself, not Zotero's data root. */
  dataDir: string
  pluginId: string
  logger?: Logger
  /** Optional prefs port; defaults to the sandbox `Zotero.Prefs`. */
  prefs?: PrefsPort
  /** Optional filesystem port; defaults to the sandbox `IOUtils`. */
  file?: Pick<FilePort, 'makeDir' | 'removeTree'>
}

interface StartupParams {
  id: string
  version: string
  rootURI: string
}

type StepName = 'data-dir' | 'cache' | 'pane' | 'reader' | 'namespace'

const STEP_ORDER: readonly StepName[] = [
  'data-dir',
  'cache',
  'pane',
  'reader',
  'namespace',
]

function normalizedPath(path: string): string {
  return path.replace(/[\\/]+/g, '/').replace(/\/+$/, '')
}

function samePath(left: string, right: string): boolean {
  return normalizedPath(left) === normalizedPath(right)
}

function sandboxZotero(): Record<string, unknown> | null {
  if (typeof Zotero === 'undefined' || !Zotero) return null
  return Zotero as Record<string, unknown>
}

function sandboxIOUtils(): Record<string, unknown> | null {
  if (typeof IOUtils === 'undefined' || !IOUtils) return null
  return IOUtils as Record<string, unknown>
}

export function createLifecycle(deps: LifecycleDeps): PluginLifecycle {
  const completed = new Set<StepName>()
  let startupInFlight: Promise<void> | null = null
  let shutdownInFlight: Promise<void> | null = null
  let uninstallInFlight: Promise<void> | null = null
  let startupAttempted = false
  let shutdownDone = false
  let uninstalled = false

  function log(
    level: 'debug' | 'info' | 'warn' | 'error',
    event: string,
    fields?: Record<string, unknown>,
  ): void {
    if (deps.logger) {
      try {
        deps.logger[level](event, fields)
      }
      catch {
        // A broken logger must never break startup or cleanup.
      }
      return
    }
    // No logger supplied: fall back to the sandbox logger. Only field names
    // are included, never values, so selections/keys cannot leak.
    const names = fields ? Object.keys(fields).sort().join(',') : ''
    const line = names
      ? `[zotero-selection-translate] ${event} (${names})`
      : `[zotero-selection-translate] ${event}`
    try {
      const zotero = sandboxZotero()
      if (level === 'error' && typeof zotero?.logError === 'function') {
        zotero.logError(new Error(line))
      }
      else if (level === 'warn' && typeof zotero?.warn === 'function') {
        zotero.warn(line)
      }
      else if (typeof zotero?.debug === 'function') {
        zotero.debug(line)
      }
    }
    catch {
      // Logging is best-effort.
    }
  }

  function failure(event: string, step: string, error: unknown): void {
    log('error', event, { step, error: sanitizeDetail(messageOf(error)) ?? 'unknown' })
  }

  function resolveDataDir(): string {
    if (typeof deps.dataDir === 'string' && deps.dataDir.trim() !== '') {
      return deps.dataDir
    }
    try {
      const fallback = deps.facade.getDataDirectory()
      if (typeof fallback === 'string' && fallback.trim() !== '') return fallback
    }
    catch {
      // fall through to the configuration error below
    }
    throw new Error('plugin data directory is not configured')
  }

  /**
   * Refuse obviously dangerous targets. The lifecycle only ever removes the
   * injected plugin data directory, never Zotero's data root.
   */
  function assertRemovable(dir: string): void {
    const normalized = normalizedPath(dir)
    if (normalized === '' || normalized === '.' || normalized === '..'
      || /^[A-Za-z]:$/.test(normalized)) {
      throw new Error('refusing to remove an unsafe data directory')
    }
    try {
      const root = deps.facade.getDataDirectory()
      if (typeof root === 'string' && root.trim() !== '' && samePath(root, dir)) {
        throw new Error('refusing to remove the Zotero data directory')
      }
    }
    catch (error) {
      if (error instanceof Error && /^refusing to remove/.test(error.message)) throw error
      // getDataDirectory() being unavailable must not block cleanup.
    }
  }

  async function makeDir(dir: string): Promise<void> {
    if (deps.file) {
      await deps.file.makeDir(dir)
      return
    }
    if (typeof deps.facade.makeDir === 'function') {
      await deps.facade.makeDir(dir)
      return
    }
    const io = sandboxIOUtils()
    if (!io || typeof io.makeDirectory !== 'function') {
      throw new Error('filesystem API is unavailable')
    }
    await (io.makeDirectory as (path: string, options: Record<string, unknown>) => Promise<void>)(
      dir,
      { createAncestors: true, ignoreExisting: true },
    )
  }

  async function removeTree(dir: string): Promise<void> {
    if (deps.file) {
      await deps.file.removeTree(dir)
      return
    }
    if (typeof deps.facade.removeTree === 'function') {
      await deps.facade.removeTree(dir)
      return
    }
    const io = sandboxIOUtils()
    if (!io) throw new Error('filesystem API is unavailable')
    if (typeof io.remove === 'function') {
      try {
        await (io.remove as (path: string, options: Record<string, unknown>) => Promise<void>)(
          dir,
          { recursive: true, ignoreAbsent: true },
        )
        return
      }
      catch (error) {
        if (typeof io.removeDir !== 'function') throw error
      }
    }
    if (typeof io.removeDir !== 'function') {
      throw new Error('filesystem API is unavailable')
    }
    await (io.removeDir as (path: string, options: Record<string, unknown>) => Promise<void>)(
      dir,
      { ignoreAbsent: true },
    )
  }

  function clearPref(key: string): void {
    if (deps.prefs) {
      deps.prefs.clear(key)
      return
    }
    if (typeof deps.facade.clearPref === 'function') {
      deps.facade.clearPref(key)
      return
    }
    const zotero = sandboxZotero()
    const prefs = zotero?.Prefs as { clear?: (name: string) => void } | undefined
    if (!prefs || typeof prefs.clear !== 'function') {
      throw new Error('prefs API is unavailable')
    }
    prefs.clear(key)
  }

  function setNamespace(): void {
    if (typeof deps.facade.setNamespace === 'function') {
      deps.facade.setNamespace(deps.publicApi)
      return
    }
    const zotero = sandboxZotero()
    if (!zotero) throw new Error('Zotero global is unavailable')
    zotero.ZoteroSelectionTranslate = deps.publicApi
  }

  function clearNamespace(): void {
    if (typeof deps.facade.clearNamespace === 'function') {
      deps.facade.clearNamespace()
      return
    }
    const zotero = sandboxZotero()
    if (!zotero) return
    try {
      delete zotero.ZoteroSelectionTranslate
    }
    catch {
      try {
        zotero.ZoteroSelectionTranslate = undefined
      }
      catch {
        // Namespace removal is best-effort; cleanup continues.
      }
    }
  }

  function paneLabel(): string {
    try {
      const value = deps.publicApi.t('prefs-pane-label')
      if (typeof value === 'string' && value.trim() !== '') return value
    }
    catch {
      // fall back to a locale-derived label below
    }
    let locale = 'en-US'
    try {
      const value = deps.facade.getLocale()
      if (typeof value === 'string' && value.trim() !== '') locale = value
    }
    catch {
      // keep the default locale
    }
    return locale.toLowerCase().startsWith('zh')
      ? 'Zotero 划词翻译'
      : 'Zotero Selection Translate'
  }

  function paneParams(params: StartupParams): PreferencePaneRegistration {
    const rootURI = typeof params.rootURI === 'string' ? params.rootURI : ''
    if (rootURI === '') throw new Error('rootURI is required to register the pane')
    const pluginID = (typeof params.id === 'string' && params.id !== '')
      ? params.id
      : deps.pluginId
    if (typeof pluginID !== 'string' || pluginID === '') {
      throw new Error('plugin id is required to register the pane')
    }
    return {
      pluginID,
      id: PANE_ID,
      src: `${rootURI}content/preferences.xhtml`,
      label: paneLabel(),
      image: `${rootURI}content/icon.svg`,
      scripts: [`${rootURI}content/preferences.js`],
      stylesheets: [`${rootURI}content/preferences.css`],
    }
  }

  async function runStep(step: StepName, task: () => void | Promise<void>): Promise<void> {
    try {
      await task()
      completed.add(step)
      log('debug', 'lifecycle.step-completed', { step })
    }
    catch (error) {
      completed.delete(step)
      failure('lifecycle.step-failed', step, error)
    }
  }

  async function runStartup(params: StartupParams): Promise<void> {
    log('info', 'lifecycle.startup')
    if (!completed.has('data-dir')) {
      await runStep('data-dir', async () => {
        const dir = resolveDataDir()
        await makeDir(dir)
      })
    }
    if (!completed.has('cache')) {
      await runStep('cache', () => deps.cache.ready())
    }
    if (!completed.has('pane')) {
      await runStep('pane', () => {
        const registration = paneParams(params)
        return Promise.resolve(deps.pane.register(registration)).then(() => undefined)
      })
    }
    if (!completed.has('reader')) {
      await runStep('reader', () => deps.reader.start())
    }
    if (!completed.has('namespace')) {
      await runStep('namespace', () => setNamespace())
    }
    log('info', 'lifecycle.startup-finished', { steps: completed.size })
  }

  async function cleanup(label: string, task: () => void | Promise<void>): Promise<void> {
    try {
      await task()
    }
    catch (error) {
      failure('lifecycle.cleanup-failed', label, error)
    }
  }

  async function runShutdown(): Promise<void> {
    log('info', 'lifecycle.shutdown')
    await cleanup('reader-stop', () => deps.reader.stop())
    await cleanup('controller-dispose', () => deps.controller.dispose())
    await cleanup('cache-close', () => deps.cache.close())
    await cleanup('settings-dispose', () => deps.settings.dispose())
    await cleanup('credentials-dispose', () => deps.credentials.dispose())
    await cleanup('namespace-clear', () => clearNamespace())
    completed.clear()
    startupAttempted = false
    log('info', 'lifecycle.shutdown-finished')
  }

  async function runUninstall(): Promise<void> {
    log('info', 'lifecycle.uninstall')
    // Always release listeners/cards/DB handles first; shutdown is idempotent.
    await shutdown()
    for (const key of PREF_SHORT_KEYS) {
      await cleanup(`pref:${key}`, () => clearPref(PREF_PREFIX + key))
    }
    await cleanup('credentials-clear-all', () => deps.credentials.clearAll())
    await cleanup('data-dir-remove', async () => {
      const dir = resolveDataDir()
      assertRemovable(dir)
      await removeTree(dir)
    })
    completed.clear()
    startupAttempted = false
    log('info', 'lifecycle.uninstall-finished')
  }

  function startup(params: StartupParams): Promise<void> {
    if (uninstalled) {
      log('warn', 'lifecycle.startup-after-uninstall')
      return Promise.resolve()
    }
    if (startupInFlight) return startupInFlight
    const begin = async (): Promise<void> => {
      // A startup requested while shutdown is still running must wait and
      // then actually start again; the completed set is cleared by shutdown.
      if (shutdownInFlight) {
        try {
          await shutdownInFlight
        }
        catch {
          // Shutdown failures are already logged; startup continues.
        }
      }
      if (uninstalled) {
        log('warn', 'lifecycle.startup-after-uninstall')
        return
      }
      if (completed.size === STEP_ORDER.length) {
        log('debug', 'lifecycle.startup-already-complete')
        return
      }
      startupAttempted = true
      shutdownDone = false
      await runStartup(params)
    }
    const promise = begin().finally(() => {
      if (startupInFlight === promise) startupInFlight = null
    })
    startupInFlight = promise
    return promise
  }

  function shutdown(): Promise<void> {
    if (shutdownInFlight) return shutdownInFlight
    if (startupInFlight) {
      return startupInFlight.then(() => shutdown())
    }
    if (shutdownDone && !startupAttempted) {
      log('debug', 'lifecycle.shutdown-already-complete')
      return Promise.resolve()
    }
    shutdownDone = true
    const promise = runShutdown().finally(() => {
      if (shutdownInFlight === promise) shutdownInFlight = null
    })
    shutdownInFlight = promise
    return promise
  }

  function uninstall(): Promise<void> {
    if (uninstallInFlight) return uninstallInFlight
    if (uninstalled) {
      log('debug', 'lifecycle.uninstall-already-complete')
      return Promise.resolve()
    }
    uninstalled = true
    const promise = (async () => {
      if (startupInFlight) {
        try {
          await startupInFlight
        }
        catch {
          // Startup failures are already logged.
        }
      }
      await runUninstall()
    })().finally(() => {
      if (uninstallInFlight === promise) uninstallInFlight = null
    })
    uninstallInFlight = promise
    return promise
  }

  return { startup, shutdown, uninstall }
}
