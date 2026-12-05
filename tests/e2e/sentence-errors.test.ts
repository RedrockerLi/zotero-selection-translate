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

async function createHost(http: FakeHttp): Promise<{
  host: Awaited<ReturnType<typeof createPluginHost>>
  dataDir: string
}> {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'ztr-sent-errors-'))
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
  return { host, dataDir }
}

const SOURCE = 'The team went home after the match.'

describe('sentence failure and retry paths', () => {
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

  it('keeps partial text after a stream failure and retries from scratch', async () => {
    const http = new FakeHttp()
    http.route(/ai\.example\.test/, { stream: { manual: true } })
    const created = await createHost(http)
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({ text: SOURCE, selection: SOURCE })
    dispatchPopup(host, scenario, { text: SOURCE })
    click(scenario.button)
    await until(() => http.lastStream !== null, 'first stream')
    const first = http.lastStream!
    const frames = chatStreamChunks(['队伍'])
    first.push(frames[0]!)
    await until(
      () => (role(scenario.doc, 'translation')?.textContent ?? '').includes('队伍'),
      'partial text',
    )
    first.fail(new Error('connection reset'))
    await until(
      () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'sentence-error-partial',
      'partial error card',
    )
    assert.match(role(scenario.doc, 'translation')?.textContent ?? '', /队伍/)
    const retry = action(scenario.doc, 'retry')
    assert.ok(retry)

    click(retry!)
    await until(() => http.lastStream !== null && http.lastStream !== first, 'second stream')
    const second = http.lastStream!
    const nextFrames = chatStreamChunks(['新的译文'])
    second.push(nextFrames[0]!)
    second.push(nextFrames[1]!)
    second.push(nextFrames[2]!)
    second.finish()
    await until(
      () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'sentence-complete',
      'completion after retry',
    )
    assert.equal(role(scenario.doc, 'translation')?.textContent, '新的译文')
  })

  it('reports truncation with retry', async () => {
    const http = new FakeHttp()
    http.route(/ai\.example\.test/, { stream: { manual: true } })
    const created = await createHost(http)
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({ text: SOURCE, selection: SOURCE })
    dispatchPopup(host, scenario, { text: SOURCE })
    click(scenario.button)
    await until(() => http.lastStream !== null, 'stream')
    const stream = http.lastStream!
    const frames = chatStreamChunks(['部分译文'], 'length')
    stream.push(frames[0]!)
    stream.push(frames[1]!)
    stream.push(frames[2]!)
    stream.finish()
    await until(
      () => card(scenario.doc)?.getAttribute('data-ztr-phase') === 'sentence-error-partial',
      'truncated card',
    )
    assert.ok(action(scenario.doc, 'retry'))
    assert.match(card(scenario.doc)?.textContent ?? '', /truncated/i)
  })

  it('cancels the request and removes the card when closed', async () => {
    const http = new FakeHttp()
    http.route(/ai\.example\.test/, { stream: { manual: true } })
    const created = await createHost(http)
    host = created.host
    dataDir = created.dataDir

    const scenario = createReaderScenario({ text: SOURCE, selection: SOURCE })
    dispatchPopup(host, scenario, { text: SOURCE })
    click(scenario.button)
    await until(() => http.lastStream !== null, 'stream')
    const stream = http.lastStream!
    const close = action(scenario.doc, 'close')
    assert.ok(close)
    click(close!)
    await until(() => card(scenario.doc) === null, 'card removal')
    assert.equal(stream.xhr.aborted, true)
  })
})
