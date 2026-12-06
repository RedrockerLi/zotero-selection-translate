import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_PLAIN_PROMPT,
  DEFAULT_DICTIONARY_PROMPT,
} from '../../../src/foundation/defaults'
import type { TestConnectionResult } from '../../../src/foundation/interfaces'
import { initPreferencesPane } from '../../../src/units/preferences/preferences'
import { createFakeApi, createFakeL10n, makeSnapshot } from './fakes'
import {
  PANE_XHTML,
  byId,
  click,
  closePane,
  fireChange,
  fireInput,
  flushAsync,
  isVisible,
  loadPane,
  stubConfirm,
  textOf,
  type LoadPaneOptions,
  type LoadedPane,
} from './helpers'

const panes: LoadedPane[] = []

afterEach(() => {
  while (panes.length > 0) {
    const pane = panes.pop()
    if (pane) closePane(pane)
  }
})

async function open(options: LoadPaneOptions = {}): Promise<LoadedPane> {
  const pane = await loadPane(options)
  panes.push(pane)
  return pane
}

function setSelect(element: Element, value: string): void {
  ;(element as unknown as { value: string }).value = value
  for (const item of Array.from(element.getElementsByTagName('menuitem'))) {
    if (item.getAttribute('value') === value) item.setAttribute('selected', 'true')
    else item.removeAttribute('selected')
  }
}

function l10nElement(document: Document, key: string): Element | undefined {
  return Array.from(document.querySelectorAll('[data-l10n-id]'))
    .find(element => element.getAttribute('data-l10n-id') === key)
}

function selectValue(element: Element): string {
  return (element as unknown as { value?: string }).value ?? ''
}

describe('preferences pane initialization', () => {
  it('fills every field from settings.snapshot and localizes the fragment', async () => {
    const snapshot = makeSnapshot({
      targetLanguage: 'ja',
      ai: {
        protocol: 'gemini',
        baseUrl: 'https://custom.example/v1',
        model: 'custom-model',
      },
      dictionaryPrompt: 'W {{word}} {{sentence}} {{dictionary}} {{target_language}}',
      plainPrompt: 'S {{selection}} {{context}} {{target_language}}',
      version: 7,
    })
    const pane = await open({ api: createFakeApi({ snapshot }) })
    const { document } = pane

    expect((byId<HTMLInputElement>(document, 'prefs-base-url')).value).toBe(
      'https://custom.example/v1',
    )
    expect((byId<HTMLInputElement>(document, 'prefs-model')).value).toBe('custom-model')
    expect(selectValue(byId(document, 'prefs-protocol'))).toBe('gemini')
    expect(selectValue(byId(document, 'prefs-target-language'))).toBe('ja')
    expect((byId<HTMLTextAreaElement>(document, 'prefs-dictionary-prompt')).value).toBe(
      snapshot.dictionaryPrompt,
    )
    expect((byId<HTMLTextAreaElement>(document, 'prefs-plain-prompt')).value).toBe(
      snapshot.plainPrompt,
    )

    expect(textOf(document, 'ztr-about-version')).toBe('9.9.9')
    expect(textOf(document, 'ztr-api-key-status')).toBe('未保存')
    expect(textOf(document, 'prefs-cache-lookups')).toContain('0')
    expect(textOf(document, 'prefs-cache-audio')).toContain('0')

    expect(document.getElementById('prefs-response-schema')).toBeNull()

    expect(l10nElement(document, 'prefs-section-ai')?.textContent).toBe('AI 服务')
    expect(l10nElement(document, 'prefs-section-language')?.textContent).toBe('翻译语言')

    const menuLabels = Array.from(
      byId(document, 'prefs-target-language').getElementsByTagName('menuitem'),
    ).map(item => item.getAttribute('label'))
    expect(menuLabels).toContain('简体中文')
    expect(menuLabels).toContain('日本語')

    expect(pane.l10nCalls?.addResourceIds).toEqual([
      ['zotero-selection-translate.ftl'],
    ])
    expect(pane.l10nCalls?.translateFragment[0]).toBe(pane.handle.root)
  })

  it('still localizes through the public API when document.l10n is absent', async () => {
    const pane = await open({ installL10n: false })
    expect(l10nElement(pane.document, 'prefs-section-cache')?.textContent).toBe('缓存')
    expect(pane.l10nCalls).toBeNull()
  })

  it('waits for the fragment when the script runs before #ztr-prefs-root', async () => {
    const dom = new JSDOM(
      '<root xmlns="http://www.w3.org/1999/xhtml"/>',
      { contentType: 'application/xhtml+xml' },
    )
    const document = dom.window.document
    const window = dom.window as unknown as Window
    const api = createFakeApi()
    try {
      const pending = initPreferencesPane({
        document,
        window,
        api,
        pollIntervalMs: 10,
        rootTimeoutMs: 2_000,
      })
      await new Promise(resolve => setTimeout(resolve, 30))

      const fragmentDom = new JSDOM(PANE_XHTML, {
        contentType: 'application/xhtml+xml',
      })
      const imported = document.importNode(
        fragmentDom.window.document.documentElement,
        true,
      )
      document.documentElement.appendChild(imported)

      const handle = await pending
      expect(handle).not.toBeNull()
      expect(handle?.root.id).toBe('ztr-prefs-root')
      expect(textOf(document, 'ztr-about-version')).toBe('9.9.9')
      handle?.destroy()
    }
    finally {
      dom.window.close()
    }
  })

  it('falls back to the public API strings when document.l10n fails', async () => {
    const dom = new JSDOM(PANE_XHTML, {
      contentType: 'application/xhtml+xml',
      url: 'chrome://zotero/content/preferences.xhtml',
    })
    const document = dom.window.document
    const window = dom.window as unknown as Window
    Object.defineProperty(document, 'l10n', {
      configurable: true,
      writable: true,
      value: {
        ready: Promise.resolve(),
        addResourceIds: async () => {
          throw new Error('resource unavailable')
        },
        translateFragment: async () => {
          throw new Error('invalid data-l10n-id')
        },
      },
    })
    try {
      const handle = await initPreferencesPane({
        document,
        window,
        api: createFakeApi(),
      })
      expect(handle).not.toBeNull()
      expect(l10nElement(document, 'prefs-section-ai')?.textContent).toBe('AI 服务')
      expect(textOf(document, 'ztr-api-key-status')).toBe('未保存')
      handle?.destroy()
    }
    finally {
      dom.window.close()
    }
  })

  it('shows an error instead of throwing when the plugin API is missing', async () => {
    const dom = new JSDOM(PANE_XHTML, {
      contentType: 'application/xhtml+xml',
      url: 'chrome://zotero/content/preferences.xhtml',
    })
    const document = dom.window.document
    const window = dom.window as unknown as Window
    try {
      const handle = await initPreferencesPane({ document, window, api: null })
      expect(handle).not.toBeNull()
      const error = byId<HTMLElement>(document, 'ztr-prefs-error')
      expect(isVisible(error)).toBe(true)
      expect(error.textContent).toContain('API')
      handle?.destroy()
    }
    finally {
      dom.window.close()
    }
  })
})

