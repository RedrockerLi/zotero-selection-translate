import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'vitest'
import { PREF_KEYS, PREF_PREFIX } from '../../src/foundation/constants'
import type { CredentialsService } from '../../src/foundation/interfaces'
import { FakeHttp } from '../helpers/fake-http'
import { chatEnvelope, mwWentResponse, wordPayload } from '../helpers/fixtures'
import {
  action,
  card,
  click,
  createPluginHost,
  createReaderScenario,
  dispatchPopup,
} from './host'

const DIST = path.resolve(__dirname, '../../dist')

function pref(name: keyof typeof PREF_KEYS, value: string): Record<string, string> {
  return { [`${PREF_PREFIX}${PREF_KEYS[name]}`]: value }
}

async function until(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${label}`)
}

describe('pronunciation audio', () => {
  let dataDir: string

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'ztr-audio-'))
  })

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true })
  })

  it('downloads and caches Merriam-Webster audio, then reuses the cache', async () => {
    const http = new FakeHttp()
    http.route(/dictionaryapi\.com/, { body: JSON.stringify(mwWentResponse) })
    http.route(/ai\.example\.test/, {
      body: JSON.stringify(chatEnvelope(wordPayload({ meaning_in_context: '去' }))),
    })
    http.route(/media\.merriam-webster\.com/, {
      bytes: new Uint8Array([0x49, 0x44, 0x33, 0x01]),
      headers: { 'content-type': 'audio/mpeg' },
    })

    const host = await createPluginHost({
      distDir: DIST,
      dataDir,
      http,
      prefs: {
        ...pref('protocol', 'openai-chat'),
        ...pref('baseUrl', 'https://ai.example.test/v1'),
        ...pref('model', 'test-model'),
        ...pref('targetLanguage', 'zh-Hans'),
      },
    })
    try {
      await host.start()
      const api = (host.host.Zotero as Record<string, unknown>)
        .ZoteroSelectionTranslate as { credentials: CredentialsService }
      await api.credentials.set('ai', 'ai-key')
      await api.credentials.set('mw', 'mw-key')

      const scenario = createReaderScenario({ text: 'The team went home.', selection: 'went' })
      dispatchPopup(host, scenario, { text: 'went' })
      click(scenario.button)
      await until(
        () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'word-complete',
        'word completion',
      )
      const pronounce = action(scenario.doc, 'pronounce')
      assert.ok(pronounce)
      assert.equal(pronounce!.hidden, false)
      assert.equal(pronounce!.textContent, '')
      assert.ok(pronounce!.querySelector('svg'))
      assert.ok(pronounce!.getAttribute('aria-label'))

      click(pronounce!)
      const db = host.host.dbs[0]
      await until(() => http.count(/media\.merriam-webster\.com/) === 1, 'audio download')
      let rows: unknown[] = []
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        rows = await db!.queryAsync('SELECT url FROM audio') as unknown[]
        if (rows.length === 1) break
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      assert.equal(rows.length, 1)

      click(pronounce!)
      await new Promise(resolve => setTimeout(resolve, 100))
      assert.equal(http.count(/media\.merriam-webster\.com/), 1)
    }
    finally {
      await host.shutdown()
      await host.host.closeDatabases()
    }
  })
})
