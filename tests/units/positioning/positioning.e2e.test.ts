import { describe, expect, it } from 'vitest'
import { createPositioning } from '../../../src/units/positioning'
import {
  createReaderDoc,
  rect,
  selectText,
  standardReaderHtml,
  stubRangeRects,
} from '../../helpers/reader-dom'

/** 读取并替换选区弹窗矩形，模拟阅读器中已完成布局的弹窗。 */
function stubPopupRect(
  doc: Document,
  value: { left: number, top: number, right: number, bottom: number },
): void {
  const popup = doc.querySelector('.selection-popup')
  if (!popup) throw new Error('selection popup not found')
  const popupRect = { ...value, width: value.right - value.left, height: value.bottom - value.top }
  Object.defineProperty(popup, 'getBoundingClientRect', {
    configurable: true,
    value: () => popupRect,
  })
}

describe('定位单元级 e2e', () => {
  it('多行选区在弹窗下方定位且不覆盖弹窗', () => {
    const { doc } = createReaderDoc(
      standardReaderHtml('The team went home after the match and celebrated together.'),
    )
    const needle = 'went home after the match'
    const range = selectText(doc, needle)
    stubRangeRects(range, [
      rect(120, 100, 420, 118),
      rect(120, 118, 360, 136),
    ])
    stubPopupRect(doc, { left: 100, top: 144, right: 460, bottom: 196 })

    const positioning = createPositioning()
    const anchor = positioning.resolveAnchor({
      doc,
      selection: { text: needle, trimmed: needle },
      range,
    })
    expect(anchor).toEqual({
      left: 120,
      top: 100,
      right: 420,
      bottom: 136,
      width: 300,
      height: 36,
    })
    if (!anchor) throw new Error('anchor not resolved')

    const popup = doc.querySelector('.selection-popup')
    if (!popup) throw new Error('selection popup not found')
    const viewport = { width: 800, height: 600 }
    const position = positioning.compute({
      anchor,
      popup: popup.getBoundingClientRect(),
      viewport,
      card: { width: 360, height: 0 },
    })

    // 锚点 ∪ 弹窗 bottom = 196，默认下方 top = 204，高度 240，仍在视口内。
    expect(position).toEqual({ left: 100, top: 204, maxHeight: 360 })
    expect(position.top).toBeGreaterThanOrEqual(196)
    expect(position.top).toBeGreaterThanOrEqual(12)
    expect(position.left).toBeGreaterThanOrEqual(12)
    expect(position.left + 360).toBeLessThanOrEqual(viewport.width - 12)
    expect(position.top + position.maxHeight).toBeLessThanOrEqual(viewport.height - 12)
  })

  it('选区靠下时翻到上方且不覆盖弹窗', () => {
    const { doc } = createReaderDoc(
      standardReaderHtml('The team went home after the match and celebrated together.'),
    )
    const needle = 'went home after the match'
    const range = selectText(doc, needle)
    stubRangeRects(range, [
      rect(120, 400, 420, 418),
      rect(120, 418, 360, 436),
    ])
    stubPopupRect(doc, { left: 100, top: 444, right: 460, bottom: 496 })

    const positioning = createPositioning()
    const anchor = positioning.resolveAnchor({
      doc,
      selection: { text: needle, trimmed: needle },
      range,
    })
    if (!anchor) throw new Error('anchor not resolved')

    const popup = doc.querySelector('.selection-popup')
    if (!popup) throw new Error('selection popup not found')
    const viewport = { width: 800, height: 600 }
    const position = positioning.compute({
      anchor,
      popup: popup.getBoundingClientRect(),
      viewport,
      card: { width: 360, height: 0 },
    })

    // 并集 top = 400，下方放不下后翻到 400 - 240 - 8 = 152。
    expect(position.top).toBe(152)
    expect(position.maxHeight).toBe(360)
    // 卡片（默认高度 240）整体位于锚点与弹窗上方。
    expect(position.top + 240).toBeLessThanOrEqual(400)
    expect(position.top + position.maxHeight).toBeLessThanOrEqual(viewport.height - 12)
  })
})
