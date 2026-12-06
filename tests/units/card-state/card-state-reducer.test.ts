import { describe, expect, it } from 'vitest'
import type {
  Branch,
  CardEvent,
  CardState,
  DictionaryStatus,
  ErrorShape,
  WordResult,
} from '../../../src/foundation/types'
import { createCardStateReducer } from '../../../src/units/card-state'
import { dictionaryResultFixture, errorFixture, wordResultFixture } from './fixtures'

const reducer = createCardStateReducer()

function initial(branch: Branch): CardState {
  return reducer.initial(branch)
}

function dictLoadingState(): CardState {
  return reducer.reduce(initial('word'), {
    type: 'word-dict-loading',
    word: 'went',
    displayWord: 'went.',
  })
}

function dictReadyState(
  status: DictionaryStatus = 'hit',
  resultOverrides: Partial<WordResult> = {},
): CardState {
  const dictionaryResult = dictionaryResultFixture(status)
  const dictionaryAvailable = status === 'hit' || status === 'stale-cache'
  const note = dictionaryResult.messageKey.startsWith('note-')
    ? dictionaryResult.messageKey
    : undefined
  const result = wordResultFixture({
    dictionaryStatus: status,
    usedDictionary: dictionaryAvailable,
    ...(dictionaryAvailable ? {} : { ipa: undefined, audioUrl: undefined }),
    ...(note ? { dictionaryNote: note } : {}),
    ...resultOverrides,
  })
  return reducer.reduce(dictLoadingState(), {
    type: 'word-dict-ready',
    result,
    dictionaryResult,
    retryable: false,
    retryScope: 'ai',
  })
}

function connectingState(): CardState {
  return reducer.reduce(initial('sentence'), { type: 'sentence-connecting' })
}

describe('initial', () => {
  it('word 分支：标题键、空注记、非忙碌', () => {
    const state = initial('word')
    expect(state).toMatchObject({
      branch: 'word',
      titleKey: 'card-title-translate',
      titleText: undefined,
      translation: '',
      notes: [],
      busy: false,
      streaming: false,
      canRetry: false,
      canOpenSettings: false,
      usedDictionary: false,
    })
    expect(state.error).toBeUndefined()
  })

  it('sentence 分支：标题键、空注记、非忙碌', () => {
    const state = initial('sentence')
    expect(state).toMatchObject({
      branch: 'sentence',
      titleKey: 'card-title-translate',
      titleText: undefined,
      translation: '',
      notes: [],
      busy: false,
      streaming: false,
      canRetry: false,
      canOpenSettings: false,
      usedDictionary: false,
    })
    expect(state.error).toBeUndefined()
  })
})

describe('同语种与未配置 AI（SPEC 6.6 / 9.1）', () => {
  it.each(['word', 'sentence'] as const)('%s 分支 same-language 只显示提示', branch => {
    const state = reducer.reduce(initial(branch), { type: 'same-language' })
    expect(state.phase).toBe('same-language')
    expect(state.statusKey).toBe('same-language-message')
    expect(state.busy).toBe(false)
    expect(state.streaming).toBe(false)
    expect(state.canRetry).toBe(false)
    expect(state.canOpenSettings).toBe(false)
    expect(state.error).toBeUndefined()
  })

  it('未配置 AI：配置提示与打开设置，不查词典', () => {
    const state = reducer.reduce(initial('word'), { type: 'word-gate-no-ai' })
    expect(state.phase).toBe('word-gate-no-ai')
    expect(state.statusKey).toBe('card-status-config-required')
    expect(state.canOpenSettings).toBe(true)
    expect(state.canRetry).toBe(false)
    expect(state.busy).toBe(false)
    expect(state.streaming).toBe(false)
    expect(state.ipa).toBeUndefined()
    expect(state.audioUrl).toBeUndefined()
    expect(state.englishDefinition).toBeUndefined()
    expect(state.meaningInContext).toBeUndefined()
    expect(state.notes).toEqual([])
  })
})

