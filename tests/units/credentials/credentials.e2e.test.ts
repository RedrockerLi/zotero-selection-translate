import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ENCRYPTED_PREFIX,
  LOGIN_ORIGIN,
  LOGIN_REALM,
  createCredentialsService,
} from '../../../src/units/credentials'
import { createFakeZotero } from '../../helpers/fake-zotero'
import { createPortsFromFakeZotero } from './test-helpers'

const directories: string[] = []

afterEach(async () => {
  const pending = directories.splice(0)
  await Promise.all(pending.map(directory => rm(directory, { recursive: true, force: true })))
})

async function makeDataDir(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'ztr-credentials-e2e-'))
  directories.push(directory)
  return directory
}

const AI_KEY = 'sk-e2e-key-abcdefgh-4321'
const MW_KEY = 'mw-e2e-key-8765'

describe('credentials with the fake Zotero host', () => {
  it('stores encrypted credentials through Zotero.OSKeyStore and IOUtils', async () => {
    const dataDir = await makeDataDir()
    const host = createFakeZotero({ dataDir })
    const ports = createPortsFromFakeZotero(host)
    const pluginDir = path.join(dataDir, 'zotero-selection-translate')
    const credentialsPath = path.join(pluginDir, 'credentials.json')
    const service = createCredentialsService({
      dataDir: pluginDir,
      ...ports,
    })

    const status = await service.set('ai', AI_KEY)

    expect(status).toEqual({
      configured: true,
      masked: '4321',
      backend: 'os-key-store',
      sessionOnly: false,
    })
    expect(host.secureStore.size).toBe(1)
    const raw = await readFile(credentialsPath, 'utf8')
    expect(raw).not.toContain(AI_KEY)
    expect(raw).toContain(ENCRYPTED_PREFIX)
    expect((await stat(credentialsPath)).mode & 0o777).toBe(0o600)

    const restarted = createCredentialsService({
      dataDir: pluginDir,
      ...ports,
    })
    expect(await restarted.get('ai')).toBe(AI_KEY)
    expect(await restarted.status('ai')).toMatchObject({
      configured: true,
      backend: 'os-key-store',
    })
  })

  it('falls back to Services.logins and clearAll removes its entries', async () => {
    const dataDir = await makeDataDir()
    const host = createFakeZotero({
      dataDir,
      secureStore: { available: true, failEncrypt: true },
    })
    const ports = createPortsFromFakeZotero(host)
    const pluginDir = path.join(dataDir, 'zotero-selection-translate')
    const credentialsPath = path.join(pluginDir, 'credentials.json')
    const service = createCredentialsService({
      dataDir: pluginDir,
      ...ports,
    })

    const status = await service.set('mw', MW_KEY)

    expect(status).toMatchObject({
      configured: true,
      masked: '8765',
      backend: 'login-manager',
      sessionOnly: false,
    })
    expect(host.loginEntries).toEqual([{
      origin: LOGIN_ORIGIN,
      httpRealm: LOGIN_REALM,
      username: 'mw',
      password: MW_KEY,
    }])
    expect(await ports.file.exists(credentialsPath)).toBe(false)

    const restarted = createCredentialsService({
      dataDir: pluginDir,
      ...ports,
    })
    expect(await restarted.get('mw')).toBe(MW_KEY)

    await restarted.clearAll()

    expect(host.loginEntries).toEqual([])
    expect(await restarted.get('mw')).toBeNull()
  })
})
