import { describe, expect, it } from 'vitest'
import { createCardStateReducer } from '../../../src/units/card-state'
import { dictionaryResultFixture, errorFixture, wordResultFixture } from './fixtures'

const reducer = createCardStateReducer()

describe('单词卡片事件序列（dict-loading → dict-ready → ai-pending → complete）', () => {
  it('逐步组装出完整单词卡片状态', () => {
    // 初始：尚未发请求。
    let state = reducer.initial('word')
    expect(state.branch).toBe('word')
    expect(state.busy).toBe(false)
    expect(state.titleKey).toBe('card-title-translate')

    // 词典查询开始。
    state = reducer.reduce(state, {
      type: 'word-dict-loading',
      word: 'went',
      displayWord: 'went.',
    })
    expect(state.phase).toBe('word-dict-loading')
    expect(state.titleText).toBe('went')
    expect(state.originalWord).toBe('went.')
    expect(state.showOriginal).toBe(true)
    expect(state.busy).toBe(true)
    expect(state.statusKey).toBe('card-status-loading')

    // 词典返回：IPA/音频/英文释义已可显示，语境义等待 AI。
    const dictionaryResult = dictionaryResultFixture('hit')
    state = reducer.reduce(state, {
      type: 'word-dict-ready',
      result: wordResultFixture({ meaningInContext: '' }),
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
    expect(state.statusKey).toBe('card-status-translating')
    expect(state.canRetry).toBe(false)
    expect(state.notes).toEqual([])

    // AI 在途：语境义开始出现。
    state = reducer.reduce(state, {
      type: 'word-ai-pending',
      result: wordResultFixture({ meaningInContext: '去；前往' }),
    })
    expect(state.phase).toBe('word-ai-pending')
    expect(state.meaningInContext).toBe('去；前往')
    expect(state.ipa).toBe('/ɡoʊ/')
    expect(state.busy).toBe(true)

    // AI 完成：完整卡片，非忙碌、无重试。
    state = reducer.reduce(state, {
      type: 'word-complete',
      result: wordResultFixture({
        meaningInContext: '去；前往',
        englishDefinition: 'to move or travel to a place',
      }),
    })
    expect(state.phase).toBe('word-complete')
    expect(state.titleText).toBe('go')
    expect(state.originalWord).toBe('went.')
    expect(state.partOfSpeech).toBe('verb')
    expect(state.ipa).toBe('/ɡoʊ/')
    expect(state.audioUrl).toBe('https://media.example/audio/go001.mp3')
    expect(state.meaningInContext).toBe('去；前往')
    expect(state.englishDefinition).toBe('to move or travel to a place')
    expect(state.notes).toEqual([])
    expect(state.error).toBeUndefined()
    expect(state.busy).toBe(false)
    expect(state.streaming).toBe(false)
    expect(state.canRetry).toBe(false)
    expect(state.canOpenSettings).toBe(false)
  })
})

describe('句子卡片流式中断序列', () => {
  it('连接 → 流式 → 中断保留部分 → 重试 → 完成', () => {
    // 初始与连接态。
    let state = reducer.initial('sentence')
    expect(state.branch).toBe('sentence')
    expect(state.translation).toBe('')
    expect(state.busy).toBe(false)

    state = reducer.reduce(state, { type: 'sentence-connecting' })
    expect(state.phase).toBe('sentence-connecting')
    expect(state.statusKey).toBe('card-status-connecting')
    expect(state.translation).toBe('')
    expect(state.busy).toBe(true)
    expect(state.streaming).toBe(false)

    // 流式 delta 原样追加。
    state = reducer.reduce(state, { type: 'sentence-delta', text: '翻' })
    state = reducer.reduce(state, { type: 'sentence-delta', text: '译' })
    expect(state.phase).toBe('sentence-streaming')
    expect(state.translation).toBe('翻译')
    expect(state.streaming).toBe(true)
    expect(state.busy).toBe(true)
    expect(state.statusKey).toBe('card-status-translating')

    // 流式中断：保留已显示文本，标注中断，可重试。
    const streamError = errorFixture({
      stage: 'stream',
      code: 'ai-stream-unavailable',
      messageKey: 'error-ai-stream-unavailable',
      retryScope: 'sentence',
    })
    state = reducer.reduce(state, {
      type: 'sentence-error',
      text: state.translation,
      error: streamError,
      partial: true,
    })
    expect(state.phase).toBe('sentence-error-partial')
    expect(state.translation).toBe('翻译')
    expect(state.statusKey).toBe('note-interrupted')
    expect(state.error).toEqual(streamError)
    expect(state.canRetry).toBe(true)
    expect(state.busy).toBe(false)
    expect(state.streaming).toBe(false)

    // 重试：从头开始新请求，不拼接旧结果。
    state = reducer.reduce(state, { type: 'sentence-connecting' })
    expect(state.phase).toBe('sentence-connecting')
    expect(state.translation).toBe('')
    expect(state.error).toBeUndefined()
    expect(state.canRetry).toBe(false)
    expect(state.busy).toBe(true)

    state = reducer.reduce(state, { type: 'sentence-delta', text: '新译文' })
    state = reducer.reduce(state, { type: 'sentence-complete', text: ' 新译文 ' })
    expect(state.phase).toBe('sentence-complete')
    expect(state.translation).toBe('新译文')
    expect(state.statusKey).toBeUndefined()
    expect(state.error).toBeUndefined()
    expect(state.busy).toBe(false)
    expect(state.streaming).toBe(false)
    expect(state.canRetry).toBe(false)
  })
})
