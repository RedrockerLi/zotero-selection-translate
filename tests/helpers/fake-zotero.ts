import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { FakeHttp, CancelledError } from './fake-http'
import { FakePrefs } from './fake-prefs'
import { NodeSqliteDb } from './node-sqlite-db'

export interface LogRecord {
  level: 'debug' | 'info' | 'warn' | 'error'
  args: unknown[]
}

export interface FakeZoteroOptions {
  dataDir: string
  prefs?: Record<string, unknown>
  http?: FakeHttp
  secureStore?: { available?: boolean; failEncrypt?: boolean }
  locale?: string
  version?: string
  rootURI?: string
  mainWindow?: unknown
  scriptLoader?: (uri: string, target?: unknown) => void
  fetchImpl?: typeof fetch
}

export interface FakeReaderListener {
  pluginID?: string
  type: string
  handler: (event: unknown) => void
}

export interface FakeZoteroHost {
  globals: Record<string, unknown>
  Zotero: Record<string, unknown>
  Services: Record<string, unknown>
  prefs: FakePrefs
  http: FakeHttp
  logs: LogRecord[]
  readerListeners: FakeReaderListener[]
  preferencePanes: Array<Record<string, unknown>>
  openedPreferences: string[]
  launchedUrls: string[]
  confirmations: Array<{ title?: string; text?: string }>
  dbs: NodeSqliteDb[]
  secureStore: Map<string, string>
  loginEntries: Array<Record<string, string>>
  dispatchReader(type: string, event: unknown): void
  notify(event: string, type: string, ids: Array<string | number>): void
  closeDatabases(): Promise<void>
  logText(): string
}

const ZOTERO_PREF_BRANCH = 'extensions.zotero.'

function resolvePrefName(key: string, isGlobal?: boolean): string {
  if (isGlobal === true || key.startsWith(ZOTERO_PREF_BRANCH)) return key
  return ZOTERO_PREF_BRANCH + key
}

