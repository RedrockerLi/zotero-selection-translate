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
} from './host'

const DIST = path.resolve(__dirname, '../../dist')
const SOURCE = 'The team went home after the match.'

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

async function createHost(http: FakeHttp): Promise<{
  host: Awaited<ReturnType<typeof createPluginHost>>
  dataDir: string
}> {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'ztr-data-'))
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

function wordRoutes(http: FakeHttp): void {
  http.route(/dictionaryapi\.com/, { body: JSON.stringify(mwWentResponse) })
  http.route(/ai\.example\.test/, {
    body: JSON.stringify(chatEnvelope(wordPayload({ meaning_in_context: '去-唯一' }))),
  })
}

async function translateWord(
  host: Awaited<ReturnType<typeof createPluginHost>>,
): Promise<ReturnType<typeof createReaderScenario>> {
  const scenario = createReaderScenario({ text: SOURCE, selection: 'went' })
  dispatchPopup(host, scenario, { text: 'went' })
  click(scenario.button)
  await until(
    () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'word-complete',
    'word completion',
  )
  return scenario
}

describe('local data and privacy', () => {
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

  it('stores only dictionary cache rows for a word translation', async () => {
    const http = new FakeHttp()
    wordRoutes(http)
    const created = await createHost(http)
    host = created.host
    dataDir = created.dataDir

    await translateWord(host)
    const db = host.host.dbs[0]
    assert.ok(db)
    const rows = await db!.queryAsync('SELECT query, payload FROM lookups') as Array<Record<string, unknown>>
    assert.ok(rows.length > 0)
    const payloads = rows.map(row => String(row.payload)).join('\n')
    assert.match(payloads, /go/)
    assert.equal(payloads.includes('去-唯一'), false)
    assert.equal(payloads.includes(SOURCE), false)
    const audio = await db!.queryAsync('SELECT url FROM audio') as Array<Record<string, unknown>>
    assert.equal(audio.length, 0)
    const log = host.host.logText()
    assert.equal(log.includes(SOURCE), false)
    assert.equal(log.includes('去-唯一'), false)
    assert.equal(log.includes('ai-key'), false)
    assert.equal(log.includes('mw-key'), false)
  })

  it('does not write any row for a sentence translation', async () => {
    const http = new FakeHttp()
    http.route(/ai\.example\.test/, { stream: { manual: true } })
    const created = await createHost(http)
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({ text: SOURCE, selection: SOURCE })
    dispatchPopup(host, scenario, { text: SOURCE })
    click(scenario.button)
    await until(() => http.lastStream !== null, 'stream')
    const frames = chatStreamChunks(['译文'])
    http.lastStream!.push(frames[0]!)
    http.lastStream!.push(frames[1]!)
    http.lastStream!.push(frames[2]!)
    http.lastStream!.finish()
    await until(
      () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'sentence-complete',
      'sentence completion',
    )
    const db = host.host.dbs[0]
    const lookups = await db!.queryAsync('SELECT query FROM lookups') as unknown[]
    const audio = await db!.queryAsync('SELECT url FROM audio') as unknown[]
    assert.equal(lookups.length, 0)
    assert.equal(audio.length, 0)
  })

  it('serves a repeated word query from the cache', async () => {
    const http = new FakeHttp()
    wordRoutes(http)
    const created = await createHost(http)
    host = created.host
    dataDir = created.dataDir

    const first = await translateWord(host)
    const again = createReaderScenario({ text: SOURCE, selection: 'went' })
    dispatchPopup(host, again, { text: 'went' })
    click(again.button)
    await until(
      () => card(again.doc)?.getAttribute('data-ztr-phase') === 'word-complete',
      'second completion',
    )
    assert.equal(http.count(/dictionaryapi\.com/), 1)
    assert.equal(http.count(/ai\.example\.test/), 2)
  })

  it('caches a negative result but not an authentication failure', async () => {
    const http = new FakeHttp()
    http.route(/dictionaryapi\.com/, { body: '[]' })
    http.route(/ai\.example\.test/, {
      body: JSON.stringify(chatEnvelope(wordPayload({ meaning_in_context: '去' }))),
    })
    const created = await createHost(http)
    host = created.host
    dataDir = created.dataDir

    const first = createReaderScenario({ text: SOURCE, selection: 'went' })
    dispatchPopup(host, first, { text: 'went' })
    click(first.button)
    await until(
      () => card(first.doc)?.getAttribute('data-ztr-phase') === 'word-dict-degraded',
      'first negative lookup',
    )
    const second = createReaderScenario({ text: SOURCE, selection: 'went' })
    dispatchPopup(host, second, { text: 'went' })
    click(second.button)
    await until(
      () => card(second.doc)?.getAttribute('data-ztr-phase') === 'word-dict-degraded',
      'second negative lookup',
    )
    assert.equal(http.count(/dictionaryapi\.com/), 1)

    http.route(/dictionaryapi\.com/, { status: 401, body: 'unauthorized' })
    const third = createReaderScenario({ text: 'The children played.', selection: 'children' })
    dispatchPopup(host, third, { text: 'children' })
    click(third.button)
    await until(
      () => card(third.doc)?.getAttribute('data-ztr-phase') === 'word-dict-degraded',
      'auth failure',
    )
    // A different query misses the negative entry, and the 401 is not cached.
    const fourth = createReaderScenario({ text: 'The children played.', selection: 'children' })
    dispatchPopup(host, fourth, { text: 'children' })
    click(fourth.button)
    await until(
      () => card(fourth.doc)?.getAttribute('data-ztr-phase') === 'word-dict-degraded',
      'second auth failure',
    )
    assert.equal(http.count(/dictionaryapi\.com/), 3)
  })
})
