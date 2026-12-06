import { sanitizeDetail } from '../foundation/errors'
import { messageOf } from '../foundation/util'

/**
 * Zotero bootstrap entry (`bootstrap.js`). It owns only the plugin
 * enable/disable lifecycle and the `main.js` hand-off; the concrete lifecycle
 * lives in the bundled `main.js` (`ZTRMain`).
 */
export interface BootstrapParams {
  id: string
  version: string
  rootURI: string
}

interface ZTRMainLike {
  start?(params: BootstrapParams): void | Promise<void>
  shutdown?(): void | Promise<void>
  uninstall?(): void | Promise<void>
  onMainWindowLoad?(window: unknown): void | Promise<void>
  onMainWindowUnload?(window: unknown): void | Promise<void>
}

const LOG_PREFIX = '[zotero-selection-translate]'

let savedParams: BootstrapParams | null = null
let installParams: BootstrapParams | null = null
let started = false
let shutdownDone = false
let uninstalled = false
let startupInFlight: Promise<void> | null = null
let shutdownInFlight: Promise<void> | null = null
let uninstallInFlight: Promise<void> | null = null

function report(level: 'debug' | 'warn' | 'error', event: string, error?: unknown): void {
  const detail = error === undefined
    ? ''
    : `: ${sanitizeDetail(messageOf(error)) ?? 'unknown error'}`
  const line = `${LOG_PREFIX} ${event}${detail}`
  try {
    if (typeof Zotero !== 'undefined' && Zotero) {
      if (level === 'error' && typeof Zotero.logError === 'function') {
        Zotero.logError(new Error(line))
        return
      }
      if (level === 'warn' && typeof Zotero.warn === 'function') {
        Zotero.warn(line)
        return
      }
      if (typeof Zotero.debug === 'function') {
        Zotero.debug(line)
        return
      }
    }
  }
  catch {
    // Logging must never break the bootstrap lifecycle.
  }
  try {
    const consoleObject = (globalThis as { console?: Console }).console
    if (!consoleObject) return
    if (level === 'error' && typeof consoleObject.error === 'function') consoleObject.error(line)
    else if (level === 'warn' && typeof consoleObject.warn === 'function') consoleObject.warn(line)
    else if (typeof consoleObject.debug === 'function') consoleObject.debug(line)
  }
  catch {
    // Best-effort fallback.
  }
}

function getMain(): ZTRMainLike | null {
  const value = (globalThis as Record<string, unknown>).ZTRMain
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return null
  return value as ZTRMainLike
}

function isValidParams(params: BootstrapParams | undefined): params is BootstrapParams {
  return !!params
    && typeof params.id === 'string'
    && typeof params.version === 'string'
    && typeof params.rootURI === 'string'
    && params.rootURI !== ''
}

function loadMainScript(rootURI: string): void {
  const services = typeof Services !== 'undefined' ? Services : undefined
  const loader = services?.scriptloader
  if (!loader) {
    throw new Error('Services.scriptloader is unavailable')
  }
  const uri = `${rootURI}main.js`
  // The subscript loader caches by URL, so a reinstalled XPI can keep running
  // the previous main.js. Mirror Zotero's own bootstrap load and bypass it.
  if (typeof loader.loadSubScriptWithOptions === 'function') {
    loader.loadSubScriptWithOptions(uri, { target: globalThis, ignoreCache: true })
    return
  }
  if (typeof loader.loadSubScript !== 'function') {
    throw new Error('Services.scriptloader is unavailable')
  }
  loader.loadSubScript(uri)
}

async function runStartup(params: BootstrapParams): Promise<void> {
  report('debug', 'bootstrap-startup')
  savedParams = { ...params }
  shutdownDone = false
  try {
    loadMainScript(params.rootURI)
  }
  catch (error) {
    // Do not fall back to a stale ZTRMain from an earlier load: a failed
    // script load means the current bundle cannot be trusted.
    report('error', 'bootstrap-main-load-failed', error)
    return
  }
  const main = getMain()
  if (!main) {
    report('error', 'bootstrap-main-missing')
    return
  }
  if (typeof main.start !== 'function') {
    report('error', 'bootstrap-main-start-missing')
    return
  }
  try {
    await main.start(params)
    started = true
  }
  catch (error) {
    started = false
    report('error', 'bootstrap-main-start-failed', error)
  }
}

async function runShutdown(): Promise<void> {
  report('debug', 'bootstrap-shutdown')
  const main = getMain()
  if (main && typeof main.shutdown === 'function') {
    try {
      await main.shutdown()
    }
    catch (error) {
      report('error', 'bootstrap-main-shutdown-failed', error)
    }
  }
  else {
    report('debug', 'bootstrap-shutdown-no-main')
  }
  started = false
  savedParams = null
}

