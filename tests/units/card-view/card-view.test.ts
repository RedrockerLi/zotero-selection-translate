import { describe, expect, it, vi } from 'vitest'
import { createCardViewFactory } from '../../../src/units/card-view'
import {
  action,
  cardError,
  isVisible,
  note,
  role,
  roles,
  sentenceState,
  setupCard,
  wordState,
  type CardHarness,
} from './helpers'

const WORD_PHASES = [
  'word-gate-no-ai',
  'word-dict-loading',
  'word-ai-pending',
  'word-complete',
  'word-ai-error',
  'word-dict-degraded',
  'same-language',
] as const

const SENTENCE_PHASES = [
  'sentence-connecting',
  'sentence-streaming',
  'sentence-complete',
  'sentence-error-empty',
  'sentence-error-partial',
  'same-language',
] as const

function attributes(card: CardHarness['card'], name: string): string[] {
  return Array.from(card.getElement().querySelectorAll(`[data-ztr-role="${name}"]`))
    .map(element => element.textContent ?? '')
}

describe('mount / root contract', () => {
  it('注入一次样式并把 role=dialog 的卡片追加到阅读器 body', () => {
    const h = setupCard()

    expect(h.doc.querySelectorAll('style[data-ztr-card-style]')).toHaveLength(1)
    expect(h.doc.body.contains(h.card.getElement())).toBe(true)
    expect(h.doc.body.querySelectorAll('[data-ztr-card]')).toHaveLength(1)

    const root = h.card.getElement()
    expect(root.hasAttribute('data-ztr-card')).toBe(true)
    expect(root.getAttribute('role')).toBe('dialog')
    expect(root.getAttribute('aria-label')).toBe('card-title-translate')

    const second = createCardViewFactory({ localizer: h.localizer }).create(
      h.doc,
      h.callbacks,
    )
    second.mount()
    expect(h.doc.querySelectorAll('style[data-ztr-card-style]')).toHaveLength(1)
    expect(h.doc.body.querySelectorAll('[data-ztr-card]')).toHaveLength(2)
    second.destroy()
  })

  it('注入的样式包含 Zotero 视觉变量、尺寸与可选择文本约定', () => {
    const h = setupCard()
    const style = h.doc.querySelector('style[data-ztr-card-style]')
    expect(style).not.toBeNull()
    const css = style?.textContent ?? ''

    expect(h.card.getElement().className).toBe('zt-card')
    expect(css).toContain('position: fixed')
    expect(css).toContain('z-index: 10000')
    expect(css).toContain('var(--material-toolbar')
    expect(css).toContain('var(--fill-primary')
    expect(css).toContain('var(--fill-secondary')
    expect(css).toContain('border-radius: 6px')
    expect(css).toContain('width: 360px')
    expect(css).toContain('max-width: calc(100vw - 24px)')
    expect(css).toContain('max-height: min(60vh, 480px)')
    expect(css).toContain('overflow: auto')
    expect(css).toContain('user-select: text')
    expect(css).toContain('user-select: none')
    expect(css).toContain('white-space: pre-wrap')
  })

  it('暴露标题/文本/操作/相位契约节点', () => {
    const h = setupCard({ 'card-original-word': 'Original: { $word }' })
    h.card.update(wordState({
      phase: 'word-complete',
      titleText: 'go',
      showOriginal: true,
      originalWord: 'went',
      partOfSpeech: 'verb',
      ipa: 'wɛnt',
      audioUrl: 'https://audio.test/went.mp3',
      meaningInContext: '去',
      englishDefinition: 'past of go',
      notes: [note('note-dictionary-stale')],
      statusKey: 'card-status-translating',
      error: cardError(),
      canRetry: true,
      canOpenSettings: true,
      usedDictionary: true,
    }))

    const root = h.card.getElement()
    expect(root.getAttribute('data-ztr-phase')).toBe('word-complete')
    for (const name of [
      'title',
      'original-word',
      'pos',
      'ipa',
      'audio',
      'meaning',
      'definition',
      'note',
      'translation',
      'status',
      'error',
    ]) {
      expect(root.querySelector(`[data-ztr-role="${name}"]`), name).not.toBeNull()
    }
    for (const name of ['close', 'retry', 'open-settings', 'pronounce']) {
      expect(root.querySelector(`[data-ztr-action="${name}"]`), name).not.toBeNull()
    }
    expect(role(h.card, 'title').textContent).toBe('go')
    expect(role(h.card, 'original-word').textContent).toBe('Original: went')
    expect(role(h.card, 'pos').textContent).toBe('verb')
    expect(role(h.card, 'ipa').textContent).toBe('/wɛnt/')
    expect(role(h.card, 'meaning').textContent).toBe('去')
    expect(role(h.card, 'definition').textContent).toBe('past of go')
    expect(roles(h.card, 'attribution')).toEqual([])
  })

  it('发音按钮使用喇叭图标与无障碍名称，不显示文字', () => {
    const h = setupCard({ 'card-pronounce': 'PRONOUNCE' })
    h.card.update(wordState({
      phase: 'word-complete',
      titleText: 'go',
      ipa: 'wɛnt',
      audioUrl: 'https://audio.test/went.mp3',
    }))

    const button = action(h.card, 'pronounce')
    expect(button.textContent).toBe('')
    expect(button.getAttribute('aria-label')).toBe('PRONOUNCE')
    expect(button.getAttribute('title')).toBe('PRONOUNCE')
    const icon = button.querySelector('svg')
    expect(icon).not.toBeNull()
    expect(icon?.getAttribute('aria-hidden')).toBe('true')
    expect(icon?.querySelectorAll('path')).toHaveLength(2)
  })

  it('句子与单词的标题都使用固定本地化文案作为 aria-label', () => {
    const h = setupCard({
      'card-title-translate': 'TRANSLATE',
      'card-close': 'CLOSE',
    })
    h.card.update(wordState({ titleText: 'go', phase: 'word-complete' }))
    expect(role(h.card, 'title').textContent).toBe('go')
    expect(h.card.getElement().getAttribute('aria-label')).toBe('TRANSLATE')
    expect(action(h.card, 'close').textContent).toBe('CLOSE')
    expect(action(h.card, 'close').getAttribute('aria-label')).toBe('CLOSE')

    h.card.update(sentenceState({
      phase: 'sentence-complete',
      translation: '译文',
      titleText: 'SECRET ORIGINAL',
    }))
    expect(role(h.card, 'title').textContent).toBe('TRANSLATE')
    expect(h.card.getElement().getAttribute('aria-label')).toBe('TRANSLATE')
  })
})