describe('AI connection and target language saves', () => {
  it('normalizes and saves a valid AI connection, then updates the fields', async () => {
    const pane = await open()
    const { document, window, api } = pane

    ;(byId<HTMLInputElement>(document, 'prefs-base-url')).value =
      'https://api.example.com/v1///'
    ;(byId<HTMLInputElement>(document, 'prefs-model')).value = '  gpt-4o  '
    setSelect(byId(document, 'prefs-protocol'), 'gemini')
    fireChange(window, byId(document, 'prefs-protocol'))

    expect(api.calls.saveAiConnection).toEqual([{
      protocol: 'gemini',
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4o',
    }])
    expect((byId<HTMLInputElement>(document, 'prefs-base-url')).value).toBe(
      'https://api.example.com/v1',
    )
    expect((byId<HTMLInputElement>(document, 'prefs-model')).value).toBe('gpt-4o')
    expect(textOf(document, 'ztr-ai-save-status')).toBe('')
    expect(isVisible(byId(document, 'ztr-ai-save-status'))).toBe(false)
    expect(isVisible(byId(document, 'ztr-error-base-url'))).toBe(false)
  })

  it('rejects an invalid Base URL and an empty model without saving', async () => {
    const pane = await open()
    const { document, window, api } = pane
    const baseUrl = byId<HTMLInputElement>(document, 'prefs-base-url')

    baseUrl.value = 'https://api.example.com/v1?token=secret'
    fireChange(window, baseUrl)
    expect(api.calls.saveAiConnection).toHaveLength(0)
    expect(isVisible(byId(document, 'ztr-error-base-url'))).toBe(true)
    expect(textOf(document, 'ztr-error-base-url')).toContain('查询')

    baseUrl.value = 'https://api.example.com/v1#fragment'
    fireChange(window, baseUrl)
    expect(api.calls.saveAiConnection).toHaveLength(0)
    expect(textOf(document, 'ztr-error-base-url')).toContain('查询')

    baseUrl.value = 'ftp://api.example.com/v1'
    fireChange(window, baseUrl)
    expect(api.calls.saveAiConnection).toHaveLength(0)
    expect(textOf(document, 'ztr-error-base-url')).toContain('http')

    baseUrl.value = 'https://api.example.com/v1'
    const model = byId<HTMLInputElement>(document, 'prefs-model')
    model.value = '   '
    fireChange(window, model)
    expect(api.calls.saveAiConnection).toHaveLength(0)
    expect(textOf(document, 'ztr-error-model')).toContain('模型')
  })

  it('rejects an invalid protocol or target language without saving', async () => {
    const pane = await open()
    const { document, window, api } = pane

    setSelect(byId(document, 'prefs-protocol'), 'not-a-protocol')
    fireChange(window, byId(document, 'prefs-protocol'))
    expect(api.calls.saveAiConnection).toHaveLength(0)
    expect(isVisible(byId(document, 'ztr-error-protocol'))).toBe(true)

    setSelect(byId(document, 'prefs-target-language'), 'xx')
    fireChange(window, byId(document, 'prefs-target-language'))
    expect(api.calls.saveTargetLanguage).toHaveLength(0)
    expect(isVisible(byId(document, 'ztr-error-target-language'))).toBe(true)
  })

  it('saves a target language immediately and records the success UI', async () => {
    const pane = await open()
    const { document, window, api } = pane
    setSelect(byId(document, 'prefs-target-language'), 'ja')
    fireChange(window, byId(document, 'prefs-target-language'))

    expect(api.calls.saveTargetLanguage).toEqual(['ja'])
    expect(textOf(document, 'ztr-language-save-status')).toBe('已保存')
    expect(api.getSnapshot().targetLanguage).toBe('ja')
  })

  it('shows service-side validation errors without claiming success', async () => {
    const api = createFakeApi()
    api.setSaveAiErrors([{
      field: 'baseUrl',
      code: 'server-rejected',
      messageKey: 'prefs-error-invalid-url',
    }])
    const pane = await open({ api })
    fireChange(pane.window, byId(pane.document, 'prefs-protocol'))

    expect(api.calls.saveAiConnection).toHaveLength(1)
    expect(textOf(pane.document, 'ztr-error-base-url')).toBe('请输入有效的 URL')
    expect(textOf(pane.document, 'ztr-ai-save-status')).toBe('保存失败，请重试')
  })
})

