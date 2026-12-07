import { describe, expect, it } from 'vitest'
import type { WordContext } from '../../../src/foundation/types'
import {
  CONTEXT_WINDOW_RADIUS,
  MAX_CONTEXT_SENTENCE_LENGTH,
  createContextExtractor,
  type SentenceSegmenterLike,
} from '../../../src/units/context'
import { findWordRange, joinPdfPages, pdfChars } from '../../helpers/pdf'
import { createReaderDoc, selectText } from '../../helpers/reader-dom'
import {
  epubNestedFixture,
  excludedContentFixture,
  htmlArticleFixture,
  noBlockFixture,
  pdfPagesFixture,
  PLAIN_SENTENCE,
} from './fixtures'

function expectMarked(context: WordContext, markedWord: string): void {
  expect(context.reason).toBeUndefined()
  expect(context.sentence).not.toBeNull()
  const sentence = context.sentence as string
  expect(typeof context.wordStart).toBe('number')
  expect(typeof context.wordEnd).toBe('number')
  const start = context.wordStart as number
  const end = context.wordEnd as number
  expect(sentence[start - 1]).toBe('[')
  expect(sentence[end]).toBe(']')
  expect(sentence.slice(start, end)).toBe(markedWord)
}

function paragraphDoc(html: string): Document {
  return createReaderDoc(`<!doctype html><html lang="en"><body>${html}</body></html>`).doc
}

describe('HTML / EPUB block 提取', () => {
  it('从 HTML 段落提取完整句子并标记目标词', () => {
    const { doc } = htmlArticleFixture()
    const range = selectText(doc, 'went')

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context).toEqual({
      sentence: 'The committee [went] home after the match.',
      wordStart: 15,
      wordEnd: 19,
    })
  })

  it('在 EPUB 嵌套 div/section 中找到最近的 p', () => {
    const { doc } = epubNestedFixture()
    const range = selectText(doc, 'went')

    const context = createContextExtractor().extract(doc, range, 'went')

    expectMarked(context, 'went')
    expect(context.sentence).toBe('Before [went] home after the match.')
  })

  it('跨文本节点的单词按拼接 offset 定位', () => {
    const doc = paragraphDoc('<p id="paragraph">She <em id="part">wen</em>t home.</p>')
    const part = doc.getElementById('part')?.firstChild as Text | null
    const paragraph = doc.getElementById('paragraph') as Element
    const tail = paragraph.childNodes[2] as Text
    expect(part).not.toBeNull()

    const range = doc.createRange()
    range.setStart(part as Text, 0)
    range.setEnd(tail, 1)

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context.sentence).toBe('She [went] home.')
    expectMarked(context, 'went')
  })

  it('Range 起始边界落在元素子节点时也能映射到后续文本', () => {
    const doc = paragraphDoc('<p id="paragraph">Before <em id="part">went</em> home.</p>')
    const paragraph = doc.getElementById('paragraph') as Element
    const part = doc.getElementById('part') as Element

    const range = doc.createRange()
    range.setStart(paragraph, 1)
    range.setEnd(part.firstChild as Text, 4)

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context.sentence).toBe('Before [went] home.')
  })

  it('同一词多处出现时使用选区所在位置', () => {
    const doc = paragraphDoc('<p id="paragraph">went earlier. The team went home.</p>')
    const range = selectText(doc, 'went', 1)

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context.sentence).toBe('The team [went] home.')
  })
})

describe('PDF textLayer 与节点排除', () => {
  it('PDF 只从当前页 textLayer 取文本', () => {
    const { doc } = pdfPagesFixture()
    const range = selectText(doc, 'went')

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context.sentence).toBe('A first sentence with [went] inside.')
    expect(context.sentence).not.toContain('Second page')
  })

  it('TreeWalker 跳过 script/style/批注/UI/卡片文本', () => {
    const { doc } = excludedContentFixture()
    const range = selectText(doc, 'went', 3)

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context.sentence).toBe('The team [went] home.')
    expect(context.sentence).not.toContain('wrong')
    expect(context.sentence).not.toContain('hidden')
  })

  it.each([0, 1, 2, 4])('选区起点位于排除区域时返回 excluded（occurrence %i）', (occurrence) => {
    const { doc } = excludedContentFixture()
    const range = selectText(doc, 'went', occurrence)

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context).toEqual({ sentence: null, reason: 'excluded' })
  })

  it('排除区域内的嵌套子树也不参与上下文', () => {
    const doc = paragraphDoc(
      '<p id="paragraph">The <span class="annotation-layer">hidden <b>deep went</b></span>team went home.</p>',
    )
    const range = selectText(doc, 'went', 1)

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context.sentence).toBe('The team [went] home.')
    expect(context.sentence).not.toContain('deep')
  })
})

