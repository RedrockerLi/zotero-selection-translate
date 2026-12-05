import { readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LIMITS } from '../../../src/foundation/constants'
import {
  ENCRYPTED_PREFIX,
  LOGIN_ORIGIN,
  LOGIN_REALM,
  createCredentialsService,
} from '../../../src/units/credentials'
import {
  FakeLoginManager,
  FakeSecureStore,
  FlakyFilePort,
  NodeFilePort,
  cleanupTempDirs,
  createHarness,
  readCredentialsFile,
} from './test-helpers'

afterEach(cleanupTempDirs)

const AI_KEY = 'sk-ai-test-abcdefgh-1234'
const MW_KEY = 'mw-test-key-5678'

function recordOf(value: unknown): Record<string, string> {
  return value as Record<string, string>
}

async function seedEncryptedFile(
  secure: FakeSecureStore,
  credentialsPath: string,
  values: Partial<Record<'ai' | 'mw', string>>,
): Promise<void> {
  const record: Record<string, string> = {}
  for (const [name, secret] of Object.entries(values)) {
    record[name] = await secure.encrypt(secret as string)
  }
  await writeFile(credentialsPath, JSON.stringify(record), { mode: 0o600 })
}

describe('credentials backend preference', () => {
  it('encrypts with OSKeyStore and atomically persists 0600 ciphertext', async () => {
    const secure = new FakeSecureStore()
    const logins = new FakeLoginManager()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: logins,
    })

    const status = await service.set('ai', AI_KEY)

    expect(status).toEqual({
      configured: true,
      masked: '1234',
      backend: 'os-key-store',
      sessionOnly: false,
    })
    expect(status.masked).not.toBe(AI_KEY)
    expect(await service.get('ai')).toBe(AI_KEY)
    expect(await service.status('ai')).toEqual(status)

    const raw = await readFile(credentialsPath, 'utf8')
    expect(raw).not.toContain(AI_KEY)
    expect(raw).not.toContain(MW_KEY)
    expect(recordOf(JSON.parse(raw)).ai.startsWith(ENCRYPTED_PREFIX)).toBe(true)
    expect((await stat(credentialsPath)).mode & 0o777).toBe(0o600)
    expect(file.writes.at(-1)?.mode).toBe(0o600)
    expect(secure.encryptCalls).toEqual([AI_KEY])
    expect(logins.entries).toEqual([])
  })

  it('creates the plugin data directory before writing', async () => {
    const secure = new FakeSecureStore()
    const file = new NodeFilePort()
    const { dataDir } = await createHarness({ file, secureStore: secure, loginManager: null })
    const nestedDir = path.join(dataDir, 'nested', 'plugin-data')
    const credentialsPath = path.join(nestedDir, 'credentials.json')
    const service = createCredentialsService({
      dataDir: nestedDir,
      file,
      secureStore: secure,
      loginManager: null,
      credentialsPath,
    })

    expect(await file.exists(nestedDir)).toBe(false)
    expect((await service.set('ai', AI_KEY)).backend).toBe('os-key-store')
    expect(await file.exists(nestedDir)).toBe(true)
    expect((await stat(credentialsPath)).mode & 0o777).toBe(0o600)
  })

  it('falls back to the login manager when OSKeyStore is unavailable', async () => {
    const secure = new FakeSecureStore()
    secure.available = false
    const logins = new FakeLoginManager()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: logins,
    })

    const status = await service.set('mw', MW_KEY)

    expect(status).toEqual({
      configured: true,
      masked: '5678',
      backend: 'login-manager',
      sessionOnly: false,
    })
    expect(await service.get('mw')).toBe(MW_KEY)
    expect(logins.passwordFor('mw')).toBe(MW_KEY)
    expect(logins.entries[0]).toMatchObject({
      origin: LOGIN_ORIGIN,
      realm: LOGIN_REALM,
      username: 'mw',
    })
    expect(await file.exists(credentialsPath)).toBe(false)
  })

  it('falls back to the login manager when OSKeyStore encryption fails', async () => {
    const secure = new FakeSecureStore()
    secure.failEncrypt = true
    const logins = new FakeLoginManager()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: logins,
    })

    const status = await service.set('ai', AI_KEY)

    expect(status.backend).toBe('login-manager')
    expect(status.sessionOnly).toBe(false)
    expect(await service.get('ai')).toBe(AI_KEY)
    expect(logins.passwordFor('ai')).toBe(AI_KEY)
    expect(await file.exists(credentialsPath)).toBe(false)
  })

  it('falls back to the login manager when the encrypted file cannot be written', async () => {
    const file = new FlakyFilePort()
    file.failWrite = true
    const secure = new FakeSecureStore()
    const logins = new FakeLoginManager()
    const { service } = await createHarness({ file, secureStore: secure, loginManager: logins })

    const status = await service.set('ai', AI_KEY)

    expect(status.backend).toBe('login-manager')
    expect(await service.get('ai')).toBe(AI_KEY)
    expect(logins.passwordFor('ai')).toBe(AI_KEY)
    expect(file.writes).toEqual([])
  })

  it('falls back to memory when both persistent backends fail', async () => {
    const secure = new FakeSecureStore()
    secure.available = false
    const logins = new FakeLoginManager()
    logins.failAdd = true
    const { service, dataDir, file } = await createHarness({
      secureStore: secure,
      loginManager: logins,
    })

    const status = await service.set('ai', AI_KEY)

    expect(status).toEqual({
      configured: true,
      masked: '1234',
      backend: 'memory',
      sessionOnly: true,
    })
    expect(await service.get('ai')).toBe(AI_KEY)
    expect(logins.entries).toEqual([])

    // 会话级数据不跨重启。
    const restarted = createCredentialsService({
      dataDir,
      file,
      secureStore: secure,
      loginManager: logins,
    })
    expect(await restarted.get('ai')).toBeNull()
    expect(await restarted.status('ai')).toMatchObject({ configured: false })
  })

  it('falls back when the secure store availability check throws', async () => {
    const secure = {
      get available(): boolean {
        throw new Error('availability check failed')
      },
      async encrypt(): Promise<string> {
        throw new Error('should not be called')
      },
      async decrypt(): Promise<string> {
        throw new Error('should not be called')
      },
    }
    const logins = new FakeLoginManager()
    const { service } = await createHarness({ secureStore: secure, loginManager: logins })

    const status = await service.set('ai', AI_KEY)

    expect(status.backend).toBe('login-manager')
    expect(logins.passwordFor('ai')).toBe(AI_KEY)
  })

  it('uses memory when no credential backend is provided', async () => {
    const { service } = await createHarness({ secureStore: null, loginManager: null })

    const status = await service.set('mw', MW_KEY)

    expect(status).toMatchObject({ configured: true, backend: 'memory', sessionOnly: true })
    expect(await service.get('mw')).toBe(MW_KEY)
    expect(await service.status('ai')).toMatchObject({
      configured: false,
      backend: 'memory',
      sessionOnly: true,
    })
  })

  it('reports the effective backend before a key is configured', async () => {
    const secureAvailable = await createHarness({
      secureStore: new FakeSecureStore(),
      loginManager: new FakeLoginManager(),
    })
    expect(await secureAvailable.service.status('ai')).toEqual({
      configured: false,
      backend: 'os-key-store',
      sessionOnly: false,
    })

    const secureUnavailable = await createHarness({
      secureStore: Object.assign(new FakeSecureStore(), { available: false }),
      loginManager: new FakeLoginManager(),
    })
    expect(await secureUnavailable.service.status('ai')).toEqual({
      configured: false,
      backend: 'login-manager',
      sessionOnly: false,
    })
  })
})