async function runUninstall(): Promise<void> {
  report('debug', 'bootstrap-uninstall')
  let main = getMain()
  if (!main) {
    // Zotero can uninstall a plugin that was installed but never started in
    // this session. Recover the bundle path from install() so main.js can run
    // its own cleanup.
    const params = savedParams ?? installParams
    if (params && isValidParams(params)) {
      try {
        loadMainScript(params.rootURI)
        main = getMain()
      }
      catch (error) {
        report('error', 'bootstrap-main-load-failed', error)
      }
    }
  }
  if (main && typeof main.uninstall === 'function') {
    try {
      await main.uninstall()
    }
    catch (error) {
      report('error', 'bootstrap-main-uninstall-failed', error)
    }
  }
  else {
    report('debug', 'bootstrap-uninstall-no-main')
  }
  started = false
  savedParams = null
  installParams = null
  shutdownDone = true
}

/** Zotero bootstrap install hook; remembers the bundle location for cleanup. */
export async function install(params?: BootstrapParams): Promise<void> {
  if (params && isValidParams(params)) installParams = { ...params }
  report('debug', 'bootstrap-install')
}

/** Loads `main.js` once and hands the startup parameters to `ZTRMain.start`. */
export async function startup(params: BootstrapParams): Promise<void> {
  if (startupInFlight) return startupInFlight
  const promise = (async () => {
    if (shutdownInFlight) {
      try {
        await shutdownInFlight
      }
      catch (error) {
        report('error', 'bootstrap-shutdown-failed', error)
      }
    }
    if (uninstalled) {
      report('warn', 'bootstrap-startup-after-uninstall')
      return
    }
    if (started && savedParams && params
      && savedParams.id === params.id
      && savedParams.rootURI === params.rootURI) {
      report('debug', 'bootstrap-startup-already-complete')
      return
    }
    if (!isValidParams(params)) {
      report('error', 'bootstrap-startup-invalid-params')
      return
    }
    await runStartup(params)
  })().finally(() => {
    if (startupInFlight === promise) startupInFlight = null
  })
  startupInFlight = promise
  return promise
}

/** Calls `ZTRMain.shutdown` when `main.js` has been loaded. */
export async function shutdown(): Promise<void> {
  if (shutdownInFlight) return shutdownInFlight
  if (startupInFlight) {
    try {
      await startupInFlight
    }
    catch (error) {
      report('error', 'bootstrap-startup-failed', error)
    }
    if (shutdownInFlight) return shutdownInFlight
  }
  if (shutdownDone && !started && !savedParams) {
    report('debug', 'bootstrap-shutdown-already-complete')
    return
  }
  shutdownDone = true
  const promise = runShutdown().finally(() => {
    if (shutdownInFlight === promise) shutdownInFlight = null
  })
  shutdownInFlight = promise
  return promise
}

/** Calls `ZTRMain.uninstall`; safe when `main.js` was never loaded. */
export async function uninstall(): Promise<void> {
  if (uninstallInFlight) return uninstallInFlight
  if (startupInFlight) {
    try {
      await startupInFlight
    }
    catch {
      // Startup failures are logged by startup itself.
    }
  }
  if (shutdownInFlight) {
    try {
      await shutdownInFlight
    }
    catch {
      // Shutdown failures are logged by shutdown itself.
    }
  }
  if (uninstalled) {
    report('debug', 'bootstrap-uninstall-already-complete')
    return
  }
  uninstalled = true
  const promise = runUninstall().finally(() => {
    if (uninstallInFlight === promise) uninstallInFlight = null
  })
  uninstallInFlight = promise
  return promise
}

function dispatchWindowHook(
  hook: 'onMainWindowLoad' | 'onMainWindowUnload',
  window: unknown,
): void {
  const main = getMain()
  const handler = main?.[hook]
  if (!main || typeof handler !== 'function') return
  try {
    const result = handler.call(main, window)
    if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
      void Promise.resolve(result).catch(error => {
        report('error', `bootstrap-${hook}-failed`, error)
      })
    }
  }
  catch (error) {
    report('error', `bootstrap-${hook}-failed`, error)
  }
}

export function onMainWindowLoad(window?: unknown): void {
  dispatchWindowHook('onMainWindowLoad', window)
}

export function onMainWindowUnload(window?: unknown): void {
  dispatchWindowHook('onMainWindowUnload', window)
}

/** Re-exposes the bootstrap hooks; the module calls this on load. */
export function exposeBootstrapGlobals(): void {
  Object.assign(globalThis as Record<string, unknown>, {
    install,
    startup,
    shutdown,
    uninstall,
    onMainWindowLoad,
    onMainWindowUnload,
  })
}

exposeBootstrapGlobals()