describe('PDF 源选区数据', () => {
  const extractor = createContextExtractor({ locale: 'en' })

  it('按字符表 offset 提取包含目标词的句子', () => {
    const chars = pdfChars('The committee went home after the match.')
    const range = findWordRange(chars, 'went')

    const context = extractor.extractPdf({ chars, ...range }, 'went')

    expect(context).toEqual({
      sentence: 'The committee [went] home after the match.',
      wordStart: 15,
      wordEnd: 19,
    })
  })

  it('同一个词重复出现时按选区 offset 选择正确位置', () => {
    const chars = pdfChars('went earlier. The team went home.')
    const second = findWordRange(chars, 'went', 1)

    const context = extractor.extractPdf({ chars, ...second }, 'went')

    expect(context.sentence).toBe('The team [went] home.')
    expectMarked(context, 'went')
  })

  it('目标词不在选区位置时不取同页其他出现位置', () => {
    const chars = pdfChars('The team went home. They are gone.')
    const went = findWordRange(chars, 'went')

    const context = extractor.extractPdf({ chars, ...went }, 'gone')

    expect(context.sentence).toBeNull()
    expect(context.reason).toBe('not-found')
  })

  it('拼接相邻页后句子可以跨页', () => {
    const chars = joinPdfPages(
      pdfChars('This sentence starts on the previous page and continues'),
      pdfChars('with the selected word here.'),
    )
    const range = findWordRange(chars, 'word')

    const context = extractor.extractPdf({ chars, ...range }, 'word')

    expect(context.sentence).toBe(
      'This sentence starts on the previous page and continues with the selected [word] here.',
    )
  })

  it('lineBreakAfter 还原为空格后仍能分句', () => {
    const chars = pdfChars('The committee\nwent home.')
    const range = findWordRange(chars, 'went')

    const context = extractor.extractPdf({ chars, ...range }, 'went')

    expect(context.sentence).toBe('The committee [went] home.')
  })

  it('选区包含词后标点时只标记目标词', () => {
    const chars = pdfChars('He said, "went." Then left.')
    const range = findWordRange(chars, 'went')

    const context = extractor.extractPdf(
      { chars, start: range.start, end: range.end + 1 },
      'went',
    )

    expect(context.sentence).toContain('[went]')
    expect(context.sentence).not.toContain('[went.]')
  })
})

describe('跨 compartment 边界', () => {
  it('不向内容文档的 createTreeWalker 传入 JS filter', () => {
    const { doc } = htmlArticleFixture()
    const createTreeWalker = doc.createTreeWalker.bind(doc)
    Object.defineProperty(doc, 'createTreeWalker', {
      configurable: true,
      value: (root: Node, whatToShow?: number, filter?: unknown): TreeWalker => {
        if (filter !== undefined && filter !== null) {
          throw new TypeError('content cannot read a chrome NodeFilter')
        }
        return createTreeWalker(root, whatToShow)
      },
    })

    const context = createContextExtractor().extract(doc, selectText(doc, 'went'), 'went')

    expect(context).toEqual({
      sentence: 'The committee [went] home after the match.',
      wordStart: 15,
      wordEnd: 19,
    })
  })

  it('Range 边界与 TreeWalker 节点来自不同 wrapper 时仍能映射', () => {
    const { doc } = htmlArticleFixture()
    const range = selectText(doc, 'went')
    const start = range.startContainer as Text
    const end = range.endContainer as Text

    // Model two wrappers of the same underlying text node. The wrapper is not
    // the same JS object, but isSameNode must identify it as the same node.
    const wrap = (node: Text): Text => {
      const wrapper = {
        nodeType: 3,
        ownerDocument: doc,
        parentElement: node.parentElement,
        data: node.data,
      } as unknown as Text
      const isSameNode = node.isSameNode.bind(node)
      Object.defineProperty(node, 'isSameNode', {
        configurable: true,
        value: (other: Node | null) => other === wrapper || isSameNode(other),
      })
      return wrapper
    }

    const startWrapper = wrap(start)
    const endWrapper = wrap(end)
    const contains = doc.contains.bind(doc)
    Object.defineProperty(doc, 'contains', {
      configurable: true,
      value: (node: Node) => node === startWrapper || node === endWrapper || contains(node),
    })
    Object.defineProperty(range, 'startContainer', {
      configurable: true,
      value: startWrapper,
    })
    Object.defineProperty(range, 'endContainer', {
      configurable: true,
      value: endWrapper,
    })

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context.sentence).toBe('The committee [went] home after the match.')
    expectMarked(context, 'went')
  })
})