describe('credentials persistence and fallbacks', () => {
  it('reads OSKeyStore ciphertext after a restart with the same data directory', async () => {
    const first = await createHarness({
      secureStore: new FakeSecureStore(),
      loginManager: new FakeLoginManager(),
    })
    await first.service.set('ai', AI_KEY)

    // 新实例模拟重启：内存缓存为空，只共享数据目录与密码学后端。
    const restarted = createCredentialsService({
      dataDir: first.dataDir,
      file: first.file,
      secureStore: new FakeSecureStore(),
      loginManager: first.loginManager,
      credentialsPath: first.credentialsPath,
    })

    expect(await restarted.get('ai')).toBe(AI_KEY)
    expect(await restarted.status('ai')).toMatchObject({
      configured: true,
      masked: '1234',
      backend: 'os-key-store',
      sessionOnly: false,
    })
  })

  it('reads login manager entries after a restart', async () => {
    const secure = new FakeSecureStore()
    secure.available = false
    const logins = new FakeLoginManager()
    const first = await createHarness({ secureStore: secure, loginManager: logins })
    await first.service.set('mw', MW_KEY)

    const restarted = createCredentialsService({
      dataDir: first.dataDir,
      file: first.file,
      secureStore: secure,
      loginManager: logins,
      credentialsPath: first.credentialsPath,
    })

    expect(await restarted.get('mw')).toBe(MW_KEY)
    expect(await restarted.status('mw')).toMatchObject({
      configured: true,
      masked: '5678',
      backend: 'login-manager',
      sessionOnly: false,
    })
  })

  it('prefers encrypted file entries over login manager entries', async () => {
    const secure = new FakeSecureStore()
    const logins = new FakeLoginManager()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: logins,
    })
    await seedEncryptedFile(secure, credentialsPath, { ai: AI_KEY })
    await logins.add(LOGIN_ORIGIN, LOGIN_REALM, 'ai', 'login-manager-key')

    expect(await service.get('ai')).toBe(AI_KEY)
    expect(await service.status('ai')).toMatchObject({ backend: 'os-key-store' })
  })

  it('ignores encrypted files when OSKeyStore is unavailable', async () => {
    const secure = new FakeSecureStore()
    const logins = new FakeLoginManager()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: logins,
    })
    await seedEncryptedFile(secure, credentialsPath, { ai: AI_KEY })
    secure.available = false
    await logins.add(LOGIN_ORIGIN, LOGIN_REALM, 'ai', 'login-manager-key')

    expect(await service.get('ai')).toBe('login-manager-key')
    expect(await service.status('ai')).toMatchObject({ backend: 'login-manager' })
  })

  it('falls back to the login manager when decryption fails', async () => {
    const secure = new FakeSecureStore()
    const logins = new FakeLoginManager()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: logins,
    })
    await seedEncryptedFile(secure, credentialsPath, { ai: AI_KEY })
    await logins.add(LOGIN_ORIGIN, LOGIN_REALM, 'ai', 'login-manager-key')
    secure.failDecrypt = true

    expect(await service.get('ai')).toBe('login-manager-key')
    expect(await service.status('ai')).toMatchObject({ backend: 'login-manager' })
  })

  it('removes a stale encrypted entry when a key is saved to the login manager', async () => {
    const secure = new FakeSecureStore()
    const logins = new FakeLoginManager()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: logins,
    })
    await seedEncryptedFile(secure, credentialsPath, { ai: 'old-old-old-0000' })
    secure.available = false

    await service.set('ai', AI_KEY)

    expect(logins.passwordFor('ai')).toBe(AI_KEY)
    expect(recordOf(await readCredentialsFile(credentialsPath))).toEqual({})
  })

  it('removes a stale login manager entry when a key is saved with OSKeyStore', async () => {
    const secure = new FakeSecureStore()
    const logins = new FakeLoginManager()
    const { service } = await createHarness({
      secureStore: secure,
      loginManager: logins,
    })
    await logins.add(LOGIN_ORIGIN, LOGIN_REALM, 'ai', 'old-login-key')

    await service.set('ai', AI_KEY)

    expect(logins.passwordFor('ai')).toBeNull()
    expect(await service.get('ai')).toBe(AI_KEY)
  })
})

