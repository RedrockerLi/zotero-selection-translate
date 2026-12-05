import { JSDOM } from 'jsdom'
import type { Rect } from '../../src/foundation/types'

export interface ReaderFixture {
  dom: JSDOM
  doc: Document
  window: Window
}

export function rect(left: number, top: number, right: number, bottom: number): Rect {
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  }
}

export function createReaderDoc(html: string): ReaderFixture {
  const dom = new JSDOM(html, { pretendToBeVisual: true, url: 'https://reader.test/' })
  return { dom, doc: dom.window.document, window: dom.window as unknown as Window }
}

export function standardReaderHtml(text = 'The team went home after the match.'): string {
  return `<!doctype html><html><body>
    <div class="reader">
      <div class="page" data-page-number="1">
        <div class="textLayer"><p id="paragraph">${text}</p></div>
      </div>
    </div>
    <div class="selection-popup">
      <div class="colors"></div>
      <div class="tool-toggle"></div>
      <div class="custom-sections"><div class="section"></div></div>
    </div>
  </body></html>`
}

export function selectText(doc: Document, needle: string, occurrence = 0): Range {
  let found = 0
  const walker = doc.createTreeWalker(doc.body, 4)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? ''
    let index = text.indexOf(needle)
    while (index !== -1) {
      if (found === occurrence) {
        const range = doc.createRange()
        range.setStart(node, index)
        range.setEnd(node, index + needle.length)
        const selection = {
          rangeCount: 1,
          isCollapsed: false,
          anchorNode: node,
          focusNode: node,
          toString: () => needle,
          getRangeAt: () => range,
          removeAllRanges: () => {},
          addRange: () => {},
        }
        Object.defineProperty(doc, 'getSelection', {
          configurable: true,
          value: () => selection,
        })
        return range
      }
      found += 1
      index = text.indexOf(needle, index + needle.length)
    }
  }
  throw new Error(`selection text not found: ${needle}`)
}

export function stubRangeRects(range: Range, rects: Rect[]): void {
  const domRects = rects.map(item => ({
    ...item,
    x: item.left,
    y: item.top,
    toJSON: () => item,
  }))
  Object.defineProperty(range, 'getClientRects', {
    configurable: true,
    value: () => domRects,
  })
  const first = rects[0]
  if (first) {
    Object.defineProperty(range, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        ...first,
        x: first.left,
        y: first.top,
        toJSON: () => first,
      }),
    })
  }
}

export interface PopupAppendOptions {
  cloneNodes?: boolean
}

export interface PopupAppend {
  append: (...nodes: Node[]) => void
  finish: () => void
  container: Element
  sections: () => Element[]
}

/**
 * Emulates reader custom-sections: synchronous append, each call wraps its
 * nodes in a fresh div.section, and the reader cloneInto step drops direct
 * listeners when cloneNodes is enabled.
 */
export function createPopupAppend(
  doc: Document,
  options: PopupAppendOptions = {},
): PopupAppend {
  let container = doc.querySelector('.custom-sections')
  if (!container) {
    const popup = doc.createElement('div')
    popup.className = 'selection-popup'
    container = doc.createElement('div')
    container.className = 'custom-sections'
    popup.append(container)
    doc.body.append(popup)
  }
  let finished = false
  const append = (...nodes: Node[]): void => {
    if (finished) {
      throw new Error('Append must be called directly and synchronously in the event')
    }
    const section = doc.createElement('div')
    section.className = 'section'
    for (const node of nodes) {
      section.append(options.cloneNodes ? node.cloneNode(true) : node)
    }
    container.append(section)
  }
  return {
    append,
    finish: () => {
      finished = true
    },
    container,
    sections: () => Array.from(container.querySelectorAll(':scope > .section')),
  }
}
