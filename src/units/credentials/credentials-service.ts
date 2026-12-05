import { LIMITS } from '../../foundation/constants'
import type { CredentialsService } from '../../foundation/interfaces'
import type {
  FilePort,
  LoginManagerPort,
  Logger,
  SecureStorePort,
} from '../../foundation/ports'
import type {
  CredentialBackend,
  CredentialName,
  CredentialStatus,
} from '../../foundation/types'
import { isRecord } from '../../foundation/util'

/**
 * 凭据后端顺序：
 * 1. OSKeyStore：加密后把密文写入 credentials.json（0600、原子写、创建目录）；
 * 2. OSKeyStore 不可用、加密失败或文件写入失败时回退 Services.logins；
 * 3. 两者都不可用时仅保存在内存（仅本次会话有效）。
 *
 * credentials.json 是 OSKeyStore 密文的持久化介质，不是独立的明文文件后端：
 * 回退时绝不把 Key 明文写入文件。CredentialBackend 也由此只映射到
 * os-key-store / login-manager / memory / none。
 */

export const CREDENTIAL_NAMES: readonly CredentialName[] = ['ai', 'mw']
export const CREDENTIALS_FILE_NAME = 'credentials.json'
export const LOGIN_ORIGIN = 'chrome://zotero'
export const LOGIN_REALM = 'Zotero Selection Translate'
export const ENCRYPTED_PREFIX = 'oskv1:'

/** 凭据文件只允许所有者读写。 */
const FILE_MODE = 0o600
/** 两个 Key 各限 4096 字符；更大的文件只可能是损坏或被替换。 */
const MAX_FILE_CHARS = 1024 * 1024

const ERROR = {
  invalid: 'credential-invalid',
  disposed: 'credential-disposed',
  fileCorrupt: 'credentials-file-corrupt',
  fileRead: 'credentials-file-read-failed',
  decrypt: 'credentials-decrypt-failed',
  loginRead: 'credentials-login-read-failed',
} as const

export interface CredentialsServiceDeps {
  /** 插件数据目录；与缓存使用同一目录。 */
  dataDir: string
  file: FilePort
  /** OSKeyStore 适配器；不可用或为 null 时跳过加密文件后端。 */
  secureStore?: SecureStorePort | null
  /** Services.logins 适配器；为 null 时跳过 login manager 后端。 */
  loginManager?: LoginManagerPort | null
  logger?: Logger
  /** 测试或调用方可显式指定文件路径；默认 join(dataDir, 'credentials.json')。 */
  credentialsPath?: string
}

interface ResolvedCredential {
  secret: string
  backend: CredentialBackend
}

interface Resolution {
  credential: ResolvedCredential | null
  error?: string
}

/** 单个后端的写入结果。disposed 用于阻止排队中的操作在 dispose 后落盘。 */
type StoreOutcome = 'stored' | 'failed' | 'disposed'

function isCredentialName(value: unknown): value is CredentialName {
  return value === 'ai' || value === 'mw'
}

/**
 * 只返回尾号，绝不返回完整 Key。短 Key 无法提供有意义的尾号时统一显示
 * 省略号，避免掩码本身泄露明文。
 */
function maskSecret(secret: string): string {
  const chars = Array.from(secret)
  return chars.length > 4 ? chars.slice(-4).join('') : '…'
}

function failureStatus(backend: CredentialBackend, error: string): CredentialStatus {
  return { configured: false, backend, sessionOnly: backend === 'memory', error }
}

class DefaultCredentialsService implements CredentialsService {
  private readonly file: FilePort
  private readonly secureStore: SecureStorePort | null
  private readonly loginManager: LoginManagerPort | null
  private readonly logger?: Logger
  private readonly dataDir: string
  private readonly path: string

  /** 本会话已经读取或写入的明文值；dispose 时清空。 */
  private readonly cache = new Map<CredentialName, ResolvedCredential>()
  /** clear 之后即使持久层删除失败，也不得在本会话重新读回旧值。 */
  private readonly suppressed = new Set<CredentialName>()
  /** credentials.json 中的密文条目。 */
  private readonly encryptedEntries = new Map<CredentialName, string>()
  private fileLoaded = false
  private fileError: string | null = null
  private disposed = false
  /** 串行化所有读改写，避免并发 set 互相覆盖。 */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(deps: CredentialsServiceDeps) {
    this.file = deps.file
    this.secureStore = deps.secureStore ?? null
    this.loginManager = deps.loginManager ?? null
    this.logger = deps.logger
    this.dataDir = deps.dataDir
    this.path = deps.credentialsPath
      ?? deps.file.join(deps.dataDir, CREDENTIALS_FILE_NAME)
  }