describe('prompt editing', () => {
  it('saves a valid prompt and restores the built-in default', async () => {
    const pane = await open()
    const { document, window, api } = pane
    const word = byId<HTMLTextAreaElement>(document, 'prefs-dictionary-prompt')
    const custom = 'Explain {{word}} in {{sentence}} with {{dictionary}} in {{target_language}}'
    word.value = custom
    fireChange(window, word)

    expect(api.calls.saveDictionaryPrompt).toEqual([custom])
    expect(textOf(document, 'ztr-prompts-save-status')).toBe('已保存')

    click(window, byId(document, 'prefs-restore-default-dictionary'))
    expect(api.calls.resetDictionaryPrompt).toBe(1)
    expect(word.value).toBe(DEFAULT_DICTIONARY_PROMPT)
    expect(textOf(document, 'ztr-prompts-save-status')).toBe('已保存')
  })

  it('rejects missing, unknown, unbalanced, and oversized prompts', async () => {
    const pane = await open()
    const { document, window, api } = pane
    const word = byId<HTMLTextAreaElement>(document, 'prefs-dictionary-prompt')

    word.value = 'Only {{word}} in {{sentence}} for {{target_language}}'
    fireChange(window, word)
    expect(api.calls.saveDictionaryPrompt).toHaveLength(0)
    expect(textOf(document, 'ztr-error-dictionary-prompt')).toContain('dictionary')

    word.value = 'A {{word}} {{sentence}} {{dictionary}} {{target_language}} {{unknown}}'
    fireChange(window, word)
    expect(api.calls.saveDictionaryPrompt).toHaveLength(0)
    expect(textOf(document, 'ztr-error-dictionary-prompt')).toContain('unknown')

    word.value = 'Broken {{word} {{sentence}} {{dictionary}} {{target_language}}'
    fireChange(window, word)
    expect(api.calls.saveDictionaryPrompt).toHaveLength(0)
    expect(textOf(document, 'ztr-error-dictionary-prompt')).toContain('花括号')

    word.value = `${'x'.repeat(33 * 1024)} {{word}} {{sentence}} {{dictionary}} {{target_language}}`
    fireChange(window, word)
    expect(api.calls.saveDictionaryPrompt).toHaveLength(0)
    expect(textOf(document, 'ztr-error-dictionary-prompt')).toContain('32 KiB')
  })

  it('renders service-side prompt errors that use the singular variable param', async () => {
    const api = createFakeApi()
    api.setSaveDictionaryPromptErrors([{
      field: 'dictionaryPrompt',
      code: 'missing-variable',
      messageKey: 'prefs-error-prompt-missing-variable',
      params: { variable: 'dictionary' },
    }])
    const pane = await open({ api })
    const word = byId<HTMLTextAreaElement>(pane.document, 'prefs-dictionary-prompt')
    word.value = 'Valid {{word}} {{sentence}} {{dictionary}} {{target_language}}'
    fireChange(pane.window, word)

    expect(api.calls.saveDictionaryPrompt).toHaveLength(1)
    expect(textOf(pane.document, 'ztr-error-dictionary-prompt')).toContain('dictionary')
    expect(textOf(pane.document, 'ztr-prompts-save-status')).toBe('保存失败，请重试')
  })

  it('saves the plain prompt only when its variables are complete', async () => {
    const pane = await open()
    const { document, window, api } = pane
    const plain = byId<HTMLTextAreaElement>(document, 'prefs-plain-prompt')

    plain.value = 'Translate {{selection}}'
    fireChange(window, plain)
    expect(api.calls.savePlainPrompt).toHaveLength(0)
    expect(textOf(document, 'ztr-error-plain-prompt')).toContain('target_language')

    plain.value = 'Translate {{selection}} with {{context}} into {{target_language}}'
    fireChange(window, plain)
    expect(api.calls.savePlainPrompt).toEqual([
      'Translate {{selection}} with {{context}} into {{target_language}}',
    ])
    expect(textOf(document, 'ztr-prompts-save-status')).toBe('已保存')
  })
})