describe('credentials file corruption and security', () => {
  it('handles an unparseable file without crashing or exposing content', async () => {
    const secure = new FakeSecureStore()
    const file = new NodeFilePort()
    const { service, credentialsPath, logger } = await createHarness({
      file,
      secureStore: secure,
      loginManager: null,
    })
    const broken = '{"ai":"sk-plaintext-should-never-leak"'
    await writeFile(credentialsPath, broken)

    expect(await service.get('ai')).toBeNull()
    expect(await service.status('ai')).toEqual({
      configured: false,
      backend: 'os-key-store',
      sessionOnly: false,
      error: 'credentials-file-corrupt',
    })
    expect(await readFile(credentialsPath, 'utf8')).toBe(broken)
    expect(logger.text()).not.toContain('sk-plaintext-should-never-leak')
  })

  it('recovers a corrupt file on the next successful save', async () => {
    const secure = new FakeSecureStore()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: null,
    })
    await writeFile(credentialsPath, '{broken')

    expect((await service.set('ai', AI_KEY)).backend).toBe('os-key-store')
    expect(await service.get('ai')).toBe(AI_KEY)
    const parsed = recordOf(await readCredentialsFile(credentialsPath))
    expect(parsed.ai.startsWith(ENCRYPTED_PREFIX)).toBe(true)
    expect(JSON.stringify(parsed)).not.toContain(AI_KEY)
  })

  it('never accepts plaintext values found in credentials.json', async () => {
    const secure = new FakeSecureStore()
    const file = new NodeFilePort()
    const { service, credentialsPath, logger } = await createHarness({
      file,
      secureStore: secure,
      loginManager: null,
    })
    await writeFile(credentialsPath, JSON.stringify({ ai: AI_KEY, mw: 'plain-mw-key' }))

    expect(await service.get('ai')).toBeNull()
    expect(await service.get('mw')).toBeNull()
    expect(await service.status('ai')).toMatchObject({
      configured: false,
      error: 'credentials-file-corrupt',
    })
    expect(logger.text()).not.toContain(AI_KEY)
    expect(logger.text()).not.toContain('plain-mw-key')
  })

  it('rejects structurally invalid entries but keeps valid ones', async () => {
    const secure = new FakeSecureStore()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: null,
    })
    const encryptedMw = await secure.encrypt(MW_KEY)
    await writeFile(credentialsPath, JSON.stringify({ ai: 42, mw: encryptedMw }))

    expect(await service.get('ai')).toBeNull()
    expect(await service.get('mw')).toBe(MW_KEY)
    expect(await service.status('ai')).toMatchObject({
      configured: false,
      error: 'credentials-file-corrupt',
    })
  })

  it('handles file read failures without throwing', async () => {
    const secure = new FakeSecureStore()
    const file = new FlakyFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: null,
    })
    await seedEncryptedFile(secure, credentialsPath, { ai: AI_KEY })
    file.failRead = true

    expect(await service.get('ai')).toBeNull()
    expect(await service.status('ai')).toEqual({
      configured: false,
      backend: 'os-key-store',
      sessionOnly: false,
      error: 'credentials-file-read-failed',
    })
  })

  it('treats oversized files as corrupt without parsing them', async () => {
    const secure = new FakeSecureStore()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: null,
    })
    await writeFile(credentialsPath, `{"ai":"${'a'.repeat(1024 * 1024)}"}`)

    expect(await service.get('ai')).toBeNull()
    expect(await service.status('ai')).toMatchObject({
      configured: false,
      error: 'credentials-file-corrupt',
    })
  })

  it('never returns a full key from status and masks short keys entirely', async () => {
    const { service } = await createHarness({
      secureStore: new FakeSecureStore(),
      loginManager: null,
    })
    await service.set('ai', AI_KEY)
    await service.set('mw', 'abcd')

    const aiStatus = await service.status('ai')
    expect(aiStatus.masked).toBe('1234')
    expect(JSON.stringify(aiStatus)).not.toContain(AI_KEY)

    const mwStatus = await service.status('mw')
    expect(mwStatus.masked).toBe('…')
    expect(JSON.stringify(mwStatus)).not.toContain('abcd')

    await service.set('mw', '12345')
    expect((await service.status('mw')).masked).toBe('2345')
  })

  it('never writes keys to logs', async () => {
    const { service, logger } = await createHarness({
      secureStore: new FakeSecureStore(),
      loginManager: new FakeLoginManager(),
    })

    await service.set('ai', AI_KEY)
    await service.set('mw', MW_KEY)
    await service.get('ai')
    await service.status('mw')
    await service.clear('ai')
    await service.clearAll()

    expect(logger.text()).not.toContain(AI_KEY)
    expect(logger.text()).not.toContain(MW_KEY)
  })
})