describe('单词卡片（SPEC 6.3 / 6.6）', () => {
  it('word-dict-loading 显示词条、加载态与原词', () => {
    const state = reducer.reduce(initial('word'), {
      type: 'word-dict-loading',
      word: 'went',
      displayWord: 'went.',
    })
    expect(state.phase).toBe('word-dict-loading')
    expect(state.titleKey).toBe('card-title-translate')
    expect(state.titleText).toBe('went')
    expect(state.originalWord).toBe('went.')
    expect(state.showOriginal).toBe(true)
    expect(state.busy).toBe(true)
    expect(state.streaming).toBe(false)
    expect(state.statusKey).toBe('card-status-loading')
    expect(state.canRetry).toBe(false)
    expect(state.error).toBeUndefined()
    expect(state.notes).toEqual([])
  })

  it('查询词与选区原词一致时不显示原词', () => {
    const state = reducer.reduce(initial('word'), {
      type: 'word-dict-loading',
      word: 'went',
      displayWord: 'went',
    })
    expect(state.showOriginal).toBe(false)
    expect(state.originalWord).toBeUndefined()
  })

  it('word-dict-ready 保留词典字段，语境义可空', () => {
    const dictionaryResult = dictionaryResultFixture('hit')
    const result = wordResultFixture({ meaningInContext: '' })
    const state = reducer.reduce(dictLoadingState(), {
      type: 'word-dict-ready',
      result,
      dictionaryResult,
      retryable: false,
      retryScope: 'ai',
    })
    expect(state.phase).toBe('word-ai-pending')
    expect(state.titleText).toBe('go')
    expect(state.originalWord).toBe('went.')
    expect(state.showOriginal).toBe(true)
    expect(state.partOfSpeech).toBe('verb')
    expect(state.ipa).toBe('/ɡoʊ/')
    expect(state.audioUrl).toBe('https://media.example/audio/go001.mp3')
    expect(state.englishDefinition).toBe('to move or travel to a place')
    expect(state.meaningInContext).toBeUndefined()
    expect(state.usedDictionary).toBe(true)
    expect(state.busy).toBe(true)
    expect(state.streaming).toBe(false)
    expect(state.statusKey).toBe('card-status-translating')
    expect(state.canRetry).toBe(false)
    expect(state.canOpenSettings).toBe(false)
    expect(state.notes).toEqual([])
  })

  it('word-dict-ready 把词典注记放进 notes', () => {
    const dictionaryResult = dictionaryResultFixture('no-entry')
    const result = wordResultFixture({
      dictionaryStatus: 'no-entry',
      dictionaryNote: 'note-dictionary-no-entry',
      usedDictionary: false,
      ipa: undefined,
      audioUrl: undefined,
    })
    const state = reducer.reduce(dictLoadingState(), {
      type: 'word-dict-ready',
      result,
      dictionaryResult,
      retryable: false,
      retryScope: 'dictionary+ai',
    })
    expect(state.phase).toBe('word-ai-pending')
    expect(state.ipa).toBeUndefined()
    expect(state.audioUrl).toBeUndefined()
    expect(state.notes).toEqual([{ key: 'note-dictionary-no-entry' }])
  })

  it('word-ai-pending 保留词典字段与注记，更新语境义', () => {
    const dictionaryResult = dictionaryResultFixture('stale-cache')
    const result = wordResultFixture({
      dictionaryStatus: 'stale-cache',
      dictionaryNote: 'note-dictionary-stale',
      meaningInContext: '去；前往',
    })
    const ready = reducer.reduce(dictLoadingState(), {
      type: 'word-dict-ready',
      result,
      dictionaryResult,
      retryable: false,
      retryScope: 'ai',
    })
    const state = reducer.reduce(ready, { type: 'word-ai-pending', result })
    expect(state.phase).toBe('word-ai-pending')
    expect(state.meaningInContext).toBe('去；前往')
    expect(state.ipa).toBe('/ɡoʊ/')
    expect(state.titleText).toBe('go')
    expect(state.busy).toBe(true)
    expect(state.statusKey).toBe('card-status-translating')
    expect(state.notes).toEqual([{ key: 'note-dictionary-stale' }])
  })

  it('word-complete：词典命中进入完成态', () => {
    const state = reducer.reduce(dictReadyState('hit'), {
      type: 'word-complete',
      result: wordResultFixture({
        meaningInContext: '去；前往',
        englishDefinition: 'to move or travel to a place',
      }),
    })
    expect(state.phase).toBe('word-complete')
    expect(state.busy).toBe(false)
    expect(state.streaming).toBe(false)
    expect(state.canRetry).toBe(false)
    expect(state.statusKey).toBeUndefined()
    expect(state.error).toBeUndefined()
    expect(state.titleText).toBe('go')
    expect(state.meaningInContext).toBe('去；前往')
    expect(state.englishDefinition).toBe('to move or travel to a place')
    expect(state.partOfSpeech).toBe('verb')
    expect(state.ipa).toBe('/ɡoʊ/')
    expect(state.audioUrl).toBe('https://media.example/audio/go001.mp3')
  })

  it('word-complete：词典过期缓存仍进入完成态并保留注记', () => {
    const result = wordResultFixture({
      dictionaryStatus: 'stale-cache',
      dictionaryNote: 'note-dictionary-stale',
      meaningInContext: '去',
      englishDefinition: '定义',
    })
    const state = reducer.reduce(dictLoadingState(), { type: 'word-complete', result })
    expect(state.phase).toBe('word-complete')
    expect(state.notes).toEqual([{ key: 'note-dictionary-stale' }])
    expect(state.busy).toBe(false)
  })

  it('word-complete：词典未命中降级为 word-dict-degraded', () => {
    const result = wordResultFixture({
      dictionaryStatus: 'no-entry',
      dictionaryNote: 'note-dictionary-no-entry',
      usedDictionary: false,
      ipa: undefined,
      audioUrl: undefined,
      meaningInContext: '去',
      englishDefinition: 'AI definition',
    })
    const state = reducer.reduce(dictLoadingState(), { type: 'word-complete', result })
    expect(state.phase).toBe('word-dict-degraded')
    expect(state.busy).toBe(false)
    expect(state.canRetry).toBe(false)
    expect(state.statusKey).toBeUndefined()
    expect(state.notes).toEqual([{ key: 'note-dictionary-no-entry' }])
    expect(state.meaningInContext).toBe('去')
    expect(state.englishDefinition).toBe('AI definition')
  })

  it('word-complete：英文释义为空时隐藏', () => {
    const state = reducer.reduce(dictLoadingState(), {
      type: 'word-complete',
      result: wordResultFixture({
        meaningInContext: '去',
        englishDefinition: '   ',
      }),
    })
    expect(state.meaningInContext).toBe('去')
    expect(state.englishDefinition).toBeUndefined()
  })

  it('word-complete：语境义与英文释义都可能为空（FR-WORD-07 由管线判错）', () => {
    const state = reducer.reduce(dictLoadingState(), {
      type: 'word-complete',
      result: wordResultFixture({ meaningInContext: '', englishDefinition: '' }),
    })
    expect(state.meaningInContext).toBeUndefined()
    expect(state.englishDefinition).toBeUndefined()
  })
})

