import { describe, expect, it } from 'vitest'
import {
  createHarness,
  createNestedReaderFixture,
  createPopupAppend,
  fireDocumentEvent,
  fireEscape,
  firePointerDown,
  fireScroll,
  fireWindowEvent,
  flushMicrotasks,
  makePopupEvent,
  rect,
  selectText,
  standardViewerHtml,
  stubFrameRect,
} from './test-helpers'

describe('reader button injection', () => {
  it('同步追加可聚焦的翻译按钮并快照选区', async () => {
    const h = createHarness()
    const { button, range } = h.deltas.render({
      needle: 'went',
      text: 'went',
      rects: [rect(10, 20, 110, 40)],
    })

    expect(button).not.toBeNull()
    expect(h.append.sections().some(section => section.contains(button!))).toBe(true)
    expect(button!.className).toBe('toolbar-button wide-button')
    expect(button!.textContent).toBe('Translate')
    expect(button!.getAttribute('aria-label')).toBe('Translate')
    expect(button!.getAttribute('data-ztr-translate')).not.toBeNull()
    expect(button!.dataset.ztrSelection).toBeTruthy()
    expect(button!.type).toBe('button')
    expect(button!.tabIndex).toBeGreaterThanOrEqual(0)
    expect(button!.getAttribute('data-tabstop')).toBe('1')

    // The append must already have completed when the handler returns.
    h.append.finish()

    // Moving the live selection must not change what the captured button uses.
    selectText(h.selectionDoc, 'home')
    h.deltas.click(button!)
    await flushMicrotasks()

    expect(h.controller.state.translations).toHaveLength(1)
    const context = h.controller.state.translations[0]
    expect(context.selection.text).toBe('went')
    expect(context.selection.trimmed).toBe('went')
    // The Range belongs to the nested viewer document, so it is not exposed on
    // TranslationContext (which describes the popup document).
    expect(context.range).toBeUndefined()
    expect(range.toString()).toBe('went')
    expect(context.selection.rect).toEqual(rect(10, 20, 110, 40))
    expect(context.selection.readOnly).toBe(false)
  })

  it('空白与纯标点选区不追加按钮', () => {
    for (const text of ['', '   ', '...', '—!?', '《》，。']) {
      const h = createHarness()
      h.deltas.render({ needle: 'went', text })
      expect(h.deltas.buttons()).toHaveLength(0)
    }
  })

  it('没有 DOM Selection 时仍按 annotation 文本追加按钮', () => {
    const h = createHarness()
    const event = makePopupEvent(h.doc, h.append, { text: 'went' })
    h.integration.handleRenderTextSelectionPopup(event)
    expect(h.deltas.buttons()).toHaveLength(1)
    expect(h.logger.events.some(entry => entry.event === 'reader.popup-skipped')).toBe(false)
  })

  it('PDF 选区位于嵌套 viewer iframe 时捕获 Range 并平移锚点', async () => {
    const h = createHarness()
    expect(h.viewer).not.toBeNull()
    stubFrameRect(h.viewer!.frame, rect(24, 41, 124, 141))

    const { button } = h.deltas.render({
      needle: 'went',
      text: 'went',
      rects: [rect(10, 20, 110, 40)],
    })
    expect(button).not.toBeNull()
    expect(h.doc.getSelection()?.rangeCount ?? 0).toBe(0)
    expect(h.selectionDoc.getSelection()?.toString()).toBe('went')

    h.deltas.click(button!)
    await flushMicrotasks()

    const context = h.controller.state.translations[0]
    expect(context.selection.rect).toEqual(rect(34, 61, 134, 81))
    expect(context.range).toBeUndefined()
    expect(h.context.calls).toHaveLength(1)
    expect(h.context.calls[0].doc).toBe(h.selectionDoc)
    expect(h.context.calls[0].range.toString()).toBe('went')
    expect(h.context.calls[0].range.startContainer.ownerDocument).toBe(h.selectionDoc)
  })

  it('多个 view 都有残留选区时优先弹窗所属 view 的 iframe', async () => {
    const h = createHarness()

    // A decoy viewer with a stale selection earlier in DOM order. The popup
    // belongs to the primary React view, so the primary viewer must win.
    const decoy = h.doc.createElement('iframe')
    h.doc.body.prepend(decoy)
    const decoyDoc = decoy.contentDocument!
    decoyDoc.open()
    decoyDoc.write(standardViewerHtml('Decoy passage went away.'))
    decoyDoc.close()
    selectText(decoyDoc, 'Decoy')

    const { button } = h.deltas.render({ needle: 'went', text: 'went' })
    h.deltas.click(button!)
    await flushMicrotasks()

    expect(h.context.calls[0].range.toString()).toBe('went')
    expect(h.context.calls[0].range.startContainer.ownerDocument).toBe(h.selectionDoc)
    expect(decoyDoc.getSelection()?.toString()).toBe('Decoy')
  })

  it('同文档选区（快照/内嵌内容）仍可捕获 Range', async () => {
    const h = createHarness({ sameDoc: true })
    const { button } = h.deltas.render({
      needle: 'went',
      text: 'went',
      rects: [rect(10, 20, 110, 40)],
    })
    expect(button).not.toBeNull()

    h.deltas.click(button!)
    await flushMicrotasks()

    const context = h.controller.state.translations[0]
    expect(context.selection.rect).toEqual(rect(10, 20, 110, 40))
    expect(context.range?.startContainer.ownerDocument).toBe(h.doc)
    expect(h.context.calls[0].doc).toBe(h.doc)
  })

  it('无 DOM Selection 时锚点回退到选区弹窗矩形', async () => {
    const h = createHarness()
    const popup = h.doc.querySelector('.selection-popup')!
    const popupRect = rect(40, 50, 240, 90)
    Object.defineProperty(popup, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ ...popupRect, x: popupRect.left, y: popupRect.top, toJSON: () => popupRect }),
    })

    const event = makePopupEvent(h.doc, h.append, { text: 'went' })
    h.integration.handleRenderTextSelectionPopup(event)
    h.deltas.click(h.deltas.lastButton())
    await flushMicrotasks()

    const context = h.controller.state.translations[0]
    expect(context.selection.rect).toEqual(popupRect)
    expect(context.range).toBeUndefined()
    expect(h.context.calls).toHaveLength(0)
  })

  it('只读阅读器不追加按钮', () => {
    const readers = [
      { _isReadOnly: () => true },
      { _state: { readOnly: true } },
      { readOnly: true },
    ]
    for (const reader of readers) {
      const h = createHarness()
      h.deltas.render({ needle: 'went', text: 'went', reader })
      expect(h.deltas.buttons()).toHaveLength(0)
    }

    const h = createHarness()
    h.deltas.render({ needle: 'went', text: 'went', reader: { _isReadOnly: () => false } })
    expect(h.deltas.buttons()).toHaveLength(1)
  })

  it('reader 克隆后的按钮仍可通过事件委托点击', async () => {
    const h = createHarness({ cloneNodes: true })
    const { button } = h.deltas.render({ needle: 'went', text: 'went' })

    expect(button).not.toBeNull()
    expect(button!.isConnected).toBe(true)
    h.deltas.click(button!)
    await flushMicrotasks()

    expect(h.controller.state.translations).toHaveLength(1)
    expect(h.controller.state.translations[0].selection.text).toBe('went')
  })
})

