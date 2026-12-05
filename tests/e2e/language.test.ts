import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'vitest'
import { PREF_KEYS, PREF_PREFIX } from '../../src/foundation/constants'
import type { CredentialsService } from '../../src/foundation/interfaces'
import { FakeHttp } from '../helpers/fake-http'
import {
  chatEnvelope,
  chatStreamChunks,
  mwWentResponse,
  wordPayload,
} from '../helpers/fixtures'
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

async function createHost(
  http: FakeHttp,
  targetLanguage: string,
): Promise<{ host: Awaited<ReturnType<typeof createPluginHost>>; dataDir: string }> {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'ztr-lang-'))
  const host = await createPluginHost({
    distDir: DIST,
    dataDir,
    http,
    prefs: {
      ...pref('protocol', 'openai-chat'),
      ...pref('baseUrl', 'https://ai.example.test/v1'),
      ...pref('model', 'test-model'),
      ...pref('targetLanguage', targetLanguage),
    },
  })
  await host.start()
  const api = (host.host.Zotero as Record<string, unknown>)
    .ZoteroSelectionTranslate as { credentials: CredentialsService }
  await api.credentials.set('ai', 'ai-key')
  await api.credentials.set('mw', 'mw-key')
  return { host, dataDir }
}

describe('language gates', () => {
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

  it('shows the no-translation card for Chinese text targeting zh-Hans without network', async () => {
    const http = new FakeHttp()
    const created = await createHost(http, 'zh-Hans')
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({
      text: '这是一个需要翻译的中文句子。',
      selection: '这是一个需要翻译的中文句子。',
    })
    dispatchPopup(host, scenario, { text: '这是一个需要翻译的中文句子。' })
    click(scenario.button)
    await until(
      () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'same-language',
      'same-language card',
    )
    assert.equal(http.requests.length, 0)
  })

  it('shows the no-translation card for an English word targeting English', async () => {
    const http = new FakeHttp()
    const created = await createHost(http, 'en')
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({ text: 'Say hello to them.', selection: 'hello' })
    dispatchPopup(host, scenario, { text: 'hello' })
    click(scenario.button)
    await until(
      () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'same-language',
      'same-language card',
    )
    assert.equal(http.requests.length, 0)
  })

  it('treats ambiguous Chinese as translatable and calls the AI', async () => {
    const http = new FakeHttp()
    http.route(/ai\.example\.test/, { stream: { manual: true } })
    const created = await createHost(http, 'zh-Hans')
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({
      text: '中文句子在此。',
      selection: '中文句子在此。',
    })
    dispatchPopup(host, scenario, { text: '中文句子在此。' })
    click(scenario.button)
    await until(() => http.lastStream !== null, 'AI stream')
    const frames = chatStreamChunks(['译文'])
    http.lastStream!.push(frames[0]!)
    http.lastStream!.push(frames[1]!)
    http.lastStream!.push(frames[2]!)
    http.lastStream!.finish()
    await until(
      () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'sentence-complete',
      'sentence completion',
    )
    assert.equal(http.count(/dictionaryapi\.com/), 0)
  })

  it('sends Japanese as the target language for a word', async () => {
    const http = new FakeHttp()
    http.route(/dictionaryapi\.com/, { body: JSON.stringify(mwWentResponse) })
    http.route(/ai\.example\.test/, {
      body: JSON.stringify(chatEnvelope(wordPayload({
        meaning_in_context: '行く',
        context_sense_id: 'go:1#0',
      }))),
    })
    const created = await createHost(http, 'ja')
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({ text: 'The team went home.', selection: 'went' })
    dispatchPopup(host, scenario, { text: 'went' })
    click(scenario.button)
    await until(
      () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'word-complete',
      'word completion',
    )
    const ai = http.requests.find(request => /ai\.example\.test/.test(String(request.url)))
    assert.ok(ai)
    assert.match(String(ai!.options.body), /Japanese/)
    assert.equal(role(scenario.doc, 'meaning')?.textContent, '行く')
  })
})
