import { describe, expect, it } from 'vitest'
import {
  createFakeDocument,
  createHarness,
  flush,
  makeContext,
  makeDictionaryResult,
  makeSettings,
  makeWordResult,
  rect,
} from './fakes'

describe('translation controller 触发与门禁', () => {
  it('empty 分类或没有文档时不创建卡片、不发起请求', async () => {
    const harness = createHarness()

    harness.controller.translate(makeContext({ kind: 'empty' }))
    harness.controller.translate(makeContext({ doc: null }))
    await flush()

    expect(harness.cardViews.cards).toHaveLength(0)
    expect(harness.word.calls).toHaveLength(0)
    expect(harness.sentence.calls).toHaveLength(0)
    expect(harness.controller.hasActiveCard()).toBe(false)
  })

  it('range 所属文档可作为 doc 的回退', async () => {
    const harness = createHarness()
    harness.language.same = true
    const doc = createFakeDocument()
    const range = {
      startContainer: { ownerDocument: doc },
    } as unknown as Range
    const context = makeContext({ doc: null, range })

    harness.controller.translate(context)
    await flush()

    expect(harness.cardViews.cards).toHaveLength(1)
    expect(harness.cardViews.cards[0].doc).toBe(doc)
  })

  it('单词同语种优先于 AI 配置与凭据读取，显示 same-language 卡片', async () => {
    const harness = createHarness({ key: null })
    harness.language.same = true
    const context = makeContext({ settings: harness.settings.current })

    harness.controller.translate(context)
    await flush()

    expect(harness.language.calls).toEqual([{
      text: 'went',
      branch: 'word',
      target: 'zh-Hans',
    }])
    expect(harness.cardViews.cards).toHaveLength(1)
    const card = harness.cardViews.cards[0]
    expect(card.updates[card.updates.length - 1]?.phase).toBe('same-language')
    expect(card.updates[card.updates.length - 1]?.translation).toBe('')
    expect(harness.credentials.getCalls).toEqual([])
    expect(harness.word.calls).toHaveLength(0)
    expect(harness.sentence.calls).toHaveLength(0)
    expect(harness.controller.isInFlight(context.identity)).toBe(false)
  })

  it('句子同语种同样不发网络请求', async () => {
    const harness = createHarness()
    harness.language.sameByBranch = { sentence: true }
    const context = makeContext({ kind: 'sentence', settings: harness.settings.current })

    harness.controller.translate(context)
    await flush()

    expect(harness.language.calls).toEqual([{
      text: 'The team went home after the match.',
      branch: 'sentence',
      target: 'zh-Hans',
    }])
    expect(harness.cardViews.cards[0].updates.at(-1)?.phase).toBe('same-language')
    expect(harness.credentials.getCalls).toEqual([])
    expect(harness.sentence.calls).toHaveLength(0)
  })

  it.each([
    ['baseUrl 为空', makeSettings({ ai: { baseUrl: '' } }), 'ai-secret'],
    ['model 为空白', makeSettings({ ai: { model: '   ' } }), 'ai-secret'],
    ['Key 缺失', makeSettings(), null],
    ['Key 为空白', makeSettings(), '   '],
  ])('AI 未配置（%s）显示配置卡片，不查词典也不发 AI', async (_label, settings, key) => {
    const harness = createHarness({ settings, key })
    const context = makeContext({ settings })

    harness.controller.translate(context)
    await flush()

    expect(harness.cardViews.cards).toHaveLength(1)
    const card = harness.cardViews.cards[0]
    const state = card.updates[card.updates.length - 1]
    expect(state?.phase).toBe('word-gate-no-ai')
    expect(state?.canOpenSettings).toBe(true)
    expect(harness.word.calls).toHaveLength(0)
    expect(harness.sentence.calls).toHaveLength(0)
    expect(harness.controller.isInFlight(context.identity)).toBe(false)

    card.callbacks.onOpenSettings()
    expect(harness.openedSettings).toEqual(['settings'])
  })

  it('句子分支的 AI 配置门禁使用同一 gate 状态且不回显原文', async () => {
    const harness = createHarness({ key: null })
    const context = makeContext({ kind: 'sentence', settings: harness.settings.current })

    harness.controller.translate(context)
    await flush()

    const card = harness.cardViews.cards[0]
    const state = card.updates[card.updates.length - 1]
    expect(state?.branch).toBe('sentence')
    expect(state?.phase).toBe('word-gate-no-ai')
    expect(state?.translation).toBe('')
    expect(harness.reducer.reduceEvents.some(event => event.type === 'sentence-connecting'))
      .toBe(false)
    expect(harness.sentence.calls).toHaveLength(0)
  })

  it('设置读取失败显示 settings 错误卡片，而不是 AI 未配置', async () => {
    const harness = createHarness()
    harness.settings.throwOnSnapshot = true
    const context = makeContext()

    harness.controller.translate(context)
    await flush()

    const card = harness.cardViews.cards[0]
    const state = card.updates[card.updates.length - 1]
    expect(state?.phase).not.toBe('word-gate-no-ai')
    expect(state?.error).toMatchObject({
      stage: 'settings',
      code: 'settings-invalid',
      messageKey: 'error-settings-invalid',
      retryable: false,
    })
    expect(harness.word.calls).toHaveLength(0)
    expect(harness.controller.hasActiveCard()).toBe(true)
    expect(harness.controller.isInFlight(context.identity)).toBe(false)
  })

  it('凭据读取失败显示 credential 错误卡片，而不是 AI 未配置', async () => {
    const harness = createHarness()
    harness.credentials.getError = new Error('backend unavailable')
    const context = makeContext()

    harness.controller.translate(context)
    await flush()

    const card = harness.cardViews.cards[0]
    const state = card.updates[card.updates.length - 1]
    expect(state?.phase).not.toBe('word-gate-no-ai')
    expect(state?.error).toMatchObject({
      stage: 'credentials',
      code: 'credential-unavailable',
      messageKey: 'error-credential-unavailable',
      retryable: false,
    })
    expect(harness.credentials.getCalls).toEqual(['ai'])
    expect(harness.word.calls).toHaveLength(0)
    expect(harness.controller.isInFlight(context.identity)).toBe(false)
  })

  it('句子分支设置/凭据读取失败使用 sentence 错误卡片', async () => {
    const settingsHarness = createHarness()
    settingsHarness.settings.throwOnSnapshot = true
    settingsHarness.controller.translate(makeContext({ kind: 'sentence' }))
    await flush()
    expect(settingsHarness.cardViews.cards[0].updates.at(-1)).toMatchObject({
      phase: 'sentence-error-empty',
      error: { stage: 'settings' },
    })
    expect(settingsHarness.sentence.calls).toHaveLength(0)

    const credentialsHarness = createHarness()
    credentialsHarness.credentials.getError = new Error('backend unavailable')
    credentialsHarness.controller.translate(makeContext({ kind: 'sentence' }))
    await flush()
    expect(credentialsHarness.cardViews.cards[0].updates.at(-1)).toMatchObject({
      phase: 'sentence-error-empty',
      error: { stage: 'credentials' },
    })
    expect(credentialsHarness.sentence.calls).toHaveLength(0)
  })

  it('语言检测异常按未知处理并继续请求', async () => {
    const harness = createHarness()
    harness.language.throwOnCheck = true
    const context = makeContext()

    harness.controller.translate(context)
    await flush()

    expect(harness.word.calls).toHaveLength(1)
    expect(harness.cardViews.cards[0].updates.at(-1)?.phase).toBe('word-dict-loading')
  })
})