describe('translation context', () => {
  it('构造完整 TranslationContext 并调用 controller.translate', async () => {
    const h = createHarness({
      settings: { targetLanguage: 'ja' },
      aiKey: 'sk-secret',
    })
    const reader = { instance: 'reader-a' }
    const position = { pageIndex: 2, rects: [[1, 2, 3, 4]] }
    const { button } = h.deltas.render({
      needle: 'went',
      text: 'went',
      position,
      pageLabel: '7',
      reader,
      rects: [rect(5, 6, 25, 26)],
    })

    h.deltas.click(button!)
    await flushMicrotasks()

    expect(h.controller.state.translations).toHaveLength(1)
    const context = h.controller.state.translations[0]
    expect(context.selection).toEqual({
      text: 'went',
      trimmed: 'went',
      readOnly: false,
      rect: rect(5, 6, 25, 26),
      pageLabel: '7',
      position,
    })
    expect(context.identity).toEqual({
      text: 'went',
      positionKey: JSON.stringify(position),
      pageLabel: '7',
    })
    expect(context.classification).toEqual({
      kind: 'word',
      text: 'went',
      word: 'went',
      displayWord: 'went',
    })
    expect(context.context.sentence).toBe('The team went home after the match.')
    expect(context.settings.targetLanguage).toBe('ja')
    expect(context.aiConfigured).toBe(true)
    expect(context.aiKey).toBe('sk-secret')
    expect(context.doc).toBe(h.doc)
    expect(context.range).toBeUndefined()
    expect(context.reader).toBe(reader)
    expect(context.anchor).toEqual(rect(100, 80, 220, 100))

    expect(h.analyzer.translatableCalls).toEqual(['went'])
    expect(h.analyzer.analyzeCalls).toEqual(['went'])
    expect(h.context.calls).toHaveLength(1)
    expect(h.context.calls[0].doc).toBe(h.selectionDoc)
    expect(h.context.calls[0].word).toBe('went')
    expect(h.positioning.resolveCalls).toHaveLength(1)
    expect(h.positioning.resolveCalls[0].doc).toBe(h.doc)
    expect(h.settings.snapshotCalls).toBe(1)
    expect(h.credentials.getCalls).toEqual(['ai'])
  })

  it('句子分支不提取单词上下文', async () => {
    const h = createHarness()
    const { button } = h.deltas.render({
      needle: 'team went home',
      text: 'team went home',
    })

    h.deltas.click(button!)
    await flushMicrotasks()

    const context = h.controller.state.translations[0]
    expect(context.classification.kind).toBe('sentence')
    expect(context.context).toEqual({ sentence: null })
    expect(h.context.calls).toHaveLength(0)
  })

  it('上下文提取抛错时软回退 sentence=null', async () => {
    const h = createHarness()
    h.context.setImplementation(() => {
      throw new Error('extraction failed')
    })
    const { button } = h.deltas.render({ needle: 'went', text: 'went' })

    h.deltas.click(button!)
    await flushMicrotasks()

    const context = h.controller.state.translations[0]
    expect(context.classification.kind).toBe('word')
    expect(context.context).toEqual({ sentence: null })
    expect(h.logger.events.some(entry => entry.event === 'reader.context-extraction-failed'))
      .toBe(true)
  })

  it('凭据读取失败时以未配置继续，且日志不含选区或 Key', async () => {
    const h = createHarness({ failAi: true, aiKey: 'should-not-appear' })
    const { button } = h.deltas.render({ needle: 'went', text: 'went' })

    h.deltas.click(button!)
    await flushMicrotasks()

    const context = h.controller.state.translations[0]
    expect(context.aiConfigured).toBe(false)
    expect(context.aiKey).toBeNull()
    expect(h.logger.events.some(entry => entry.event === 'reader.credentials-read-failed'))
      .toBe(true)
    const logged = JSON.stringify(h.logger.events)
    expect(logged).not.toContain('went')
    expect(logged).not.toContain('should-not-appear')
  })

  it('设置快照失败时不打开卡片', async () => {
    const h = createHarness()
    h.settings.failSnapshot = true
    const { button } = h.deltas.render({ needle: 'went', text: 'went' })

    h.deltas.click(button!)
    await flushMicrotasks()

    expect(h.controller.state.translations).toHaveLength(0)
    expect(h.logger.events.some(entry => entry.event === 'reader.settings-read-failed'))
      .toBe(true)
  })
})