describe('API key handling', () => {
  it('saves a key, clears the input, and only exposes a masked tail', async () => {
    const pane = await open()
    const { document, window, api } = pane
    const input = byId<HTMLInputElement>(document, 'prefs-api-key')
    input.value = '  sk-test-SECRET-9876  '

    click(window, byId(document, 'prefs-api-key-save'))
    await flushAsync()

    expect(api.calls.credentialSet).toEqual([
      { name: 'ai', secret: 'sk-test-SECRET-9876' },
    ])
    expect(input.value).toBe('')
    expect(textOf(document, 'ztr-api-key-status')).toBe('已保存（尾号 9876）')
    expect(document.documentElement.textContent).not.toContain('sk-test-SECRET-9876')
    expect(api.calls.credentialGet).toEqual([])
  })

  it('rejects empty and oversized keys without touching credentials', async () => {
    const pane = await open()
    const { document, window, api } = pane
    const input = byId<HTMLInputElement>(document, 'prefs-api-key')

    input.value = '   '
    click(window, byId(document, 'prefs-api-key-save'))
    await flushAsync()
    expect(api.calls.credentialSet).toHaveLength(0)
    expect(textOf(document, 'ztr-error-api-key')).toBe('请输入 API Key')

    input.value = 'k'.repeat(4097)
    click(window, byId(document, 'prefs-api-key-save'))
    await flushAsync()
    expect(api.calls.credentialSet).toHaveLength(0)
    expect(textOf(document, 'ztr-error-api-key')).toContain('4096')
  })

  it('keeps the key input and reports failure when the credential store fails', async () => {
    const api = createFakeApi()
    api.setCredentialSetError(true)
    const pane = await open({ api })
    const { document, window } = pane
    const input = byId<HTMLInputElement>(document, 'prefs-api-key')
    input.value = 'sk-failing-1234'

    click(window, byId(document, 'prefs-api-key-save'))
    await flushAsync()

    expect(textOf(document, 'ztr-error-api-key')).toBe('无法保存凭据')
    expect(input.value).toBe('sk-failing-1234')
    expect(document.documentElement.textContent).not.toContain('sk-failing-1234')
  })

  it('clears a saved key without touching the cache', async () => {
    const api = createFakeApi({
      aiStatus: {
        configured: true,
        masked: 'abcd',
        backend: 'os-key-store',
        sessionOnly: false,
      },
    })
    const pane = await open({ api })
    const { document, window } = pane

    expect(textOf(document, 'ztr-api-key-status')).toBe('已保存（尾号 abcd）')
    click(window, byId(document, 'prefs-api-key-clear'))
    await flushAsync()

    expect(api.calls.credentialClear).toEqual(['ai'])
    expect(textOf(document, 'ztr-api-key-status')).toBe('未保存')
    expect(api.calls.cacheClearLookups).toBe(0)
    expect(api.calls.cacheClearAudio).toBe(0)
  })

  it('warns when credentials are session-only', async () => {
    const api = createFakeApi({
      aiStatus: {
        configured: true,
        masked: '1234',
        backend: 'memory',
        sessionOnly: true,
      },
    })
    const pane = await open({ api })
    const warning = byId<HTMLElement>(pane.document, 'ztr-api-key-warning')

    expect(textOf(pane.document, 'ztr-api-key-status')).toBe('已保存（尾号 1234）')
    expect(isVisible(warning)).toBe(true)
    expect(warning.textContent).toBe('仅本次会话有效')
  })

  it('shows a credential error when status cannot be read', async () => {
    const api = createFakeApi()
    api.setCredentialStatusError(true)
    const pane = await open({ api })
    expect(textOf(pane.document, 'ztr-api-key-status')).toBe('无法读取已保存的密钥')
  })

  it('manages the optional MW key through the same masked flow', async () => {
    const pane = await open()
    const { document, window, api } = pane
    const input = byId<HTMLInputElement>(document, 'prefs-mw-key')
    input.value = 'mw-secret-0001'

    click(window, byId(document, 'prefs-mw-key-save'))
    await flushAsync()

    expect(api.calls.credentialSet).toEqual([
      { name: 'mw', secret: 'mw-secret-0001' },
    ])
    expect(input.value).toBe('')
    expect(textOf(document, 'ztr-mw-key-status')).toBe('已保存（尾号 0001）')
    expect(document.documentElement.textContent).not.toContain('mw-secret-0001')

    click(window, byId(document, 'prefs-mw-key-clear'))
    await flushAsync()
    expect(api.calls.credentialClear).toEqual(['mw'])
    expect(textOf(document, 'ztr-mw-key-status')).toBe('未保存')
  })
})

