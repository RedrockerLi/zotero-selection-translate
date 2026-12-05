import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'vitest'
import { PREF_KEYS, PREF_PREFIX } from '../../src/foundation/constants'
import type { CredentialsService } from '../../src/foundation/interfaces'
import { FakeHttp } from '../helpers/fake-http'
import { createPluginHost } from './host'

const DIST = path.resolve(__dirname, '../../dist')

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target)
    return true
  }
  catch {
    return false
  }
}

describe('plugin lifecycle', () => {
  let dataDir: string

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'ztr-life-'))
  })

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true })
  })

  it('unregisters the reader and closes the database on shutdown', async () => {
    const host = await createPluginHost({ distDir: DIST, dataDir, http: new FakeHttp() })
    await host.start()
    assert.equal(host.host.readerListeners.length, 1)
    await host.shutdown()
    assert.equal(host.host.readerListeners.length, 0)
    assert.ok(host.host.dbs.length > 0)
    assert.ok(host.host.dbs.every(db => db.closed))
    await host.shutdown()
    assert.equal(host.host.readerListeners.length, 0)
  })

  it('clears prefs, credentials, and the data directory on uninstall', async () => {
    const host = await createPluginHost({ distDir: DIST, dataDir, http: new FakeHttp() })
    await host.start()
    const api = (host.host.Zotero as Record<string, unknown>)
      .ZoteroSelectionTranslate as { credentials: CredentialsService }
    await api.credentials.set('ai', 'ai-key')
    await api.credentials.set('mw', 'mw-key')
    const credentialsFile = path.join(dataDir, 'zotero-selection-translate', 'credentials.json')
    assert.equal(await exists(credentialsFile), true)

    await host.uninstall()
    assert.equal(host.host.prefs.snapshot()[`${PREF_PREFIX}${PREF_KEYS.targetLanguage}`], undefined)
    assert.equal(host.host.prefs.snapshot()[`${PREF_PREFIX}${PREF_KEYS.baseUrl}`], undefined)
    assert.equal(await exists(path.join(dataDir, 'zotero-selection-translate')), false)
    assert.equal(host.host.loginEntries.length, 0)
    assert.equal(host.host.readerListeners.length, 0)
  })

  it('cleans up when uninstall runs without startup', async () => {
    const host = await createPluginHost({ distDir: DIST, dataDir, http: new FakeHttp() })
    host.host.prefs.set(`${PREF_PREFIX}${PREF_KEYS.targetLanguage}`, 'ja')
    host.host.prefs.set(`${PREF_PREFIX}${PREF_KEYS.baseUrl}`, 'https://ai.example.test/v1')
    await host.uninstall()
    assert.equal(host.host.prefs.snapshot()[`${PREF_PREFIX}${PREF_KEYS.targetLanguage}`], undefined)
    assert.equal(await exists(path.join(dataDir, 'zotero-selection-translate')), false)
    assert.equal(host.host.readerListeners.length, 0)
  })
})