describe('单词错误（SPEC 6.6 / 7.1 / 9.1）', () => {
  it('AI 失败且词典成功：保留词典字段并进入 word-ai-error', () => {
    const dictionaryResult = dictionaryResultFixture('hit')
    const ready = reducer.reduce(dictLoadingState(), {
      type: 'word-dict-ready',
      result: wordResultFixture({ meaningInContext: '' }),
      dictionaryResult,
      retryable: false,
      retryScope: 'ai',
    })
    const error = errorFixture({ code: 'ai-server', messageKey: 'error-ai-server' })
    const state = reducer.reduce(ready, {
      type: 'word-error',
      result: wordResultFixture({ meaningInContext: '' }),
      dictionaryResult,
      error,
    })
    expect(state.phase).toBe('word-ai-error')
    expect(state.error).toEqual(error)
    expect(state.titleText).toBe('go')
    expect(state.ipa).toBe('/ɡoʊ/')
    expect(state.audioUrl).toBe('https://media.example/audio/go001.mp3')
    expect(state.partOfSpeech).toBe('verb')
    expect(state.canRetry).toBe(true)
    expect(state.canOpenSettings).toBe(false)
    expect(state.busy).toBe(false)
    expect(state.streaming).toBe(false)
  })

  it('AI 失败时保留已有词典注记', () => {
    const dictionaryResult = dictionaryResultFixture('stale-cache')
    const ready = dictReadyState('stale-cache')
    expect(ready.notes).toEqual([{ key: 'note-dictionary-stale' }])
    const error = errorFixture({ code: 'ai-server', messageKey: 'error-ai-server' })
    const state = reducer.reduce(ready, {
      type: 'word-error',
      result: wordResultFixture({
        dictionaryStatus: 'stale-cache',
        dictionaryNote: 'note-dictionary-stale',
      }),
      dictionaryResult,
      error,
    })
    expect(state.phase).toBe('word-ai-error')
    expect(state.notes).toEqual([{ key: 'note-dictionary-stale' }])
    expect(state.canRetry).toBe(true)
  })

  it('AI 失败且词典失败：进入 word-dict-degraded，保留 AI 字段与词典注记', () => {
    const dictionaryResult = dictionaryResultFixture('no-entry')
    const result = wordResultFixture({
      dictionaryStatus: 'no-entry',
      dictionaryNote: 'note-dictionary-no-entry',
      usedDictionary: false,
      ipa: undefined,
      audioUrl: undefined,
      meaningInContext: '去',
      englishDefinition: 'AI definition',
    })
    const error = errorFixture({ code: 'ai-server', messageKey: 'error-ai-server' })
    const state = reducer.reduce(dictLoadingState(), {
      type: 'word-error',
      result,
      dictionaryResult,
      error,
    })
    expect(state.phase).toBe('word-dict-degraded')
    expect(state.meaningInContext).toBe('去')
    expect(state.englishDefinition).toBe('AI definition')
    expect(state.notes).toEqual([{ key: 'note-dictionary-no-entry' }])
    expect(state.error).toEqual(error)
    expect(state.canRetry).toBe(true)
    expect(state.busy).toBe(false)
  })

  it('word-error 缺少 result 时保留已显示的词典字段', () => {
    const ready = dictReadyState('hit')
    const error = errorFixture()
    const state = reducer.reduce(ready, { type: 'word-error', error })
    expect(state.phase).toBe('word-ai-error')
    expect(state.titleText).toBe('go')
    expect(state.ipa).toBe('/ɡoʊ/')
    expect(state.audioUrl).toBe('https://media.example/audio/go001.mp3')
    expect(state.error).toEqual(error)
  })

  it('不可重试错误不显示重试', () => {
    const error = errorFixture({
      code: 'ai-refused',
      messageKey: 'error-ai-refused',
      retryable: false,
      retryScope: 'none',
    })
    const state = reducer.reduce(dictLoadingState(), {
      type: 'word-error',
      result: wordResultFixture({
        dictionaryStatus: 'no-entry',
        usedDictionary: false,
        ipa: undefined,
        audioUrl: undefined,
      }),
      dictionaryResult: dictionaryResultFixture('no-entry'),
      error,
    })
    expect(state.canRetry).toBe(false)
  })

  it('取消错误不写入 error 状态', () => {
    const state = reducer.reduce(dictLoadingState(), {
      type: 'word-error',
      error: errorFixture({
        code: 'cancelled',
        messageKey: 'error-cancelled',
        retryable: false,
        retryScope: 'none',
        cancelled: true,
      }),
    })
    expect(state.error).toBeUndefined()
    expect(state.busy).toBe(false)
    expect(state.streaming).toBe(false)
    expect(state.phase).toBe('word-dict-loading')
  })
})