describe('test connection', () => {
  it('uses unsaved form values and the unsaved key, without saving anything', async () => {
    const pane = await open()
    const { document, window, api } = pane

    ;(byId<HTMLInputElement>(document, 'prefs-base-url')).value =
      'https://proxy.example.com/v1/'
    ;(byId<HTMLInputElement>(document, 'prefs-model')).value = 'unsaved-model'
    setSelect(byId(document, 'prefs-protocol'), 'anthropic-messages')
    setSelect(byId(document, 'prefs-target-language'), 'ja')
    ;(byId<HTMLTextAreaElement>(document, 'prefs-dictionary-prompt')).value =
      'CURRENT WORD {{word}} {{sentence}} {{dictionary}} {{target_language}}'
    ;(byId<HTMLTextAreaElement>(document, 'prefs-plain-prompt')).value =
      'CURRENT TEXT {{selection}} {{context}} {{target_language}}'
    ;(byId<HTMLInputElement>(document, 'prefs-api-key')).value = 'sk-unsaved-9999'

    click(window, byId(document, 'prefs-test-ai'))
    await flushAsync()

    expect(api.calls.testConnection).toHaveLength(1)
    const input = api.calls.testConnection[0]
    expect(input.settings.ai).toEqual({
      protocol: 'anthropic-messages',
      baseUrl: 'https://proxy.example.com/v1',
      model: 'unsaved-model',
    })
    expect(input.settings.targetLanguage).toBe('ja')
    expect(input.settings.dictionaryPrompt).toBe(
      'CURRENT WORD {{word}} {{sentence}} {{dictionary}} {{target_language}}',
    )
    expect(input.settings.plainPrompt).toBe(
      'CURRENT TEXT {{selection}} {{context}} {{target_language}}',
    )
    expect(input.apiKey).toBe('sk-unsaved-9999')

    expect(textOf(document, 'ztr-test-ai-status')).toContain('42')
    expect(api.calls.saveAiConnection).toHaveLength(0)
    expect(api.calls.saveDictionaryPrompt).toHaveLength(0)
    expect(api.calls.savePlainPrompt).toHaveLength(0)
    expect(api.calls.saveTargetLanguage).toHaveLength(0)
    expect(api.calls.credentialSet).toHaveLength(0)
    expect((byId<HTMLInputElement>(document, 'prefs-api-key')).value).toBe(
      'sk-unsaved-9999',
    )
  })

  it('shows the connecting state and success elapsed time', async () => {
    const api = createFakeApi()
    let resolveResult!: (result: TestConnectionResult) => void
    const pending = new Promise<TestConnectionResult>(resolve => {
      resolveResult = resolve
    })
    api.setTestConnectionResult(() => pending)
    const pane = await open({ api })
    const { document, window } = pane
    const button = byId(document, 'prefs-test-ai')

    click(window, button)
    expect(button.hasAttribute('disabled')).toBe(true)
    expect(textOf(document, 'ztr-test-ai-status')).toBe('正在测试连接…')

    resolveResult({ ok: true, elapsedMs: 87 })
    await flushAsync()
    expect(textOf(document, 'ztr-test-ai-status')).toContain('87')
    expect(button.hasAttribute('disabled')).toBe(false)
  })

  it('shows a failed test result without saving output', async () => {
    const api = createFakeApi()
    api.setTestConnectionResult({
      ok: false,
      error: {
        stage: 'settings',
        code: 'settings-incomplete',
        retryable: false,
        retryScope: 'none',
        messageKey: 'prefs-error-incomplete-ai',
      },
    })
    const pane = await open({ api })
    click(pane.window, byId(pane.document, 'prefs-test-ai'))
    await flushAsync()

    expect(api.calls.testConnection).toHaveLength(1)
    expect(textOf(pane.document, 'ztr-test-ai-status')).toBe(
      '连接失败：请完整填写协议、Base URL、模型和 API Key',
    )
    expect(api.calls.saveAiConnection).toHaveLength(0)
    expect(api.calls.savePlainPrompt).toHaveLength(0)
  })

  it('does not call the API when the current form is invalid', async () => {
    const pane = await open()
    const { document, window, api } = pane

    ;(byId<HTMLInputElement>(document, 'prefs-base-url')).value = ''
    click(window, byId(document, 'prefs-test-ai'))
    await flushAsync()

    expect(api.calls.testConnection).toHaveLength(0)
    expect(textOf(document, 'ztr-test-ai-status')).toContain('请先填写有效的 AI 配置')
    expect(isVisible(byId(document, 'ztr-error-base-url'))).toBe(true)

    ;(byId<HTMLInputElement>(document, 'prefs-base-url')).value =
      'https://api.example.com/v1?bad=1'
    click(window, byId(document, 'prefs-test-ai'))
    await flushAsync()
    expect(api.calls.testConnection).toHaveLength(0)
    expect(textOf(document, 'ztr-error-base-url')).toContain('查询')
  })
})