describe('word card states', () => {
  it('word-dict-loading 显示词条、原词与加载状态', () => {
    const h = setupCard({ 'card-original-word': 'Original: { $word }' })
    h.card.update(wordState({
      phase: 'word-dict-loading',
      titleText: 'go',
      showOriginal: true,
      originalWord: 'went',
      statusKey: 'card-status-loading',
      busy: true,
    }))

    expect(h.card.getElement().getAttribute('data-ztr-phase')).toBe('word-dict-loading')
    expect(role(h.card, 'title').textContent).toBe('go')
    expect(isVisible(role(h.card, 'original-word'))).toBe(true)
    expect(role(h.card, 'original-word').textContent).toBe('Original: went')
    expect(attributes(h.card, 'status')).toEqual(['card-status-loading'])
    expect(action(h.card, 'retry').hidden).toBe(true)
    expect(action(h.card, 'open-settings').hidden).toBe(true)
    expect(isVisible(role(h.card, 'translation'))).toBe(false)
  })

  it('word-ai-pending 显示词典字段、语境义骨架与发音', () => {
    const h = setupCard()
    h.card.update(wordState({
      phase: 'word-ai-pending',
      titleText: 'go',
      partOfSpeech: 'verb',
      ipa: 'wɛnt',
      audioUrl: ' https://audio.test/went.mp3 ',
      englishDefinition: 'past of go',
      statusKey: 'card-status-translating',
      busy: true,
      usedDictionary: true,
    }))

    expect(role(h.card, 'ipa').textContent).toBe('/wɛnt/')
    expect(isVisible(action(h.card, 'pronounce'))).toBe(true)
    expect(isVisible(role(h.card, 'meaning'))).toBe(true)
    expect(role(h.card, 'meaning').textContent).toBe('')
    expect(isVisible(h.card.getElement().querySelector('.zt-card-skeleton') as HTMLElement)).toBe(true)
    expect(role(h.card, 'definition').textContent).toBe('past of go')
    expect(attributes(h.card, 'status')).toEqual(['card-status-translating'])
    expect(roles(h.card, 'attribution')).toEqual([])

    action(h.card, 'pronounce').click()
    expect(h.callbacks.onPronounce).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onPronounce).toHaveBeenCalledWith('https://audio.test/went.mp3')
  })

  it('word-complete 显示完整字段且不再显示状态', () => {
    const h = setupCard()
    h.card.update(wordState({
      phase: 'word-complete',
      titleText: 'go',
      showOriginal: true,
      originalWord: 'went',
      partOfSpeech: 'verb',
      ipa: 'wɛnt',
      audioUrl: 'https://audio.test/went.mp3',
      meaningInContext: '去',
      englishDefinition: 'past of go',
      usedDictionary: true,
    }))

    expect(role(h.card, 'title').textContent).toBe('go')
    expect(role(h.card, 'meaning').textContent).toBe('去')
    expect(role(h.card, 'definition').textContent).toBe('past of go')
    expect(roles(h.card, 'status')).toHaveLength(0)
    expect(isVisible(action(h.card, 'retry'))).toBe(false)
    expect(isVisible(action(h.card, 'open-settings'))).toBe(false)
    expect(roles(h.card, 'attribution')).toEqual([])
  })

  it('word-ai-error 保留词典字段并显示错误与重试', () => {
    const h = setupCard()
    h.card.update(wordState({
      phase: 'word-ai-error',
      titleText: 'go',
      ipa: 'wɛnt',
      audioUrl: 'https://audio.test/went.mp3',
      meaningInContext: '去',
      englishDefinition: 'past of go',
      usedDictionary: true,
      error: cardError({ messageKey: 'error-ai-auth', code: 'ai-auth' }),
      canRetry: true,
    }))

    expect(role(h.card, 'ipa').textContent).toBe('/wɛnt/')
    expect(role(h.card, 'meaning').textContent).toBe('去')
    expect(role(h.card, 'error').textContent).toBe('error-ai-auth')
    expect(isVisible(action(h.card, 'retry'))).toBe(true)
    expect(isVisible(action(h.card, 'open-settings'))).toBe(false)
    expect(roles(h.card, 'attribution')).toEqual([])

    action(h.card, 'retry').click()
    expect(h.callbacks.onRetry).toHaveBeenCalledTimes(1)
  })

  it('word-dict-degraded 显示 AI 字段、词典注记与可重试错误', () => {
    const h = setupCard()
    h.card.update(wordState({
      phase: 'word-dict-degraded',
      titleText: 'go',
      meaningInContext: '去',
      englishDefinition: 'past of go',
      notes: [note('note-dictionary-no-key', 'warning')],
      error: cardError({ retryScope: 'dictionary+ai' }),
      canRetry: true,
      usedDictionary: false,
    }))

    expect(isVisible(role(h.card, 'ipa'))).toBe(false)
    expect(isVisible(action(h.card, 'pronounce'))).toBe(false)
    expect(roles(h.card, 'attribution')).toEqual([])
    expect(role(h.card, 'meaning').textContent).toBe('去')
    expect(role(h.card, 'note').textContent).toBe('note-dictionary-no-key')
    expect(role(h.card, 'note').getAttribute('data-tone')).toBe('warning')
    expect(role(h.card, 'error').textContent).toBe('error-ai-network')
    expect(isVisible(action(h.card, 'retry'))).toBe(true)
  })

  it('word-gate-no-ai 只显示配置提示与打开设置，不显示词典内容', () => {
    const h = setupCard()
    h.card.update(wordState({
      phase: 'word-gate-no-ai',
      ipa: 'wɛnt',
      audioUrl: 'https://audio.test/went.mp3',
      meaningInContext: '去',
      englishDefinition: 'past of go',
      statusKey: 'card-status-config-required',
      canOpenSettings: true,
      usedDictionary: true,
    }))

    expect(role(h.card, 'title').textContent).toBe('card-title-translate')
    expect(isVisible(role(h.card, 'ipa'))).toBe(false)
    expect(isVisible(action(h.card, 'pronounce'))).toBe(false)
    expect(isVisible(role(h.card, 'meaning'))).toBe(false)
    expect(isVisible(role(h.card, 'definition'))).toBe(false)
    expect(roles(h.card, 'attribution')).toEqual([])
    expect(isVisible(action(h.card, 'retry'))).toBe(false)

    const statusText = attributes(h.card, 'status')
    expect(statusText[0]).toBe('card-status-config-required')
    expect(statusText).toContain('config-required-message')
    expect(isVisible(action(h.card, 'open-settings'))).toBe(true)

    action(h.card, 'open-settings').click()
    expect(h.callbacks.onOpenSettings).toHaveBeenCalledTimes(1)
  })

  it('same-language 单词卡片只显示无需翻译提示', () => {
    const h = setupCard()
    h.card.update(wordState({
      phase: 'same-language',
      statusKey: 'same-language-message',
    }))

    expect(role(h.card, 'title').textContent).toBe('card-title-translate')
    expect(attributes(h.card, 'status')).toEqual(['same-language-message'])
    expect(isVisible(role(h.card, 'translation'))).toBe(false)
    expect(isVisible(action(h.card, 'retry'))).toBe(false)
    expect(isVisible(action(h.card, 'open-settings'))).toBe(false)
  })

  it('取消错误不显示错误节点', () => {
    const h = setupCard()
    h.card.update(wordState({
      phase: 'word-ai-error',
      titleText: 'go',
      meaningInContext: '去',
      error: cardError({
        code: 'cancelled',
        messageKey: 'error-cancelled',
        cancelled: true,
        retryable: false,
        retryScope: 'none',
      }),
      canRetry: false,
    }))

    expect(roles(h.card, 'error')).toHaveLength(0)
    expect(isVisible(action(h.card, 'retry'))).toBe(false)
  })
})

