/**
 * Production adapters for the Zotero chrome sandbox. Composition root only;
 * units never import this file.
 */
import type {
  AudioPlayer,
  AudioPlayerFactory,
  Clock,
  FilePort,
  LocalizationFactory,
  LocalizationLike,
  LoginManagerPort,
  Logger,
  NotifierObserver,
  PrefsPort,
  SecureStorePort,
  XhrLike,
  ZoteroFacade,
  ZoteroHttpApi,
} from '../foundation/ports'
import type { ReaderPopupEvent } from '../foundation/types'
import { PANE_ID, PLUGIN_ID } from '../foundation/constants'

export function createClock(): Clock {
  return {
    now: () => Date.now(),
    setTimeout: (callback, ms) =>
      globalThis.setTimeout(callback, ms) as unknown as number,
    clearTimeout: id =>
      globalThis.clearTimeout(id as unknown as ReturnType<typeof globalThis.setTimeout>),
  }
}

/**
 * Logs only the event name and field names. Values are deliberately omitted so
 * selections, prompts, AI output, and keys can never reach Zotero's log.
 */
export function createLogger(): Logger {
  const emit = (level: 'debug' | 'warn' | 'error') => (
    event: string,
    fields?: Record<string, unknown>,
  ): void => {
    const names = fields ? Object.keys(fields).sort().join(',') : ''
    const line = names ? `[zotero-selection-translate] ${event} (${names})` : `[zotero-selection-translate] ${event}`
    try {
      if (level === 'debug') Zotero.debug(line)
      else if (level === 'warn') Zotero.warn(line)
      else Zotero.logError(new Error(line))
    }
    catch {
      // logging is best-effort
    }
  }
  return {
    debug: emit('debug'),
    info: emit('debug'),
    warn: emit('warn'),
    error: emit('error'),
  }
}

export function createPrefsPort(): PrefsPort {
  // Zotero.Prefs prefixes names with the extensions.zotero branch unless the
  // caller passes global=true. Accept both full plugin keys (used by lifecycle
  // cleanup) and short keys (used by the settings service).
  const call = (key: string): { name: string; global: boolean } =>
    key.startsWith('extensions.')
      ? { name: key, global: true }
      : { name: key, global: false }
  return {
    get: key => {
      const { name, global } = call(key)
      return Zotero.Prefs.get(name, global)
    },
    set: (key, value) => {
      const { name, global } = call(key)
      Zotero.Prefs.set(name, value, global)
    },
    clear: key => {
      const { name, global } = call(key)
      Zotero.Prefs.clear(name, global)
    },
  }
}

export function createZoteroHttpApi(): ZoteroHttpApi {
  return {
    request: (method, url, options) =>
      Zotero.HTTP.request(method, url, options) as Promise<XhrLike>,
  }
}

export function createFilePort(): FilePort {
  return {
    join: (...parts) => PathUtils.join(...parts),
    dirname: file => {
      const parent = PathUtils.parent(file)
      return parent.length > 1 ? parent.replace(/[\\/]$/, '') : parent
    },
    exists: async file => {
      try {
        await IOUtils.stat(file)
        return true
      }
      catch {
        return false
      }
    },
    makeDir: async directory => {
      await IOUtils.makeDirectory(directory, {
        createAncestors: true,
        ignoreExisting: true,
      })
    },
    readText: async file => IOUtils.readUTF8(file),
    writeAtomic: async (file, data, options = {}) => {
      const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
      const tmpPath = `${file}.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`
      await IOUtils.write(file, bytes, { tmpPath })
      if (options.mode !== undefined) {
        try {
          await IOUtils.setPermissions(file, options.mode)
        }
        catch {
          // Windows and some filesystems ignore POSIX modes
        }
      }
    },
    move: async (from, to) => {
      await IOUtils.move(from, to)
    },
    removeTree: async path => {
      try {
        await IOUtils.remove(path, { recursive: true, ignoreAbsent: true })
      }
      catch {
        try {
          await IOUtils.removeDir(path, { ignoreAbsent: true })
        }
        catch {
          // best-effort
        }
      }
    },
    setPermissions: async (path, mode) => {
      await IOUtils.setPermissions(path, mode)
    },
  }
}

export function createSecureStore(): SecureStorePort {
  const store = Zotero.OSKeyStore
  return {
    get available() {
      return !!store?.available
    },
    encrypt: plaintext => store.encrypt(plaintext),
    decrypt: ciphertext => store.decrypt(ciphertext),
  }
}

interface LoginInfoLike {
  origin: string
  formActionOrigin: string | null
  httpRealm: string
  username: string
  password: string
}

