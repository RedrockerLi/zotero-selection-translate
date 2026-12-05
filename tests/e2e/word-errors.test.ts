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

interface HostOptions {
  http: FakeHttp
  aiConfigured?: boolean
  setAiKey?: boolean
  setMwKey?: boolean
}

async function createHost(options: HostOptions): Promise<{
  host: Awaited<ReturnType<typeof createPluginHost>>
  dataDir: string
}> {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'ztr-word-errors-'))
  const configured = options.aiConfigured !== false
  const host = await createPluginHost({
    distDir: DIST,
    dataDir,
    http: options.http,
    prefs: {
      ...pref('protocol', 'openai-chat'),
      ...pref('baseUrl', configured ? 'https://ai.example.test/v1' : ''),
      ...pref('model', configured ? 'test-model' : ''),
      ...pref('targetLanguage', 'zh-Hans'),
    },
  })
  await host.start()
  const api = (host.host.Zotero as Record<string, unknown>)
    .ZoteroSelectionTranslate as { credentials: CredentialsService }
  if (options.setAiKey !== false) await api.credentials.set('ai', 'ai-key')
  if (options.setMwKey) await api.credentials.set('mw', 'mw-key')
  return { host, dataDir }
}

describe('word failure and retry paths', () => {
  let host: Awaited<ReturnType<typeof createPluginHost>> | null = null
  let dataDir: string | null = null

  beforeEach(() => {
    host = null
    dataDir = null
  })

  afterEach(async () => {
    if (host) {
      await host.shutdown()
      await host.host.closeDatabases()
    }
    if (dataDir) await rm(dataDir, { recursive: true, force: true })
  })

  it('shows the configuration card without network when AI is not configured', async () => {
    const http = new FakeHttp()
    const created = await createHost({ http, aiConfigured: false, setAiKey: false })
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({ text: 'The team went home.', selection: 'went' })
    dispatchPopup(host, scenario, { text: 'went' })
    click(scenario.button)
    await until(
      () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'word-gate-no-ai',
      'configuration card',
    )
    assert.equal(http.requests.length, 0)
    const settings = action(scenario.doc, 'open-settings')
    assert.ok(settings)
    click(settings)
    assert.ok(host.host.openedPreferences.includes('zotero-selection-translate-pane'))
  })

  it('uses AI only when the MW key is missing', async () => {
    const http = new FakeHttp()
    http.route(/dictionaryapi\.com/, { body: JSON.stringify(mwWentResponse) })
    http.route(/ai\.example\.test/, {
      body: JSON.stringify(chatEnvelope(wordPayload({ meaning_in_context: '去' }))),
    })
    const created = await createHost({ http, setMwKey: false })
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({ text: 'The team went home.', selection: 'went' })
    dispatchPopup(host, scenario, { text: 'went' })
    click(scenario.button)
    await until(
      () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'word-dict-degraded',
      'AI-only word completion',
    )
    assert.equal(http.count(/dictionaryapi\.com/), 0)
    assert.equal(http.count(/ai\.example\.test/), 1)
    assert.match(card(scenario.doc)?.textContent ?? '', /Dictionary not configured/)
    assert.equal(action(scenario.doc, 'pronounce')?.hidden, true)
    assert.equal(role(scenario.doc, 'meaning')?.textContent, '去')
  })

  it('keeps dictionary fields when AI fails and retries without another MW request', async () => {
    const http = new FakeHttp()
    http.route(/dictionaryapi\.com/, { body: JSON.stringify(mwWentResponse) })
    http.route(/ai\.example\.test/, { status: 500, body: 'upstream failure' })
    const created = await createHost({ http, setMwKey: true })
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({ text: 'The team went home.', selection: 'went' })
    dispatchPopup(host, scenario, { text: 'went' })
    click(scenario.button)
    await until(
      () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'word-ai-error',
      'AI error card',
    )
    assert.equal(role(scenario.doc, 'title')?.textContent, 'go')
    assert.equal(role(scenario.doc, 'definition')?.textContent, 'to move or travel to a place')
    const retry = action(scenario.doc, 'retry')
    assert.ok(retry)

    http.route(/ai\.example\.test/, {
      body: JSON.stringify(chatEnvelope(wordPayload({
        meaning_in_context: '去',
        context_sense_id: 'go:1#0',
      }))),
    })
    click(retry!)
    await until(
      () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'word-complete',
      'word completion after retry',
    )
    assert.equal(role(scenario.doc, 'meaning')?.textContent, '去')
    assert.equal(http.count(/dictionaryapi\.com/), 1)
    assert.equal(http.count(/ai\.example\.test/), 2)
  })
})