describe('sentence card states', () => {
  it('sentence-connecting 只显示固定标题、空译文区与连接状态', () => {
    const h = setupCard()
    h.card.update(sentenceState({
      phase: 'sentence-connecting',
      statusKey: 'card-status-connecting',
      busy: true,
      titleText: 'SECRET ORIGINAL',
      showOriginal: true,
      originalWord: 'SECRET ORIGINAL',
    }))

    expect(role(h.card, 'title').textContent).toBe('card-title-translate')
    expect(isVisible(role(h.card, 'translation'))).toBe(true)
    expect(role(h.card, 'translation').textContent).toBe('')
    expect(role(h.card, 'translation').getAttribute('aria-live')).toBe('polite')
    expect(attributes(h.card, 'status')).toEqual(['card-status-connecting'])
    expect(isVisible(role(h.card, 'original-word'))).toBe(false)
    expect(h.card.getElement().textContent).not.toContain('SECRET ORIGINAL')
    expect(isVisible(action(h.card, 'retry'))).toBe(false)
  })

  it('sentence-streaming 显示流式译文与翻译中状态', () => {
    const h = setupCard()
    h.card.update(sentenceState({
      phase: 'sentence-streaming',
      translation: 'Hello',
      statusKey: 'card-status-translating',
      busy: true,
      streaming: true,
    }))

    expect(role(h.card, 'translation').textContent).toBe('Hello')
    expect(attributes(h.card, 'status')).toEqual(['card-status-translating'])
    expect(isVisible(action(h.card, 'retry'))).toBe(false)
  })

  it('sentence-complete 去除首尾空白且不再显示状态', () => {
    const h = setupCard()
    h.card.update(sentenceState({
      phase: 'sentence-complete',
      translation: '  Hello world  ',
    }))

    expect(role(h.card, 'translation').textContent).toBe('Hello world')
    expect(roles(h.card, 'status')).toHaveLength(0)
    expect(isVisible(action(h.card, 'retry'))).toBe(false)
  })

  it('sentence-error-empty 显示错误与重试', () => {
    const h = setupCard()
    h.card.update(sentenceState({
      phase: 'sentence-error-empty',
      translation: '',
      error: cardError(),
      canRetry: true,
    }))

    expect(role(h.card, 'translation').textContent).toBe('')
    expect(role(h.card, 'error').textContent).toBe('error-ai-network')
    expect(isVisible(action(h.card, 'retry'))).toBe(true)
    action(h.card, 'retry').click()
    expect(h.callbacks.onRetry).toHaveBeenCalledTimes(1)
  })

  it('sentence-error-partial 保留已显示译文并显示中断与错误', () => {
    const h = setupCard()
    h.card.update(sentenceState({
      phase: 'sentence-error-partial',
      translation: 'Hello',
      statusKey: 'note-interrupted',
      error: cardError(),
      canRetry: true,
    }))

    expect(role(h.card, 'translation').textContent).toBe('Hello')
    expect(role(h.card, 'status').textContent).toBe('note-interrupted')
    expect(role(h.card, 'error').textContent).toBe('error-ai-network')
    expect(isVisible(action(h.card, 'retry'))).toBe(true)
  })

  it('sentence-error 截断显示被截断注记与错误', () => {
    const h = setupCard()
    h.card.update(sentenceState({
      phase: 'sentence-error-partial',
      translation: 'Hello',
      statusKey: 'note-truncated',
      error: cardError({
        code: 'ai-truncated',
        messageKey: 'error-ai-truncated',
        retryScope: 'ai',
      }),
      canRetry: true,
    }))

    expect(role(h.card, 'status').textContent).toBe('note-truncated')
    expect(role(h.card, 'error').textContent).toBe('error-ai-truncated')
    expect(isVisible(action(h.card, 'retry'))).toBe(true)
  })

  it('same-language 句子卡片只显示无需翻译提示', () => {
    const h = setupCard()
    h.card.update(sentenceState({
      phase: 'same-language',
      statusKey: 'same-language-message',
    }))

    expect(attributes(h.card, 'status')).toEqual(['same-language-message'])
    expect(role(h.card, 'translation').textContent).toBe('')
    expect(isVisible(action(h.card, 'retry'))).toBe(false)
  })

  it('从单词状态切换到句子状态后不残留原词与词典文本', () => {
    const h = setupCard()
    h.card.update(wordState({
      phase: 'word-ai-error',
      titleText: 'went',
      showOriginal: true,
      originalWord: 'went',
      partOfSpeech: 'verb',
      ipa: 'wɛnt',
      meaningInContext: '去',
      englishDefinition: 'past of go',
    }))
    h.card.update(sentenceState({
      phase: 'sentence-complete',
      translation: '译文',
    }))

    const text = h.card.getElement().textContent ?? ''
    expect(text).not.toContain('went')
    expect(text).not.toContain('wɛnt')
    expect(text).not.toContain('past of go')
    expect(role(h.card, 'title').textContent).toBe('card-title-translate')
    expect(role(h.card, 'translation').textContent).toBe('译文')
  })

  it('句子卡片不回显原文与词典内容', () => {
    const h = setupCard()
    const secret = 'THE ORIGINAL SENTENCE TEXT'
    h.card.update(sentenceState({
      phase: 'sentence-complete',
      translation: '译文',
      titleText: secret,
      showOriginal: true,
      originalWord: secret,
      partOfSpeech: 'noun',
      ipa: 'sikrit',
      audioUrl: 'https://audio.test/secret.mp3',
      meaningInContext: secret,
      englishDefinition: secret,
      notes: [note('note-dictionary-stale')],
      usedDictionary: true,
    }))

    expect(role(h.card, 'title').textContent).toBe('card-title-translate')
    expect(role(h.card, 'translation').textContent).toBe('译文')
    expect(h.card.getElement().textContent).not.toContain(secret)
    expect(isVisible(role(h.card, 'original-word'))).toBe(false)
    expect(isVisible(role(h.card, 'pos'))).toBe(false)
    expect(isVisible(role(h.card, 'ipa'))).toBe(false)
    expect(isVisible(action(h.card, 'pronounce'))).toBe(false)
    expect(isVisible(role(h.card, 'meaning'))).toBe(false)
    expect(isVisible(role(h.card, 'definition'))).toBe(false)
    expect(roles(h.card, 'attribution')).toEqual([])
  })
})