function createLoginInfo(
  origin: string,
  realm: string,
  username: string,
  password: string,
): LoginInfoLike | null {
  try {
    const ComponentsCtor = (globalThis as unknown as {
      Components?: {
        Constructor: new (contract: string, iface: unknown, init: string) => new (...args: Array<string | null>) => LoginInfoLike
        interfaces: { nsILoginInfo: unknown }
      }
    }).Components
    if (!ComponentsCtor) return null
    const ctor = new ComponentsCtor.Constructor(
      '@mozilla.org/login-manager/loginInfo;1',
      ComponentsCtor.interfaces.nsILoginInfo,
      'init',
    )
    return new ctor(origin, null, realm, username, password, '', '')
  }
  catch {
    return null
  }
}

export function createLoginManager(): LoginManagerPort {
  const origin = 'chrome://zotero'
  const realm = 'Zotero Selection Translate'
  const logins = Services.logins
  return {
    find: async (_origin, _realm, username) => {
      const entries = await logins.searchLoginsAsync({ origin, httpRealm: realm })
      const entry = (entries as LoginInfoLike[]).find(item => item.username === username)
      return entry ? entry.password : null
    },
    add: async (_origin, _realm, username, password) => {
      const entries = await logins.searchLoginsAsync({ origin, httpRealm: realm })
      for (const entry of entries as LoginInfoLike[]) {
        if (entry.username === username) await logins.removeLoginAsync(entry)
      }
      const login = createLoginInfo(origin, realm, username, password)
      if (!login) throw new Error('Login manager entry could not be created')
      await logins.addLoginAsync(login)
    },
    remove: async (_origin, _realm, username) => {
      const entries = await logins.searchLoginsAsync({ origin, httpRealm: realm })
      for (const entry of entries as LoginInfoLike[]) {
        if (entry.username === username) await logins.removeLoginAsync(entry)
      }
    },
  }
}

export function createLocalizationFactory(): LocalizationFactory {
  return {
    create: (): LocalizationLike | null => {
      try {
        return new Localization(['zotero-selection-translate.ftl'], true) as LocalizationLike
      }
      catch {
        return null
      }
    },
  }
}

export function createAudioPlayerFactory(): AudioPlayerFactory {
  return {
    create(doc: Document): AudioPlayer {
      let audio: HTMLAudioElement | null = null
      return {
        async play(dataUrl: string): Promise<void> {
          this.stop()
          const view = doc.defaultView as (Window & typeof globalThis) | null
          const AudioCtor = view?.Audio ?? (globalThis as unknown as { Audio?: typeof Audio }).Audio
          if (!AudioCtor) throw new Error('Audio is unavailable')
          audio = new AudioCtor(dataUrl)
          await audio.play()
        },
        stop(): void {
          if (!audio) return
          try {
            audio.pause()
            audio.currentTime = 0
            audio.src = ''
          }
          catch {
            // best-effort
          }
          audio = null
        },
        dispose(): void {
          this.stop()
        },
      }
    },
  }
}

export function createZoteroFacade(): ZoteroFacade {
  return {
    openPreferences: paneID => {
      Zotero.Utilities.Internal.openPreferences(paneID || PANE_ID)
    },
    launchURL: url => {
      Zotero.launchURL(url)
    },
    registerReaderListener: (
      type: string,
      handler: (event: ReaderPopupEvent) => void,
      pluginID: string,
    ) => {
      Zotero.Reader.registerEventListener(type, handler, pluginID)
    },
    unregisterReaderListener: (
      type: string,
      handler: (event: ReaderPopupEvent) => void,
    ) => {
      Zotero.Reader.unregisterEventListener(type, handler)
    },
    registerNotifierObserver: (
      observer: NotifierObserver,
      types: string[],
      id: string,
    ) => Zotero.Notifier.registerObserver(observer, types, id),
    unregisterNotifierObserver: id => {
      Zotero.Notifier.unregisterObserver(id)
    },
    getDataDirectory: () => Zotero.DataDirectory.dir,
    getLocale: () => Zotero.locale ?? Services.locale?.requestedLocale ?? 'en-US',
    getVersion: () => {
      try {
        return Zotero.Plugins.getVersion(PLUGIN_ID) ?? '0.1.0'
      }
      catch {
        return '0.1.0'
      }
    },
  }
}

export function createDatabasePort(path: string): import('../foundation/ports').DatabasePort {
  const connection = new Zotero.DBConnection(path)
  return {
    queryAsync: (sql, params, options) => connection.queryAsync(sql, params, options),
    valueQueryAsync: (sql, params, options) => connection.valueQueryAsync(sql, params, options),
    closeDatabase: async () => {
      await connection.closeDatabase()
    },
  }
}
