import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
const BASE_URL = 'https://ai.example.test/v1'

function pref(name: keyof typeof PREF_KEYS, value: string): Record<string, string> {
  return { [`${PREF_PREFIX}${PREF_KEYS[name]}`]: value }
}

describe('word translation end to end', () => {
  let dataDir: string

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'ztr-word-'))
  })

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true })
  })

  it('renders a dictionary word and its AI meaning', async () => {
    const http = new FakeHttp()
    http.route(/dictionaryapi\.com/, { body: JSON.stringify(mwWentResponse) })
    http.route(/ai\.example\.test/, {
      body: JSON.stringify(chatEnvelope(wordPayload({
        lemma: 'go',
        context_sense_id: 'go:1#1',
        meaning_in_context: '去',
      }))),
    })

    const host = await createPluginHost({
      distDir: DIST,
      dataDir,
      http,
      prefs: {
        ...pref('protocol', 'openai-chat'),
        ...pref('baseUrl', BASE_URL),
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

      const scenario = createReaderScenario({
        text: 'The team went home after the match.',
        selection: 'went',
      })
      dispatchPopup(host, scenario, { text: 'went' })
      expect(scenario.button).toBeTruthy()
      click(scenario.button)

      await vi.waitFor(() => {
        expect(card(scenario.doc)?.getAttribute('data-ztr-phase')).toBe('word-complete')
      }, { timeout: 5000 })

      expect(role(scenario.doc, 'title')?.textContent).toBe('go')
      expect(role(scenario.doc, 'original-word')?.textContent).toContain('went')
      expect(role(scenario.doc, 'pos')?.textContent).toBe('verb')
      expect(role(scenario.doc, 'ipa')?.textContent).toBeTruthy()
      expect(action(scenario.doc, 'pronounce')).toBeTruthy()
      expect(role(scenario.doc, 'meaning')?.textContent).toContain('去')
      expect(role(scenario.doc, 'definition')?.textContent).toContain('to leave a place')
      expect(role(scenario.doc, 'attribution')).toBeNull()
      expect(http.count(/dictionaryapi\.com/)).toBe(1)
      expect(http.count(/ai\.example\.test/)).toBe(1)
    }
    finally {
      await host.shutdown()
      await host.host.closeDatabases()
    }
  })

  it('shows only the AI meaning when the dictionary sense does not match', async () => {
    const http = new FakeHttp()
    http.route(/dictionaryapi\.com/, { body: JSON.stringify(mwWentResponse) })
    http.route(/ai\.example\.test/, {
      body: JSON.stringify(chatEnvelope(wordPayload({
        lemma: 'go',
        context_sense_id: 'not-a-real-sense',
        meaning_in_context: '去',
      }))),
    })

    const host = await createPluginHost({
      distDir: DIST,
      dataDir,
      http,
      prefs: {
        ...pref('protocol', 'openai-chat'),
        ...pref('baseUrl', BASE_URL),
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

      const scenario = createReaderScenario({
        text: 'The team went home after the match.',
        selection: 'went',
      })
      dispatchPopup(host, scenario, { text: 'went' })
      click(scenario.button)

      await vi.waitFor(() => {
        expect(card(scenario.doc)?.getAttribute('data-ztr-phase')).toBe('word-complete')
      }, { timeout: 5000 })

      expect(role(scenario.doc, 'title')?.textContent).toBe('went')
      expect(role(scenario.doc, 'meaning')?.textContent).toBe('去')
      expect(role(scenario.doc, 'pos')?.textContent).toBe('')
      expect(role(scenario.doc, 'ipa')?.textContent).toBe('')
      expect(role(scenario.doc, 'definition')?.textContent).toBe('')
      expect(role(scenario.doc, 'attribution')).toBeNull()
      expect(action(scenario.doc, 'pronounce')?.hidden).toBe(true)
    }
    finally {
      await host.shutdown()
      await host.host.closeDatabases()
    }
  })
})