describe('dictionary connection test', () => {
  it('uses the unsaved MW key without saving it or validating the AI form', async () => {
    const pane = await open()
    const { document, window, api } = pane

    // Dictionary test must not depend on a complete AI configuration.
    ;(byId<HTMLInputElement>(document, 'prefs-base-url')).value = ''
    ;(byId<HTMLInputElement>(document, 'prefs-model')).value = ''
    ;(byId<HTMLInputElement>(document, 'prefs-mw-key')).value = '  mw-unsaved-1234  '

    click(window, byId(document, 'prefs-test-dictionary'))
    await flushAsync()

    expect(api.calls.testDictionaryConnection).toEqual([
      { apiKey: 'mw-unsaved-1234' },
    ])
    expect(textOf(document, 'ztr-test-dictionary-status')).toContain('42')
    expect(api.calls.saveAiConnection).toHaveLength(0)
    expect(api.calls.credentialSet).toHaveLength(0)
    expect((byId<HTMLInputElement>(document, 'prefs-mw-key')).value).toBe(
      '  mw-unsaved-1234  ',
    )
  })

  it('leaves key resolution to the service when the input is empty', async () => {
    const pane = await open()
    click(pane.window, byId(pane.document, 'prefs-test-dictionary'))
    await flushAsync()

    expect(pane.api.calls.testDictionaryConnection).toEqual([{}])
  })

  it('shows the connecting state and success elapsed time', async () => {
    const api = createFakeApi()
    let resolveResult!: (result: TestConnectionResult) => void
    const pending = new Promise<TestConnectionResult>(resolve => {
      resolveResult = resolve
    })
    api.setTestDictionaryConnectionResult(() => pending)
    const pane = await open({ api })
    const { document, window } = pane
    const button = byId(document, 'prefs-test-dictionary')

    click(window, button)
    expect(button.hasAttribute('disabled')).toBe(true)
    expect(textOf(document, 'ztr-test-dictionary-status')).toBe('正在测试连接…')

    resolveResult({ ok: true, elapsedMs: 64 })
    await flushAsync()
    expect(textOf(document, 'ztr-test-dictionary-status')).toContain('64')
    expect(button.hasAttribute('disabled')).toBe(false)
  })

  it('shows a dictionary failure message', async () => {
    const api = createFakeApi()
    api.setTestDictionaryConnectionResult({
      ok: false,
      error: {
        stage: 'dictionary',
        code: 'dictionary-auth',
        retryable: true,
        retryScope: 'none',
        messageKey: 'note-dictionary-auth',
      },
    })
    const pane = await open({ api })
    click(pane.window, byId(pane.document, 'prefs-test-dictionary'))
    await flushAsync()

    expect(pane.api.calls.testDictionaryConnection).toHaveLength(1)
    expect(textOf(pane.document, 'ztr-test-dictionary-status')).toBe(
      '连接失败：词典鉴权失败',
    )
  })

  it('rejects an oversized MW key without calling the API', async () => {
    const pane = await open()
    const { document, window, api } = pane
    ;(byId<HTMLInputElement>(document, 'prefs-mw-key')).value = 'k'.repeat(4097)

    click(window, byId(document, 'prefs-test-dictionary'))
    await flushAsync()

    expect(api.calls.testDictionaryConnection).toHaveLength(0)
    expect(textOf(document, 'ztr-error-mw-key')).toContain('4096')
    expect(textOf(document, 'ztr-test-dictionary-status')).toContain('连接失败')
  })

  it('shows the thrown error detail when the API rejects', async () => {
    const api = createFakeApi()
    api.setTestDictionaryConnectionResult(async () => {
      throw new Error('boom')
    })
    const pane = await open({ api })
    click(pane.window, byId(pane.document, 'prefs-test-dictionary'))
    await flushAsync()

    expect(textOf(pane.document, 'ztr-test-dictionary-status')).toBe(
      '连接失败：发生未知错误，请重试（boom）',
    )
  })

  it('shows the result detail when a connection test fails', async () => {
    const api = createFakeApi()
    api.setTestConnectionResult({
      ok: false,
      error: {
        stage: 'transport',
        code: 'ai-network',
        messageKey: 'error-ai-network',
        retryable: true,
        retryScope: 'none',
        detail: 'NS_ERROR_CONNECTION_REFUSED',
      },
    })
    const pane = await open({ api })
    click(pane.window, byId(pane.document, 'prefs-test-ai'))
    await flushAsync()

    expect(textOf(pane.document, 'ztr-test-ai-status')).toBe(
      '连接失败：网络错误或超时（NS_ERROR_CONNECTION_REFUSED）',
    )
  })

  it('runs the AI and dictionary tests independently', async () => {
    const api = createFakeApi()
    let resolveAi!: (result: TestConnectionResult) => void
    let resolveDictionary!: (result: TestConnectionResult) => void
    api.setTestConnectionResult(() => new Promise(resolve => {
      resolveAi = resolve
    }))
    api.setTestDictionaryConnectionResult(() => new Promise(resolve => {
      resolveDictionary = resolve
    }))
    const pane = await open({ api })
    const { document, window } = pane
    const aiButton = byId(document, 'prefs-test-ai')
    const dictionaryButton = byId(document, 'prefs-test-dictionary')

    click(window, aiButton)
    click(window, dictionaryButton)
    expect(aiButton.hasAttribute('disabled')).toBe(true)
    expect(dictionaryButton.hasAttribute('disabled')).toBe(true)
    expect(textOf(document, 'ztr-test-ai-status')).toBe('正在测试连接…')
    expect(textOf(document, 'ztr-test-dictionary-status')).toBe('正在测试连接…')

    resolveAi({ ok: true, elapsedMs: 11 })
    await flushAsync()
    expect(textOf(document, 'ztr-test-ai-status')).toContain('11')
    expect(dictionaryButton.hasAttribute('disabled')).toBe(true)
    expect(textOf(document, 'ztr-test-dictionary-status')).toBe('正在测试连接…')

    resolveDictionary({ ok: true, elapsedMs: 22 })
    await flushAsync()
    expect(textOf(document, 'ztr-test-dictionary-status')).toContain('22')
    expect(aiButton.hasAttribute('disabled')).toBe(false)
    expect(dictionaryButton.hasAttribute('disabled')).toBe(false)
  })
})

