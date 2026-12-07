import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'vitest'
import { PREF_KEYS, PREF_PREFIX } from '../../src/foundation/constants'
import type { CredentialsService } from '../../src/foundation/interfaces'
import { FakeHttp } from '../helpers/fake-http'
import { chatEnvelope, chatStreamChunks, mwWentResponse, wordPayload } from '../helpers/fixtures'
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

async function createHost(http: FakeHttp): Promise<{ host: Awaited<ReturnType<typeof createPluginHost>>; dataDir: string }> {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'ztr-trigger-'))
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
  await host.start()
  const api = (host.host.Zotero as Record<string, unknown>)
    .ZoteroSelectionTranslate as { credentials: CredentialsService }
  await api.credentials.set('ai', 'ai-key')
  await api.credentials.set('mw', 'mw-key')
  return { host, dataDir }
}

describe('selection trigger', () => {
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

  it('does not inject the button for punctuation or whitespace', async () => {
    const http = new FakeHttp()
    const created = await createHost(http)
    host = created.host
    dataDir = created.dataDir

    const punctuation = createReaderScenario({ text: 'Wait ... now.', selection: '...' })
    dispatchPopup(host, punctuation, { text: '...' })
    assert.equal(punctuation.button, undefined)

    const whitespace = createReaderScenario({ text: 'Some text here.', selection: ' ' })
    dispatchPopup(host, whitespace, { text: '   ' })
    assert.equal(whitespace.button, undefined)
  })

  it('injects the button from annotation text when no DOM selection exists', async () => {
    const http = new FakeHttp()
    http.route(/dictionaryapi\.com/, { body: JSON.stringify([]) })
    http.route(/ai\.example\.test/, { stream: { manual: true } })
    const created = await createHost(http)
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({ text: 'The team went home.', selection: '' })
    assert.ok(scenario.viewer)
    assert.equal(scenario.doc.getSelection()?.rangeCount ?? 0, 0)
    assert.equal(scenario.selectionDoc.getSelection()?.rangeCount ?? 0, 0)

    dispatchPopup(host, scenario, { text: 'went' })
    assert.ok(scenario.button)
    click(scenario.button)
    await until(() => card(scenario.doc) !== null, 'card')

    // The card mounts in the reader UI document, never in the viewer iframe.
    assert.equal(scenario.viewer!.doc.querySelector('[data-ztr-card]'), null)
  })

  it('sends the captured sentence with the marked word across the reader boundary', async () => {
    const http = new FakeHttp()
    http.route(/dictionaryapi\.com/, { body: JSON.stringify(mwWentResponse) })
    http.route(/ai\.example\.test/, {
      body: JSON.stringify(chatEnvelope(wordPayload({ context_sense_id: 'go:1#0' }))),
    })
    const created = await createHost(http)
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({
      text: 'The team went home after the match.',
      selection: 'went',
    })
    const createTreeWalker = scenario.selectionDoc.createTreeWalker.bind(scenario.selectionDoc)
    Object.defineProperty(scenario.selectionDoc, 'createTreeWalker', {
      configurable: true,
      value: (root: Node, whatToShow?: number, filter?: unknown): TreeWalker => {
        if (filter !== undefined && filter !== null) {
          throw new TypeError('content cannot read a chrome NodeFilter')
        }
        return createTreeWalker(root, whatToShow)
      },
    })

    dispatchPopup(host, scenario, { text: 'went' })
    click(scenario.button)
    await until(
      () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'word-complete',
      'word completion',
    )

    const ai = http.requests.find(request => /ai\.example\.test/.test(String(request.url)))
    assert.ok(ai)
    const body = String(ai!.options.body)
    assert.match(body, /The team \[went\] home after the match\./)
    assert.doesNotMatch(body, /no surrounding sentence available/)
  })

  it('does not inject the button in a read-only reader', async () => {
    const http = new FakeHttp()
    const created = await createHost(http)
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({ text: 'The team went home.', selection: 'went' })
    dispatchPopup(host, scenario, { text: 'went', readOnly: true })
    assert.equal(scenario.button, undefined)
  })

  it('routes a multi-word selection to the sentence branch without MW', async () => {
    const http = new FakeHttp()
    http.route(/ai\.example\.test/, { stream: { manual: true } })
    const created = await createHost(http)
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({
      text: 'They take off at noon.',
      selection: 'take off',
    })
    dispatchPopup(host, scenario, { text: 'take off' })
    assert.ok(scenario.button)
    click(scenario.button)

    await until(() => http.lastStream !== null, 'sentence stream')
    http.lastStream!.push(chatStreamChunks(['他们中午起飞。'])[0]!)
    http.lastStream!.push(chatStreamChunks(['他们中午起飞。'])[1]!)
    http.lastStream!.push(chatStreamChunks(['他们中午起飞。'])[2]!)
    http.lastStream!.finish()
    await until(
      () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'sentence-complete',
      'sentence completion',
    )
    assert.equal(http.count(/dictionaryapi\.com/), 0)
  })

  it('classifies a trailing period as part of a word and queries the bare word', async () => {
    const http = new FakeHttp()
    http.route(/dictionaryapi\.com/, { body: JSON.stringify(mwWentResponse) })
    http.route(/ai\.example\.test/, {
      body: JSON.stringify({
        choices: [{
          message: {
            role: 'assistant',
            content: JSON.stringify({
              lemma: 'go',
              context_sense_id: 'go:1#0',
              part_of_speech: 'verb',
              meaning_in_context: '去',
              english_definition: 'to move',
            }),
          },
          finish_reason: 'stop',
        }],
      }),
    })
    const created = await createHost(http)
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({
      text: 'The team went. Then home.',
      selection: 'went.',
    })
    dispatchPopup(host, scenario, { text: 'went.' })
    assert.ok(scenario.button)
    click(scenario.button)
    await until(
      () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'word-complete',
      'word completion',
    )
    const mw = http.requests.find(request => /dictionaryapi\.com/.test(String(request.url)))
    assert.ok(mw)
    assert.match(String(mw!.url), /\/json\/went\?/)
    assert.equal(role(scenario.doc, 'title')?.textContent, 'go')
  })

  it('keeps a single card for repeated clicks', async () => {
    const http = new FakeHttp()
    http.route(/dictionaryapi\.com/, { body: JSON.stringify([]) })
    http.route(/ai\.example\.test/, { stream: { manual: true } })
    const created = await createHost(http)
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({ text: 'The team went home.', selection: 'went' })
    dispatchPopup(host, scenario, { text: 'went' })
    assert.ok(scenario.button)
    click(scenario.button)
    click(scenario.button)
    await until(() => http.lastStream !== null, 'AI stream')
    assert.equal(http.count(/ai\.example\.test/), 1)
    assert.equal(scenario.doc.querySelectorAll('[data-ztr-card]').length, 1)
  })
})