describe('state coverage', () => {
  it('覆盖 word 全部相位并写入 data-ztr-phase', () => {
    const h = setupCard()
    for (const phase of WORD_PHASES) {
      h.card.update(wordState({ phase, titleText: 'go' }))
      expect(h.card.getElement().getAttribute('data-ztr-phase')).toBe(phase)
    }
  })

  it('覆盖 sentence 全部相位并保留 aria-live 译文区', () => {
    const h = setupCard()
    for (const phase of SENTENCE_PHASES) {
      h.card.update(sentenceState({ phase, translation: 'x' }))
      expect(h.card.getElement().getAttribute('data-ztr-phase')).toBe(phase)
      expect(role(h.card, 'translation').getAttribute('aria-live')).toBe('polite')
    }
  })
})

describe('messages, notes and text safety', () => {
  it('相位固定提示与 statusKey 同文案时只显示一次', () => {
    const h = setupCard()
    h.card.update(sentenceState({
      phase: 'same-language',
      statusKey: 'same-language-message',
    }))
    expect(roles(h.card, 'status')).toHaveLength(1)
    expect(role(h.card, 'status').textContent).toBe('same-language-message')

    h.card.update(wordState({
      phase: 'word-dict-loading',
      statusKey: 'card-status-loading',
    }))
    expect(roles(h.card, 'status')).toHaveLength(1)

    h.card.update(sentenceState({
      phase: 'sentence-connecting',
      statusKey: 'card-status-connecting',
    }))
    expect(roles(h.card, 'status')).toHaveLength(1)
  })

  it('不同 key 渲染为同一文案时也只显示一次', () => {
    const h = setupCard({
      'card-status-truncated': 'Same copy',
      'note-truncated': 'Same copy',
    })
    h.card.update(sentenceState({
      phase: 'sentence-error-empty',
      statusKey: 'card-status-truncated',
      notes: [note('note-truncated')],
    }))
    expect(roles(h.card, 'status')).toHaveLength(1)
    expect(roles(h.card, 'note')).toHaveLength(0)
    expect(roles(h.card, 'error')).toHaveLength(0)
  })

  it('注记与 statusKey 同文案时不重复', () => {
    const h = setupCard()
    h.card.update(wordState({
      phase: 'word-ai-error',
      statusKey: 'note-interrupted',
      notes: [note('note-interrupted')],
    }))
    expect(roles(h.card, 'status')).toHaveLength(1)
    expect(roles(h.card, 'note')).toHaveLength(0)
  })

  it('info 与 warning 注记使用可区分的呈现', () => {
    const h = setupCard()
    h.card.update(wordState({
      phase: 'word-dict-degraded',
      notes: [
        note('note-dictionary-no-key', 'warning'),
        note('note-dictionary-no-entry', 'info'),
        note('note-dictionary-stale'),
      ],
    }))

    const notes = roles(h.card, 'note')
    expect(notes).toHaveLength(3)
    expect(notes[0]?.getAttribute('data-tone')).toBe('warning')
    expect(notes[0]?.classList.contains('zt-card-note-warning')).toBe(true)
    expect(notes[1]?.getAttribute('data-tone')).toBe('info')
    expect(notes[1]?.classList.contains('zt-card-note-info')).toBe(true)
    expect(notes[2]?.getAttribute('data-tone')).toBe('info')
  })

  it('空白 meaning/englishDefinition/ipa/audioUrl 按缺失处理', () => {
    const h = setupCard()
    h.card.update(wordState({
      phase: 'word-complete',
      titleText: 'go',
      meaningInContext: '   ',
      englishDefinition: '\t\n',
      ipa: '  ',
      audioUrl: '   ',
    }))

    expect(isVisible(role(h.card, 'meaning'))).toBe(false)
    expect(isVisible(role(h.card, 'definition'))).toBe(false)
    expect(isVisible(role(h.card, 'ipa'))).toBe(false)
    expect(isVisible(action(h.card, 'pronounce'))).toBe(false)
    action(h.card, 'pronounce').click()
    expect(h.callbacks.onPronounce).not.toHaveBeenCalled()
  })

  it('使用 trim 后的 meaning/audioUrl/ipa/词性/标题/原词', () => {
    const h = setupCard({ 'card-original-word': 'Original: { $word }' })
    h.card.update(wordState({
      phase: 'word-complete',
      titleText: '  go  ',
      showOriginal: true,
      originalWord: '  went  ',
      partOfSpeech: '  verb  ',
      ipa: '  wɛnt  ',
      audioUrl: '  https://audio.test/went.mp3  ',
      meaningInContext: '  去  ',
      englishDefinition: '  past of go  ',
      usedDictionary: true,
    }))

    expect(role(h.card, 'title').textContent).toBe('go')
    expect(role(h.card, 'original-word').textContent).toBe('Original: went')
    expect(role(h.card, 'pos').textContent).toBe('verb')
    expect(role(h.card, 'ipa').textContent).toBe('/wɛnt/')
    expect(role(h.card, 'meaning').textContent).toBe('去')
    expect(role(h.card, 'definition').textContent).toBe('past of go')

    action(h.card, 'pronounce').click()
    expect(h.callbacks.onPronounce).toHaveBeenCalledWith('https://audio.test/went.mp3')
  })

  it('不可信文本全部通过 textContent 渲染，不产生元素', () => {
    const h = setupCard({ 'card-original-word': 'Original: { $word }' })
    h.card.update(wordState({
      phase: 'word-complete',
      titleText: '<img id="xss-img" src=x>',
      showOriginal: true,
      originalWord: '<svg id="xss-svg"></svg>',
      meaningInContext: '<script id="xss-script">alert(1)</script>',
      englishDefinition: '<b id="xss-b">bold</b>',
    }))

    expect(h.card.getElement().querySelector('img, script, b')).toBeNull()
    for (const name of ['title', 'original-word', 'meaning', 'definition']) {
      expect(role(h.card, name).querySelector('img, svg, script, b'), name).toBeNull()
    }
    expect(role(h.card, 'title').textContent).toBe('<img id="xss-img" src=x>')
    expect(role(h.card, 'meaning').textContent).toBe('<script id="xss-script">alert(1)</script>')
    expect(role(h.card, 'definition').textContent).toBe('<b id="xss-b">bold</b>')

    h.card.update(sentenceState({
      phase: 'sentence-streaming',
      translation: '<b id="xss-translation">bold</b>',
      streaming: true,
    }))
    expect(role(h.card, 'translation').querySelector('b')).toBeNull()
    expect(role(h.card, 'translation').textContent).toBe('<b id="xss-translation">bold</b>')
  })

  it('关闭按钮与卡片内普通点击不吞掉事件', () => {
    const h = setupCard()
    const docClick = vi.fn()
    h.doc.addEventListener('click', docClick)

    role(h.card, 'title').click()
    expect(docClick).toHaveBeenCalledTimes(1)
    expect(h.callbacks.onClose).not.toHaveBeenCalled()

    action(h.card, 'close').click()
    expect(h.callbacks.onClose).toHaveBeenCalledTimes(1)
    expect(docClick).toHaveBeenCalledTimes(2)
  })
})