describe('cache statistics and clearing', () => {
  it('renders entry and byte counts from cache.stats()', async () => {
    const api = createFakeApi({
      cacheStats: {
        lookups: { entries: 5, bytes: 1234 },
        audio: { entries: 2, bytes: 456 },
        available: true,
      },
    })
    const pane = await open({ api })
    expect(textOf(pane.document, 'prefs-cache-lookups')).toContain('5')
    expect(textOf(pane.document, 'prefs-cache-lookups')).toContain('1234')
    expect(textOf(pane.document, 'prefs-cache-audio')).toContain('2')
    expect(textOf(pane.document, 'prefs-cache-audio')).toContain('456')
  })

  it('requires confirmation before clearing the dictionary cache and preserves the rest', async () => {
    const api = createFakeApi({
      aiStatus: {
        configured: true,
        masked: 'abcd',
        backend: 'os-key-store',
        sessionOnly: false,
      },
      cacheStats: {
        lookups: { entries: 5, bytes: 1234 },
        audio: { entries: 2, bytes: 456 },
        available: true,
      },
    })
    const pane = await open({ api })
    const { document, window } = pane

    stubConfirm(window, false)
    click(window, byId(document, 'prefs-cache-clear-lookups'))
    await flushAsync()
    expect(api.calls.cacheClearLookups).toBe(0)

    stubConfirm(window, true)
    click(window, byId(document, 'prefs-cache-clear-lookups'))
    await flushAsync()
    expect(api.calls.cacheClearLookups).toBe(1)
    expect(api.calls.cacheClearAudio).toBe(0)
    expect(textOf(document, 'prefs-cache-lookups')).toContain('0')
    expect(textOf(document, 'prefs-cache-audio')).toContain('2')
    expect(textOf(document, 'prefs-cache-audio')).toContain('456')
    expect(textOf(document, 'ztr-cache-status')).toBe('词典缓存已清除')
    expect(api.calls.credentialClear).toEqual([])
    expect(api.getCredentialStatus('ai').configured).toBe(true)
    expect(textOf(document, 'ztr-api-key-status')).toBe('已保存（尾号 abcd）')
  })

  it('clears only the audio cache after confirmation', async () => {
    const api = createFakeApi({
      cacheStats: {
        lookups: { entries: 5, bytes: 1234 },
        audio: { entries: 2, bytes: 456 },
        available: true,
      },
    })
    const pane = await open({ api })
    const { document, window } = pane

    stubConfirm(window, true)
    click(window, byId(document, 'prefs-cache-clear-audio'))
    await flushAsync()
    expect(api.calls.cacheClearAudio).toBe(1)
    expect(api.calls.cacheClearLookups).toBe(0)
    expect(textOf(document, 'prefs-cache-audio')).toContain('0')
    expect(textOf(document, 'prefs-cache-lookups')).toContain('5')
    expect(textOf(document, 'prefs-cache-lookups')).toContain('1234')
    expect(textOf(document, 'ztr-cache-status')).toBe('发音缓存已清除')
  })

  it('refreshes statistics on demand', async () => {
    const pane = await open()
    pane.api.setCacheStats({
      lookups: { entries: 9, bytes: 99 },
      audio: { entries: 1, bytes: 11 },
      available: true,
    })
    click(pane.window, byId(pane.document, 'prefs-cache-refresh'))
    await flushAsync()
    expect(textOf(pane.document, 'prefs-cache-lookups')).toContain('9')
    expect(textOf(pane.document, 'prefs-cache-audio')).toContain('11')
  })

  it('reports unavailable cache statistics and clear failures', async () => {
    const api = createFakeApi()
    api.setCacheStatsError(true)
    const pane = await open({ api })
    expect(textOf(pane.document, 'prefs-cache-lookups')).toBe('不可用')
    expect(textOf(pane.document, 'prefs-cache-audio')).toBe('不可用')
    expect(textOf(pane.document, 'ztr-cache-status')).toBe('缓存不可用')

    api.setCacheStatsError(false)
    api.setCacheClearError(true)
    stubConfirm(pane.window, true)
    click(pane.window, byId(pane.document, 'prefs-cache-clear-audio'))
    await flushAsync()
    expect(textOf(pane.document, 'ztr-cache-status')).toBe('无法清除缓存')
  })
})