describe('句子卡片（SPEC 6.4 / 6.6）', () => {
  it('sentence-connecting：翻译中、清空译文', () => {
    const state = connectingState()
    expect(state.phase).toBe('sentence-connecting')
    expect(state.translation).toBe('')
    expect(state.statusKey).toBe('card-status-connecting')
    expect(state.busy).toBe(true)
    expect(state.streaming).toBe(false)
    expect(state.canRetry).toBe(false)
    expect(state.error).toBeUndefined()
  })

  it('sentence-delta：原样追加，不 trim', () => {
    const first = reducer.reduce(connectingState(), {
      type: 'sentence-delta',
      text: ' 你',
    })
    const state = reducer.reduce(first, { type: 'sentence-delta', text: '好 ' })
    expect(state.phase).toBe('sentence-streaming')
    expect(state.translation).toBe(' 你好 ')
    expect(state.streaming).toBe(true)
    expect(state.busy).toBe(true)
    expect(state.statusKey).toBe('card-status-translating')
    expect(state.canRetry).toBe(false)
  })

  it('sentence-complete：去除首尾空白', () => {
    const state = reducer.reduce(connectingState(), {
      type: 'sentence-complete',
      text: '  你好世界  ',
    })
    expect(state.phase).toBe('sentence-complete')
    expect(state.translation).toBe('你好世界')
    expect(state.busy).toBe(false)
    expect(state.streaming).toBe(false)
    expect(state.statusKey).toBeUndefined()
    expect(state.canRetry).toBe(false)
    expect(state.error).toBeUndefined()
  })

  it('sentence-error partial：保留已显示文本并标注中断', () => {
    const error = errorFixture({
      stage: 'stream',
      code: 'ai-stream-unavailable',
      messageKey: 'error-ai-stream-unavailable',
      retryScope: 'sentence',
    })
    const state = reducer.reduce(connectingState(), {
      type: 'sentence-error',
      text: '你好',
      error,
      partial: true,
    })
    expect(state.phase).toBe('sentence-error-partial')
    expect(state.translation).toBe('你好')
    expect(state.statusKey).toBe('note-interrupted')
    expect(state.error).toEqual(error)
    expect(state.canRetry).toBe(true)
    expect(state.busy).toBe(false)
    expect(state.streaming).toBe(false)
  })

  it('sentence-error 首 token 前失败：sentence-error-empty', () => {
    const error = errorFixture({
      stage: 'stream',
      code: 'ai-stream-unavailable',
      messageKey: 'error-ai-stream-unavailable',
      retryScope: 'sentence',
    })
    const state = reducer.reduce(connectingState(), {
      type: 'sentence-error',
      text: '',
      error,
      partial: false,
    })
    expect(state.phase).toBe('sentence-error-empty')
    expect(state.translation).toBe('')
    expect(state.statusKey).toBeUndefined()
    expect(state.error).toEqual(error)
    expect(state.canRetry).toBe(true)
    expect(state.busy).toBe(false)
  })

  it('sentence-error 截断错误使用 note-truncated', () => {
    const error = errorFixture({
      code: 'ai-truncated',
      messageKey: 'error-ai-truncated',
      retryScope: 'sentence',
    })
    const partial = reducer.reduce(connectingState(), {
      type: 'sentence-error',
      text: '前半段',
      error,
      partial: true,
    })
    expect(partial.statusKey).toBe('note-truncated')
    expect(partial.phase).toBe('sentence-error-partial')

    const empty = reducer.reduce(connectingState(), {
      type: 'sentence-error',
      text: '',
      error,
      partial: false,
    })
    expect(empty.statusKey).toBe('note-truncated')
    expect(empty.phase).toBe('sentence-error-empty')
  })

  it('cancelled：不产生错误、保留已显示文本', () => {
    const streaming = reducer.reduce(
      reducer.reduce(connectingState(), { type: 'sentence-delta', text: '你好' }),
      { type: 'cancelled' },
    )
    expect(streaming.error).toBeUndefined()
    expect(streaming.notes).toEqual([])
    expect(streaming.busy).toBe(false)
    expect(streaming.streaming).toBe(false)
    expect(streaming.translation).toBe('你好')
    expect(streaming.phase).toBe('sentence-streaming')
  })

  it('cancelled：cancel 不覆盖已有错误状态', () => {
    const error = errorFixture({
      stage: 'stream',
      code: 'ai-stream-unavailable',
      messageKey: 'error-ai-stream-unavailable',
      retryScope: 'sentence',
    })
    const failed = reducer.reduce(connectingState(), {
      type: 'sentence-error',
      text: '你好',
      error,
      partial: true,
    })
    const state = reducer.reduce(failed, { type: 'cancelled' })
    expect(state.error).toEqual(error)
    expect(state.busy).toBe(false)
    expect(state.streaming).toBe(false)
  })
})

