/**
 * DOM 侧上下文辅助：定位可读 block、收集文本节点并建立 offset 映射。
 *
 * 只读取文档结构与 textContent，不写入文档，也不解释任何 HTML 片段。
 */

/** 单词上下文允许的 HTML/EPUB block 元素。 */
const BLOCK_SELECTOR = [
  'p',
  'li',
  'blockquote',
  'td',
  'th',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'section',
  'article',
  'div',
].join(', ')

/** PDF.js 文本层；同一页的文本都位于该元素内。 */
const TEXT_LAYER_SELECTOR = '.textLayer'

/** PDF 页容器候选；用于 range 直接落在文本层外时回退到本页文本层。 */
const PDF_PAGE_SELECTOR = [
  '.page',
  '[data-page-number]',
  '[data-page-index]',
].join(', ')

/**
 * 不参与上下文文本的节点：脚本/样式、阅读器 UI、批注层、弹窗与插件卡片。
 * 选择器作用于元素祖先链，文本节点只要有一个匹配的祖先就会被排除。
 */
const EXCLUDED_SELECTOR = [
  'script',
  'style',
  'noscript',
  'template',
  'title',
  'meta',
  'link',
  'head',
  'textarea',
  'select',
  'option',
  'button',
  'input',
  'svg',
  'canvas',
  'iframe',
  'object',
  'embed',
  'video',
  'audio',
  '[hidden]',
  '[aria-hidden="true"]',
  '.selection-popup',
  '.view-popup',
  '.annotation-popup',
  '.find-popup',
  '.preview-popup',
  '.footnote-popup',
  '.link-popup',
  '.image-popup',
  '.utility-popup',
  '.read-aloud-popup',
  '.read-aloud-annotation-popup',
  '.reference-popup',
  '.citation-popup',
  '.label-popup',
  '.modal-popup',
  '.context-menu',
  '.popup',
  '.tooltip',
  '.custom-sections',
  '.reader-ui',
  '.reader-toolbar',
  '.toolbar',
  '.sidebar',
  '.findbar',
  '.error-bar',
  '.thumbnails-view',
  '.outline-view',
  '.annotation-layer',
  '.annotations-layer',
  '.annotationLayer',
  '.annotationsLayer',
  '.annotationEditorLayer',
  '.annotation-editor-layer',
  '.annotation-container',
  '.annotations-container',
  '.zt-card',
  '[data-ztr-card]',
  '[data-ztr-role]',
  '[data-ztr-action]',
  '[data-ztr-phase]',
  '[data-ztr-translate]',
].join(', ')

const NODE_TYPE_ELEMENT = 1
const NODE_TYPE_TEXT = 3
const NODE_TYPE_DOCUMENT = 9
const NODE_TYPE_DOCUMENT_FRAGMENT = 11

const DOCUMENT_POSITION_PRECEDING = 2
const DOCUMENT_POSITION_FOLLOWING = 4

export interface TextRecord {
  node: Text
  text: string
  /** 该文本节点第一个字符在 block 文本中的 offset。 */
  start: number
  /** 该文本节点最后一个字符之后的 offset。 */
  end: number
}

export interface BlockText {
  element: Element
  text: string
  records: TextRecord[]
  byNode: Map<Text, TextRecord>
}

/** 返回节点自身或最近的元素祖先；Document 等非元素节点返回 null。 */
export function elementForNode(node: Node | null | undefined): Element | null {
  if (!node) return null
  if (node.nodeType === NODE_TYPE_ELEMENT) return node as Element
  const parent = (node as Node).parentElement
  return parent ?? null
}

function safelyMatches(element: Element, selector: string): boolean {
  try {
    return element.matches(selector)
  }
  catch {
    return false
  }
}

function closestMatching(element: Element | null, selector: string): Element | null {
  let current = element
  while (current) {
    if (safelyMatches(current, selector)) return current
    current = current.parentElement
  }
  return null
}