describe('about, privacy, attribution, and link safety', () => {
  it('renders version, license, privacy, and MW attribution', async () => {
    const pane = await open()
    const { document } = pane
    const text = document.documentElement.textContent ?? ''

    expect(textOf(document, 'ztr-about-version')).toBe('9.9.9')
    expect(text).toContain('MIT')
    expect(text).toContain("Merriam-Webster's Learner's Dictionary with Audio")
    expect(text).toContain('非商业')
    expect(text).toContain('不收集遥测')
    expect(text).toContain('选中文本会发送给你配置的 AI 服务')

    const attribution = byId(document, 'ztr-mw-attribution-link')
    expect(attribution.getAttribute('href')).toBe('https://www.merriam-webster.com/')
    expect(byId(document, 'ztr-mw-logo-link').getAttribute('href')).toBe(
      'https://www.merriam-webster.com/',
    )
    const getKey = byId(document, 'prefs-mw-get-key')
    expect(getKey.getAttribute('href')).toBe('https://dictionaryapi.com/')
  })

  it('opens the Merriam-Webster website from the logo and attribution links', async () => {
    const launched: string[] = []
    const pane = await open({
      beforeInit: (_document, window) => {
        ;(window as unknown as Record<string, unknown>).Zotero = {
          launchURL: (url: string) => launched.push(url),
        }
      },
    })
    click(pane.window, byId(pane.document, 'ztr-mw-logo-link'))
    click(pane.window, byId(pane.document, 'ztr-mw-attribution-link'))
    expect(launched).toEqual([
      'https://www.merriam-webster.com/',
      'https://www.merriam-webster.com/',
    ])
  })

  it('shows and hides the HTTP warning with the Base URL scheme', async () => {
    const pane = await open()
    const { document, window } = pane
    const input = byId<HTMLInputElement>(document, 'prefs-base-url')
    const warning = byId<HTMLElement>(document, 'ztr-base-url-warning')

    input.value = 'http://api.example.com/v1'
    fireInput(window, input)
    expect(isVisible(warning)).toBe(true)

    input.value = 'https://api.example.com/v1'
    fireInput(window, input)
    expect(isVisible(warning)).toBe(false)
  })
})