describe('SPEC 9.1 重试矩阵', () => {
  const aiRetryableErrors: Array<[label: string, error: ErrorShape]> = [
    ['AI 401/403', errorFixture({ code: 'ai-auth', messageKey: 'error-ai-auth' })],
    ['AI 429', errorFixture({ code: 'ai-rate-limit', messageKey: 'error-ai-rate-limit' })],
    ['AI 5xx', errorFixture({ code: 'ai-server', messageKey: 'error-ai-server' })],
    ['AI 超时/断网', errorFixture({ code: 'ai-network', messageKey: 'error-ai-network' })],
    ['AI 非 JSON', errorFixture({ code: 'ai-invalid-json', messageKey: 'error-ai-invalid-json' })],
    ['AI 输出截断', errorFixture({ code: 'ai-truncated', messageKey: 'error-ai-truncated' })],
  ]

  it.each(aiRetryableErrors)('%s 失败显示重试', (_label, error) => {
    const state = reducer.reduce(dictLoadingState(), { type: 'word-error', error })
    expect(state.error).toEqual(error)
    expect(state.canRetry).toBe(true)
    expect(state.busy).toBe(false)
  })

  it('MW 鉴权错误 + AI 失败：重试范围为词典 + AI', () => {
    const error = errorFixture({
      code: 'ai-network',
      messageKey: 'error-ai-network',
      retryScope: 'dictionary+ai',
    })
    const state = reducer.reduce(dictLoadingState(), {
      type: 'word-error',
      result: wordResultFixture({
        dictionaryStatus: 'auth',
        dictionaryNote: 'note-dictionary-auth',
        usedDictionary: false,
        ipa: undefined,
        audioUrl: undefined,
      }),
      dictionaryResult: dictionaryResultFixture('auth'),
      error,
    })
    expect(state.phase).toBe('word-dict-degraded')
    expect(state.notes).toEqual([{ key: 'note-dictionary-auth' }])
    expect(state.canRetry).toBe(true)
  })

  it.each(['word', 'sentence'] as const)('%s 同语种不可重试', branch => {
    const state = reducer.reduce(initial(branch), { type: 'same-language' })
    expect(state.canRetry).toBe(false)
  })

  it('未配置 AI 不可重试', () => {
    const state = reducer.reduce(initial('word'), { type: 'word-gate-no-ai' })
    expect(state.canRetry).toBe(false)
  })

  it('句子流式中断重试范围为句子并可重试', () => {
    const error = errorFixture({
      stage: 'stream',
      code: 'ai-stream-unavailable',
      messageKey: 'error-ai-stream-unavailable',
      retryScope: 'sentence',
    })
    const state = reducer.reduce(connectingState(), {
      type: 'sentence-error',
      text: '部分',
      error,
      partial: true,
    })
    expect(state.canRetry).toBe(true)
  })

  it('不可重试且无重试范围的错误只显示说明', () => {
    const error = errorFixture({
      code: 'request-too-large',
      messageKey: 'error-request-too-large',
      retryable: false,
      retryScope: 'none',
    })
    const state = reducer.reduce(connectingState(), {
      type: 'sentence-error',
      text: '',
      error,
      partial: false,
    })
    expect(state.canRetry).toBe(false)
    expect(state.error).toEqual(error)
  })
})

