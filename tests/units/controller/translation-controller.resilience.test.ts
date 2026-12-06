import { describe, expect, it } from 'vitest'
import { StreamFailure, createError, cancelledError } from '../../../src/foundation/errors'
import {
  createHarness,
  flush,
  makeContext,
  makeDictionaryResult,
  makeError,
  makeWordResult,
} from './fakes'

describe('translation controller 陈旧回调与收敛', () => {
  it('重试后旧 pipeline 的事件、完成与失败都被丢弃', async () => {
    const harness = createHarness()
    const context = makeContext()

    harness.controller.translate(context)
    await flush()
    const card = harness.cardViews.cards[0]
    const first = harness.word.calls[0]

    first.events.emit({
      type: 'word-error',
      dictionaryResult: makeDictionaryResult(),
      error: makeError({ retryScope: 'ai' }),
    })
    harness.controller.retry()
    await flush()
    const updatesAfterReset = card.updates.length
    const second = harness.word.calls[1]

    first.events.emit({ type: 'word-complete', result: makeWordResult() })
    first.events.emit({
      type: 'word-error',
      error: makeError({ retryScope: 'dictionary+ai' }),
    })
    first.resolve()
    await flush()

    expect(card.updates).toHaveLength(updatesAfterReset)
    expect(harness.cardViews.cards).toHaveLength(1)

    second.events.emit({ type: 'word-complete', result: makeWordResult() })
    expect(card.updates.at(-1)?.phase).toBe('word-complete')
  })

  it('pipeline 正常返回但没有终态事件时收敛为不可重试错误，不永久 busy', async () => {
    const harness = createHarness()
    const context = makeContext()

    harness.controller.translate(context)
    await flush()
    const call = harness.word.calls[0]
    const dictionary = makeDictionaryResult()
    call.events.emit({
      type: 'word-dict-ready',
      result: makeWordResult(),
      dictionaryResult: dictionary,
      retryable: false,
      retryScope: 'none',
    })
    call.events.emit({ type: 'word-ai-pending', result: makeWordResult() })
    call.resolve()
    await flush()

    const card = harness.cardViews.cards[0]
    const state = card.updates.at(-1)
    expect(state?.busy).toBe(false)
    expect(state?.phase).toBe('word-ai-error')
    expect(state?.error).toMatchObject({
      code: 'unknown',
      messageKey: 'error-unknown',
      retryable: false,
      retryScope: 'none',
    })
    expect(state?.canRetry).toBe(false)
    expect(harness.controller.isInFlight(context.identity)).toBe(false)

    harness.controller.retry()
    await flush()
    expect(harness.word.calls).toHaveLength(1)
  })

  it('句子 pipeline 正常返回但只有部分 delta 时保留文本并收敛错误', async () => {
    const harness = createHarness()
    const context = makeContext({ kind: 'sentence' })

    harness.controller.translate(context)
    await flush()
    const call = harness.sentence.calls[0]
    call.events.emit({ type: 'sentence-connecting' })
    call.events.emit({ type: 'sentence-delta', text: '半截译文' })
    call.resolve()
    await flush()

    const state = harness.cardViews.cards[0].updates.at(-1)
    expect(state).toMatchObject({
      phase: 'sentence-error-partial',
      translation: '半截译文',
      busy: false,
      error: {
        code: 'unknown',
        retryable: false,
        retryScope: 'none',
      },
    })
    expect(harness.controller.isInFlight(context.identity)).toBe(false)
  })

  it('pipeline 抛未知异常按不可重试错误处理，并保留句子已显示文本', async () => {
    const harness = createHarness()
    const context = makeContext({ kind: 'sentence' })

    harness.controller.translate(context)
    await flush()
    const call = harness.sentence.calls[0]
    call.events.emit({ type: 'sentence-connecting' })
    call.events.emit({ type: 'sentence-delta', text: '部分输出' })
    call.reject(new Error('boom'))

    await flush()

    const card = harness.cardViews.cards[0]
    expect(card.updates.at(-1)).toMatchObject({
      phase: 'sentence-error-partial',
      translation: '部分输出',
      error: {
        stage: 'ai',
        code: 'unknown',
        messageKey: 'error-unknown',
        retryable: false,
        retryScope: 'none',
      },
      canRetry: false,
    })
    expect(harness.sentence.calls).toHaveLength(1)
    expect(harness.controller.isInFlight(context.identity)).toBe(false)
  })

  it('StreamFailure 的 partialText 被保留并可重试', async () => {
    const harness = createHarness()
    const context = makeContext({ kind: 'sentence' })

    harness.controller.translate(context)
    await flush()
    const call = harness.sentence.calls[0]
    const app = createError({
      stage: 'ai',
      code: 'ai-network',
      messageKey: 'error-ai-network',
      retryable: true,
      retryScope: 'sentence',
    }).app
    call.reject(new StreamFailure(app, '已显示的部分'))

    await flush()

    const card = harness.cardViews.cards[0]
    expect(card.updates.at(-1)).toMatchObject({
      phase: 'sentence-error-partial',
      translation: '已显示的部分',
      error: {
        code: 'ai-network',
        messageKey: 'error-ai-network',
        retryable: true,
        retryScope: 'sentence',
      },
      canRetry: true,
    })
    expect(harness.controller.isInFlight(context.identity)).toBe(false)

    harness.controller.retry()
    await flush()
    expect(harness.sentence.calls).toHaveLength(2)
    expect(card.updates.at(-1)?.translation).toBe('')
  })

  it('pipeline 已发出终态后抛错不会重复渲染错误', async () => {
    const harness = createHarness()
    const context = makeContext()

    harness.controller.translate(context)
    await flush()
    const card = harness.cardViews.cards[0]
    const call = harness.word.calls[0]
    call.events.emit({ type: 'word-complete', result: makeWordResult() })
    const updatesAfterComplete = card.updates.length

    call.reject(new Error('late failure'))
    await flush()

    expect(card.updates).toHaveLength(updatesAfterComplete)
    expect(card.updates.at(-1)?.phase).toBe('word-complete')
    expect(harness.controller.isInFlight(context.identity)).toBe(false)
  })

  it('pipeline 取消异常不显示错误，只清除 busy', async () => {
    const harness = createHarness()
    const context = makeContext()

    harness.controller.translate(context)
    await flush()
    const card = harness.cardViews.cards[0]
    const call = harness.word.calls[0]
    call.events.emit({ type: 'word-dict-loading', word: 'went', displayWord: 'went' })
    const updatesBefore = card.updates.length

    call.reject(cancelledError())
    await flush()

    expect(card.updates).toHaveLength(updatesBefore + 1)
    expect(card.updates.at(-1)?.error).toBeUndefined()
    expect(card.updates.at(-1)?.busy).toBe(false)
    expect(harness.controller.isInFlight(context.identity)).toBe(false)
  })

  it('pipeline 同步抛错也收敛为不可重试错误', async () => {
    const harness = createHarness()
    harness.word.run = () => {
      throw new Error('sync boom')
    }

    harness.controller.translate(makeContext())
    await flush()

    const state = harness.cardViews.cards[0].updates.at(-1)
    expect(state?.error).toMatchObject({
      code: 'unknown',
      retryable: false,
    })
    expect(state?.busy).toBe(false)
    expect(harness.controller.hasActiveCard()).toBe(true)
  })

  it('设置快照结构无效时按设置读取失败处理', async () => {
    const harness = createHarness()
    harness.settings.current = {} as never

    harness.controller.translate(makeContext())
    await flush()

    expect(harness.cardViews.cards[0].updates.at(-1)?.error).toMatchObject({
      stage: 'settings',
    })
    expect(harness.word.calls).toHaveLength(0)
  })
})