describe('选区边界偏移', () => {
  it('起点晚一个字符时仍能定位目标词', () => {
    const { doc } = htmlArticleFixture()
    const range = selectText(doc, 'went')
    range.setStart(range.startContainer, range.startOffset + 1)

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context.sentence).toBe('The committee [went] home after the match.')
  })

  it('终点早一个字符时仍能定位目标词', () => {
    const { doc } = htmlArticleFixture()
    const range = selectText(doc, 'went')
    range.setEnd(range.endContainer, range.endOffset - 1)

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context.sentence).toBe('The committee [went] home after the match.')
  })
})

describe('空白归一化与词形', () => {
  it('连续空白折叠为单空格，保留句内标点', () => {
    const doc = paragraphDoc('<p id="paragraph">The committee   went\t home.</p>')
    const range = selectText(doc, 'went')

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context.sentence).toBe('The committee [went] home.')
    expectMarked(context, 'went')
  })

  it('HTML 源码软换行不截断句子', () => {
    const doc = paragraphDoc(
      '<p id="paragraph">The committee\n  went home after the match.</p>',
    )
    const range = selectText(doc, 'went')

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context.sentence).toBe('The committee [went] home after the match.')
    expectMarked(context, 'went')
  })

  it('PDF textLayer 逐行文本的换行不当作句子边界', () => {
    const { doc } = createReaderDoc(`<!doctype html><html lang="en"><body>
      <div class="page" data-page-number="1">
        <div class="textLayer"><p id="paragraph">A first sentence with\nwent inside.</p></div>
      </div>
    </body></html>`)
    const range = selectText(doc, 'went')

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context.sentence).toBe('A first sentence with [went] inside.')
    expectMarked(context, 'went')
  })

  it('标记使用文档中的实际词形（大小写）', () => {
    const doc = paragraphDoc('<p id="paragraph">We Went home.</p>')
    const range = selectText(doc, 'Went')

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context.sentence).toBe('We [Went] home.')
    expectMarked(context, 'Went')
  })

  it('直撇号查询词可标记文档中的弯撇号词', () => {
    const doc = paragraphDoc('<p id="paragraph">I don’t know.</p>')
    const range = selectText(doc, 'don’t')

    const context = createContextExtractor().extract(doc, range, "don't")

    expect(context.sentence).toBe('I [don’t] know.')
    expectMarked(context, 'don’t')
  })

  it('词位于句首或句尾时标记 offset 正确', () => {
    const startDoc = paragraphDoc('<p id="paragraph">Went home.</p>')
    const startContext = createContextExtractor().extract(
      startDoc,
      selectText(startDoc, 'Went'),
      'Went',
    )
    expect(startContext.sentence).toBe('[Went] home.')
    expectMarked(startContext, 'Went')

    const endDoc = paragraphDoc('<p id="paragraph">They went</p>')
    const endContext = createContextExtractor().extract(
      endDoc,
      selectText(endDoc, 'went'),
      'went',
    )
    expect(endContext.sentence).toBe('They [went]')
    expectMarked(endContext, 'went')
  })
})