/**
 * 判断元素是否位于排除区域内。cache 以元素为键缓存祖先链结果，
 * 避免在遍历同一个 block 的大量文本节点时重复向上查找。
 */
export function isExcludedElement(
  element: Element,
  cache?: WeakMap<Element, boolean>,
): boolean {
  const visited: Element[] = []
  let current: Element | null = element
  let excluded = false
  while (current) {
    const cached = cache?.get(current)
    if (cached !== undefined) {
      excluded = cached
      break
    }
    visited.push(current)
    if (safelyMatches(current, EXCLUDED_SELECTOR)) {
      excluded = true
      break
    }
    current = current.parentElement
  }
  if (cache) {
    for (const item of visited) cache.set(item, excluded)
  }
  return excluded
}

/**
 * 返回按包含关系由近到远的 block 候选：
 * 1. PDF 当前页的 `.textLayer`（同一页只取一个文本层）；
 * 2. 普通 HTML/EPUB 从 range.commonAncestorContainer 向上最近的 block。
 * 候选只保证结构上包含 range；文本收集后再跳过空候选。
 */
export function findBlockCandidates(doc: Document, range: Range): Element[] {
  const startElement = elementForNode(range.startContainer)
  if (!startElement) return []

  const commonElement = elementForNode(range.commonAncestorContainer) ?? startElement

  const textLayer =
    closestMatching(startElement, TEXT_LAYER_SELECTOR)
    ?? closestMatching(commonElement, TEXT_LAYER_SELECTOR)
  if (textLayer) return [textLayer]

  // 选区从 PDF 页容器本身开始时，回退到该页内的文本层。
  const page = closestMatching(startElement, PDF_PAGE_SELECTOR)
  if (page) {
    let layer: Element | null = null
    try {
      layer = page.querySelector(TEXT_LAYER_SELECTOR)
    }
    catch {
      layer = null
    }
    if (layer) return [layer]
  }

  const candidates: Element[] = []
  const seen = new Set<Element>()
  let current: Element | null = commonElement
  while (current) {
    if (
      safelyMatches(current, BLOCK_SELECTOR)
      && !isExcludedElement(current)
      && !seen.has(current)
    ) {
      seen.add(current)
      candidates.push(current)
    }
    current = current.parentElement
  }
  return candidates
}

/**
 * 遍历 block 内所有未被排除的文本节点，按文档顺序拼接文本并记录
 * `[nodeStart, nodeEnd] → blockOffset` 映射。拼接结果与各文本节点
 * `textContent` 直接相接，不插入额外分隔符。
 */
export function collectBlockText(doc: Document, block: Element): BlockText {
  const records: TextRecord[] = []
  const byNode = new Map<Text, TextRecord>()
  const parts: string[] = []
  let length = 0

  const documentWindow = doc.defaultView
  const showText = documentWindow?.NodeFilter?.SHOW_TEXT ?? 4
  const excludedCache = new WeakMap<Element, boolean>()

  const filter = {
    acceptNode(node: Node): number {
      // SHOW_TEXT 下通常只收到文本节点；对元素返回 SKIP，保证即使过滤器
      // 被用于元素也不会截断后代遍历。
      if (node.nodeType !== NODE_TYPE_TEXT) return 3 // FILTER_SKIP
      const parent = (node as Text).parentElement
      if (!parent) return 2 // FILTER_REJECT
      if (isExcludedElement(parent, excludedCache)) return 2
      return 1 // FILTER_ACCEPT
    },
  }

  let walker: TreeWalker
  try {
    walker = doc.createTreeWalker(block, showText, filter)
  }
  catch {
    return { element: block, text: '', records, byNode }
  }

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType !== NODE_TYPE_TEXT) continue
    const textNode = node as Text
    const value = textNode.data ?? ''
    const record: TextRecord = {
      node: textNode,
      text: value,
      start: length,
      end: length + value.length,
    }
    records.push(record)
    byNode.set(textNode, record)
    parts.push(value)
    length += value.length
  }

  return { element: block, text: parts.join(''), records, byNode }
}

