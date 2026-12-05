import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'vitest'
import { PREF_KEYS, PREF_PREFIX } from '../../src/foundation/constants'
import type { CredentialsService } from '../../src/foundation/interfaces'
import { FakeHttp } from '../helpers/fake-http'
import { chatStreamChunks } from '../helpers/fixtures'
import {
  card,
  click,
  createPluginHost,
  createReaderScenario,
  dispatchPopup,
  role,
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

describe('sentence translation end to end', () => {
  let dataDir: string

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'ztr-sentence-'))
  })

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true })
  })

  it('streams a translation without echoing the source', async () => {
    const http = new FakeHttp()
    http.route(/ai\.example\.test/, { stream: { manual: true } })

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

      const source = 'The team went home after the match.'
      const scenario = createReaderScenario({ text: source, selection: source })
      dispatchPopup(host, scenario, { text: source })
      assert.ok(scenario.button)
      click(scenario.button)

      await until(
        () => role(scenario.doc, 'translation') !== null,
        'translation element',
      )

      const stream = http.lastStream
      if (!stream) throw new Error('AI stream was not started')
      const frames = chatStreamChunks(['队伍', '回家了。'])
      stream.push(frames[0]!)
      await until(
        () => (role(scenario.doc, 'translation')?.textContent ?? '').includes('队伍'),
        'first delta',
      )
      stream.push(frames[1]!)
      stream.push(frames[2]!)
      stream.finish()

      await until(
        () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'sentence-complete',
        'sentence completion',
      )
      assert.equal(role(scenario.doc, 'translation')?.textContent, '队伍回家了。')
      const original = role(scenario.doc, 'original-word')
      assert.ok(!original || original.hidden || original.textContent === '')
      assert.equal(card(scenario.doc)?.textContent?.includes(source), false)
      assert.equal(http.count(/dictionaryapi\.com/), 0)
    }
    finally {
      await host.shutdown()
      await host.host.closeDatabases()
    }
  })
})