describe('软失败', () => {
  it('range 折叠时返回 range-invalid', () => {
    const { doc } = htmlArticleFixture()
    const text = doc.getElementById('paragraph')?.firstChild as Text
    const range = doc.createRange()
    range.setStart(text, 4)
    range.setEnd(text, 4)

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context).toEqual({ sentence: null, reason: 'range-invalid' })
  })

  it('range 属于另一个文档时返回 range-invalid', () => {
    const { doc: docA } = htmlArticleFixture()
    const { doc: docB } = htmlArticleFixture()
    const range = selectText(docB, 'went')

    const context = createContextExtractor().extract(docA, range, 'went')

    expect(context).toEqual({ sentence: null, reason: 'range-invalid' })
  })

  it('选区节点从文档移除后返回 range-invalid', () => {
    const { doc } = htmlArticleFixture()
    const range = selectText(doc, 'went')
    doc.getElementById('paragraph')?.remove()

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context).toEqual({ sentence: null, reason: 'range-invalid' })
  })

  it('文档不可用或不是 Document 时不抛错', () => {
    const { doc } = htmlArticleFixture()
    const range = selectText(doc, 'went')
    const extractor = createContextExtractor()

    expect(extractor.extract(null as unknown as Document, range, 'went')).toEqual({
      sentence: null,
      reason: 'range-invalid',
    })
    expect(extractor.extract({} as Document, range, 'went')).toEqual({
      sentence: null,
      reason: 'range-invalid',
    })
  })

  it('没有可识别 block 时返回 no-block', () => {
    const { doc } = noBlockFixture()
    const range = selectText(doc, 'went')

    const context = createContextExtractor().extract(doc, range, 'went')

    expect(context).toEqual({ sentence: null, reason: 'no-block' })
  })

  it('选区内找不到目标词时返回 not-found', () => {
    const { doc } = htmlArticleFixture()
    const range = selectText(doc, 'went')

    const context = createContextExtractor().extract(doc, range, 'gone')

    expect(context).toEqual({ sentence: null, reason: 'not-found' })
  })

  it('空目标词返回 not-found', () => {
    const { doc } = htmlArticleFixture()
    const range = selectText(doc, 'went')

    expect(createContextExtractor().extract(doc, range, '   ')).toEqual({
      sentence: null,
      reason: 'not-found',
    })
  })

  it('无效 range 参数不抛错', () => {
    const { doc } = htmlArticleFixture()

    expect(createContextExtractor().extract(doc, null as unknown as Range, 'went')).toEqual({
      sentence: null,
      reason: 'range-invalid',
    })
  })

  it('诊断日志只记录 reason，不记录选区文本，且日志异常不影响返回', () => {
    const calls: Array<{ event: string; fields?: Record<string, unknown> }> = []
    const recording = createContextExtractor({
      logger: {
        debug(event, fields) {
          calls.push(fields === undefined ? { event } : { event, fields })
        },
      },
    })
    const { doc } = noBlockFixture()
    const range = selectText(doc, 'went')

    const failed = recording.extract(doc, range, 'went')
    expect(failed).toEqual({ sentence: null, reason: 'no-block' })
    expect(calls).toEqual([
      { event: 'context-extraction-failed:no-block' },
    ])
    expect(JSON.stringify(calls)).not.toContain(PLAIN_SENTENCE)

    const throwing = createContextExtractor({
      logger: {
        debug() {
          throw new Error('logger unavailable')
        },
      },
    })
    expect(() => throwing.extract(doc, range, 'went')).not.toThrow()
    expect(throwing.extract(doc, range, 'went')).toEqual({
      sentence: null,
      reason: 'no-block',
    })
  })

  it('未预期异常记录 crashed 事件后仍软失败', () => {
    const doc = paragraphDoc('<p id="paragraph">The team went home.</p>')
    const range = selectText(doc, 'went')
    Object.defineProperty(doc, 'createTreeWalker', {
      configurable: true,
      get() {
        throw new Error('inaccessible document')
      },
    })

    const events: string[] = []
    const extractor = createContextExtractor({
      logger: {
        debug(event) {
          events.push(event)
        },
      },
    })

    expect(extractor.extract(doc, range, 'went')).toEqual({
      sentence: null,
      reason: 'not-found',
    })
    expect(events).toEqual([
      'context-extraction-crashed',
      'context-extraction-failed:not-found',
    ])
  })
})