describe('credentials validation', () => {
  it('rejects empty, whitespace-only and oversized keys', async () => {
    const logins = new FakeLoginManager()
    const secure = new FakeSecureStore()
    const file = new NodeFilePort()
    const { service } = await createHarness({ file, secureStore: secure, loginManager: logins })

    for (const value of ['', '   ', '\n\t', 'x'.repeat(LIMITS.maxKeyLength + 1)]) {
      const status = await service.set('ai', value)
      expect(status).toMatchObject({ configured: false, error: 'credential-invalid' })
    }

    expect(await service.get('ai')).toBeNull()
    expect(logins.entries).toEqual([])
    expect(file.writes).toEqual([])
  })

  it('keeps the existing key when an invalid save is attempted', async () => {
    const { service } = await createHarness({
      secureStore: new FakeSecureStore(),
      loginManager: null,
    })
    await service.set('ai', AI_KEY)

    const status = await service.set('ai', '')

    expect(status).toMatchObject({ configured: true, masked: '1234', error: 'credential-invalid' })
    expect(await service.get('ai')).toBe(AI_KEY)
  })

  it('trims surrounding whitespace before storing', async () => {
    const secure = new FakeSecureStore()
    const { service } = await createHarness({ secureStore: secure, loginManager: null })

    await service.set('ai', `  ${AI_KEY}\n`)

    expect(secure.encryptCalls).toEqual([AI_KEY])
    expect(await service.get('ai')).toBe(AI_KEY)
  })

  it('rejects unknown credential names without writing anything', async () => {
    const file = new NodeFilePort()
    const logins = new FakeLoginManager()
    const { service } = await createHarness({
      file,
      secureStore: new FakeSecureStore(),
      loginManager: logins,
    })

    expect(await service.get('other' as never)).toBeNull()
    expect(await service.status('other' as never)).toMatchObject({
      configured: false,
      backend: 'none',
      error: 'credential-invalid',
    })
    expect(await service.set('other' as never, 'key')).toMatchObject({
      configured: false,
      error: 'credential-invalid',
    })
    await service.clear('other' as never)
    expect(file.writes).toEqual([])
    expect(logins.entries).toEqual([])
  })
})

