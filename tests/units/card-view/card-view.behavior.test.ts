import { describe, expect, it, vi } from 'vitest'
import {
  action,
  bodyElement,
  role,
  sentenceState,
  setScrollMetrics,
  setupCard,
  wordState,
} from './helpers'

function keyboardEvent(
  harness: ReturnType<typeof setupCard>,
  key: string,
): KeyboardEvent {
  const view = harness.doc.defaultView
  if (!view) throw new Error('missing window')
  const ctor = (view as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent
  return new ctor('keydown', { key, bubbles: true, cancelable: true })
}

describe('streaming and accessibility', () => {
  it('流式更新复用同一个 translation 节点与文本节点并保留 aria-live', () => {
    const h = setupCard()
    h.card.update(sentenceState({
      phase: 'sentence-streaming',
      translation: 'Hello',
      statusKey: 'card-status-translating',
      streaming: true,
      busy: true,
    }))

    const translation = role(h.card, 'translation')
    const textNode = translation.firstChild
    expect(translation.getAttribute('aria-live')).toBe('polite')

    h.card.update(sentenceState({
      phase: 'sentence-streaming',
      translation: 'Hello world',
      statusKey: 'card-status-translating',
      streaming: true,
      busy: true,
    }))

    expect(role(h.card, 'translation')).toBe(translation)
    expect(role(h.card, 'translation').firstChild).toBe(textNode)
    expect(role(h.card, 'translation').textContent).toBe('Hello world')
    expect(role(h.card, 'translation').getAttribute('aria-live')).toBe('polite')
  })

  it('流式更新不抢焦点、不破坏译文文本节点上的选区', () => {
    const h = setupCard()
    h.card.update(sentenceState({
      phase: 'sentence-streaming',
      translation: 'Hello',
      streaming: true,
      busy: true,
    }))

    const body = bodyElement(h.card)
    body.focus()
    expect(h.doc.activeElement).toBe(body)

    const translation = role(h.card, 'translation')
    const textNode = translation.firstChild as Text
    const range = h.doc.createRange()
    range.setStart(textNode, 1)
    range.setEnd(textNode, 4)
    const selection = h.doc.getSelection()
    expect(selection).not.toBeNull()
    selection!.removeAllRanges()
    selection!.addRange(range)

    h.card.update(sentenceState({
      phase: 'sentence-streaming',
      translation: 'Hello world',
      streaming: true,
      busy: true,
    }))

    expect(h.doc.activeElement).toBe(body)
    expect(selection!.rangeCount).toBe(1)
    expect(selection!.getRangeAt(0).startContainer).toBe(textNode)
    expect(selection!.getRangeAt(0).endContainer).toBe(textNode)
    expect(selection!.getRangeAt(0).startOffset).toBe(1)
    expect(selection!.getRangeAt(0).endOffset).toBe(4)
  })

  it('状态未变化时复用状态节点，只有文案变化才重渲染', () => {
    const h = setupCard()
    h.card.update(sentenceState({
      phase: 'sentence-streaming',
      translation: 'a',
      statusKey: 'card-status-translating',
      streaming: true,
    }))
    const statusNode = role(h.card, 'status')

    h.card.update(sentenceState({
      phase: 'sentence-streaming',
      translation: 'ab',
      statusKey: 'card-status-translating',
      streaming: true,
    }))
    expect(role(h.card, 'status')).toBe(statusNode)

    h.card.update(sentenceState({
      phase: 'sentence-error-partial',
      translation: 'ab',
      statusKey: 'note-interrupted',
      error: {
        stage: 'ai',
        code: 'ai-network',
        retryable: true,
        retryScope: 'sentence',
        messageKey: 'error-ai-network',
      },
      canRetry: true,
    }))
    expect(role(h.card, 'status').textContent).toBe('note-interrupted')
  })

  it('滚动容器可获得键盘焦点并可通过方向键/翻页键滚动', () => {
    const h = setupCard()
    const body = bodyElement(h.card)
    expect(body.getAttribute('tabindex')).toBe('0')
    body.focus()
    expect(h.doc.activeElement).toBe(body)

    setScrollMetrics(body, { clientHeight: 100, scrollHeight: 400, scrollTop: 0 })

    const down = keyboardEvent(h, 'ArrowDown')
    body.dispatchEvent(down)
    expect(body.scrollTop).toBe(40)
    expect(down.defaultPrevented).toBe(true)

    body.dispatchEvent(keyboardEvent(h, 'PageDown'))
    expect(body.scrollTop).toBe(130)

    body.dispatchEvent(keyboardEvent(h, 'End'))
    expect(body.scrollTop).toBe(300)

    body.dispatchEvent(keyboardEvent(h, 'Home'))
    expect(body.scrollTop).toBe(0)

    const up = keyboardEvent(h, 'ArrowUp')
    body.dispatchEvent(up)
    expect(body.scrollTop).toBe(0)
    expect(up.defaultPrevented).toBe(true)
  })

  it('滚动键以外的按键不被卡片吞掉，Esc 仍可冒泡给阅读器', () => {
    const h = setupCard()
    const body = bodyElement(h.card)
    setScrollMetrics(body, { clientHeight: 100, scrollHeight: 400, scrollTop: 0 })

    const docKeydown = vi.fn()
    h.doc.addEventListener('keydown', docKeydown)

    const escape = keyboardEvent(h, 'Escape')
    body.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(false)
    expect(docKeydown).toHaveBeenCalledTimes(1)

    const enter = keyboardEvent(h, 'Enter')
    body.dispatchEvent(enter)
    expect(enter.defaultPrevented).toBe(false)
  })
})

describe('auto scroll', () => {
  it('用户位于底部时更新后停在浏览器实际可滚动上限', () => {
    const h = setupCard()
    const body = bodyElement(h.card)
    // scrollHeight - clientHeight = 300；实现不得把 scrollTop 设为 400。
    setScrollMetrics(body, { clientHeight: 100, scrollHeight: 400, scrollTop: 300 })

    h.card.update(sentenceState({
      phase: 'sentence-streaming',
      translation: 'Hello',
      streaming: true,
    }))
    expect(body.scrollTop).toBe(300)

    h.card.update(sentenceState({
      phase: 'sentence-streaming',
      translation: 'Hello world',
      streaming: true,
    }))
    expect(body.scrollTop).toBe(300)
  })

  it('用户接近底部时继续跟随', () => {
    const h = setupCard()
    const body = bodyElement(h.card)
    setScrollMetrics(body, { clientHeight: 100, scrollHeight: 400, scrollTop: 280 })

    h.card.update(sentenceState({
      phase: 'sentence-streaming',
      translation: 'Hello',
      streaming: true,
    }))
    expect(body.scrollTop).toBe(300)
  })

  it('用户已手动上滚时不强制跳回底部', () => {
    const h = setupCard()
    const body = bodyElement(h.card)
    setScrollMetrics(body, { clientHeight: 100, scrollHeight: 400, scrollTop: 0 })

    h.card.update(sentenceState({
      phase: 'sentence-streaming',
      translation: 'Hello',
      streaming: true,
    }))
    expect(body.scrollTop).toBe(0)

    h.card.update(sentenceState({
      phase: 'sentence-streaming',
      translation: 'Hello world',
      streaming: true,
    }))
    expect(body.scrollTop).toBe(0)
  })

  it('译文未变化时不触发滚动', () => {
    const h = setupCard()
    const body = bodyElement(h.card)
    setScrollMetrics(body, { clientHeight: 100, scrollHeight: 400, scrollTop: 290 })

    const state = sentenceState({
      phase: 'sentence-streaming',
      translation: 'Hello',
      streaming: true,
    })
    h.card.update(state)
    body.scrollTop = 290 // 模拟用户从底部略微上滚
    h.card.update(state)
    expect(body.scrollTop).toBe(290)
  })

  it('单词卡片更新不影响滚动位置', () => {
    const h = setupCard()
    const body = bodyElement(h.card)
    setScrollMetrics(body, { clientHeight: 100, scrollHeight: 400, scrollTop: 0 })
    h.card.update(wordState({ phase: 'word-ai-pending', titleText: 'go', busy: true }))
    expect(body.scrollTop).toBe(0)
  })
})

describe('lifecycle', () => {
  it('measure 返回卡片实际矩形尺寸', () => {
    const h = setupCard()
    const root = h.card.getElement()
    Object.defineProperty(root, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        width: 320,
        height: 210,
        left: 10,
        top: 20,
        right: 330,
        bottom: 230,
        x: 10,
        y: 20,
        toJSON: () => ({}),
      }),
    })

    expect(h.card.measure()).toEqual({ width: 320, height: 210 })
  })

  it('setPosition 写入 left/top/maxHeight 并夹紧负高度', () => {
    const h = setupCard()
    const root = h.card.getElement()
    h.card.setPosition({ left: 12.5, top: 30, maxHeight: 240 })
    expect(root.style.left).toBe('12.5px')
    expect(root.style.top).toBe('30px')
    expect(root.style.maxHeight).toBe('240px')

    h.card.setPosition({ left: 12, top: 12, maxHeight: -5 })
    expect(root.style.maxHeight).toBe('0px')
  })

  it('contains 识别卡片自身及后代', () => {
    const h = setupCard()
    const root = h.card.getElement()
    const title = role(h.card, 'title')
    expect(h.card.contains(root)).toBe(true)
    expect(h.card.contains(title)).toBe(true)
    expect(h.card.contains(h.doc.body)).toBe(false)
    expect(h.card.contains(h.doc.createTextNode('x'))).toBe(false)
  })

  it('destroy 移除节点、停止更新且可重复调用', () => {
    const h = setupCard()
    h.card.update(sentenceState({
      phase: 'sentence-streaming',
      translation: 'one',
      streaming: true,
    }))
    const root = h.card.getElement()
    const translation = role(h.card, 'translation')

    h.card.destroy()
    expect(h.doc.body.contains(root)).toBe(false)
    expect(h.card.contains(translation)).toBe(false)
    expect(h.card.measure()).toEqual({ width: 0, height: 0 })
    expect(() => h.card.destroy()).not.toThrow()

    h.card.update(sentenceState({
      phase: 'sentence-streaming',
      translation: 'two',
      streaming: true,
    }))
    expect(translation.textContent).toBe('one')
    expect(root.getAttribute('data-ztr-phase')).toBe('sentence-streaming')

    h.card.mount()
    expect(h.doc.body.contains(root)).toBe(false)
    expect(h.card.getElement()).toBe(root)
  })

  it('每个阅读器文档只注入一次样式，销毁后不重复注入', () => {
    const first = setupCard()
    const second = setupCard()
    expect(first.doc.querySelectorAll('style[data-ztr-card-style]')).toHaveLength(1)
    expect(second.doc.querySelectorAll('style[data-ztr-card-style]')).toHaveLength(1)

    first.card.destroy()
    const third = setupCard()
    expect(third.doc.querySelectorAll('style[data-ztr-card-style]')).toHaveLength(1)
  })

  it('操作按钮可聚焦（Tab 可达）', () => {
    const h = setupCard()
    h.card.update(wordState({
      phase: 'word-ai-error',
      titleText: 'go',
      meaningInContext: '去',
      ipa: 'wɛnt',
      audioUrl: 'https://audio.test/went.mp3',
      error: {
        stage: 'ai',
        code: 'ai-network',
        retryable: true,
        retryScope: 'ai',
        messageKey: 'error-ai-network',
      },
      canRetry: true,
    }))

    for (const element of [
      action(h.card, 'close'),
      action(h.card, 'pronounce'),
      action(h.card, 'retry'),
    ]) {
      expect(element.hidden).toBe(false)
      element.focus()
      expect(h.doc.activeElement).toBe(element)
    }
  })
})
