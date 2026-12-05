import { describe, expect, it } from 'vitest'
import { createPositioning } from '../../../src/units/positioning'
import {
  createReaderDoc,
  rect,
  selectText,
  standardReaderHtml,
  stubRangeRects,
} from '../../helpers/reader-dom'

const positioning = createPositioning()

function readerDoc(): Document {
  return createReaderDoc(standardReaderHtml()).doc
}

describe('resolveAnchor', () => {
  it('优先使用 range.getClientRects() 的非零矩形并集', () => {
    const doc = readerDoc()
    const range = selectText(doc, 'The team went')
    stubRangeRects(range, [
      rect(100, 100, 300, 120),
      rect(100, 120, 200, 140),
      rect(400, 400, 400, 400),
    ])

    const anchor = positioning.resolveAnchor({
      doc,
      selection: {
        text: 'The team went',
        trimmed: 'The team went',
        rect: rect(1, 2, 3, 4),
      },
      range,
    })

    expect(anchor).toEqual({
      left: 100,
      top: 100,
      right: 300,
      bottom: 140,
      width: 200,
      height: 40,
    })
  })

  it('range 没有矩形时回退 selection.rect', () => {
    const doc = readerDoc()
    const range = selectText(doc, 'The team went')
    stubRangeRects(range, [])

    const anchor = positioning.resolveAnchor({
      doc,
      selection: {
        text: 'The team went',
        trimmed: 'The team went',
        rect: rect(10, 20, 30, 40),
      },
      range,
    })

    expect(anchor).toEqual({
      left: 10,
      top: 20,
      right: 30,
      bottom: 40,
      width: 20,
      height: 20,
    })
  })

  it('range 只有零尺寸矩形时继续回退 anchorPoint', () => {
    const doc = readerDoc()
    const range = selectText(doc, 'The team went')
    stubRangeRects(range, [rect(50, 50, 50, 80)])

    const anchor = positioning.resolveAnchor({
      doc,
      selection: {
        text: 'The team went',
        trimmed: 'The team went',
        anchorPoint: [120, 240],
      },
      range,
    })

    expect(anchor).toEqual({
      left: 120,
      top: 240,
      right: 120,
      bottom: 240,
      width: 0,
      height: 0,
    })
  })

  it('range 跨文档时视为无效并回退 selection.rect', () => {
    const doc = readerDoc()
    const otherDoc = readerDoc()
    const range = selectText(otherDoc, 'The team went')
    stubRangeRects(range, [rect(1, 2, 3, 4)])

    const anchor = positioning.resolveAnchor({
      doc,
      selection: {
        text: 'The team went',
        trimmed: 'The team went',
        rect: rect(10, 20, 30, 40),
      },
      range,
    })

    expect(anchor).toEqual({
      left: 10,
      top: 20,
      right: 30,
      bottom: 40,
      width: 20,
      height: 20,
    })
  })

  it('getClientRects 抛错时回退 anchorPoint', () => {
    const doc = readerDoc()
    const range = selectText(doc, 'The team went')
    Object.defineProperty(range, 'getClientRects', {
      configurable: true,
      value: () => {
        throw new Error('detached range')
      },
    })

    const anchor = positioning.resolveAnchor({
      doc,
      selection: {
        text: 'The team went',
        trimmed: 'The team went',
        anchorPoint: [8, 16],
      },
      range,
    })

    expect(anchor).toEqual({
      left: 8,
      top: 16,
      right: 8,
      bottom: 16,
      width: 0,
      height: 0,
    })
  })

  it('selection.rect 优先于 anchorPoint', () => {
    const anchor = positioning.resolveAnchor({
      doc: readerDoc(),
      selection: {
        text: 'word',
        trimmed: 'word',
        rect: rect(10, 20, 30, 40),
        anchorPoint: [100, 200],
      },
    })

    expect(anchor).toEqual({
      left: 10,
      top: 20,
      right: 30,
      bottom: 40,
      width: 20,
      height: 20,
    })
  })

  it('anchorPoint 数组转为零尺寸矩形', () => {
    const anchor = positioning.resolveAnchor({
      doc: readerDoc(),
      selection: {
        text: 'word',
        trimmed: 'word',
        anchorPoint: [120, 240],
      },
    })

    expect(anchor).toEqual({
      left: 120,
      top: 240,
      right: 120,
      bottom: 240,
      width: 0,
      height: 0,
    })
  })

  it('没有任何锚点信息时返回 null', () => {
    const anchor = positioning.resolveAnchor({
      doc: readerDoc(),
      selection: { text: 'word', trimmed: 'word' },
    })

    expect(anchor).toBeNull()
  })
})