describe('credentials clearing', () => {
  it('clears one encrypted entry and preserves the other', async () => {
    const secure = new FakeSecureStore()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: new FakeLoginManager(),
    })
    await service.set('ai', AI_KEY)
    await service.set('mw', MW_KEY)

    await service.clear('ai')

    expect(await service.get('ai')).toBeNull()
    expect(await service.get('mw')).toBe(MW_KEY)
    expect(await service.status('ai')).toMatchObject({ configured: false })
    const parsed = recordOf(await readCredentialsFile(credentialsPath))
    expect(parsed).not.toHaveProperty('ai')
    expect(parsed.mw.startsWith(ENCRYPTED_PREFIX)).toBe(true)
    expect((await stat(credentialsPath)).mode & 0o777).toBe(0o600)
  })

  it('clears one login manager entry and preserves the other', async () => {
    const secure = new FakeSecureStore()
    secure.available = false
    const logins = new FakeLoginManager()
    const { service } = await createHarness({ secureStore: secure, loginManager: logins })
    await service.set('ai', AI_KEY)
    await service.set('mw', MW_KEY)

    await service.clear('mw')

    expect(await service.get('mw')).toBeNull()
    expect(await service.get('ai')).toBe(AI_KEY)
    expect(logins.passwordFor('mw')).toBeNull()
    expect(logins.passwordFor('ai')).toBe(AI_KEY)
  })

  it('clears an encrypted entry even when OSKeyStore is unavailable', async () => {
    const secure = new FakeSecureStore()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: null,
    })
    await seedEncryptedFile(secure, credentialsPath, { ai: AI_KEY, mw: MW_KEY })
    secure.available = false

    await service.clear('ai')

    const parsed = recordOf(await readCredentialsFile(credentialsPath))
    expect(parsed).not.toHaveProperty('ai')
    expect(parsed.mw.startsWith(ENCRYPTED_PREFIX)).toBe(true)
  })

  it('clearAll removes the file, login entries and memory values', async () => {
    const secure = new FakeSecureStore()
    const logins = new FakeLoginManager()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: logins,
    })
    await service.set('ai', AI_KEY)
    await logins.add(LOGIN_ORIGIN, LOGIN_REALM, 'mw', MW_KEY)
    expect(await file.exists(credentialsPath)).toBe(true)

    await service.clearAll()

    expect(await file.exists(credentialsPath)).toBe(false)
    expect(logins.entries).toEqual([])
    expect(await service.get('ai')).toBeNull()
    expect(await service.get('mw')).toBeNull()
    expect(await service.status('ai')).toMatchObject({ configured: false })
  })

  it('clearAll overwrites the file when it cannot be deleted', async () => {
    const secure = new FakeSecureStore()
    const logins = new FakeLoginManager()
    const file = new FlakyFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: logins,
    })
    await service.set('ai', AI_KEY)
    await service.set('mw', MW_KEY)
    await logins.add(LOGIN_ORIGIN, LOGIN_REALM, 'mw', MW_KEY)
    file.failRemove = true

    await service.clearAll()

    expect(recordOf(await readCredentialsFile(credentialsPath))).toEqual({})
    expect(logins.entries).toEqual([])
    expect(await service.get('ai')).toBeNull()
  })

  it('clearAll still cleans persistent storage after dispose', async () => {
    const secure = new FakeSecureStore()
    const logins = new FakeLoginManager()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: logins,
    })
    await service.set('ai', AI_KEY)
    await logins.add(LOGIN_ORIGIN, LOGIN_REALM, 'mw', MW_KEY)

    service.dispose()
    await service.clearAll()

    expect(await file.exists(credentialsPath)).toBe(false)
    expect(logins.entries).toEqual([])
  })

  it('hides a stale login entry when clear cannot remove it', async () => {
    const secure = new FakeSecureStore()
    secure.available = false
    const logins = new FakeLoginManager()
    const { service } = await createHarness({ secureStore: secure, loginManager: logins })
    await service.set('ai', AI_KEY)
    logins.failRemove = true

    await service.clear('ai')

    // 持久层删除失败，但本次会话不得再把旧 Key 交还给调用方。
    expect(await service.get('ai')).toBeNull()
    expect(await service.status('ai')).toMatchObject({ configured: false })
    expect(logins.passwordFor('ai')).toBe(AI_KEY)
  })

  it('does not rewrite an unreadable file when clearing one entry', async () => {
    const secure = new FakeSecureStore()
    const file = new FlakyFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: null,
    })
    await seedEncryptedFile(secure, credentialsPath, { ai: AI_KEY, mw: MW_KEY })
    const before = await readFile(credentialsPath, 'utf8')
    file.failRead = true

    await service.clear('ai')

    // 无法读取文件时保留原文件，避免连带销毁其他 Key。
    expect(await readFile(credentialsPath, 'utf8')).toBe(before)
    expect(await service.get('ai')).toBeNull()
  })

  it('clear removes persisted entries after dispose', async () => {
    const secure = new FakeSecureStore()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: null,
    })
    await service.set('ai', AI_KEY)
    service.dispose()

    await service.clear('ai')

    expect(recordOf(await readCredentialsFile(credentialsPath))).toEqual({})
  })
})

