import { DOM, ERROR_CODES } from '../../foundation/constants'
import type {
  CardPosition,
  CardView,
  CardViewCallbacks,
  CardViewFactory,
  Localizer,
} from '../../foundation/interfaces'
import type { L10nKey } from '../../foundation/l10n'
import type {
  CardState,
  SentencePhase,
  WordPhase,
} from '../../foundation/types'
import { clamp } from '../../foundation/util'

export interface CardViewDeps {
  localizer: Localizer
}

/** 距滚动容器底部不超过该距离时视为“用户仍跟随底部”（FR-SENT-04）。 */
const AUTO_SCROLL_THRESHOLD_PX = 24

/** 滚动容器获得焦点后，方向键/翻页键的滚动步长（jsdom 无原生键盘滚动）。 */
const KEY_SCROLL_STEP_PX = 40

const STYLE_MARKER_ATTR = 'data-ztr-card-style'

/**
 * 每套阅读器文档只注入一次样式。WeakSet 避免同一文档被多个 factory 实例
 * 重复插入；查询 style 标记则覆盖文档被外部重建/复用的情况。
 */
const STYLED_DOCUMENTS = new WeakSet<Document>()

/**
 * 相位对应的固定提示。statusKey 已由状态机按 SPEC 6.6 提供时，只有渲染文本
 * 不同才会追加第二条；同一文案（例如 same-language / 加载中）只显示一次。
 */
const PHASE_PROMPTS: Partial<Record<WordPhase | SentencePhase, L10nKey>> = {
  'word-gate-no-ai': 'config-required-message',
  'same-language': 'same-language-message',
  'word-dict-loading': 'card-status-loading',
  'word-ai-pending': 'card-status-translating',
  'sentence-connecting': 'card-status-connecting',
  'sentence-streaming': 'card-status-translating',
}

interface RenderedMessage {
  kind: 'status' | 'error' | 'note'
  key: L10nKey
  text: string
  tone?: 'info' | 'warning'
}