export function createFakeZotero(options: FakeZoteroOptions): FakeZoteroHost {
  const prefs = new FakePrefs(options.prefs)
  const http = options.http ?? new FakeHttp()
  const logs: LogRecord[] = []
  const readerListeners: FakeReaderListener[] = []
  const preferencePanes: Array<Record<string, unknown>> = []
  const openedPreferences: string[] = []
  const launchedUrls: string[] = []
  const confirmations: Array<{ title?: string; text?: string }> = []
  const dbs: NodeSqliteDb[] = []
  const secureStore = new Map<string, string>()
  const loginEntries: Array<Record<string, string>> = []
  const notifierObservers = new Map<number, {
    id: string
    types: string[]
    observer: { notify: (...args: unknown[]) => void }
  }>()
  let nextNotifierId = 1
  const rootURI = options.rootURI ?? `file://${options.dataDir}/`
  const locale = options.locale ?? 'en-US'
  const version = options.version ?? '0.1.0'

  const log = (level: LogRecord['level'], ...args: unknown[]): void => {
    logs.push({ level, args })
  }

  const Zotero: Record<string, unknown> = {
    version,
    locale,
    appName: 'Zotero',
    isLinux: true,
    DataDirectory: { dir: options.dataDir, defaultDir: options.dataDir },
    Prefs: {
      // Mirror Zotero.Prefs: names are on the extensions.zotero branch unless
      // the caller passes global=true.
      get: (key: string, isGlobal?: boolean) =>
        prefs.get(resolvePrefName(key, isGlobal)),
      set: (key: string, value: unknown, isGlobal?: boolean) => {
        prefs.set(resolvePrefName(key, isGlobal), value)
      },
      clear: (key: string, isGlobal?: boolean) => {
        prefs.clear(resolvePrefName(key, isGlobal))
      },
    },
    debug: (...args: unknown[]) => log('debug', ...args),
    warn: (...args: unknown[]) => log('warn', ...args),
    logError: (...args: unknown[]) => log('error', ...args),
    getMainWindow: () => options.mainWindow ?? null,
    launchURL: (url: string) => {
      launchedUrls.push(url)
    },
    Utilities: {
      Internal: {
        openPreferences: (paneID: string) => {
          openedPreferences.push(paneID)
        },
      },
      randomString: () => Math.random().toString(36).slice(2),
      debounce: <T extends (...args: unknown[]) => void>(fn: T) => fn,
    },
    HTTP: {
      request: http.request,
      CancelledException: CancelledError,
      UnexpectedStatusException: class UnexpectedStatusException extends Error {
        status: number
        constructor(status: number) {
          super(`Unexpected status ${status}`)
          this.status = status
        }
      },
    },
    DBConnection: class FakeDBConnection extends NodeSqliteDb {
      constructor(dbPath: string) {
        super(dbPath)
        dbs.push(this)
      }
    },
    OSKeyStore: {
      available: options.secureStore?.available ?? true,
      isEncrypted: (value: string) => typeof value === 'string' && value.startsWith('oskv1:'),
      encrypt: async (plaintext: string): Promise<string> => {
        if (!(options.secureStore?.available ?? true) || options.secureStore?.failEncrypt) {
          throw new Error('OSKeyStore unavailable')
        }
        const ciphertext = `oskv1:${Buffer.from(plaintext, 'utf8').toString('base64')}`
        secureStore.set(ciphertext, plaintext)
        return ciphertext
      },
      decrypt: async (value: string): Promise<string> => {
        if (!(options.secureStore?.available ?? true)) {
          throw new Error('OSKeyStore unavailable')
        }
        if (!value.startsWith('oskv1:')) return value
        const plaintext = secureStore.get(value)
        if (plaintext !== undefined) return plaintext
        return Buffer.from(value.slice('oskv1:'.length), 'base64').toString('utf8')
      },
    },
    Reader: {
      registerEventListener: (
        type: string,
        handler: (event: unknown) => void,
        pluginID?: string,
      ) => {
        readerListeners.push({ type, handler, pluginID })
      },
      unregisterEventListener: (type: string, handler: (event: unknown) => void) => {
        const index = readerListeners.findIndex(
          listener => listener.type === type && listener.handler === handler,
        )
        if (index >= 0) readerListeners.splice(index, 1)
      },
      _unregisterEventListenerByPluginID: (pluginID: string) => {
        for (let index = readerListeners.length - 1; index >= 0; index -= 1) {
          if (readerListeners[index]?.pluginID === pluginID) readerListeners.splice(index, 1)
        }
      },
    },
    PreferencePanes: {
      register: async (paneOptions: Record<string, unknown>) => {
        preferencePanes.push(paneOptions)
        return paneOptions.id ?? 'generated-pane'
      },
      unregister: (id: string) => {
        const index = preferencePanes.findIndex(pane => pane.id === id)
        if (index >= 0) preferencePanes.splice(index, 1)
      },
    },
    Notifier: {
      registerObserver: (
        observer: { notify: (...args: unknown[]) => void },
        types: string[],
        id: string,
      ) => {
        const observerID = nextNotifierId++
        notifierObservers.set(observerID, { id, types, observer })
        return observerID
      },
      unregisterObserver: (observerID: number) => {
        notifierObservers.delete(observerID)
      },
      trigger: (event: string, type: string, ids: Array<string | number>) => {
        for (const { types, observer } of notifierObservers.values()) {
          if (types.includes(type)) observer.notify(event, type, ids, {})
        }
      },
    },
    Plugins: {
      addObserver: (observer: unknown) => observer,
      getName: () => 'Zotero 划词翻译',
      getVersion: () => version,
      getIconURI: () => `${rootURI}content/icon.svg`,
      resolveURI: async (_pluginID: string, uri: string) =>
        /^[a-z]+:/i.test(uri) ? uri : `${rootURI}${uri.replace(/^\/+/, '')}`,
    },
    Promise: {
      delay: (ms = 0) => new Promise(resolve => setTimeout(resolve, ms)),
    },
    File: {
      getResourceAsync: async (url: string) => {
        const file = url.startsWith('file://') ? new URL(url) : null
        if (!file) throw new Error(`Unsupported resource ${url}`)
        return readFile(file, 'utf8')
      },
    },
  }

  const IOUtils = {
    makeDirectory: async (
      directory: string,
      _options?: { createAncestors?: boolean; ignoreExisting?: boolean },
    ) => {
      await mkdir(directory, { recursive: true })
    },
    write: async (
      file: string,
      data: string | Uint8Array,
      writeOptions: { tmpPath?: string; mode?: number } = {},
    ) => {
      if (writeOptions.tmpPath) {
        await writeFile(writeOptions.tmpPath, data)
        await rename(writeOptions.tmpPath, file)
      }
      else {
        await writeFile(file, data)
      }
      if (writeOptions.mode !== undefined) await chmod(file, writeOptions.mode)
    },
    writeJSON: async (
      file: string,
      value: unknown,
      writeOptions: { tmpPath?: string; mode?: number } = {},
    ) => {
      await IOUtils.write(file, JSON.stringify(value), writeOptions)
    },
    read: async (file: string) => readFile(file),
    readUTF8: async (file: string) => readFile(file, 'utf8'),
    readJSON: async (file: string) => JSON.parse(await readFile(file, 'utf8')),
    move: async (from: string, to: string) => {
      await rename(from, to)
    },
    remove: async (file: string, removeOptions: { recursive?: boolean } = {}) => {
      await rm(file, { force: true, recursive: !!removeOptions.recursive })
    },
    removeDir: async (directory: string) => {
      await rm(directory, { force: true, recursive: true })
    },
    setPermissions: async (file: string, mode: number) => {
      await chmod(file, mode)
    },
    stat: async (file: string) => {
      const info = await stat(file)
      return { type: info.isDirectory() ? 'directory' : 'regular', size: info.size }
    },
    exists: async (file: string) => {
      try {
        await stat(file)
        return true
      }
      catch {
        return false
      }
    },
  }

  const PathUtils = {
    join: (...parts: string[]) => path.join(...parts),
    dirname: (file: string) => path.dirname(file),
    filename: (file: string) => path.basename(file),
    parent: (file: string) => `${path.dirname(file)}${path.sep}`,
  }

  class FakeLocalization {
    formatValueSync(id: string, args?: Record<string, unknown>): string {
      if (!args) return id
      return id.replace(/\{\s*\$([a-zA-Z0-9_-]+)\s*\}/g, (_match, name: string) =>
        Object.prototype.hasOwnProperty.call(args, name) ? String(args[name]) : '')
    }
  }

  class FakeLoginInfo {
    origin: string
    formActionOrigin: string | null
    httpRealm: string
    username: string
    password: string
    constructor(
      origin: string,
      formActionOrigin: string | null,
      httpRealm: string,
      username: string,
      password: string,
      _usernameField: string,
      _passwordField: string,
    ) {
      this.origin = origin
      this.formActionOrigin = formActionOrigin
      this.httpRealm = httpRealm
      this.username = username
      this.password = password
    }
  }

  const Services: Record<string, unknown> = {
    scriptloader: {
      loadSubScript: (uri: string, target?: unknown) => {
        if (!options.scriptLoader) throw new Error(`No script loader for ${uri}`)
        options.scriptLoader(uri, target)
      },
    },
    wm: {
      getMostRecentWindow: () => null,
      getEnumerator: () => ({ hasMoreElements: () => false, getNext: () => null }),
    },
    prompt: {
      confirm: (_window: unknown, title: string, text: string) => {
        confirmations.push({ title, text })
        return true
      },
      alert: () => {},
    },
    appShell: {
      hiddenDOMWindow: {
        AbortController: globalThis.AbortController,
        AbortSignal: globalThis.AbortSignal,
        fetch: options.fetchImpl ?? globalThis.fetch,
      },
    },
    locale: {
      appLocalesAsBCP47: [locale],
      availableLocales: ['en-US', 'zh-CN', locale],
      requestedLocale: locale,
    },
    logins: {
      find: (origin: string, realm: string, username: string) => {
        const entry = loginEntries.find(
          item => item.origin === origin && item.httpRealm === realm && item.username === username,
        )
        return entry ? entry.password : null
      },
      add: (origin: string, realm: string, username: string, password: string) => {
        const existing = loginEntries.find(
          item => item.origin === origin && item.httpRealm === realm && item.username === username,
        )
        if (existing) existing.password = password
        else loginEntries.push({ origin, httpRealm: realm, username, password })
      },
      remove: (origin: string, realm: string, username: string) => {
        const index = loginEntries.findIndex(
          item => item.origin === origin && item.httpRealm === realm && item.username === username,
        )
        if (index >= 0) loginEntries.splice(index, 1)
      },
      searchLoginsAsync: async (query: Record<string, string>) =>
        loginEntries.filter(
          entry =>
            (!query.origin || entry.origin === query.origin)
            && (!query.httpRealm || entry.httpRealm === query.httpRealm)
            && (!query.username || entry.username === query.username),
        ),
      addLoginAsync: async (login: Record<string, string>) => {
        loginEntries.push({ ...login })
      },
      removeLoginAsync: async (login: Record<string, string>) => {
        const index = loginEntries.findIndex(
          entry =>
            entry.origin === login.origin
            && entry.httpRealm === login.httpRealm
            && entry.username === login.username,
        )
        if (index >= 0) loginEntries.splice(index, 1)
      },
    },
  }

  const Components = {
    utils: {
      cloneInto: (value: unknown) => value,
    },
    interfaces: {},
    Constructor: function Constructor() {
      return FakeLoginInfo
    },
  }

  const ChromeUtils = {
    importESModule: () => ({}),
  }

  const dispatchReader = (type: string, event: unknown): void => {
    for (const listener of [...readerListeners]) {
      if (listener.type === type) listener.handler(event)
    }
  }

  const notify = (event: string, type: string, ids: Array<string | number>): void => {
    ;(Zotero.Notifier as {
      trigger: (event: string, type: string, ids: Array<string | number>) => void
    }).trigger(event, type, ids)
  }

  const closeDatabases = async (): Promise<void> => {
    for (const db of dbs) {
      if (!db.closed) await db.closeDatabase()
    }
  }

  const globals: Record<string, unknown> = {
    Zotero,
    Services,
    IOUtils,
    PathUtils,
    Localization: FakeLocalization,
    Components,
    ChromeUtils,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestIdleCallback: (callback: () => void) => setTimeout(callback, 0),
    cancelIdleCallback: (id: number) => clearTimeout(id),
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    AbortController: globalThis.AbortController,
    AbortSignal: globalThis.AbortSignal,
    fetch: options.fetchImpl ?? globalThis.fetch,
    crypto: globalThis.crypto,
    structuredClone: globalThis.structuredClone,
    Intl,
    atob: globalThis.atob,
    btoa: globalThis.btoa,
  }

  return {
    globals,
    Zotero,
    Services,
    prefs,
    http,
    logs,
    readerListeners,
    preferencePanes,
    openedPreferences,
    launchedUrls,
    confirmations,
    dbs,
    secureStore,
    loginEntries,
    dispatchReader,
    notify,
    closeDatabases,
    logText: () => logs.map(entry => entry.args.map(String).join(' ')).join('\n'),
  }
}