describe('credentials concurrency and dispose', () => {
  it('serializes concurrent writes without losing entries', async () => {
    const secure = new FakeSecureStore()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: new FakeLoginManager(),
    })

    const [aiStatus, mwStatus] = await Promise.all([
      service.set('ai', AI_KEY),
      service.set('mw', MW_KEY),
    ])

    expect(aiStatus.backend).toBe('os-key-store')
    expect(mwStatus.backend).toBe('os-key-store')
    expect(await service.get('ai')).toBe(AI_KEY)
    expect(await service.get('mw')).toBe(MW_KEY)
    const parsed = recordOf(await readCredentialsFile(credentialsPath))
    expect(Object.keys(parsed).sort()).toEqual(['ai', 'mw'])
  })

  it('serializes a concurrent save and clear', async () => {
    const { service } = await createHarness({
      secureStore: new FakeSecureStore(),
      loginManager: null,
    })
    await service.set('ai', AI_KEY)

    const saving = service.set('ai', 'sk-new-value-9999')
    const clearing = service.clear('ai')
    await Promise.all([saving, clearing])

    expect(await service.get('ai')).toBeNull()
    expect((await service.set('ai', 'sk-later-value-0000')).configured).toBe(true)
    expect(await service.get('ai')).toBe('sk-later-value-0000')
  })

  it('orders queued clearAll and set operations', async () => {
    const secure = new FakeSecureStore()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: null,
    })
    await service.set('ai', AI_KEY)

    await Promise.all([service.clearAll(), service.set('mw', MW_KEY)])

    expect(await service.get('ai')).toBeNull()
    expect(await service.get('mw')).toBe(MW_KEY)
    const parsed = recordOf(await readCredentialsFile(credentialsPath))
    expect(Object.keys(parsed)).toEqual(['mw'])

    await Promise.all([service.set('ai', AI_KEY), service.clearAll()])
    expect(await service.get('ai')).toBeNull()
  })

  it('disables reads and writes after dispose but keeps persisted data', async () => {
    const secure = new FakeSecureStore()
    const file = new NodeFilePort()
    const { service, credentialsPath } = await createHarness({
      file,
      secureStore: secure,
      loginManager: null,
    })
    await service.set('ai', AI_KEY)

    service.dispose()

    expect(await service.get('ai')).toBeNull()
    expect(await service.status('ai')).toEqual({
      configured: false,
      backend: 'none',
      sessionOnly: false,
      error: 'credential-disposed',
    })
    expect(await service.set('mw', MW_KEY)).toMatchObject({
      configured: false,
      backend: 'none',
      error: 'credential-disposed',
    })

    // dispose 不清除持久凭据；重启后仍可读取。
    expect(recordOf(await readCredentialsFile(credentialsPath)).ai.startsWith(ENCRYPTED_PREFIX))
      .toBe(true)
    const restarted = createCredentialsService({
      dataDir: path.dirname(credentialsPath),
      file,
      secureStore: new FakeSecureStore(),
      loginManager: null,
      credentialsPath,
    })
    expect(await restarted.get('ai')).toBe(AI_KEY)
  })
})
