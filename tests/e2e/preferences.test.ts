import { readFile } from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { describe, it } from 'vitest'

const DIST = path.resolve(__dirname, '../../dist')

async function until(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${label}`)
}

interface ApiCalls {
  saveAiConnection: number
  testConnection: number
  testDictionaryConnection: number
  clearLookups: number
  clearAudio: number
}

describe('built preferences pane', () => {
  it('initializes from the public API and validates before saving', async () => {
    const [xhtml, bundle] = await Promise.all([
      readFile(path.join(DIST, 'content/preferences.xhtml'), 'utf8'),
      readFile(path.join(DIST, 'content/preferences.js'), 'utf8'),
    ])
    const dom = new JSDOM(xhtml, { contentType: 'text/xml', runScripts: 'outside-only', url: 'chrome://zotero' })
    const win = dom.window as unknown as Window & typeof globalThis
    const doc = win.document

    assert.equal(doc.querySelectorAll('groupbox').length, 6)
    assert.deepEqual(
      Array.from(doc.querySelectorAll('groupbox')).map(box => box.getAttribute('id')),
      [
        'ztr-section-ai',
        'ztr-section-dictionary',
        'ztr-section-language',
        'ztr-section-prompts',
        'ztr-section-cache',
        'ztr-section-about',
      ],
    )
    assert.ok(doc.querySelector('#ztr-prefs-root'))
    assert.match(xhtml, /<html:link rel="localization" href="zotero-selection-translate\.ftl"/)

    const calls: ApiCalls = {
      saveAiConnection: 0,
      testConnection: 0,
      testDictionaryConnection: 0,
      clearLookups: 0,
      clearAudio: 0,
    }
    const snapshot = {
      targetLanguage: 'zh-Hans',
      ai: {
        protocol: 'openai-chat',
        baseUrl: 'https://ai.example.test/v1',
        model: 'test-model',
      },
      dictionaryPrompt: 'Word {{word}} Sentence {{sentence}} Dictionary {{dictionary}} Language {{target_language}}',
      plainPrompt: 'Text {{text}} Language {{target_language}}',
      version: 0,
    }
    const status = { configured: true, masked: '-key', backend: 'os-key-store', sessionOnly: false }
    const api = {
      settings: {
        snapshot: () => ({ ...snapshot, ai: { ...snapshot.ai } }),
        saveAiConnection: () => {
          calls.saveAiConnection += 1
          return { ok: true, value: undefined }
        },
        saveTargetLanguage: () => ({ ok: true, value: undefined }),
        saveDictionaryPrompt: () => ({ ok: true, value: undefined }),
        savePlainPrompt: () => ({ ok: true, value: undefined }),
        resetDictionaryPrompt: () => {},
        resetPlainPrompt: () => {},
      },
      credentials: {
        status: async () => ({ ...status }),
        set: async () => ({ ...status }),
        clear: async () => {},
        get: async () => 'secret',
        clearAll: async () => {},
      },
      cache: {
        stats: async () => ({
          lookups: { entries: 2, bytes: 128 },
          audio: { entries: 1, bytes: 64 },
          available: true,
        }),
        clearLookups: async () => {
          calls.clearLookups += 1
        },
        clearAudio: async () => {
          calls.clearAudio += 1
        },
      },
      testConnection: async () => {
        calls.testConnection += 1
        return { ok: true, elapsedMs: 42 }
      },
      testDictionaryConnection: async () => {
        calls.testDictionaryConnection += 1
        return { ok: true, elapsedMs: 7 }
      },
      t: (key: string) => key,
      languageName: (code: string) => code,
    }
    ;(win as unknown as Record<string, unknown>).Zotero = {
      ZoteroSelectionTranslate: api,
      launchURL: () => {},
    }
    win.confirm = () => true
    win.eval(bundle)

    const baseUrl = () => doc.querySelector('#prefs-base-url') as HTMLInputElement | null
    await until(() => (baseUrl()?.value ?? '') !== '', 'pane initialization')
    assert.equal(baseUrl()?.value, 'https://ai.example.test/v1')
    assert.equal((doc.querySelector('#prefs-model') as HTMLInputElement).value, 'test-model')
    await until(
      () => (doc.querySelector('#ztr-api-key-status')?.textContent ?? '').includes('-key'),
      'key mask',
    )

    const invalid = 'https://ai.example.test/v1?token=1'
    baseUrl()!.value = invalid
    baseUrl()!.dispatchEvent(new win.Event('change', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(calls.saveAiConnection, 0)
    assert.equal((doc.querySelector('#ztr-error-base-url') as HTMLElement).hidden, false)

    baseUrl()!.value = 'https://ai.example.test/v1'
    baseUrl()!.dispatchEvent(new win.Event('change', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(calls.saveAiConnection, 1)

    const aiTestButton = doc.querySelector('#prefs-test-ai') as HTMLButtonElement
    aiTestButton.dispatchEvent(new win.MouseEvent('click', { bubbles: true }))
    await until(() => calls.testConnection === 1, 'AI test connection')
    await until(
      () => (doc.querySelector('#ztr-test-ai-status')?.textContent ?? '')
        .includes('prefs-test-success'),
      'AI test success status',
    )

    const dictionaryTestButton = doc.querySelector(
      '#prefs-test-dictionary',
    ) as HTMLButtonElement
    dictionaryTestButton.dispatchEvent(new win.MouseEvent('click', { bubbles: true }))
    await until(
      () => calls.testDictionaryConnection === 1,
      'dictionary test connection',
    )
    await until(
      () => (doc.querySelector('#ztr-test-dictionary-status')?.textContent ?? '')
        .includes('prefs-test-success'),
      'dictionary test success status',
    )

    const clearLookupsButton = doc.querySelector(
      '#prefs-cache-clear-lookups',
    ) as HTMLButtonElement
    clearLookupsButton.dispatchEvent(new win.MouseEvent('click', { bubbles: true }))
    await until(() => calls.clearLookups === 1, 'dictionary cache clear')
    assert.equal(calls.clearAudio, 0)

    const clearAudioButton = doc.querySelector(
      '#prefs-cache-clear-audio',
    ) as HTMLButtonElement
    clearAudioButton.dispatchEvent(new win.MouseEvent('click', { bubbles: true }))
    await until(() => calls.clearAudio === 1, 'audio cache clear')
    assert.equal(calls.clearLookups, 1)
    assert.match(doc.querySelector('#ztr-api-key-status')?.textContent ?? '', /-key/)
    win.close()
  })
})