function isContainerNode(node: Node): boolean {
  return (
    node.nodeType === NODE_TYPE_ELEMENT
    || node.nodeType === NODE_TYPE_DOCUMENT
    || node.nodeType === NODE_TYPE_DOCUMENT_FRAGMENT
  )
}

function nodeContains(container: Node, node: Node): boolean {
  if (container === node) return true
  try {
    return container.contains(node)
  }
  catch {
    return false
  }
}

/** 第一个位于 boundary 处或其后的文本记录下标。 */
function firstRecordAtOrAfter(blockText: BlockText, boundary: Node): number {
  for (let index = 0; index < blockText.records.length; index += 1) {
    const node = blockText.records[index].node
    if (nodeContains(boundary, node)) return index
    let position: number
    try {
      position = boundary.compareDocumentPosition(node)
    }
    catch {
      continue
    }
    if (position & DOCUMENT_POSITION_FOLLOWING) return index
  }
  return -1
}

/** 第一个位于 container 之后（不在 container 内）的文本记录下标。 */
function firstRecordAfterContainer(blockText: BlockText, container: Node): number {
  for (let index = 0; index < blockText.records.length; index += 1) {
    const node = blockText.records[index].node
    if (nodeContains(container, node)) continue
    let position: number
    try {
      position = container.compareDocumentPosition(node)
    }
    catch {
      continue
    }
    if (position & DOCUMENT_POSITION_FOLLOWING) return index
  }
  return -1
}

/** container 内最后一个文本记录下标。 */
function lastRecordWithin(blockText: BlockText, container: Node): number {
  for (let index = blockText.records.length - 1; index >= 0; index -= 1) {
    if (nodeContains(container, blockText.records[index].node)) return index
  }
  return -1
}

/**
 * 把 Range 的 boundary（container/offset）映射到 block 文本 offset。
 *
 * - 文本节点：直接使用节点内 offset；
 * - 元素/文档片段：offset 表示子节点边界，start 取边界之后第一个文本节点，
 *   end 取边界之前最后一个文本节点。
 * 无法映射时返回 null，由调用方软失败。
 */
export function offsetForBoundary(
  blockText: BlockText,
  container: Node,
  offset: number,
  side: 'start' | 'end',
): number | null {
  if (!container || !Number.isInteger(offset) || offset < 0) return null

  if (container.nodeType === NODE_TYPE_TEXT) {
    const record = blockText.byNode.get(container as Text)
    if (!record) return null
    const inside = Math.min(offset, record.text.length)
    return record.start + inside
  }

  if (!isContainerNode(container)) return null

  const children = container.childNodes
  if (offset > children.length) return null
  const boundary = offset < children.length ? children[offset] : null

  if (side === 'start') {
    if (boundary) {
      const index = firstRecordAtOrAfter(blockText, boundary)
      return index < 0 ? null : blockText.records[index].start
    }
    const index = firstRecordAfterContainer(blockText, container)
    return index < 0 ? null : blockText.records[index].start
  }

  if (boundary) {
    const index = firstRecordAtOrAfter(blockText, boundary)
    if (index < 0) {
      const last = blockText.records.length - 1
      return last < 0 ? null : blockText.records[last].end
    }
    if (index === 0) return null
    return blockText.records[index - 1].end
  }

  const lastInside = lastRecordWithin(blockText, container)
  if (lastInside >= 0) return blockText.records[lastInside].end
  // container 内没有文本时，取 container 之前最后一个文本节点。
  const firstAfter = firstRecordAfterContainer(blockText, container)
  if (firstAfter <= 0) return null
  return blockText.records[firstAfter - 1].end
}

/** range 起点元素是否位于排除区域（批注层、UI、卡片等）。 */
export function isRangeStartExcluded(range: Range): boolean {
  const startElement = elementForNode(range.startContainer)
  return !!startElement && isExcludedElement(startElement)
}

/** 仅供测试与诊断：当前的排除选择器。 */
export const CONTEXT_EXCLUDED_SELECTOR = EXCLUDED_SELECTOR
