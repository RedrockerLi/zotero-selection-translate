import type { ReaderPopupEvent } from '../types'

export interface Clock {
  now(): number
  setTimeout(callback: () => void, ms: number): number
  clearTimeout(id: number): void
}

export interface Logger {
  debug(event: string, fields?: Record<string, unknown>): void
  info(event: string, fields?: Record<string, unknown>): void
  warn(event: string, fields?: Record<string, unknown>): void
  error(event: string, fields?: Record<string, unknown>): void
}

export interface PrefsPort {
  get(key: string): unknown
  set(key: string, value: unknown): void
  clear(key: string): void
}

export interface XhrLike {
  status: number
  responseText: string
  response?: unknown
  getResponseHeader(name: string): string | null
  getAllResponseHeaders(): string
}

export interface ZoteroHttpApi {
  request(method: string, url: string, options: Record<string, unknown>): Promise<XhrLike>
}

export interface DatabasePort {
  queryAsync(
    sql: string,
    params?: unknown[],
    options?: Record<string, unknown>,
  ): Promise<Record<string, unknown>[] | false | undefined>
  valueQueryAsync?(
    sql: string,
    params?: unknown[],
    options?: Record<string, unknown>,
  ): Promise<unknown>
  closeDatabase(): Promise<void>
}

export interface FilePort {
  join(...parts: string[]): string
  dirname(path: string): string
  exists(path: string): Promise<boolean>
  makeDir(path: string): Promise<void>
  readText(path: string): Promise<string>
  writeAtomic(
    path: string,
    data: string | Uint8Array,
    options?: { mode?: number },
  ): Promise<void>
  move(from: string, to: string): Promise<void>
  removeTree(path: string): Promise<void>
  setPermissions(path: string, mode: number): Promise<void>
}

export interface SecureStorePort {
  available: boolean
  encrypt(plaintext: string): Promise<string>
  decrypt(ciphertext: string): Promise<string>
}

export interface LoginManagerPort {
  find(origin: string, realm: string, username: string): Promise<string | null>
  add(origin: string, realm: string, username: string, password: string): Promise<void>
  remove(origin: string, realm: string, username: string): Promise<void>
}

export interface LocalizationLike {
  formatValueSync(id: string, args?: Record<string, unknown>): string
}

export interface LocalizationFactory {
  create(): LocalizationLike | null
}

export interface AudioPlayer {
  play(dataUrl: string): Promise<void>
  stop(): void
  dispose(): void
}

export interface AudioPlayerFactory {
  create(doc: Document): AudioPlayer
}

export interface NotifierObserver {
  notify(
    event: string,
    type: string,
    ids: Array<string | number>,
    extraData: Record<string, unknown>,
  ): void
}

export interface ZoteroFacade {
  openPreferences(paneId: string): void
  launchURL(url: string): void
  registerReaderListener(
    type: string,
    handler: (event: ReaderPopupEvent) => void,
    pluginId: string,
  ): void
  unregisterReaderListener(type: string, handler: (event: ReaderPopupEvent) => void): void
  registerNotifierObserver(observer: NotifierObserver, types: string[], id: string): number
  unregisterNotifierObserver(id: number | string): void
  getDataDirectory(): string
  getLocale(): string
  getVersion(): string
}