describe('标点回退分句', () => {
  const fallback = createContextExtractor({ segmenter: null })

  it('不把英文缩写后的句点当作句子结尾', () => {
    const doc = paragraphDoc('<p id="paragraph">Dr. Smith went home. He left later.</p>')
    const context = fallback.extract(doc, selectText(doc, 'went'), 'went')

    expect(context.sentence).toBe('Dr. Smith [went] home.')
  })

  it('不把逐字母缩写/首字母当作句子结尾', () => {
    const doc = paragraphDoc('<p id="paragraph">J. K. Rowling went home. She left.</p>')
    const context = fallback.extract(doc, selectText(doc, 'went'), 'went')

    expect(context.sentence).toBe('J. K. Rowling [went] home.')
  })

  it('不把逐字母国名缩写当作句子结尾', () => {
    const doc = paragraphDoc('<p id="paragraph">The U.S. Army went home. Next.</p>')
    const context = fallback.extract(doc, selectText(doc, 'went'), 'went')

    expect(context.sentence).toBe('The U.S. Army [went] home.')
  })

  it('不把学位缩写当作句子结尾', () => {
    const doc = paragraphDoc('<p id="paragraph">Jane has a Ph.D. and went home. Next.</p>')
    const context = fallback.extract(doc, selectText(doc, 'went'), 'went')

    expect(context.sentence).toBe('Jane has a Ph.D. and [went] home.')
  })

  it('数字小数不切分句子', () => {
    const doc = paragraphDoc('<p id="paragraph">The value 3.14 went up. Next.</p>')
    const context = fallback.extract(doc, selectText(doc, 'went'), 'went')

    expect(context.sentence).toBe('The value 3.14 [went] up.')
  })

  it('闭合引号保留在句子内', () => {
    const doc = paragraphDoc('<p id="paragraph">He said "we went home." Then he left.</p>')
    const context = fallback.extract(doc, selectText(doc, 'went'), 'went')

    expect(context.sentence).toBe('He said "we [went] home."')
  })

  it('直接引语后的报告语不在问号/感叹号处切分', () => {
    const doc = paragraphDoc('<p id="paragraph">"What?" she asked. Then he went home.</p>')
    const context = fallback.extract(doc, selectText(doc, 'went'), 'went')

    expect(context.sentence).toBe('Then he [went] home.')
  })

  it('省略号后小写续写不切分', () => {
    const doc = paragraphDoc('<p id="paragraph">Well... went home. Next.</p>')
    const context = fallback.extract(doc, selectText(doc, 'went'), 'went')

    expect(context.sentence).toBe('Well... [went] home.')
  })

  it('注入的 Segmenter 抛错时回退到标点规则', () => {
    const throwing = createContextExtractor({
      segmenter: {
        segment() {
          throw new Error('segmenter failed')
        },
      },
    })
    const doc = paragraphDoc('<p id="paragraph">The team went home. Next.</p>')

    const context = throwing.extract(doc, selectText(doc, 'went'), 'went')

    expect(context.sentence).toBe('The team [went] home.')
  })
})

describe('窗口与长句限制', () => {
  it('只把目标词前后各 800 字符交给 Segmenter', () => {
    const filler = 'word '.repeat(500)
    const doc = paragraphDoc(`<p id="paragraph">${filler}went ${filler}</p>`)
    let seen = ''
    const recording: SentenceSegmenterLike = {
      segment(input) {
        seen = input
        return [{ segment: input, index: 0 }]
      },
    }

    createContextExtractor({ segmenter: recording }).extract(
      doc,
      selectText(doc, 'went'),
      'went',
    )

    expect(seen.length).toBeLessThanOrEqual(CONTEXT_WINDOW_RADIUS * 2 + 'went'.length)
    expect(seen).toContain('went')
  })

  it('长句围绕词截断到 600 字符以内，并保留标记与 offset', () => {
    const before = 'alpha '.repeat(120)
    const after = 'beta '.repeat(120)
    const doc = paragraphDoc(`<p id="paragraph">${before}went ${after}end.</p>`)
    const context = createContextExtractor().extract(doc, selectText(doc, 'went'), 'went')

    expect(context.sentence).not.toBeNull()
    const sentence = context.sentence as string
    expect(sentence.length).toBeLessThanOrEqual(MAX_CONTEXT_SENTENCE_LENGTH)
    expect(sentence).toContain('[went]')
    expectMarked(context, 'went')
    expect(sentence).not.toMatch(/\s{2,}/)
  })

  it('词位于超长句开头时也保留词与标记', () => {
    const after = 'beta '.repeat(200)
    const doc = paragraphDoc(`<p id="paragraph">went ${after}end.</p>`)
    const context = createContextExtractor().extract(doc, selectText(doc, 'went'), 'went')

    expect(context.sentence).not.toBeNull()
    expect((context.sentence as string).length).toBeLessThanOrEqual(
      MAX_CONTEXT_SENTENCE_LENGTH,
    )
    expect(context.sentence).toMatch(/^\[went\]/)
    expectMarked(context, 'went')
  })

  it('无标点长文本也返回窗口内的完整标记结果', () => {
    const filler = 'alpha '.repeat(300)
    const doc = paragraphDoc(`<p id="paragraph">${filler}went ${filler}</p>`)
    const context = createContextExtractor().extract(doc, selectText(doc, 'went'), 'went')

    expect(context.sentence).not.toBeNull()
    expect((context.sentence as string).length).toBeLessThanOrEqual(
      MAX_CONTEXT_SENTENCE_LENGTH,
    )
    expectMarked(context, 'went')
  })

  it('无效 locale 不抛错且仍能提取句子', () => {
    const { doc } = htmlArticleFixture()
    const range = selectText(doc, 'went')

    const context = createContextExtractor({ locale: 'not a locale' }).extract(
      doc,
      range,
      'went',
    )

    expect(context.sentence).toBe('The committee [went] home after the match.')
  })
})
