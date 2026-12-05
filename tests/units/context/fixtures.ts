import { createReaderDoc, type ReaderFixture } from '../../helpers/reader-dom'

export const PLAIN_SENTENCE = 'The committee went home after the match.'

/** 普通 HTML 文章：最近 block 是 p。 */
export function htmlArticleFixture(sentence = PLAIN_SENTENCE): ReaderFixture {
  return createReaderDoc(`<!doctype html><html lang="en"><body>
    <div class="reader">
      <div class="page" data-page-number="1">
        <div class="article">
          <p id="paragraph">${sentence}</p>
        </div>
      </div>
    </div>
    <div class="selection-popup"><div class="custom-sections"></div></div>
  </body></html>`)
}

/** EPUB 嵌套结构：p 外层还有 div/section，block 应从选区内节点向上找到 p。 */
export function epubNestedFixture(): ReaderFixture {
  return createReaderDoc(`<!doctype html><html lang="en"><body>
    <div class="reader">
      <div class="chapter">
        <section class="section">
          <div class="wrapper">
            <p id="paragraph">Before <em>went</em> home after the match.</p>
          </div>
        </section>
      </div>
    </div>
  </body></html>`)
}

/** PDF 两页：每页一个 textLayer；上下文只能来自选中所在一页。 */
export function pdfPagesFixture(): ReaderFixture {
  return createReaderDoc(`<!doctype html><html lang="en"><body>
    <div class="reader">
      <div class="page" data-page-number="1">
        <div class="textLayer">
          <p id="page-one">A first sentence with went inside.</p>
        </div>
      </div>
      <div class="page" data-page-number="2">
        <div class="textLayer">
          <p id="page-two">Second page went here.</p>
        </div>
      </div>
    </div>
    <div class="selection-popup"><div class="custom-sections"></div></div>
  </body></html>`)
}

/**
 * 排除内容：p 内嵌 script 与批注 span，另有弹窗/卡片。
 * 文本节点中 went 的出现顺序：
 * 0 批注层、1 script、2 批注 span、3 正文、4 view-popup、5 selection-popup。
 */
export function excludedContentFixture(): ReaderFixture {
  return createReaderDoc(`<!doctype html><html lang="en"><body>
    <div class="reader">
      <div class="annotation-layer"><p id="annotation">annotation went note</p></div>
      <p id="paragraph">The <script>wrong went</script><span class="annotation-layer">hidden went</span>team went home.</p>
      <div class="view-popup">popup went text</div>
    </div>
    <div class="zt-card" data-ztr-card>card went text</div>
    <div class="selection-popup">ui went text</div>
  </body></html>`)
}

/** 选区位于没有可识别 block 的裸 span 中。 */
export function noBlockFixture(): ReaderFixture {
  return createReaderDoc('<!doctype html><html lang="en"><body><span id="word">went</span></body></html>')
}