describe('busy / streaming 不变式', () => {
  it('每个事件后的忙碌与流式标志符合状态表', () => {
    const wordLoading = dictLoadingState()
    const wordReady = dictReadyState('hit')
    const streaming = reducer.reduce(connectingState(), {
      type: 'sentence-delta',
      text: '你',
    })
    const rows: Array<{
      label: string
      state: CardState
      event: CardEvent
      busy: boolean
      streaming: boolean
    }> = [
      {
        label: 'word-gate-no-ai',
        state: initial('word'),
        event: { type: 'word-gate-no-ai' },
        busy: false,
        streaming: false,
      },
      {
        label: 'same-language',
        state: initial('sentence'),
        event: { type: 'same-language' },
        busy: false,
        streaming: false,
      },
      {
        label: 'word-dict-loading',
        state: initial('word'),
        event: { type: 'word-dict-loading', word: 'went', displayWord: 'went.' },
        busy: true,
        streaming: false,
      },
      {
        label: 'word-dict-ready',
        state: wordLoading,
        event: {
          type: 'word-dict-ready',
          result: wordResultFixture(),
          dictionaryResult: dictionaryResultFixture('hit'),
          retryable: false,
          retryScope: 'ai',
        },
        busy: true,
        streaming: false,
      },
      {
        label: 'word-ai-pending',
        state: wordReady,
        event: { type: 'word-ai-pending', result: wordResultFixture() },
        busy: true,
        streaming: false,
      },
      {
        label: 'word-complete',
        state: wordReady,
        event: { type: 'word-complete', result: wordResultFixture() },
        busy: false,
        streaming: false,
      },
      {
        label: 'word-error',
        state: wordLoading,
        event: { type: 'word-error', error: errorFixture() },
        busy: false,
        streaming: false,
      },
      {
        label: 'sentence-connecting',
        state: initial('sentence'),
        event: { type: 'sentence-connecting' },
        busy: true,
        streaming: false,
      },
      {
        label: 'sentence-delta',
        state: connectingState(),
        event: { type: 'sentence-delta', text: '你' },
        busy: true,
        streaming: true,
      },
      {
        label: 'sentence-complete',
        state: connectingState(),
        event: { type: 'sentence-complete', text: '你好' },
        busy: false,
        streaming: false,
      },
      {
        label: 'sentence-error',
        state: connectingState(),
        event: {
          type: 'sentence-error',
          text: '',
          error: errorFixture({
            stage: 'stream',
            code: 'ai-stream-unavailable',
            messageKey: 'error-ai-stream-unavailable',
            retryScope: 'sentence',
          }),
          partial: false,
        },
        busy: false,
        streaming: false,
      },
      {
        label: 'cancelled',
        state: streaming,
        event: { type: 'cancelled' },
        busy: false,
        streaming: false,
      },
    ]

    for (const row of rows) {
      const next = reducer.reduce(row.state, row.event)
      expect(next.busy, `${row.label} busy`).toBe(row.busy)
      expect(next.streaming, `${row.label} streaming`).toBe(row.streaming)
    }
  })
})