describe('translation controller 卡片生命周期', () => {
  it('单词完整事件流经 reducer 更新同一张卡片，终态后不在途但卡片保留', async () => {
    const harness = createHarness()
    const context = makeContext()
    const dictionary = makeDictionaryResult()

    harness.controller.translate(context)
    await flush()

    expect(harness.reducer.initialCalls).toEqual(['word'])
    expect(harness.cardViews.cards).toHaveLength(1)
    const card = harness.cardViews.cards[0]
    expect(card.mounted).toBe(1)
    expect(card.updates).toHaveLength(1)
    expect(card.updates[0]?.phase).toBe('word-dict-loading')
    expect(harness.positioning.computeCalls).toHaveLength(1)

    expect(harness.word.calls).toHaveLength(1)
    const call = harness.word.calls[0]
    expect(call.input.selection).toBe(context.selection)
    expect(call.input.classification).toBe(context.classification)
    expect(call.input.context).toBe(context.context)
    expect(call.input.settings).toBe(harness.settings.current)
    expect(call.input.dictionaryResult).toBeUndefined()
    expect(call.input.aiConfig).toEqual({
      protocol: 'openai-chat',
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-test',
      apiKey: 'ai-secret',
    })

    call.events.emit({ type: 'word-dict-loading', word: 'went', displayWord: 'went' })
    call.events.emit({
      type: 'word-dict-ready',
      result: makeWordResult(),
      dictionaryResult: dictionary,
      retryable: false,
      retryScope: 'none',
    })
    call.events.emit({ type: 'word-ai-pending', result: makeWordResult() })
    call.events.emit({
      type: 'word-complete',
      result: makeWordResult({ meaningInContext: '去；前往' }),
    })

    expect(harness.reducer.reduceEvents.map(event => event.type)).toEqual([
      'word-dict-loading',
      'word-dict-ready',
      'word-ai-pending',
      'word-complete',
    ])
    expect(card.updates.map(state => state.phase)).toEqual([
      'word-dict-loading',
      'word-dict-loading',
      'word-ai-pending',
      'word-ai-pending',
      'word-complete',
    ])
    expect(card.updates.at(-1)?.meaningInContext).toBe('去；前往')
    expect(harness.controller.isInFlight(context.identity)).toBe(false)
    expect(harness.controller.hasActiveCard()).toBe(true)
    expect(harness.positioning.computeCalls).toHaveLength(1)

    call.resolve()
    await flush()
    expect(card.updates).toHaveLength(5)
    expect(harness.controller.hasActiveCard()).toBe(true)
  })

  it('句子流式事件逐段渲染，完成后去首尾空白', async () => {
    const harness = createHarness()
    const context = makeContext({ kind: 'sentence' })

    harness.controller.translate(context)
    await flush()

    const card = harness.cardViews.cards[0]
    const call = harness.sentence.calls[0]
    expect(call.input.settings).toBe(harness.settings.current)
    expect(call.input.aiConfig.apiKey).toBe('ai-secret')
    expect('dictionaryResult' in call.input).toBe(false)

    call.events.emit({ type: 'sentence-connecting' })
    call.events.emit({ type: 'sentence-delta', text: '第一段' })
    call.events.emit({ type: 'sentence-delta', text: '第二段' })
    expect(card.updates.at(-1)?.translation).toBe('第一段第二段')
    expect(harness.controller.isInFlight(context.identity)).toBe(true)

    call.events.emit({ type: 'sentence-complete', text: '  第一段第二段  ' })
    expect(card.updates.at(-1)?.translation).toBe('第一段第二段')
    expect(card.updates.at(-1)?.phase).toBe('sentence-complete')
    expect(harness.controller.isInFlight(context.identity)).toBe(false)

    call.resolve()
    await flush()
    expect(harness.cardViews.cards).toHaveLength(1)
  })

  it('同一 identity 在途时忽略重复点击（凭据读取期间同样生效）', async () => {
    const harness = createHarness({ manualCredentials: true })
    const context = makeContext()

    harness.controller.translate(context)
    expect(harness.credentials.pendingCount()).toBe(1)
    expect(harness.controller.isInFlight(context.identity)).toBe(true)

    harness.controller.translate(context)
    harness.controller.translate(context)
    expect(harness.credentials.getCalls).toEqual(['ai'])
    expect(harness.cardViews.cards).toHaveLength(1)

    harness.credentials.resolvePending('ai-secret')
    await flush()
    expect(harness.word.calls).toHaveLength(1)

    harness.controller.translate(context)
    expect(harness.word.calls).toHaveLength(1)
    expect(harness.cardViews.cards).toHaveLength(1)
  })

  it('已完成卡片再次点击同一选区会关闭旧卡片并全新翻译', async () => {
    const harness = createHarness()
    const context = makeContext()

    harness.controller.translate(context)
    await flush()
    const firstCard = harness.cardViews.cards[0]
    const firstCall = harness.word.calls[0]
    firstCall.events.emit({ type: 'word-complete', result: makeWordResult() })
    firstCall.resolve()
    await flush()
    expect(harness.controller.isInFlight(context.identity)).toBe(false)

    harness.controller.translate(context)
    await flush()

    expect(firstCard.destroyed).toBe(1)
    expect(firstCall.signal.aborted).toBe(true)
    expect(harness.cardViews.cards).toHaveLength(2)
    expect(harness.cardViews.cards[1].mounted).toBe(1)
    expect(harness.word.calls).toHaveLength(2)
    expect(harness.controller.isInFlight(context.identity)).toBe(true)
  })

  it('新 identity 关闭旧卡片、取消旧请求，陈旧事件不再更新旧 DOM', async () => {
    const harness = createHarness()
    const first = makeContext()
    harness.controller.translate(first)
    await flush()
    const firstCard = harness.cardViews.cards[0]
    const firstCall = harness.word.calls[0]
    const firstUpdates = firstCard.updates.length

    const second = makeContext({ identity: { positionKey: 'pos-other' } })
    harness.controller.translate(second)
    await flush()

    expect(firstCall.signal.aborted).toBe(true)
    expect(firstCard.destroyed).toBe(1)
    expect(harness.audio.stopCount).toBe(1)
    expect(harness.cardViews.cards).toHaveLength(2)
    expect(harness.word.calls).toHaveLength(2)
    expect(harness.controller.hasActiveCard()).toBe(true)

    firstCall.events.emit({ type: 'word-complete', result: makeWordResult() })
    firstCall.resolve()
    await flush()
    expect(firstCard.updates).toHaveLength(firstUpdates)

    const secondCard = harness.cardViews.cards[1]
    const secondCall = harness.word.calls[1]
    secondCall.events.emit({ type: 'word-complete', result: makeWordResult() })
    expect(secondCard.updates.at(-1)?.phase).toBe('word-complete')
  })

  it('close 取消请求、停止音频、销毁卡片且不再产生错误更新', async () => {
    const harness = createHarness()
    const context = makeContext({ kind: 'sentence' })
    harness.controller.translate(context)
    await flush()

    const card = harness.cardViews.cards[0]
    const call = harness.sentence.calls[0]
    call.events.emit({ type: 'sentence-connecting' })
    call.events.emit({ type: 'sentence-delta', text: '部分' })
    const updatesBeforeClose = card.updates.length

    harness.controller.close('test')

    expect(call.signal.aborted).toBe(true)
    expect(card.destroyed).toBe(1)
    expect(harness.audio.stopCount).toBe(1)
    expect(harness.controller.hasActiveCard()).toBe(false)
    expect(harness.controller.isInFlight(context.identity)).toBe(false)

    call.events.emit({
      type: 'sentence-error',
      text: '部分',
      error: {
        stage: 'ai',
        code: 'ai-network',
        messageKey: 'error-ai-network',
        retryable: true,
        retryScope: 'sentence',
      },
      partial: true,
    })
    call.reject(new Error('late failure'))
    await flush()

    expect(card.updates).toHaveLength(updatesBeforeClose)
    expect(harness.controller.hasActiveCard()).toBe(false)

    harness.controller.close('again')
    expect(card.destroyed).toBe(1)
    expect(harness.audio.stopCount).toBe(1)
  })

  it('dispose 关闭活动卡片并拒绝后续操作', async () => {
    const harness = createHarness()
    harness.controller.translate(makeContext())
    await flush()
    const card = harness.cardViews.cards[0]

    harness.controller.dispose()
    harness.controller.dispose()
    harness.controller.translate(makeContext())
    harness.controller.retry()
    await flush()

    expect(card.destroyed).toBe(1)
    expect(harness.cardViews.cards).toHaveLength(1)
    expect(harness.controller.hasActiveCard()).toBe(false)
    expect(harness.controller.isInFlight(makeContext().identity)).toBe(false)
    expect(harness.audio.stopCount).toBe(1)
  })

  it('cardContains / hasActiveCard / isInFlight 反映唯一活动会话', async () => {
    const harness = createHarness()
    const context = makeContext()
    const node = {} as Node
    const other = {} as Node

    expect(harness.controller.hasActiveCard()).toBe(false)
    expect(harness.controller.cardContains(node)).toBe(false)

    harness.controller.translate(context)
    await flush()
    const card = harness.cardViews.cards[0]
    card.containsNodes.add(node)

    expect(harness.controller.hasActiveCard()).toBe(true)
    expect(harness.controller.cardContains(node)).toBe(true)
    expect(harness.controller.cardContains(other)).toBe(false)
    expect(harness.controller.isInFlight(context.identity)).toBe(true)
    expect(harness.controller.isInFlight({ text: 'went', positionKey: 'other' })).toBe(false)

    harness.word.emit(0, { type: 'word-complete', result: makeWordResult() })
    expect(harness.controller.isInFlight(context.identity)).toBe(false)
    expect(harness.controller.hasActiveCard()).toBe(true)

    harness.controller.close('test')
    expect(harness.controller.hasActiveCard()).toBe(false)
    expect(harness.controller.cardContains(node)).toBe(false)
  })
})