describe('translation controller 日志隐私', () => {
  it('日志不包含选区文本、Prompt、AI 输出或 Key', async () => {
    const selectionText = 'SENSITIVE-SELECTION-TEXT'
    const apiKey = 'sk-sensitive-api-key'
    const prompt = 'SENSITIVE-PROMPT-TEMPLATE'
    const aiOutput = 'SENSITIVE-AI-OUTPUT'

    const harness = createHarness({ key: apiKey })
    harness.settings.current = {
      ...harness.settings.current,
      dictionaryPrompt: prompt,
      plainPrompt: prompt,
    }

    harness.controller.translate(makeContext({
      kind: 'sentence',
      text: selectionText,
      trimmed: selectionText,
    }))
    await flush()
    const call = harness.sentence.calls[0]
    call.events.emit({ type: 'sentence-connecting' })
    call.events.emit({ type: 'sentence-delta', text: aiOutput })
    call.events.emit({
      type: 'sentence-error',
      text: aiOutput,
      error: makeError({ retryScope: 'sentence' }),
      partial: true,
    })
    harness.controller.retry()
    await flush()
    harness.sentence.calls[1]?.events.emit({ type: 'sentence-complete', text: aiOutput })
    harness.controller.close('test')

    const serialized = harness.logger.serialize()
    expect(serialized).not.toContain(selectionText)
    expect(serialized).not.toContain(apiKey)
    expect(serialized).not.toContain(prompt)
    expect(serialized).not.toContain(aiOutput)
    expect(harness.logger.entries.length).toBeGreaterThan(0)
  })
})