describe('不可变与注记去重', () => {
  it('reduce 返回新对象且不修改旧状态', () => {
    const state = dictLoadingState()
    const snapshot = JSON.parse(JSON.stringify(state))
    Object.freeze(state)
    Object.freeze(state.notes)
    const next = reducer.reduce(state, {
      type: 'word-dict-ready',
      result: wordResultFixture(),
      dictionaryResult: dictionaryResultFixture('hit'),
      retryable: false,
      retryScope: 'ai',
    })
    expect(next).not.toBe(state)
    expect(state).toEqual(snapshot)
    expect(next.notes).not.toBe(state.notes)
    expect(state.notes).toEqual([])
  })

  it('相同词典注记只保留一条', () => {
    const dictionaryResult = dictionaryResultFixture('stale-cache')
    const result = wordResultFixture({
      dictionaryStatus: 'stale-cache',
      dictionaryNote: 'note-dictionary-stale',
    })
    const ready = reducer.reduce(dictLoadingState(), {
      type: 'word-dict-ready',
      result,
      dictionaryResult,
      retryable: false,
      retryScope: 'ai',
    })
    expect(ready.notes).toEqual([{ key: 'note-dictionary-stale' }])

    const pending = reducer.reduce(ready, { type: 'word-ai-pending', result })
    expect(pending.notes).toEqual([{ key: 'note-dictionary-stale' }])

    const complete = reducer.reduce(ready, { type: 'word-complete', result })
    expect(complete.notes).toEqual([{ key: 'note-dictionary-stale' }])
  })

  it('word-complete 清除词典阶段的暂定注记', () => {
    const dictionaryResult = dictionaryResultFixture('stale-cache')
    const stageResult = wordResultFixture({
      dictionaryStatus: 'stale-cache',
      dictionaryNote: 'note-dictionary-stale',
    })
    const ready = reducer.reduce(dictLoadingState(), {
      type: 'word-dict-ready',
      result: stageResult,
      dictionaryResult,
      retryable: false,
      retryScope: 'ai',
    })
    expect(ready.notes).toEqual([{ key: 'note-dictionary-stale' }])

    const finalResult = wordResultFixture({ dictionaryStatus: 'stale-cache' })
    const complete = reducer.reduce(ready, { type: 'word-complete', result: finalResult })
    expect(complete.notes).toEqual([])
  })

  it('每次 reduce 都产生新的 notes 数组', () => {
    const state = connectingState()
    const next = reducer.reduce(state, { type: 'sentence-delta', text: '你' })
    expect(next).not.toBe(state)
    expect(next.notes).not.toBe(state.notes)
  })
})