  get(name: CredentialName): Promise<string | null> {
    if (this.disposed || !isCredentialName(name)) return Promise.resolve(null)
    return this.enqueue(async () => {
      if (this.disposed) return null
      const resolution = await this.resolve(name)
      return resolution.credential ? resolution.credential.secret : null
    })
  }

  set(name: CredentialName, secret: string): Promise<CredentialStatus> {
    if (this.disposed) return Promise.resolve(this.disposedStatus())
    if (!isCredentialName(name)) return Promise.resolve(failureStatus('none', ERROR.invalid))

    return this.enqueue(async () => {
      if (this.disposed) return this.disposedStatus()
      const normalized = typeof secret === 'string' ? secret.trim() : ''
      if (!normalized || normalized.length > LIMITS.maxKeyLength) {
        const current = await this.statusFor(name)
        return { ...current, error: ERROR.invalid }
      }

      // 1. OSKeyStore：加密后写入 credentials.json。
      const encryptedOutcome = await this.storeEncrypted(name, normalized)
      if (encryptedOutcome === 'disposed' || this.disposed) return this.disposedStatus()
      if (encryptedOutcome === 'stored') {
        await this.removeLoginEntry(name)
        this.suppressed.delete(name)
        this.cache.set(name, { secret: normalized, backend: 'os-key-store' })
        return this.successStatus('os-key-store', normalized)
      }

      // 2. OSKeyStore 不可用、加密失败或文件写入失败时回退到 login manager。
      const loginOutcome = await this.storeLogin(name, normalized)
      if (loginOutcome === 'disposed' || this.disposed) return this.disposedStatus()
      if (loginOutcome === 'stored') {
        // 清除同一 Key 可能残留的旧密文，避免 OSKeyStore 恢复后读到旧值。
        await this.removeEncryptedEntry(name)
        this.suppressed.delete(name)
        this.cache.set(name, { secret: normalized, backend: 'login-manager' })
        return this.successStatus('login-manager', normalized)
      }

      // 3. 所有持久后端都不可用时仅保存在内存。
      if (this.disposed) return this.disposedStatus()
      this.suppressed.delete(name)
      this.cache.set(name, { secret: normalized, backend: 'memory' })
      return this.successStatus('memory', normalized)
    })
  }

  clear(name: CredentialName): Promise<void> {
    if (!isCredentialName(name)) return Promise.resolve()
    return this.enqueue(async () => {
      this.cache.delete(name)
      this.suppressed.add(name)
      await this.removeEncryptedEntry(name)
      await this.removeLoginEntry(name)
    })
  }

  status(name: CredentialName): Promise<CredentialStatus> {
    if (this.disposed) return Promise.resolve(this.disposedStatus())
    if (!isCredentialName(name)) return Promise.resolve(failureStatus('none', ERROR.invalid))
    return this.enqueue(async () => {
      if (this.disposed) return this.disposedStatus()
      return this.statusFor(name)
    })
  }

