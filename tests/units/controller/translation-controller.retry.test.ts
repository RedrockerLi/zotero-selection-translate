import { describe, expect, it } from 'vitest'
import {
  createHarness,
  flush,
  makeContext,
  makeDictionaryResult,
  makeError,
  makeSettings,
  makeWordResult,
} from './fakes'

describe('translation controller 重试矩阵', () => {
  it('词典成功、AI 失败：只重跑 AI，复用词典结果并重新读取设置/凭据', async () => {
    const harness = createHarness()
    const context = makeContext()
    const dictionary = makeDictionaryResult()

    harness.controller.translate(context)
    await flush()
    const card = harness.cardViews.cards[0]
    const first = harness.word.calls[0]

    first.events.emit({
      type: 'word-dict-ready',
      result: makeWordResult(),
      dictionaryResult: dictionary,
      retryable: false,
      retryScope: 'none',
    })
    first.events.emit({
      type: 'word-dict-loading',
      word: 'went',
      displayWord: 'went',
    })
    first.events.emit({
      type: 'word-error',
      result: makeWordResult(),
      dictionaryResult: dictionary,
      error: makeError({ retryScope: 'ai' }),
    })

    expect(card.updates.at(-1)?.phase).toBe('word-ai-error')
    expect(card.updates.at(-1)?.canRetry).toBe(true)
    expect(harness.controller.isInFlight(context.identity)).toBe(false)
    expect(harness.settings.snapshotCalls).toBe(1)
    expect(harness.credentials.getCalls).toEqual(['ai'])

    harness.settings.current = makeSettings({ ai: { model: 'gpt-retry' } })
    harness.credentials.key = 'retry-key'

    card.callbacks.onRetry()

    // 旧请求立即失效，卡片重置为初始态但保留同一卡片。
    expect(first.signal.aborted).toBe(true)
    expect(card.updates.at(-1)?.translation).toBe('')
    expect(card.updates.at(-1)?.phase).toBe('word-dict-loading')
    expect(harness.settings.snapshotCalls).toBe(2)
    expect(harness.cardViews.cards).toHaveLength(1)
    expect(card.destroyed).toBe(0)

    await flush()

    expect(harness.word.calls).toHaveLength(2)
    const retryCall = harness.word.calls[1]
    expect(retryCall.input.dictionaryResult).toBe(dictionary)
    expect(retryCall.input.settings.ai.model).toBe('gpt-retry')
    expect(retryCall.input.aiConfig.model).toBe('gpt-retry')
    expect(retryCall.input.aiConfig.apiKey).toBe('retry-key')
    expect(harness.credentials.getCalls).toEqual(['ai', 'ai'])
    expect(card.positions).toHaveLength(1)
    expect(harness.controller.isInFlight(context.identity)).toBe(true)

    retryCall.events.emit({ type: 'word-complete', result: makeWordResult() })
    retryCall.resolve()
    await flush()

    // 成功清除重试状态：再次 retry 不产生请求。
    harness.controller.retry()
    await flush()
    expect(harness.word.calls).toHaveLength(2)
  })

  it('词典 + AI 失败：重试不传 dictionaryResult，重新查词典', async () => {
    const harness = createHarness()
    const context = makeContext()
    const dictionary = makeDictionaryResult({
      status: 'timeout',
      available: false,
      retryable: true,
      source: 'none',
    })

    harness.controller.translate(context)
    await flush()
    const call = harness.word.calls[0]

    call.events.emit({
      type: 'word-dict-ready',
      result: makeWordResult({ dictionaryStatus: 'timeout', usedDictionary: false }),
      dictionaryResult: dictionary,
      retryable: true,
      retryScope: 'dictionary+ai',
    })
    call.events.emit({
      type: 'word-error',
      dictionaryResult: dictionary,
      error: makeError({ retryScope: 'dictionary+ai' }),
    })

    harness.controller.retry()
    expect(call.signal.aborted).toBe(true)
    await flush()

    expect(harness.word.calls).toHaveLength(2)
    expect(harness.word.calls[1].input.dictionaryResult).toBeUndefined()
    expect('dictionaryResult' in harness.word.calls[1].input).toBe(false)
  })

  it('句子部分失败：重试从初始态开始，不拼接旧译文', async () => {
    const harness = createHarness()
    const context = makeContext({ kind: 'sentence' })

    harness.controller.translate(context)
    await flush()
    const card = harness.cardViews.cards[0]
    const first = harness.sentence.calls[0]

    first.events.emit({ type: 'sentence-connecting' })
    first.events.emit({ type: 'sentence-delta', text: '旧译文' })
    first.events.emit({
      type: 'sentence-error',
      text: '旧译文',
      error: makeError({ retryScope: 'sentence' }),
      partial: true,
    })

    expect(card.updates.at(-1)).toMatchObject({
      phase: 'sentence-error-partial',
      translation: '旧译文',
      canRetry: true,
    })
    expect(harness.settings.snapshotCalls).toBe(1)
    expect(harness.credentials.getCalls).toEqual(['ai'])

    harness.settings.current = makeSettings({ ai: { model: 'gpt-retry' } })
    harness.credentials.key = 'retry-key'
    harness.controller.retry()

    expect(first.signal.aborted).toBe(true)
    expect(card.updates.at(-1)).toMatchObject({
      phase: 'sentence-connecting',
      translation: '',
    })
    await flush()

    expect(harness.sentence.calls).toHaveLength(2)
    expect(harness.cardViews.cards).toHaveLength(1)
    expect(card.destroyed).toBe(0)
    expect(card.positions).toHaveLength(1)
    const retryCall = harness.sentence.calls[1]
    expect(retryCall.input.settings.ai.model).toBe('gpt-retry')
    expect(retryCall.input.aiConfig.apiKey).toBe('retry-key')
    expect(harness.settings.snapshotCalls).toBe(2)
    expect(harness.credentials.getCalls).toEqual(['ai', 'ai'])

    retryCall.events.emit({ type: 'sentence-connecting' })
    retryCall.events.emit({ type: 'sentence-delta', text: '新译文' })
    expect(card.updates.at(-1)?.translation).toBe('新译文')
    retryCall.events.emit({ type: 'sentence-complete', text: '新译文' })
    expect(card.updates.at(-1)?.translation).toBe('新译文')
  })

  it('重试重新执行同语种门禁，命中后不再发请求', async () => {
    const harness = createHarness()
    const context = makeContext()

    harness.controller.translate(context)
    await flush()
    const call = harness.word.calls[0]
    call.events.emit({
      type: 'word-error',
      error: makeError({ retryScope: 'ai' }),
    })

    harness.settings.current = makeSettings({ targetLanguage: 'en' })
    harness.language.same = true
    harness.controller.retry()
    await flush()

    expect(harness.language.calls).toEqual([
      { text: 'went', branch: 'word', target: 'zh-Hans' },
      { text: 'went', branch: 'word', target: 'en' },
    ])
    const card = harness.cardViews.cards[0]
    expect(card.updates.at(-1)?.phase).toBe('same-language')
    expect(harness.word.calls).toHaveLength(1)
    // 同语种先于凭据读取。
    expect(harness.credentials.getCalls).toEqual(['ai'])
  })

  it('重试时 AI 变为未配置：显示配置卡片且不发起请求', async () => {
    const harness = createHarness()
    const context = makeContext()

    harness.controller.translate(context)
    await flush()
    const call = harness.word.calls[0]
    call.events.emit({
      type: 'word-error',
      error: makeError({ retryScope: 'ai' }),
    })

    harness.credentials.key = null
    harness.controller.retry()
    await flush()

    const card = harness.cardViews.cards[0]
    expect(card.updates.at(-1)?.phase).toBe('word-gate-no-ai')
    expect(card.updates.at(-1)?.canOpenSettings).toBe(true)
    expect(harness.word.calls).toHaveLength(1)
    expect(harness.credentials.getCalls).toEqual(['ai', 'ai'])
  })

  it('重试时设置读取失败：显示 settings 错误卡片，不误报 AI 未配置', async () => {
    const harness = createHarness()
    const context = makeContext()

    harness.controller.translate(context)
    await flush()
    const call = harness.word.calls[0]
    call.events.emit({
      type: 'word-error',
      error: makeError({ retryScope: 'ai' }),
    })

    harness.settings.throwOnSnapshot = true
    harness.controller.retry()
    await flush()

    const card = harness.cardViews.cards[0]
    expect(card.updates.at(-1)?.phase).not.toBe('word-gate-no-ai')
    expect(card.updates.at(-1)?.error).toMatchObject({
      stage: 'settings',
      messageKey: 'error-settings-invalid',
      retryable: false,
    })
    expect(harness.word.calls).toHaveLength(1)
    expect(harness.settings.snapshotCalls).toBe(2)
  })

  it('重试时凭据读取失败：显示 credential 错误卡片，不发起请求', async () => {
    const harness = createHarness()
    const context = makeContext()

    harness.controller.translate(context)
    await flush()
    const call = harness.word.calls[0]
    call.events.emit({
      type: 'word-error',
      error: makeError({ retryScope: 'ai' }),
    })

    harness.credentials.getError = new Error('backend unavailable')
    harness.controller.retry()
    await flush()

    const card = harness.cardViews.cards[0]
    expect(card.updates.at(-1)?.error).toMatchObject({
      stage: 'credentials',
      messageKey: 'error-credential-unavailable',
      retryable: false,
    })
    expect(harness.word.calls).toHaveLength(1)
    expect(harness.credentials.getCalls).toEqual(['ai', 'ai'])
  })

  it('不可重试错误、成功完成或没有终态错误时 retry 不产生请求', async () => {
    const harness = createHarness()
    const context = makeContext()

    // 没有活动卡片。
    harness.controller.retry()

    harness.controller.translate(context)
    await flush()
    const call = harness.word.calls[0]

    // 在途且没有重试计划。
    harness.controller.retry()
    expect(harness.word.calls).toHaveLength(1)

    call.events.emit({
      type: 'word-error',
      error: makeError({ retryable: false, retryScope: 'none' }),
    })
    expect(harness.cardViews.cards[0].updates.at(-1)?.canRetry).toBe(false)
    harness.controller.retry()
    await flush()
    expect(harness.word.calls).toHaveLength(1)

    // 成功清除重试状态。
    const secondHarness = createHarness()
    secondHarness.controller.translate(makeContext())
    await flush()
    const secondCall = secondHarness.word.calls[0]
    secondCall.events.emit({ type: 'word-complete', result: makeWordResult() })
    secondCall.resolve()
    await flush()
    secondHarness.controller.retry()
    await flush()
    expect(secondHarness.word.calls).toHaveLength(1)
  })

  it('取消错误不会建立重试计划', async () => {
    const harness = createHarness()
    const context = makeContext()

    harness.controller.translate(context)
    await flush()
    const call = harness.word.calls[0]
    call.events.emit({
      type: 'word-error',
      error: makeError({ cancelled: true, retryable: true, retryScope: 'ai' }),
    })

    expect(harness.cardViews.cards[0].updates.at(-1)?.canRetry).toBe(false)
    harness.controller.retry()
    await flush()
    expect(harness.word.calls).toHaveLength(1)
  })
})