describe('deduplication and retranslation', () => {
  it('同一 identity 在途时忽略重复点击', async () => {
    const h = createHarness()
    const { button } = h.deltas.render({ needle: 'went', text: 'went' })
    h.controller.state.inFlight = identity => identity.text === 'went'

    h.deltas.click(button!)
    await flushMicrotasks()

    expect(h.controller.state.translations).toHaveLength(0)
    expect(button!.getAttribute('aria-busy')).toBe('true')
  })

  it('同一 identity 的卡片已完成时再次点击关闭旧卡并重新翻译', async () => {
    const h = createHarness()
    const { button } = h.deltas.render({ needle: 'went', text: 'went' })
    h.deltas.click(button!)
    await flushMicrotasks()
    expect(h.controller.state.translations).toHaveLength(1)
    expect(h.controller.state.active).toBe(true)

    h.deltas.click(button!)
    await flushMicrotasks()

    expect(h.controller.state.closes).toContain('retranslate')
    expect(h.controller.state.translations).toHaveLength(2)
    expect(h.controller.state.active).toBe(true)
  })

  it('构建上下文期间重复点击只产生一个请求', async () => {
    const h = createHarness({ deferAi: true })
    const { button } = h.deltas.render({ needle: 'went', text: 'went' })

    h.deltas.click(button!)
    expect(button!.disabled).toBe(true)
    h.deltas.click(button!)
    h.credentials.resolveAi('test-ai-key')
    await flushMicrotasks()

    expect(h.controller.state.translations).toHaveLength(1)
    expect(h.credentials.getCalls).toEqual(['ai'])
  })

  it('新 identity 的选区关闭旧卡片', async () => {
    const h = createHarness()
    const first = h.deltas.render({ needle: 'went', text: 'went' })
    h.deltas.click(first.button!)
    await flushMicrotasks()
    expect(h.controller.state.active).toBe(true)

    const second = h.deltas.render({ needle: 'home', text: 'home' })
    expect(h.controller.state.closes).toContain('new-selection')
    expect(h.controller.state.active).toBe(false)

    h.deltas.click(second.button!)
    await flushMicrotasks()

    expect(h.controller.state.translations).toHaveLength(2)
    expect(h.controller.state.translations[1].identity.text).toBe('home')
  })

  it('不可翻译的新选区也关闭旧卡片，但不追加按钮', async () => {
    const h = createHarness()
    const first = h.deltas.render({ needle: 'went', text: 'went' })
    h.deltas.click(first.button!)
    await flushMicrotasks()
    expect(h.controller.state.active).toBe(true)

    const sectionsBefore = h.append.sections().length
    h.deltas.render({ needle: 'home', text: '...' })
    expect(h.controller.state.closes).toContain('new-selection')
    expect(h.controller.state.active).toBe(false)
    expect(h.append.sections()).toHaveLength(sectionsBefore)
  })

  it('同一 identity 的弹窗重渲染不关闭已打开的卡片', async () => {
    const h = createHarness()
    const first = h.deltas.render({ needle: 'went', text: 'went' })
    h.deltas.click(first.button!)
    await flushMicrotasks()

    const closesBefore = h.controller.state.closes.length
    h.deltas.render({ needle: 'went', text: 'went' })
    expect(h.controller.state.closes).toHaveLength(closesBefore)
    expect(h.controller.state.active).toBe(true)
  })
})