describe('compute 垂直定位', () => {
  it('下方放得下时放在锚点下方 gap 处', () => {
    const position = positioning.compute({
      anchor: rect(100, 100, 200, 120),
      viewport: { width: 800, height: 600 },
      card: { width: 200, height: 200 },
    })

    expect(position).toEqual({ left: 50, top: 128, maxHeight: 360 })
  })

  it('下方放不下时翻到锚点上方', () => {
    const position = positioning.compute({
      anchor: rect(100, 350, 300, 400),
      viewport: { width: 800, height: 600 },
      card: { width: 360, height: 200 },
    })

    expect(position.top).toBe(142)
    expect(position.left).toBe(20)
    expect(position.maxHeight).toBe(360)
  })

  it('上下都放不下时贴顶并限制 maxHeight', () => {
    const position = positioning.compute({
      anchor: rect(100, 100, 200, 160),
      viewport: { width: 800, height: 300 },
      card: { width: 360, height: 0 },
    })

    expect(position.top).toBe(12)
    expect(position.maxHeight).toBe(180)
    expect(position.top + position.maxHeight).toBeLessThanOrEqual(300 - 12)
  })

  it('卡片测量高度超过默认最大高度时被截断', () => {
    const position = positioning.compute({
      anchor: rect(100, 100, 200, 120),
      viewport: { width: 800, height: 1000 },
      card: { width: 360, height: 2000 },
    })

    // min(60vh, 480px) = 480
    expect(position.maxHeight).toBe(480)
    expect(position.top).toBe(128)
    expect(position.top + position.maxHeight).toBeLessThanOrEqual(1000 - 12)
  })

  it('高度或宽度缺失时使用回退尺寸', () => {
    const position = positioning.compute({
      anchor: rect(0, 0, 10, 10),
      viewport: { width: 800, height: 600 },
      card: { width: 0, height: 0 },
    })

    // 宽度 360、高度 240；水平方向从 -175 夹到 12。
    expect(position.left).toBe(12)
    expect(position.top).toBe(18)
    expect(position.maxHeight).toBe(360)
  })

  it('下方刚好放下时不翻转，多 1px 则翻转', () => {
    const fits = positioning.compute({
      anchor: rect(100, 360, 200, 380),
      viewport: { width: 800, height: 600 },
      card: { width: 360, height: 200 },
    })
    // top + height = 388 + 200 = 588 = 600 - 12
    expect(fits.top).toBe(388)

    const overflows = positioning.compute({
      anchor: rect(100, 361, 200, 381),
      viewport: { width: 800, height: 600 },
      card: { width: 360, height: 200 },
    })
    // top + height = 389 + 200 = 589 > 588，翻到上方 361 - 200 - 8 = 153。
    expect(overflows.top).toBe(153)
  })

  it('上翻位置小于 12px 时贴顶', () => {
    const position = positioning.compute({
      anchor: rect(100, 219, 200, 400),
      viewport: { width: 800, height: 600 },
      card: { width: 360, height: 200 },
    })

    // 上翻位置 219 - 200 - 8 = 11 < 12
    expect(position.top).toBe(12)
    expect(position.maxHeight).toBe(360)
  })
})

describe('compute 水平定位与弹窗', () => {
  it('水平方向居中后夹在右侧边界', () => {
    const position = positioning.compute({
      anchor: rect(700, 100, 800, 120),
      viewport: { width: 800, height: 600 },
      card: { width: 360, height: 200 },
    })

    // 700 + 50 - 180 = 570，右边界 800 - 360 - 12 = 428
    expect(position.left).toBe(428)
  })

  it('水平方向夹在左侧 12px 边距', () => {
    const position = positioning.compute({
      anchor: rect(0, 100, 20, 120),
      viewport: { width: 800, height: 600 },
      card: { width: 360, height: 200 },
    })

    expect(position.left).toBe(12)
  })

  it('锚点与选区弹窗取并集，卡片从弹窗下方开始', () => {
    const anchor = rect(100, 100, 200, 150)
    const popup = rect(50, 160, 300, 220)

    const withoutPopup = positioning.compute({
      anchor,
      viewport: { width: 800, height: 600 },
      card: { width: 360, height: 200 },
    })
    expect(withoutPopup.top).toBe(158)

    const withPopup = positioning.compute({
      anchor,
      popup,
      viewport: { width: 800, height: 600 },
      card: { width: 360, height: 200 },
    })
    // 并集 bottom = 220，top = 220 + 8 = 228。
    expect(withPopup.top).toBe(228)
    expect(withPopup.top).toBeGreaterThanOrEqual(popup.bottom)
    // 并集中心 x = 50 + 250 / 2 = 175，175 - 180 = -5 → 12。
    expect(withPopup.left).toBe(12)
  })

  it('窄视口下宽度收缩且不产生负坐标', () => {
    const narrow = positioning.compute({
      anchor: rect(100, 100, 200, 120),
      viewport: { width: 300, height: 600 },
      card: { width: 360, height: 200 },
    })
    // 宽度 300 - 24 = 276，左侧夹取后为 12，右侧贴住 300 - 12。
    expect(narrow.left).toBe(12)
    expect(narrow.left + 276).toBe(300 - 12)

    const extremelyNarrow = positioning.compute({
      anchor: rect(0, 0, 0, 0),
      viewport: { width: 20, height: 100 },
      card: { width: 360, height: 0 },
    })
    // 视口不足以容纳任何宽度时，宽度为 0，left 仍为非负。
    expect(extremelyNarrow.left).toBeGreaterThanOrEqual(0)
    expect(extremelyNarrow.maxHeight).toBeLessThanOrEqual(100)
  })
})