/** 空白字符串按缺失处理；返回 trim 后的值，供文本与按钮 URL 共同使用。 */
function cleanText(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

/** SPEC 6.3：IPA 以斜杠包裹；已经带有包裹符时不重复添加。 */
function formatIpa(value: string): string {
  return value.startsWith('/') && value.endsWith('/') && value.length >= 2
    ? value
    : `/${value}/`
}

function isCancelledError(error: NonNullable<CardState['error']>): boolean {
  return error.cancelled === true || error.code === ERROR_CODES.cancelled
}

function maxScrollTop(element: HTMLElement): number {
  return Math.max(0, element.scrollHeight - element.clientHeight)
}

/**
 * 自动滚动判定必须使用浏览器实际可滚动上限（scrollHeight - clientHeight），
 * 不能直接拿 scrollTop 与 scrollHeight 比较。
 */
function isNearBottom(element: HTMLElement): boolean {
  const max = maxScrollTop(element)
  if (max <= 0) return true
  return max - element.scrollTop <= AUTO_SCROLL_THRESHOLD_PX
}

/**
 * 通过一次注入的 style 元素提供卡片视觉契约（TECHNICAL 3.3 / FR-CARD-06）。
 * 颜色、背景、边框均带 Zotero 变量与 fallback；不引用远程资源。
 */
const CARD_STYLE = `
[data-ztr-card] {
  position: fixed;
  z-index: 10000;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: 360px;
  max-width: calc(100vw - 24px);
  max-height: min(60vh, 480px);
  border: 1px solid var(--material-border, var(--color-border, #d7dad7));
  border-radius: 6px;
  background: var(--material-toolbar, var(--material-background, #fff));
  color: var(--fill-primary, #222);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.18), 0 8px 24px rgba(0, 0, 0, 0.22);
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: 13px;
  line-height: 1.45;
  user-select: text;
  -moz-user-select: text;
}
[data-ztr-card] [hidden] {
  display: none !important;
}
[data-ztr-card] .zt-card-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px 6px;
}
[data-ztr-card] .zt-card-title {
  min-width: 0;
  font-weight: 600;
  overflow-wrap: anywhere;
}
[data-ztr-card] .zt-card-original {
  min-width: 0;
  color: var(--fill-secondary, #666);
  font-size: 12px;
  overflow-wrap: anywhere;
}
[data-ztr-card] .zt-card-pos {
  flex: none;
  padding: 0 4px;
  border: 1px solid var(--material-border, var(--color-border, #d7dad7));
  border-radius: 4px;
  color: var(--fill-secondary, #666);
  font-size: 11px;
}
[data-ztr-card] .zt-card-close {
  margin-left: auto;
  flex: none;
}
[data-ztr-card] .zt-card-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 0 10px 8px;
}
[data-ztr-card] .zt-card-body:focus-visible {
  outline: 2px solid var(--fill-primary, #222);
  outline-offset: -2px;
}
[data-ztr-card] .zt-card-pronunciation {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin: 2px 0 6px;
}
[data-ztr-card] .zt-card-ipa {
  color: var(--fill-secondary, #666);
  overflow-wrap: anywhere;
}
[data-ztr-card] .zt-card-pronounce {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  color: var(--fill-secondary, #666);
  background: transparent;
  cursor: pointer;
}
[data-ztr-card] .zt-card-pronounce:hover {
  color: var(--fill-primary, #222);
  background: var(--fill-quaternary, rgba(128, 128, 128, 0.18));
}
[data-ztr-card] .zt-card-pronounce:focus-visible {
  outline: 2px solid var(--fill-primary, #222);
  outline-offset: 1px;
}
[data-ztr-card] .zt-card-pronounce svg {
  display: block;
  width: 14px;
  height: 14px;
  fill: currentColor;
}
[data-ztr-card] .zt-card-section {
  margin: 6px 0;
}
[data-ztr-card] .zt-card-label {
  margin-bottom: 2px;
  color: var(--fill-secondary, #666);
  font-size: 11px;
}
[data-ztr-card] [data-ztr-role="meaning"],
[data-ztr-card] [data-ztr-role="definition"],
[data-ztr-card] [data-ztr-role="translation"] {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
[data-ztr-card] [data-ztr-role="definition"] {
  color: var(--fill-secondary, #666);
}
[data-ztr-card] .zt-card-status-area {
  margin: 6px 0;
}
[data-ztr-card] [data-ztr-role="status"],
[data-ztr-card] [data-ztr-role="note"] {
  font-size: 12px;
  color: var(--fill-secondary, #666);
}
[data-ztr-card] [data-ztr-role="error"] {
  font-size: 12px;
  color: var(--fill-critical, #b3261e);
}
[data-ztr-card] [data-ztr-role="note"][data-tone="warning"] {
  color: var(--fill-warning, #8a5300);
  border-left: 3px solid currentColor;
  padding-left: 6px;
}
[data-ztr-card] [data-ztr-role="note"][data-tone="info"] {
  color: var(--fill-secondary, #666);
}
[data-ztr-card] button {
  font: inherit;
  cursor: pointer;
  user-select: none;
  -moz-user-select: none;
}
[data-ztr-card] .zt-card-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 6px 10px 8px;
}
[data-ztr-card] .zt-card-skeleton {
  width: 60%;
  height: 1em;
  margin-top: 4px;
  border-radius: 3px;
  background: var(--fill-quaternary, rgba(128, 128, 128, 0.18));
}
`

function ensureCardStyle(doc: Document): void {
  if (STYLED_DOCUMENTS.has(doc)) return
  if (doc.querySelector(`style[${STYLE_MARKER_ATTR}]`)) {
    STYLED_DOCUMENTS.add(doc)
    return
  }
  const style = doc.createElement('style')
  style.setAttribute(STYLE_MARKER_ATTR, '')
  style.textContent = CARD_STYLE
  const parent = doc.head ?? doc.documentElement
  if (!parent) return
  parent.appendChild(style)
  STYLED_DOCUMENTS.add(doc)
}

const SVG_NS = 'http://www.w3.org/2000/svg'

/** 发音图标：实心扬声器 + 两条声波弧线，颜色继承 currentColor。 */
function createPronounceIcon(doc: Document): Element {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')

  const cone = doc.createElementNS(SVG_NS, 'path')
  cone.setAttribute(
    'd',
    'M7.5 2.6 4.2 5.3H2.4a.8.8 0 0 0-.8.8v3.8a.8.8 0 0 0 .8.8h1.8l3.3 2.7a.5.5 0 0 0 .8-.4V3a.5.5 0 0 0-.8-.4Z',
  )

  const arcs = doc.createElementNS(SVG_NS, 'path')
  arcs.setAttribute('d', 'M10.6 5.2a3.4 3.4 0 0 1 0 5.6M12.4 3.4a5.6 5.6 0 0 1 0 9.2')
  arcs.setAttribute('fill', 'none')
  arcs.setAttribute('stroke', 'currentColor')
  arcs.setAttribute('stroke-width', '1.3')
  arcs.setAttribute('stroke-linecap', 'round')

  svg.append(cone, arcs)
  return svg
}

/**
 * 创建单张卡片视图。DOM 在 create 时构建，mount 时注入样式并追加到 body；
 * 之后的 update 只修改文本/可见性，复用所有节点（尤其是 translation 的
 * aria-live 区域与文本节点），避免流式更新破坏读屏播报、选区或焦点。
 */
export function createCardView(
  doc: Document,
  localizer: Localizer,
  callbacks: CardViewCallbacks,
): CardView {
  const t = localizer.t.bind(localizer)

  const root = doc.createElement('div')
  root.className = 'zt-card'
  root.setAttribute(DOM.cardAttr, '')
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-label', t('card-title-translate'))

  const header = doc.createElement('div')
  header.className = 'zt-card-header'

  const titleEl = doc.createElement('span')
  titleEl.className = 'zt-card-title'
  titleEl.setAttribute(DOM.roleAttr, 'title')

  const originalEl = doc.createElement('span')
  originalEl.className = 'zt-card-original'
  originalEl.setAttribute(DOM.roleAttr, 'original-word')
  originalEl.hidden = true

  const posEl = doc.createElement('span')
  posEl.className = 'zt-card-pos'
  posEl.setAttribute(DOM.roleAttr, 'pos')
  posEl.hidden = true

  const closeButton = doc.createElement('button')
  closeButton.type = 'button'
  closeButton.className = 'zt-card-close'
  closeButton.setAttribute(DOM.actionAttr, 'close')
  closeButton.textContent = t('card-close')
  closeButton.setAttribute('aria-label', t('card-close'))

  header.append(titleEl, originalEl, posEl, closeButton)

  const body = doc.createElement('div')
  body.className = 'zt-card-body'
  body.tabIndex = 0

  const pronunciationRow = doc.createElement('div')
  pronunciationRow.className = 'zt-card-pronunciation'
  pronunciationRow.hidden = true

  const ipaEl = doc.createElement('span')
  ipaEl.className = 'zt-card-ipa'
  ipaEl.setAttribute(DOM.roleAttr, 'ipa')
  ipaEl.hidden = true

  const pronounceButton = doc.createElement('button')
  pronounceButton.type = 'button'
  pronounceButton.className = 'zt-card-pronounce'
  pronounceButton.setAttribute(DOM.roleAttr, 'audio')
  pronounceButton.setAttribute(DOM.actionAttr, 'pronounce')
  pronounceButton.setAttribute('aria-label', t('card-pronounce'))
  pronounceButton.setAttribute('title', t('card-pronounce'))
  pronounceButton.appendChild(createPronounceIcon(doc))
  pronounceButton.hidden = true

  pronunciationRow.append(ipaEl, pronounceButton)

  const meaningSection = doc.createElement('div')
  meaningSection.className = 'zt-card-section'
  meaningSection.hidden = true
  const meaningLabel = doc.createElement('div')
  meaningLabel.className = 'zt-card-label'
  meaningLabel.textContent = t('card-meaning-label')
  const meaningEl = doc.createElement('div')
  meaningEl.className = 'zt-card-text'
  meaningEl.setAttribute(DOM.roleAttr, 'meaning')
  const meaningSkeleton = doc.createElement('div')
  meaningSkeleton.className = 'zt-card-skeleton'
  meaningSkeleton.setAttribute('aria-hidden', 'true')
  meaningSkeleton.hidden = true
  meaningSection.append(meaningLabel, meaningEl, meaningSkeleton)

  const definitionSection = doc.createElement('div')
  definitionSection.className = 'zt-card-section'
  definitionSection.hidden = true
  const definitionLabel = doc.createElement('div')
  definitionLabel.className = 'zt-card-label'
  definitionLabel.textContent = t('card-definition-label')
  const definitionEl = doc.createElement('div')
  definitionEl.className = 'zt-card-text'
  definitionEl.setAttribute(DOM.roleAttr, 'definition')
  definitionSection.append(definitionLabel, definitionEl)

  const translationSection = doc.createElement('div')
  translationSection.className = 'zt-card-section'
  translationSection.hidden = true
  const translationEl = doc.createElement('div')
  translationEl.className = 'zt-card-translation'
  translationEl.setAttribute(DOM.roleAttr, 'translation')
  translationEl.setAttribute('aria-live', 'polite')
  const translationTextNode = doc.createTextNode('')
  translationEl.appendChild(translationTextNode)
  translationSection.appendChild(translationEl)

  const messagesEl = doc.createElement('div')
  messagesEl.className = 'zt-card-status-area'
  messagesEl.hidden = true

  body.append(
    pronunciationRow,
    meaningSection,
    definitionSection,
    translationSection,
    messagesEl,
  )

  const footer = doc.createElement('div')
  footer.className = 'zt-card-footer'
  footer.hidden = true

  const retryButton = doc.createElement('button')
  retryButton.type = 'button'
  retryButton.className = 'zt-card-retry'
  retryButton.setAttribute(DOM.actionAttr, 'retry')
  retryButton.textContent = t('card-retry')
  retryButton.hidden = true

  const settingsButton = doc.createElement('button')
  settingsButton.type = 'button'
  settingsButton.className = 'zt-card-open-settings'
  settingsButton.setAttribute(DOM.actionAttr, 'open-settings')
  settingsButton.textContent = t('card-open-settings')
  settingsButton.hidden = true

  footer.append(retryButton, settingsButton)

  root.append(header, body, footer)

  let destroyed = false
  let mounted = false
  let currentAudioUrl: string | undefined
  let lastMessageSignature: string | null = null

  function setText(element: HTMLElement, value: string): void {
    if (element.textContent !== value) element.textContent = value
  }

  function setVisible(element: HTMLElement, visible: boolean): void {
    element.hidden = !visible
  }

  function scrollToBottom(): void {
    body.scrollTop = maxScrollTop(body)
  }

  function handleBodyKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
    const max = maxScrollTop(body)
    if (max <= 0) return
    const page = Math.max(1, Math.floor(body.clientHeight * 0.9))
    let target: number
    switch (event.key) {
      case 'ArrowDown':
        target = body.scrollTop + KEY_SCROLL_STEP_PX
        break
      case 'ArrowUp':
        target = body.scrollTop - KEY_SCROLL_STEP_PX
        break
      case 'PageDown':
        target = body.scrollTop + page
        break
      case 'PageUp':
        target = body.scrollTop - page
        break
      case 'Home':
        target = 0
        break
      case 'End':
        target = max
        break
      default:
        return
    }
    body.scrollTop = clamp(target, 0, max)
    event.preventDefault()
  }

  const onCloseClick = (): void => callbacks.onClose()
  const onRetryClick = (): void => callbacks.onRetry()
  const onSettingsClick = (): void => callbacks.onOpenSettings()
  const onPronounceClick = (): void => {
    if (currentAudioUrl) callbacks.onPronounce(currentAudioUrl)
  }

  closeButton.addEventListener('click', onCloseClick)
  retryButton.addEventListener('click', onRetryClick)
  settingsButton.addEventListener('click', onSettingsClick)
  pronounceButton.addEventListener('click', onPronounceClick)
  body.addEventListener('keydown', handleBodyKeydown)

  /** 收集状态、相位固定提示、错误与注记；按渲染文本去重（同一条文案只显示一次）。 */
  function collectMessages(state: CardState): RenderedMessage[] {
    const messages: RenderedMessage[] = []
    const seenText = new Set<string>()
    const push = (
      kind: RenderedMessage['kind'],
      key: L10nKey,
      params?: Record<string, string | number>,
      tone?: 'info' | 'warning',
    ): void => {
      const text = t(key, params).trim()
      if (!text || seenText.has(text)) return
      seenText.add(text)
      messages.push({ kind, key, text, tone })
    }

    if (state.statusKey) push('status', state.statusKey)
    const phaseKey = PHASE_PROMPTS[state.phase]
    if (phaseKey) push('status', phaseKey)
    if (state.error && !isCancelledError(state.error)) {
      push('error', state.error.messageKey)
    }
    for (const note of state.notes ?? []) {
      push(
        'note',
        note.key,
        note.params,
        note.tone === 'warning' ? 'warning' : 'info',
      )
    }
    return messages
  }

  function renderMessages(messages: RenderedMessage[]): void {
    const signature = messages
      .map(message => `${message.kind}\u0000${message.tone ?? ''}\u0000${message.key}\u0000${message.text}`)
      .join('\u0001')
    if (signature === lastMessageSignature) return
    lastMessageSignature = signature

    messagesEl.replaceChildren()
    for (const message of messages) {
      const node = doc.createElement('div')
      node.className = `zt-card-message zt-card-${message.kind}`
      node.setAttribute(DOM.roleAttr, message.kind)
      if (message.kind === 'note') {
        const tone = message.tone ?? 'info'
        node.setAttribute('data-tone', tone)
        node.classList.add(`zt-card-note-${tone}`)
      }
      node.textContent = message.text
      messagesEl.appendChild(node)
    }
    messagesEl.hidden = messages.length === 0
  }

  function setTranslation(value: string): boolean {
    const previous = translationTextNode.data
    if (previous === value) return false
    // 复用同一个文本节点：流式增量不会替换 aria-live 区域或其选区锚点。
    // 纯追加走 appendData，浏览器与 jsdom 都会保留选区偏移；其余情况仍
    // 只改文本节点内容，不替换节点本身。
    if (value.startsWith(previous)) {
      translationTextNode.appendData(value.slice(previous.length))
    }
    else if (previous.startsWith(value)) {
      translationTextNode.deleteData(value.length, previous.length - value.length)
    }
    else {
      translationTextNode.data = value
    }
    return true
  }

  function update(state: CardState): void {
    if (destroyed) return

    const sentenceBranch = state.branch === 'sentence'
    // 句子卡片只显示译文（FR-SENT-03）；gate/same-language 只显示提示，
    // 不渲染任何词典或 AI 字段（FR-ERR-01、SPEC 6.6）。
    const showWordContent = !sentenceBranch
      && state.phase !== 'word-gate-no-ai'
      && state.phase !== 'same-language'
    root.setAttribute(DOM.phaseAttr, state.phase)

    const title = showWordContent
      ? cleanText(state.titleText) ?? t('card-title-translate')
      : t('card-title-translate')
    setText(titleEl, title)

    const original = showWordContent && state.showOriginal
      ? cleanText(state.originalWord)
      : undefined
    setVisible(originalEl, !!original)
    setText(originalEl, original ? t('card-original-word', { word: original }) : '')

    const pos = showWordContent ? cleanText(state.partOfSpeech) : undefined
    setVisible(posEl, !!pos)
    setText(posEl, pos ?? '')

    const ipa = showWordContent ? cleanText(state.ipa) : undefined
    setVisible(ipaEl, !!ipa)
    setText(ipaEl, ipa ? formatIpa(ipa) : '')

    const audioUrl = showWordContent ? cleanText(state.audioUrl) : undefined
    currentAudioUrl = audioUrl
    setVisible(pronounceButton, !!audioUrl)
    setVisible(pronunciationRow, !!ipa || !!audioUrl)

    const meaning = showWordContent ? cleanText(state.meaningInContext) : undefined
    const meaningSkeletonVisible = showWordContent
      && state.phase === 'word-ai-pending'
      && !meaning
    setVisible(meaningSection, !!meaning || meaningSkeletonVisible)
    setVisible(meaningSkeleton, meaningSkeletonVisible)
    setText(meaningEl, meaning ?? '')

    const definition = showWordContent ? cleanText(state.englishDefinition) : undefined
    setVisible(definitionSection, !!definition)
    setText(definitionEl, definition ?? '')

    const showTranslation = sentenceBranch && state.phase !== 'same-language'
    setVisible(translationSection, showTranslation)
    if (showTranslation) {
      const translation = state.phase === 'sentence-complete'
        ? state.translation.trim()
        : state.translation
      const wasNearBottom = isNearBottom(body)
      const changed = setTranslation(translation)
      if (changed && wasNearBottom) scrollToBottom()
    }

    renderMessages(collectMessages(state))

    setVisible(retryButton, state.canRetry)
    setVisible(settingsButton, state.canOpenSettings)
    setVisible(footer, state.canRetry || state.canOpenSettings)
  }

  function mount(): void {
    if (destroyed || mounted) return
    ensureCardStyle(doc)
    if (root.parentNode) {
      mounted = true
      return
    }
    const parent = doc.body ?? doc.documentElement
    if (!parent) return
    parent.appendChild(root)
    mounted = true
  }

  function setPosition(position: CardPosition): void {
    if (destroyed) return
    if (Number.isFinite(position.left)) root.style.left = `${position.left}px`
    if (Number.isFinite(position.top)) root.style.top = `${position.top}px`
    if (Number.isFinite(position.maxHeight)) {
      root.style.maxHeight = `${Math.max(0, position.maxHeight)}px`
    }
  }

  function measure(): { width: number; height: number } {
    if (destroyed) return { width: 0, height: 0 }
    const rect = root.getBoundingClientRect()
    const width = Number.isFinite(rect.width) && rect.width > 0
      ? rect.width
      : root.offsetWidth || 0
    const height = Number.isFinite(rect.height) && rect.height > 0
      ? rect.height
      : root.offsetHeight || 0
    return { width, height }
  }

  function contains(node: Node): boolean {
    return !destroyed && !!node && root.contains(node)
  }

  function destroy(): void {
    if (destroyed) return
    destroyed = true
    mounted = false
    closeButton.removeEventListener('click', onCloseClick)
    retryButton.removeEventListener('click', onRetryClick)
    settingsButton.removeEventListener('click', onSettingsClick)
    pronounceButton.removeEventListener('click', onPronounceClick)
    body.removeEventListener('keydown', handleBodyKeydown)
    if (root.parentNode) root.parentNode.removeChild(root)
  }

  return {
    mount,
    setPosition,
    measure,
    update,
    getElement: () => root,
    contains,
    destroy,
  }
}

/** 创建卡片视图工厂；localizer 由组合根统一注入。 */
export function createCardViewFactory(deps: CardViewDeps): CardViewFactory {
  if (!deps?.localizer) {
    throw new TypeError('createCardViewFactory requires a localizer')
  }
  const { localizer } = deps
  return {
    create(doc: Document, callbacks: CardViewCallbacks): CardView {
      return createCardView(doc, localizer, callbacks)
    },
  }
}
