import { CARD } from '../../foundation/constants'
import type { Positioning } from '../../foundation/interfaces'
import type { Rect, SelectionInput } from '../../foundation/types'
import { clamp } from '../../foundation/util'

/**
 * 生成矩形快照，保证六个字段齐全且均为有限数值。
 * 调用方传入的 rect 通常是 DOMRect，这里转成纯对象，避免持有活引用。
 */
function snapshotRect(source: Rect): Rect {
  const left = Number.isFinite(source.left) ? source.left : 0
  const top = Number.isFinite(source.top) ? source.top : 0
  const right = Number.isFinite(source.right) ? source.right : left
  const bottom = Number.isFinite(source.bottom) ? source.bottom : top
  const width = Number.isFinite(source.width) ? source.width : right - left
  const height = Number.isFinite(source.height) ? source.height : bottom - top
  return { left, top, right, bottom, width, height }
}

/** 由点生成零尺寸矩形，作为 anchorPoint 的回退锚点。 */
function pointRect(x: number, y: number): Rect {
  return { left: x, top: y, right: x, bottom: y, width: 0, height: 0 }
}

/** 两个矩形取并集（含弹窗时扩展锚点，避免卡片盖住弹窗）。 */
function unionRect(a: Rect, b: Rect): Rect {
  const left = Math.min(a.left, b.left)
  const top = Math.min(a.top, b.top)
  const right = Math.max(a.right, b.right)
  const bottom = Math.max(a.bottom, b.bottom)
  return { left, top, right, bottom, width: right - left, height: bottom - top }
}

/** range 必须仍挂在当前文档上，跨文档或已脱落的 range 视为无效。 */
function isRangeInDocument(doc: Document, range: Range): boolean {
  try {
    const node = range.commonAncestorContainer
    return !!node && doc.contains(node)
  }
  catch {
    return false
  }
}

/**
 * 读取 range 的客户端矩形并求并集。
 * 只保留宽高均为正的矩形：多行选区取所有行的外接矩形，
 * 折叠选区或零尺寸行产生的空矩形被忽略。
 */
function rangeRectsUnion(range: Range): Rect | null {
  let rects: DOMRectList
  try {
    rects = range.getClientRects()
  }
  catch {
    return null
  }
  if (!rects || rects.length === 0) return null

  let left = Number.POSITIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  let found = false
  for (let index = 0; index < rects.length; index += 1) {
    const item = rects[index]
    if (!item || !(item.width > 0) || !(item.height > 0)) continue
    found = true
    left = Math.min(left, item.left)
    top = Math.min(top, item.top)
    right = Math.max(right, item.right)
    bottom = Math.max(bottom, item.bottom)
  }
  if (!found) return null
  return { left, top, right, bottom, width: right - left, height: bottom - top }
}

/**
 * 解析锚点矩形。优先级：
 * 1. range.getClientRects() 的非零矩形并集（阅读器事件通常不提供 rect）；
 * 2. selection.rect；
 * 3. selection.anchorPoint，转换为零尺寸矩形；
 * 4. 都没有时返回 null。
 */
function resolveAnchor(input: {
  doc: Document
  selection: SelectionInput
  range?: Range
}): Rect | null {
  const { doc, selection, range } = input
  if (range && isRangeInDocument(doc, range)) {
    const fromRange = rangeRectsUnion(range)
    if (fromRange) return fromRange
  }
  if (selection.rect) return snapshotRect(selection.rect)
  if (selection.anchorPoint) {
    const [x, y] = selection.anchorPoint
    return pointRect(x, y)
  }
  return null
}

/**
 * 计算卡片位置。
 * - 锚点与选区弹窗取并集，卡片据此避开弹窗；
 * - 宽度 360px 起步，窄视口不超过视口减 24px；
 * - 默认放在锚点下方，空间不足翻到上方，上方也不足则贴顶并收缩 maxHeight；
 * - 水平方向居中后夹在视口 12px 边距内。
 */
function compute(input: {
  anchor: Rect
  popup?: Rect | null
  viewport: { width: number; height: number }
  card: { width: number; height: number }
}): { left: number; top: number; maxHeight: number } {
  const { anchor, popup, viewport, card } = input
  const margin = CARD.margin
  const gap = CARD.gap

  // 锚点 ∪ 选区弹窗：卡片以两者整体为参照，避免覆盖弹窗。
  const target = popup ? unionRect(anchor, snapshotRect(popup)) : anchor

  // 卡片宽度：调用方测量值或默认宽度，且不超过视口减两侧边距；最小 0。
  const widthLimit = Math.max(0, viewport.width - margin * 2)
  const cardWidth = Math.max(0, Math.min(card.width || CARD.width, widthLimit))

  // 默认最大高度：60vh 与 480px 中较小者。
  const maxHeightLimit = Math.min(viewport.height * CARD.maxHeightRatio, CARD.maxHeightPx)

  // 首次渲染的布局高度：调用方测量值或回退高度，不超过默认最大高度。
  const layoutHeight = Math.max(
    0,
    Math.min(card.height || CARD.minFallbackHeight, maxHeightLimit),
  )

  let top = target.bottom + gap
  if (top + layoutHeight > viewport.height - margin) {
    // 下方放不下，翻到锚点上方。
    top = target.top - layoutHeight - gap
    if (top < margin) {
      // 上下都放不下：贴住顶部，可用高度随之收紧到视口内。
      top = margin
    }
  }
  // 兜底：极端锚点（位于视口上方）时也保证 top 非负。
  top = Math.max(0, top)

  const left = clamp(
    target.left + target.width / 2 - cardWidth / 2,
    margin,
    viewport.width - cardWidth - margin,
  )

  // maxHeight 同时受默认最大高度、视口减 24px 以及 top 以下剩余空间约束，
  // 保证内容增长到最大高度时卡片仍不越出视口。
  const maxHeight = Math.min(
    maxHeightLimit,
    Math.max(0, viewport.height - margin * 2),
    Math.max(0, viewport.height - margin - top),
  )

  return { left, top, maxHeight }
}

/** 创建定位计算器（纯读取 DOM，不修改文档）。 */
export function createPositioning(): Positioning {
  return { resolveAnchor, compute }
}