describe('card closing conditions', () => {
  function activate(h: ReturnType<typeof createHarness>): HTMLButtonElement {
    const { button } = h.deltas.render({ needle: 'went', text: 'went' })
    return button!
  }

  it('卡片外 pointerdown、Esc、外部滚动、resize、tab/page 事件关闭卡片', async () => {
    const h = createHarness()
    const button = activate(h)
    h.deltas.click(button)
    await flushMicrotasks()
    expect(h.controller.state.active).toBe(true)

    const card = h.doc.createElement('div')
    const inner = h.doc.createElement('span')
    card.append(inner)
    h.doc.body.append(card)
    h.controller.state.cardNode = card

    firePointerDown(inner)
    firePointerDown(button)
    expect(h.controller.state.closes).toHaveLength(0)

    firePointerDown(h.selectionDoc.querySelector('.textLayer p')!)
    expect(h.controller.state.closes).toEqual(['outside-click'])

    h.controller.state.active = true
    const escape = fireEscape(h.doc)
    expect(escape.defaultPrevented).toBe(true)
    expect(h.controller.state.closes).toContain('escape')

    h.controller.state.active = true
    fireScroll(h.selectionDoc.querySelector('.textLayer')!)
    expect(h.controller.state.closes).toContain('scroll')

    h.controller.state.active = true
    fireScroll(inner)
    expect(h.controller.state.closes.filter(reason => reason === 'scroll')).toHaveLength(1)

    h.controller.state.active = true
    fireWindowEvent(h.doc, 'resize')
    expect(h.controller.state.closes).toContain('resize')

    h.controller.state.active = true
    fireDocumentEvent(h.doc, 'visibilitychange')
    expect(h.controller.state.closes).toContain('visibility-change')

    h.controller.state.active = true
    fireWindowEvent(h.doc, 'pagehide')
    expect(h.controller.state.closes).toContain('pagehide')
  })

  it('卡片内部滚动不关闭卡片', async () => {
    const h = createHarness()
    const button = activate(h)
    h.deltas.click(button)
    await flushMicrotasks()

    const card = h.doc.createElement('div')
    const scroller = h.doc.createElement('div')
    card.append(scroller)
    h.doc.body.append(card)
    h.controller.state.cardNode = card

    fireScroll(scroller)
    expect(h.controller.state.closes).toHaveLength(0)
    expect(h.controller.state.active).toBe(true)
  })
})

