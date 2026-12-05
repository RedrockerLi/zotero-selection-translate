import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { CredentialsService } from '../../../src/foundation/interfaces'
import type {
  FilePort,
  Logger,
  LoginManagerPort,
  SecureStorePort,
} from '../../../src/foundation/ports'
import type { CredentialName } from '../../../src/foundation/types'
import {
  ENCRYPTED_PREFIX,
  createCredentialsService,
} from '../../../src/units/credentials'
import type { FakeZoteroHost } from '../../helpers/fake-zotero'

const temporaryDirs = new Set<string>()

export async function cleanupTempDirs(): Promise<void> {
  const dirs = [...temporaryDirs]
  temporaryDirs.clear()
  await Promise.all(dirs.map(directory => rm(directory, { recursive: true, force: true })))
}

export class NodeFilePort implements FilePort {
  readonly writes: Array<{ path: string; text: string; mode?: number }> = []

  join(...parts: string[]): string {
    return path.join(...parts)
  }

  dirname(filePath: string): string {
    return path.dirname(filePath)
  }

  async exists(filePath: string): Promise<boolean> {
    try {
      await stat(filePath)
      return true
    }
    catch {
      return false
    }
  }

  async makeDir(directory: string): Promise<void> {
    await mkdir(directory, { recursive: true })
  }

  async readText(filePath: string): Promise<string> {
    return readFile(filePath, 'utf8')
  }

  async writeAtomic(
    filePath: string,
    data: string | Uint8Array,
    options?: { mode?: number },
  ): Promise<void> {
    const temporary = `${filePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`
    await writeFile(temporary, data)
    await rename(temporary, filePath)
    if (options?.mode !== undefined) await chmod(filePath, options.mode)
    this.writes.push({
      path: filePath,
      text: typeof data === 'string' ? data : '[bytes]',
      ...(options?.mode !== undefined ? { mode: options.mode } : {}),
    })
  }

  async move(from: string, to: string): Promise<void> {
    await rename(from, to)
  }

  async removeTree(target: string): Promise<void> {
    await rm(target, { recursive: true, force: true })
  }

  async setPermissions(target: string, mode: number): Promise<void> {
    await chmod(target, mode)
  }
}

export class FlakyFilePort extends NodeFilePort {
  failExists = false
  failMakeDir = false
  failRead = false
  failWrite = false
  failRemove = false

  override async exists(filePath: string): Promise<boolean> {
    if (this.failExists) throw new Error('exists failed')
    return super.exists(filePath)
  }

  override async makeDir(directory: string): Promise<void> {
    if (this.failMakeDir) throw new Error('mkdir failed')
    return super.makeDir(directory)
  }

  override async readText(filePath: string): Promise<string> {
    if (this.failRead) throw new Error('read failed')
    return super.readText(filePath)
  }

  override async writeAtomic(
    filePath: string,
    data: string | Uint8Array,
    options?: { mode?: number },
  ): Promise<void> {
    if (this.failWrite) throw new Error('write failed')
    return super.writeAtomic(filePath, data, options)
  }

  override async removeTree(target: string): Promise<void> {
    if (this.failRemove) throw new Error('remove failed')
    return super.removeTree(target)
  }
}

export class FakeSecureStore implements SecureStorePort {
  available = true
  failEncrypt = false
  failDecrypt = false
  readonly encryptCalls: string[] = []
  readonly decryptCalls: string[] = []
  private readonly values = new Map<string, string>()

  async encrypt(plaintext: string): Promise<string> {
    if (!this.available || this.failEncrypt) throw new Error('secure store encrypt failed')
    this.encryptCalls.push(plaintext)
    const ciphertext = `${ENCRYPTED_PREFIX}${Buffer.from(plaintext, 'utf8').toString('base64')}`
    this.values.set(ciphertext, plaintext)
    return ciphertext
  }

  async decrypt(ciphertext: string): Promise<string> {
    if (!this.available || this.failDecrypt) throw new Error('secure store decrypt failed')
    this.decryptCalls.push(ciphertext)
    const known = this.values.get(ciphertext)
    if (known !== undefined) return known
    if (!ciphertext.startsWith(ENCRYPTED_PREFIX)) return ciphertext
    return Buffer.from(ciphertext.slice(ENCRYPTED_PREFIX.length), 'base64').toString('utf8')
  }
}

export interface LoginEntry {
  origin: string
  realm: string
  username: string
  password: string
}

export class FakeLoginManager implements LoginManagerPort {
  failFind = false
  failAdd = false
  failRemove = false
  readonly entries: LoginEntry[] = []

  async find(origin: string, realm: string, username: string): Promise<string | null> {
    if (this.failFind) throw new Error('login manager find failed')
    const entry = this.entries.find(
      item => item.origin === origin && item.realm === realm && item.username === username,
    )
    return entry ? entry.password : null
  }

  async add(origin: string, realm: string, username: string, password: string): Promise<void> {
    if (this.failAdd) throw new Error('login manager add failed')
    const entry = this.entries.find(
      item => item.origin === origin && item.realm === realm && item.username === username,
    )
    if (entry) entry.password = password
    else this.entries.push({ origin, realm, username, password })
  }

  async remove(origin: string, realm: string, username: string): Promise<void> {
    if (this.failRemove) throw new Error('login manager remove failed')
    const index = this.entries.findIndex(
      item => item.origin === origin && item.realm === realm && item.username === username,
    )
    if (index >= 0) this.entries.splice(index, 1)
  }

  passwordFor(name: CredentialName): string | null {
    return this.entries.find(entry => entry.username === name)?.password ?? null
  }
}