describe('translation controller 定位与回调', () => {
  it('使用 ctx.anchor、选区弹窗、视口与 measure 结果定位，只定位一次', async () => {
    const harness = createHarness()
    harness.language.same = true
    const anchor = rect(100, 200, 160, 220)
    const popup = rect(80, 180, 240, 260)
    const doc = createFakeDocument({ popup, width: 800, height: 600 })
    const context = makeContext({ doc, anchor })

    harness.controller.translate(context)
    await flush()

    expect(harness.positioning.computeCalls).toEqual([{
      anchor,
      popup,
      viewport: { width: 800, height: 600 },
      card: { width: 360, height: 180 },
    }])
    expect(harness.cardViews.cards[0].positions).toEqual([harness.positioning.position])
  })

  it('缺少锚点时退化为视口中心', async () => {
    const harness = createHarness()
    harness.language.same = true
    const doc = createFakeDocument({ width: 900, height: 700 })

    harness.controller.translate(makeContext({ doc }))
    await flush()

    expect(harness.positioning.computeCalls[0]).toMatchObject({
      anchor: {
        left: 450,
        top: 350,
        right: 450,
        bottom: 350,
        width: 0,
        height: 0,
      },
      popup: null,
      viewport: { width: 900, height: 700 },
    })
  })

  it('defaultView 与测量结果缺失时使用 1024×768、360×240 回退', async () => {
    const harness = createHarness()
    harness.language.same = true
    const doc = createFakeDocument({ hasView: false, withQuerySelector: false })
    const context = makeContext({ doc })
    const originalCreate = harness.cardViews.create.bind(harness.cardViews)
    harness.cardViews.create = (target, callbacks) => {
      const card = originalCreate(target, callbacks) as ReturnType<typeof originalCreate>
      ;(card as unknown as { measure: () => { width: number; height: number } }).measure =
        () => ({ width: 0, height: 0 })
      return card
    }

    harness.controller.translate(context)
    await flush()

    expect(harness.positioning.computeCalls[0]).toMatchObject({
      viewport: { width: 1024, height: 768 },
      card: { width: 360, height: 240 },
      popup: null,
    })
  })

  it('关闭、重试、打开设置与发音回调接到 controller/audio/settings', async () => {
    const harness = createHarness()
    const context = makeContext()
    harness.controller.translate(context)
    await flush()
    const card = harness.cardViews.cards[0]

    card.callbacks.onPronounce('https://audio.example/a.mp3')
    await flush()
    expect(harness.audio.plays).toEqual([{
      url: 'https://audio.example/a.mp3',
      doc: context.doc,
    }])

    harness.audio.failure = new Error('play failed')
    const updatesBeforeFailure = card.updates.length
    card.callbacks.onPronounce('https://audio.example/b.mp3')
    await flush()
    expect(card.updates).toHaveLength(updatesBeforeFailure)
    expect(harness.logger.entries.some(entry =>
      entry.level === 'warn' && entry.event === 'controller-audio-play-failed')).toBe(true)

    card.callbacks.onOpenSettings()
    expect(harness.openedSettings).toEqual(['settings'])

    card.callbacks.onRetry()
    await flush()
    expect(harness.word.calls).toHaveLength(1)

    card.callbacks.onClose()
    expect(card.destroyed).toBe(1)
    expect(harness.controller.hasActiveCard()).toBe(false)

    card.callbacks.onPronounce('https://audio.example/c.mp3')
    await flush()
    expect(harness.audio.plays).toHaveLength(2)
  })
})