describe('lifecycle and multiple readers', () => {
  it('start 幂等注册，stop 幂等解绑并移除全部监听', async () => {
    const h = createHarness()
    h.integration.start()
    h.integration.start()
    expect(h.facade.listeners).toHaveLength(1)
    expect(h.facade.listeners[0].type).toBe('renderTextSelectionPopup')

    const { button } = h.deltas.render({ needle: 'went', text: 'went' })
    h.deltas.click(button!)
    await flushMicrotasks()
    expect(h.controller.state.translations).toHaveLength(1)
    expect(h.controller.state.active).toBe(true)

    h.integration.stop()
    expect(h.facade.listeners).toHaveLength(0)
    expect(h.controller.state.active).toBe(false)
    expect(h.controller.state.closes).toContain('shutdown')

    const closesAfterStop = h.controller.state.closes.length
    h.deltas.click(button!)
    await flushMicrotasks()
    expect(h.controller.state.translations).toHaveLength(1)

    firePointerDown(h.doc.body)
    fireEscape(h.doc)
    fireScroll(h.selectionDoc.querySelector('.textLayer')!)
    fireWindowEvent(h.doc, 'resize')
    fireDocumentEvent(h.doc, 'visibilitychange')
    expect(h.controller.state.closes).toHaveLength(closesAfterStop)

    h.integration.stop()
    h.integration.start()
    expect(h.facade.listeners).toHaveLength(1)
    h.integration.stop()
  })

  it('多个阅读器 tab 共享监听且全局只有一张卡片', async () => {
    const h = createHarness()
    h.integration.start()

    const first = h.deltas.render({ needle: 'went', text: 'went' })
    h.deltas.click(first.button!)
    await flushMicrotasks()
    expect(h.controller.state.translations).toHaveLength(1)
    expect(h.controller.state.active).toBe(true)

    const secondFixture = createNestedReaderFixture('Another passage went away.')
    const secondAppend = createPopupAppend(secondFixture.doc)
    const secondRange = selectText(secondFixture.viewer!.doc, 'passage')
    expect(secondRange.toString()).toBe('passage')
    h.integration.handleRenderTextSelectionPopup(
      makePopupEvent(secondFixture.doc, secondAppend, { text: 'passage' }),
    )
    const secondButton = secondFixture.doc.querySelector<HTMLButtonElement>(
      '[data-ztr-translate]',
    )!
    expect(secondButton).not.toBeNull()
    expect(h.controller.state.closes).toContain('new-selection')
    expect(h.controller.state.active).toBe(false)

    secondButton.click()
    await flushMicrotasks()

    expect(h.controller.state.translations).toHaveLength(2)
    expect(h.controller.state.translations[1].identity.text).toBe('passage')
    expect(h.controller.state.active).toBe(true)
    expect(h.facade.listeners).toHaveLength(1)

    // Returning to the first tab closes the second card and opens one card.
    h.deltas.click(first.button!)
    await flushMicrotasks()
    expect(h.controller.state.translations).toHaveLength(3)
    expect(h.controller.state.translations[2].identity.text).toBe('went')
    expect(h.controller.state.closes.filter(reason => reason === 'new-selection')).toHaveLength(2)
    expect(h.deltas.buttons()).toHaveLength(1)
    expect(secondFixture.doc.querySelectorAll('[data-ztr-translate]')).toHaveLength(1)
  })
})
