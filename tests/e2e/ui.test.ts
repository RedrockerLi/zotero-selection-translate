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
  keydown,
  pointerDown,
  role,
  scroll,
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

async function createHost(): Promise<{
  host: Awaited<ReturnType<typeof createPluginHost>>
  dataDir: string
  http: FakeHttp
}> {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'ztr-ui-'))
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
  await host.start()
  const api = (host.host.Zotero as Record<string, unknown>)
    .ZoteroSelectionTranslate as { credentials: CredentialsService }
  await api.credentials.set('ai', 'ai-key')
  return { host, dataDir, http }
}

function openSentenceCard(
  host: Awaited<ReturnType<typeof createPluginHost>>,
  text = SOURCE,
): ReturnType<typeof createReaderScenario> {
  const scenario = createReaderScenario({ text, selection: text })
  dispatchPopup(host, scenario, { text })
  click(scenario.button)
  return scenario
}

describe('card interaction', () => {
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

  it('closes on an outside pointerdown, Escape, and an outside scroll', async () => {
    const created = await createHost()
    host = created.host
    dataDir = created.dataDir

    const pointer = openSentenceCard(host)
    await until(() => card(pointer.doc) !== null, 'pointer card')
    pointerDown(pointer.doc.body)
    await until(() => card(pointer.doc) === null, 'pointer close')

    const escape = openSentenceCard(host)
    await until(() => card(escape.doc) !== null, 'escape card')
    keydown(escape.doc, 'Escape')
    await until(() => card(escape.doc) === null, 'escape close')

    const scrolled = openSentenceCard(host)
    await until(() => card(scrolled.doc) !== null, 'scroll card')
    scroll(scrolled.doc.body)
    await until(() => card(scrolled.doc) === null, 'scroll close')
  })

  it('closes when the nested PDF viewer document scrolls', async () => {
    const created = await createHost()
    host = created.host
    dataDir = created.dataDir

    const scenario = openSentenceCard(host)
    await until(() => card(scenario.doc) !== null, 'card')
    assert.ok(scenario.viewer)
    scroll(scenario.viewer!.doc.body)
    await until(() => card(scenario.doc) === null, 'viewer scroll close')
  })

  it('does not close when the card itself scrolls', async () => {
    const created = await createHost()
    host = created.host
    dataDir = created.dataDir

    const scenario = openSentenceCard(host)
    await until(() => card(scenario.doc) !== null, 'card')
    scroll(card(scenario.doc)!)
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.ok(card(scenario.doc))
  })

  it('keeps one card across two reader documents', async () => {
    const created = await createHost()
    host = created.host
    dataDir = created.dataDir

    const first = openSentenceCard(host)
    await until(() => card(first.doc) !== null, 'first card')
    const secondText = 'They take off at noon.'
    const second = createReaderScenario({ text: secondText, selection: secondText })
    dispatchPopup(host, second, { text: secondText })
    click(second.button)
    await until(() => card(second.doc) !== null, 'second card')
    assert.equal(card(first.doc), null)
    assert.equal(first.doc.querySelectorAll('[data-ztr-card]').length, 0)
    assert.equal(second.doc.querySelectorAll('[data-ztr-card]').length, 1)
  })

  it('uses theme variables without a card attribution link', async () => {
    const created = await createHost()
    host = created.host
    dataDir = created.dataDir

    const scenario = openSentenceCard(host)
    await until(() => card(scenario.doc) !== null, 'card')
    const style = scenario.doc.querySelector('style[data-ztr-card-style]')
    assert.ok(style)
    assert.match(style!.textContent ?? '', /var\(--/)
    assert.equal(role(scenario.doc, 'attribution'), null)
    assert.equal(card(scenario.doc)?.getAttribute('role'), 'dialog')
    assert.equal(card(scenario.doc)?.getAttribute('aria-live'), null)
  })
})