  clearAll(): Promise<void> {
    return this.enqueue(async () => {
      this.cache.clear()
      for (const name of CREDENTIAL_NAMES) this.suppressed.add(name)
      this.encryptedEntries.clear()
      this.fileError = null
      this.fileLoaded = true

      let removed = false
      try {
        if (!(await this.file.exists(this.path))) {
          removed = true
        }
        else {
          await this.file.removeTree(this.path)
          removed = true
        }
      }
      catch {
        this.warn('credentials.file-remove-failed')
      }

      if (!removed) {
        // 删除失败时至少写入空记录，确保文件不再包含任何密文。
        try {
          await this.writeEntries()
        }
        catch {
          this.warn('credentials.file-write-failed')
        }
      }

      for (const name of CREDENTIAL_NAMES) {
        await this.removeLoginEntry(name)
      }
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.cache.clear()
    // 丢弃密文缓存；若之后调用 clear 清理持久层，会重新读取文件。
    this.encryptedEntries.clear()
    this.fileLoaded = false
    this.fileError = null
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task)
    this.queue = result.then(() => undefined, () => undefined)
    return result
  }

  private disposedStatus(): CredentialStatus {
    return { configured: false, backend: 'none', sessionOnly: false, error: ERROR.disposed }
  }

  private successStatus(backend: CredentialBackend, secret: string): CredentialStatus {
    return {
      configured: true,
      masked: maskSecret(secret),
      backend,
      sessionOnly: backend === 'memory',
    }
  }

  private secureStoreAvailable(): boolean {
    if (!this.secureStore) return false
    try {
      return !!this.secureStore.available
    }
    catch {
      // 适配器检查本身失败时按不可用处理，继续走后续回退。
      return false
    }
  }

  private capabilityBackend(): CredentialBackend {
    if (this.secureStoreAvailable()) return 'os-key-store'
    if (this.loginManager) return 'login-manager'
    return 'memory'
  }

  private async statusFor(name: CredentialName): Promise<CredentialStatus> {
    const { credential, error } = await this.resolve(name)
    if (credential) {
      return {
        configured: true,
        masked: maskSecret(credential.secret),
        backend: credential.backend,
        sessionOnly: credential.backend === 'memory',
      }
    }
    const backend = this.capabilityBackend()
    return {
      configured: false,
      backend,
      sessionOnly: backend === 'memory',
      ...(error ? { error } : {}),
    }
  }

  /** 按 OSKeyStore 文件、login manager、会话内存的顺序解析一个 Key。 */
  private async resolve(name: CredentialName): Promise<Resolution> {
    if (this.suppressed.has(name)) return { credential: null }
    const cached = this.cache.get(name)
    if (cached) return { credential: cached }

    let error: string | undefined
    const secureStore = this.secureStore

    if (secureStore && this.secureStoreAvailable()) {
      await this.ensureFileLoaded()
      if (this.fileError) error = this.fileError
      const encrypted = this.encryptedEntries.get(name)
      if (encrypted) {
        try {
          const secret = await secureStore.decrypt(encrypted)
          // 解密结果为空或原样返回时视为失败，防止把密文误当 Key。
          if (typeof secret === 'string' && secret !== '' && secret !== encrypted) {
            const credential = { secret, backend: 'os-key-store' as const }
            this.cache.set(name, credential)
            return { credential }
          }
          error = ERROR.decrypt
          this.warn('credentials.decrypt-failed', { name })
        }
        catch {
          error = ERROR.decrypt
          this.warn('credentials.decrypt-failed', { name })
        }
      }
    }

    if (this.loginManager) {
      try {
        const secret = await this.loginManager.find(LOGIN_ORIGIN, LOGIN_REALM, name)
        if (typeof secret === 'string' && secret !== '') {
          const credential = { secret, backend: 'login-manager' as const }
          this.cache.set(name, credential)
          return { credential }
        }
      }
      catch {
        error = error ?? ERROR.loginRead
        this.warn('credentials.login-read-failed', { name })
      }
    }

    return error ? { credential: null, error } : { credential: null }
  }

  private async storeEncrypted(name: CredentialName, secret: string): Promise<StoreOutcome> {
    if (!this.secureStoreAvailable() || !this.secureStore) return 'failed'

    let encrypted: string
    try {
      encrypted = await this.secureStore.encrypt(secret)
    }
    catch {
      this.warn('credentials.encrypt-failed', { name })
      return 'failed'
    }
    if (this.disposed) return 'disposed'
    if (
      typeof encrypted !== 'string'
      || !encrypted.startsWith(ENCRYPTED_PREFIX)
      || encrypted.length <= ENCRYPTED_PREFIX.length
    ) {
      // 无法确认是 OSKeyStore 密文时宁可回退，也不把可能明文的值写入文件。
      this.warn('credentials.encrypt-invalid', { name })
      return 'failed'
    }

    await this.ensureFileLoaded()
    const previous = this.encryptedEntries.get(name)
    this.encryptedEntries.set(name, encrypted)
    try {
      await this.writeEntries()
    }
    catch {
      // 写失败时回滚内存中的待写状态，避免后续写入复活未落盘的值。
      if (previous === undefined) this.encryptedEntries.delete(name)
      else this.encryptedEntries.set(name, previous)
      this.warn('credentials.file-write-failed', { name })
      return 'failed'
    }
    return 'stored'
  }

  private async storeLogin(name: CredentialName, secret: string): Promise<StoreOutcome> {
    if (!this.loginManager) return 'failed'
    try {
      await this.loginManager.add(LOGIN_ORIGIN, LOGIN_REALM, name, secret)
    }
    catch {
      this.warn('credentials.login-write-failed', { name })
      return 'failed'
    }
    if (this.disposed) return 'disposed'
    return 'stored'
  }

  private async removeEncryptedEntry(name: CredentialName): Promise<void> {
    await this.ensureFileLoaded()
    if (!this.encryptedEntries.has(name) && !this.fileError) return
    // 读取失败时无法确认文件里还有什么；保留原文件，避免清一个 Key 时
    // 连带销毁无法读取的其他 Key。本次会话通过 suppressed 屏蔽旧值。
    if (!this.encryptedEntries.has(name) && this.fileError === ERROR.fileRead) return

    const previous = this.encryptedEntries.get(name)
    this.encryptedEntries.delete(name)
    try {
      await this.writeEntries()
    }
    catch {
      if (previous !== undefined) this.encryptedEntries.set(name, previous)
      this.warn('credentials.file-write-failed', { name })
    }
  }

  private async removeLoginEntry(name: CredentialName): Promise<void> {
    if (!this.loginManager) return
    try {
      await this.loginManager.remove(LOGIN_ORIGIN, LOGIN_REALM, name)
    }
    catch {
      this.warn('credentials.login-remove-failed', { name })
    }
  }

  /**
   * 读取并校验 credentials.json。任何异常都降级为空记录：不抛出、不记录
   * 文件内容、不接受未带 OSKeyStore 前缀的值，确保损坏文件不会泄露数据。
   */
  private async ensureFileLoaded(): Promise<void> {
    if (this.fileLoaded) return
    this.fileLoaded = true

    let exists = false
    try {
      exists = await this.file.exists(this.path)
    }
    catch {
      this.fileError = ERROR.fileRead
      this.warn('credentials.file-read-failed')
      return
    }
    if (!exists) return

    let text: string
    try {
      text = await this.file.readText(this.path)
    }
    catch {
      this.fileError = ERROR.fileRead
      this.warn('credentials.file-read-failed')
      return
    }

    if (typeof text !== 'string' || text.length > MAX_FILE_CHARS) {
      this.fileError = ERROR.fileCorrupt
      this.warn('credentials.file-corrupt')
      return
    }

    let value: unknown
    try {
      value = JSON.parse(text)
    }
    catch {
      this.fileError = ERROR.fileCorrupt
      this.warn('credentials.file-corrupt')
      return
    }
    if (!isRecord(value)) {
      this.fileError = ERROR.fileCorrupt
      this.warn('credentials.file-corrupt')
      return
    }

    for (const name of CREDENTIAL_NAMES) {
      const entry = value[name]
      if (entry === undefined) continue
      if (
        typeof entry !== 'string'
        || !entry.startsWith(ENCRYPTED_PREFIX)
        || entry.length <= ENCRYPTED_PREFIX.length
      ) {
        this.fileError = ERROR.fileCorrupt
        this.warn('credentials.file-corrupt', { name })
        continue
      }
      this.encryptedEntries.set(name, entry)
    }
  }

  private async writeEntries(): Promise<void> {
    if (this.dataDir) await this.file.makeDir(this.dataDir)
    const record: Record<string, string> = {}
    for (const [name, value] of this.encryptedEntries) record[name] = value

    await this.file.writeAtomic(this.path, JSON.stringify(record), { mode: FILE_MODE })
    try {
      // 原子写适配器已尝试设置权限；这里补一次以覆盖调用方未处理 mode 的情况。
      await this.file.setPermissions(this.path, FILE_MODE)
    }
    catch {
      // Windows 与部分文件系统不支持 POSIX mode，不影响密文本身。
    }
    this.fileError = null
    this.fileLoaded = true
  }

  private warn(event: string, fields?: Record<string, unknown>): void {
    // 只记录事件名与 Key 名称，绝不记录 Key、密文或错误消息。
    this.logger?.warn(event, fields)
  }
}

export function createCredentialsService(deps: CredentialsServiceDeps): CredentialsService {
  return new DefaultCredentialsService(deps)
}