export class RecordingLogger implements Logger {
  readonly events: Array<{
    level: 'debug' | 'info' | 'warn' | 'error'
    event: string
    fields?: Record<string, unknown>
  }> = []

  debug(event: string, fields?: Record<string, unknown>): void {
    this.events.push({ level: 'debug', event, ...(fields ? { fields } : {}) })
  }

  info(event: string, fields?: Record<string, unknown>): void {
    this.events.push({ level: 'info', event, ...(fields ? { fields } : {}) })
  }

  warn(event: string, fields?: Record<string, unknown>): void {
    this.events.push({ level: 'warn', event, ...(fields ? { fields } : {}) })
  }

  error(event: string, fields?: Record<string, unknown>): void {
    this.events.push({ level: 'error', event, ...(fields ? { fields } : {}) })
  }

  text(): string {
    return JSON.stringify(this.events)
  }
}

export interface HarnessOptions {
  dataDir?: string
  file?: FilePort
  secureStore?: SecureStorePort | null
  loginManager?: LoginManagerPort | null
  logger?: RecordingLogger
  credentialsPath?: string
}

export interface Harness {
  dataDir: string
  credentialsPath: string
  file: FilePort
  secureStore: SecureStorePort | null
  loginManager: LoginManagerPort | null
  logger: RecordingLogger
  service: CredentialsService
}

export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  let dataDir = options.dataDir
  if (dataDir === undefined) {
    dataDir = await mkdtemp(path.join(tmpdir(), 'ztr-credentials-'))
    temporaryDirs.add(dataDir)
  }
  else {
    temporaryDirs.add(dataDir)
  }
  const file = options.file ?? new NodeFilePort()
  const secureStore = options.secureStore === undefined
    ? new FakeSecureStore()
    : options.secureStore
  const loginManager = options.loginManager === undefined
    ? new FakeLoginManager()
    : options.loginManager
  const logger = options.logger ?? new RecordingLogger()
  const credentialsPath = options.credentialsPath
    ?? path.join(dataDir, 'credentials.json')
  const service = createCredentialsService({
    dataDir,
    file,
    secureStore,
    loginManager,
    logger,
    credentialsPath,
  })
  return {
    dataDir,
    credentialsPath,
    file,
    secureStore,
    loginManager,
    logger,
    service,
  }
}

export async function readCredentialsFile(credentialsPath: string): Promise<unknown> {
  return JSON.parse(await readFile(credentialsPath, 'utf8'))
}

interface IOUtilsLike {
  makeDirectory(
    directory: string,
    options?: { createAncestors?: boolean; ignoreExisting?: boolean },
  ): Promise<void>
  write(
    file: string,
    data: string | Uint8Array,
    options?: { tmpPath?: string; mode?: number },
  ): Promise<void>
  readUTF8(file: string): Promise<string>
  move(from: string, to: string): Promise<void>
  remove(
    target: string,
    options?: { recursive?: boolean; ignoreAbsent?: boolean },
  ): Promise<void>
  setPermissions(target: string, mode: number): Promise<void>
  exists(target: string): Promise<boolean>
}

interface PathUtilsLike {
  join(...parts: string[]): string
  dirname(filePath: string): string
}

interface OSKeyStoreLike {
  available: boolean
  encrypt(plaintext: string): Promise<string>
  decrypt(ciphertext: string): Promise<string>
}

interface LoginsLike {
  find(origin: string, realm: string, username: string): string | null
  add(origin: string, realm: string, username: string, password: string): void
  remove(origin: string, realm: string, username: string): void
}

/**
 * 用共享 fake Zotero 宿主的 IOUtils/OSKeyStore/Services.logins 组装端口，
 * 验证本单元与真实 Zotero API 形状（而非自造 fake）的兼容性。
 */
export function createPortsFromFakeZotero(host: FakeZoteroHost): {
  file: FilePort
  secureStore: SecureStorePort
  loginManager: LoginManagerPort
} {
  const io = host.globals.IOUtils as IOUtilsLike
  const pathUtils = host.globals.PathUtils as PathUtilsLike
  const keyStore = host.Zotero.OSKeyStore as OSKeyStoreLike
  const logins = host.Services.logins as LoginsLike

  const file: FilePort = {
    join: (...parts) => pathUtils.join(...parts),
    dirname: filePath => pathUtils.dirname(filePath),
    exists: filePath => io.exists(filePath),
    makeDir: async directory => {
      await io.makeDirectory(directory, { createAncestors: true, ignoreExisting: true })
    },
    readText: filePath => io.readUTF8(filePath),
    writeAtomic: async (filePath, data, options = {}) => {
      const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
      const temporary = `${filePath}.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`
      await io.write(filePath, bytes, { tmpPath: temporary })
      if (options.mode !== undefined) {
        try {
          await io.setPermissions(filePath, options.mode)
        }
        catch {
          // 与生产适配器一致：不支持 POSIX mode 的文件系统降级。
        }
      }
    },
    move: (from, to) => io.move(from, to),
    removeTree: async target => {
      await io.remove(target, { recursive: true, ignoreAbsent: true })
    },
    setPermissions: (target, mode) => io.setPermissions(target, mode),
  }

  const secureStore: SecureStorePort = {
    get available() {
      return !!keyStore?.available
    },
    encrypt: plaintext => keyStore.encrypt(plaintext),
    decrypt: ciphertext => keyStore.decrypt(ciphertext),
  }

  const loginManager: LoginManagerPort = {
    find: async (origin, realm, username) => logins.find(origin, realm, username),
    add: async (origin, realm, username, password) => {
      logins.add(origin, realm, username, password)
    },
    remove: async (origin, realm, username) => {
      logins.remove(origin, realm, username)
    },
  }

  return { file, secureStore, loginManager }
}
