import { CONTEXT, DOM, PLUGIN_ID } from '../../foundation/constants'
import type {
  ContextExtractor,
  CredentialsService,
  Localizer,
  Positioning,
  ReaderIntegration,
  SelectionAnalyzer,
  SettingsService,
  TranslationController,
} from '../../foundation/interfaces'
import type { Logger, ZoteroFacade } from '../../foundation/ports'
import type {
  ClassificationResult,
  PdfPageChar,
  PdfSelection,
  ReaderPopupEvent,
  Rect,
  SelectionIdentity,
  SelectionInput,
  SettingsSnapshot,
  TranslationContext,
  WordContext,
} from '../../foundation/types'
import { createToken } from '../../foundation/util'

const POPUP_EVENT = 'renderTextSelectionPopup'

/** Marks every button that belongs to the reader popup extension. */
const BUSY_ATTR = 'data-ztr-busy'

/**
 * Optional positional hints. Zotero 10.0.8 only forwards `annotation` in
 * `params`, but older/experimental reader builds may provide these too; they
 * are read defensively so the handler never depends on their presence.
 */
interface RawPopupParams {
  annotation: {
    text?: unknown
    position?: unknown
    pageLabel?: unknown
    readOnly?: unknown
  }
  rect?: unknown
  anchorPoint?: unknown
}

interface CapturedSelection {
  /** Document that owns the captured Range; for PDF this is the viewer iframe. */
  doc: Document
  range: Range
  rect?: Rect
}

interface ViewCandidate {
  doc: Document
  /** Iframe element in the popup document when the selection lives in a child view. */
  frame: Element | null
}

interface SelectionRecord {
  token: string
  doc: Document
  reader: unknown
  selection: SelectionInput
  range: Range | null
  /** Document containing the selection; differs from `doc` for PDF/EPUB views. */
  selectionDoc: Document | null
  /** PDF source selection from the reader's character data, when available. */
  pdfSelection: PdfSelection | null
  identity: SelectionIdentity
  button: HTMLButtonElement
  /** Bumped per popup render; an async click from an older render is discarded. */
  generation: number
  /** True while this click is resolving credentials/building the context. */
  building: boolean
}

export interface ReaderIntegrationDeps {
  facade: ZoteroFacade
  controller: TranslationController
  selection: SelectionAnalyzer
  context: ContextExtractor
  positioning: Positioning
  settings: SettingsService
  credentials: CredentialsService
  /** Fluent-backed localizer; `locale` is accepted as a compatibility alias. */
  localizer?: Localizer
  locale?: Localizer
  pluginId?: string
  pluginID?: string
  logger?: Logger
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object'
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function normalizeAnchorPoint(value: unknown): readonly [number, number] | undefined {
  if (!Array.isArray(value) || value.length < 2) return undefined
  const x = finiteNumber(value[0])
  const y = finiteNumber(value[1])
  return x === undefined || y === undefined ? undefined : [x, y]
}

function normalizeRect(value: unknown): Rect | undefined {
  if (!Array.isArray(value) || value.length < 4) return undefined
  const left = finiteNumber(value[0])
  const top = finiteNumber(value[1])
  const right = finiteNumber(value[2])
  const bottom = finiteNumber(value[3])
  if (left === undefined || top === undefined || right === undefined || bottom === undefined) {
    return undefined
  }
  if (right < left || bottom < top) return undefined
  return { left, top, right, bottom, width: right - left, height: bottom - top }
}

/**
 * Snapshot the union of non-empty client rects. Rects are read synchronously in
 * the popup event because the live Range/Selection can disappear afterwards.
 */
function rangeRect(range: Range): Rect | undefined {
  let rects: DOMRectList
  try {
    rects = range.getClientRects()
  }
  catch {
    return undefined
  }
  if (!rects || rects.length === 0) return undefined

  let left = Number.POSITIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  let found = false
  for (let index = 0; index < rects.length; index += 1) {
    const item = rects[index]
    if (!item) continue
    const itemLeft = finiteNumber(item.left)
    const itemTop = finiteNumber(item.top)
    const itemRight = finiteNumber(item.right)
    const itemBottom = finiteNumber(item.bottom)
    if (
      itemLeft === undefined
      || itemTop === undefined
      || itemRight === undefined
      || itemBottom === undefined
    ) {
      continue
    }
    const width = finiteNumber(item.width) ?? itemRight - itemLeft
    const height = finiteNumber(item.height) ?? itemBottom - itemTop
    if (!(width > 0) || !(height > 0)) continue
    found = true
    left = Math.min(left, itemLeft)
    top = Math.min(top, itemTop)
    right = Math.max(right, itemRight)
    bottom = Math.max(bottom, itemBottom)
  }
  if (!found) return undefined
  return { left, top, right, bottom, width: right - left, height: bottom - top }
}

function isIframeElement(value: unknown): value is Element {
  if (!value || typeof value !== 'object') return false
  try {
    const element = value as Element
    return element.nodeType === 1 && (element.nodeName ?? '').toLowerCase() === 'iframe'
  }
  catch {
    return false
  }
}

function iframeDocument(frame: unknown): Document | null {
  if (!frame || typeof frame !== 'object') return null
  const element = frame as {
    contentDocument?: Document | null
    contentWindow?: { document?: Document | null } | null
  }
  try {
    if (element.contentDocument) return element.contentDocument
  }
  catch {
    // Fall through to contentWindow.document.
  }
  try {
    return element.contentWindow?.document ?? null
  }
  catch {
    return null
  }
}

/**
 * Candidate documents that may hold the live selection, in priority order.
 * In Zotero 10 the popup lives in the outer reader UI document while PDF text
 * and its DOM Selection live in the nested PDF viewer iframe.
 */
function selectionCandidates(popupDoc: Document): ViewCandidate[] {
  const candidates: ViewCandidate[] = []
  const seen = new Set<Document>()
  const add = (doc: Document | null | undefined, frame: Element | null): void => {
    if (!doc || seen.has(doc)) return
    seen.add(doc)
    candidates.push({ doc, frame })
  }
  const addFrame = (frame: Element | null | undefined): void => {
    if (!frame) return
    add(iframeDocument(frame), frame)
  }

  // The focused view is the one the user just selected in.
  try {
    const active = popupDoc.activeElement
    if (isIframeElement(active)) addFrame(active)
  }
  catch {
    // Inaccessible active element; keep probing.
  }

  // The native view container paired with the React view that hosts the popup.
  try {
    const popup = popupDoc.querySelector('.selection-popup')
    const view = popup?.closest('.primary-view, .secondary-view') ?? null
    if (view) {
      const isPrimary = view.classList.contains('primary-view')
      const container = popupDoc.querySelector(isPrimary ? '#primary-view' : '#secondary-view')
      addFrame(container?.querySelector(':scope > iframe') ?? null)
    }
  }
  catch {
    // The generic iframe scan below still runs.
  }

  // Every nested view document (PDF viewer, EPUB sections, snapshots).
  try {
    for (const frame of Array.from(popupDoc.querySelectorAll('iframe'))) {
      addFrame(frame)
    }
  }
  catch {
    // Inaccessible document tree.
  }

  // Embedded content rendered directly in the popup document.
  add(popupDoc, null)
  return candidates
}

function nonCollapsedSelection(doc: Document): Selection | null {
  let selection: Selection | null
  try {
    selection = doc.getSelection()
  }
  catch {
    return null
  }
  if (!selection) return null
  try {
    return selection.rangeCount > 0 && !selection.isCollapsed ? selection : null
  }
  catch {
    return null
  }
}

/** Range rects are viewport-relative; child-view rects need the iframe offset. */
function translateRect(rect: Rect, dx: number, dy: number): Rect {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return rect
  return {
    left: rect.left + dx,
    top: rect.top + dy,
    right: rect.right + dx,
    bottom: rect.bottom + dy,
    width: rect.width,
    height: rect.height,
  }
}

function frameOffset(frame: Element | null): { dx: number; dy: number } {
  if (!frame) return { dx: 0, dy: 0 }
  try {
    const rect = frame.getBoundingClientRect()
    return {
      dx: finiteNumber(rect?.left) ?? 0,
      dy: finiteNumber(rect?.top) ?? 0,
    }
  }
  catch {
    return { dx: 0, dy: 0 }
  }
}

function captureSelection(popupDoc: Document): CapturedSelection | null {
  for (const candidate of selectionCandidates(popupDoc)) {
    const selection = nonCollapsedSelection(candidate.doc)
    if (!selection) continue

    let liveRange: Range
    try {
      liveRange = selection.getRangeAt(0)
    }
    catch {
      continue
    }

    // Read client rects from the live range before cloning: geometry is only
    // reliable during the popup event, and cloneRange() is not guaranteed to
    // carry the same geometry in every embedding.
    let rect = rangeRect(liveRange)

    let range: Range
    try {
      range = liveRange.cloneRange()
    }
    catch {
      continue
    }

    if (rect) {
      const { dx, dy } = frameOffset(candidate.frame)
      rect = translateRect(rect, dx, dy)
    }
    return { doc: candidate.doc, range, ...(rect ? { rect } : {}) }
  }
  return null
}

/** Fallback anchor when no DOM Selection is available but the popup is laid out. */
function selectionPopupRect(doc: Document): Rect | undefined {
  try {
    const popup = doc.querySelector('.selection-popup')
    if (!popup) return undefined
    const rect = popup.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0)) return undefined
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    }
  }
  catch {
    return undefined
  }
}

function positionKey(position: unknown): string {
  if (position === undefined || position === null) return ''
  if (typeof position === 'string') return position
  if (typeof position === 'number' || typeof position === 'boolean') return String(position)
  try {
    const serialized = JSON.stringify(position)
    if (typeof serialized === 'string') return serialized
  }
  catch {
    // Circular structures fall through to String(), which is still stable.
  }
  try {
    return String(position)
  }
  catch {
    return ''
  }
}

function makeIdentity(
  text: string,
  position: unknown,
  pageLabel: string | undefined,
): SelectionIdentity {
  return {
    text,
    positionKey: positionKey(position),
    ...(pageLabel === undefined ? {} : { pageLabel }),
  }
}

function sameIdentity(a: SelectionIdentity, b: SelectionIdentity): boolean {
  return a.text === b.text
    && a.positionKey === b.positionKey
    && (a.pageLabel ?? '') === (b.pageLabel ?? '')
}

function identityKey(identity: SelectionIdentity): string {
  return `${identity.text}\u0000${identity.positionKey}\u0000${identity.pageLabel ?? ''}`
}

function readOnlyState(value: unknown): boolean | undefined {
  if (!isRecord(value)) return undefined
  try {
    return value.readOnly === true ? true : value.readOnly === false ? false : undefined
  }
  catch {
    return undefined
  }
}

/**
 * Read-only readers never render the native selection popup, but previews and
 * future reader modes may dispatch this event anyway. Check the same signals
 * the reader exposes internally without letting a failed probe break injection.
 */
function readerIsReadOnly(reader: unknown): boolean {
  if (!isRecord(reader)) return false

  try {
    const probe = reader._isReadOnly
    if (typeof probe === 'function' && probe.call(reader) === true) return true
  }
  catch {
    // Ignore; other signals may still be readable.
  }
  try {
    const probe = reader.isReadOnly
    if (typeof probe === 'function' && probe.call(reader) === true) return true
    if (probe === true) return true
    if (reader.readOnly === true) return true
  }
  catch {
    // Ignore.
  }

  const candidates: unknown[] = [reader.readOnly]
  try {
    candidates.push(reader._state, reader.state)
    const internal = reader._internalReader
    if (isRecord(internal)) candidates.push(internal._state, internal.state)
  }
  catch {
    // Ignore inaccessible private state.
  }
  for (const candidate of candidates) {
    if (readOnlyState(candidate) === true) return true
  }
  return false
}

function findTranslateButton(target: EventTarget | null): HTMLButtonElement | null {
  let node = target as Node | null
  while (node) {
    if (node.nodeType === 1) {
      const element = node as Element
      try {
        if (element.getAttribute(DOM.translateButtonAttr) !== null) {
          return element as HTMLButtonElement
        }
      }
      catch {
        // Not an element we can inspect.
      }
    }
    node = node.parentNode
  }
  return null
}

function isWordContext(value: unknown): value is WordContext {
  if (!isRecord(value)) return false
  return value.sentence === null || typeof value.sentence === 'string'
}

function isClassification(value: unknown): value is ClassificationResult {
  if (!isRecord(value)) return false
  if (value.kind !== 'empty' && value.kind !== 'word' && value.kind !== 'sentence') {
    return false
  }
  return typeof value.text === 'string'
}

/**
 * Reader integration:
 * - registers one `renderTextSelectionPopup` listener with the Zotero facade;
 * - synchronously appends a translate button and snapshots the live selection;
 * - delegates clicks through one capture listener per reader document so cloned
 *   buttons (the reader clones appended nodes) keep working;
 * - closes the floating card for outside clicks, Escape, scrolling, resizing and
 *   reader tab/page changes.
 */
export function createReaderIntegration(deps: ReaderIntegrationDeps): ReaderIntegration {
  if (!deps || typeof deps !== 'object') {
    throw new TypeError('createReaderIntegration requires dependencies')
  }
  const {
    facade,
    controller,
    selection,
    context: contextExtractor,
    positioning,
    settings: settingsService,
    credentials,
  } = deps
  const localizer = deps.localizer ?? deps.locale
  if (
    !facade
    || !controller
    || !selection
    || !contextExtractor
    || !positioning
    || !settingsService
    || !credentials
    || !localizer
  ) {
    throw new TypeError('createReaderIntegration requires all reader services')
  }
  const activeLocalizer: Localizer = localizer
  const pluginId = deps.pluginId ?? deps.pluginID ?? PLUGIN_ID
  const logger = deps.logger

  /** token → snapshot for the popup render that produced it. */
  const records = new Map<string, SelectionRecord>()
  /** One capture-phase delegation set per reader document. */
  const docCleanups = new Map<Document, () => void>()
  /** Invalidates in-flight clicks when the same document renders a new popup. */
  const docGenerations = new Map<Document, number>()
  /** Last identity seen per document; same-selection re-renders keep the generation. */
  const docIdentities = new Map<Document, SelectionIdentity>()
  /** Prevents two tokens of the same identity from starting concurrent work. */
  const pendingIdentities = new Set<string>()

  let registered = false
  let stopped = false
  let currentIdentity: SelectionIdentity | null = null

  function debug(event: string, fields?: Record<string, unknown>): void {
    try {
      logger?.debug(event, fields)
    }
    catch {
      // Logging is best-effort.
    }
  }

  function warn(event: string, fields?: Record<string, unknown>): void {
    try {
      logger?.warn(event, fields)
    }
    catch {
      // Logging is best-effort.
    }
  }

  function error(event: string, fields?: Record<string, unknown>): void {
    try {
      logger?.error(event, fields)
    }
    catch {
      // Logging is best-effort.
    }
  }

  function hasActiveCard(): boolean {
    try {
      return controller.hasActiveCard() === true
    }
    catch {
      return false
    }
  }

  function isInFlight(identity: SelectionIdentity): boolean {
    try {
      return controller.isInFlight(identity) === true
    }
    catch {
      return false
    }
  }

  function cardContains(node: Node): boolean {
    try {
      return controller.cardContains(node) === true
    }
    catch {
      return false
    }
  }

  function closeCard(reason: string): void {
    currentIdentity = null
    if (!hasActiveCard()) return
    try {
      controller.close(reason)
    }
    catch {
      warn('reader.card-close-failed', { reason })
    }
  }

  function isTranslatable(text: string): boolean {
    try {
      return selection.isTranslatable(text) === true
    }
    catch {
      warn('reader.selection-check-failed')
      return false
    }
  }

  function translateButtonLabel(): string {
    try {
      return activeLocalizer.t('translate-button')
    }
    catch {
      return ''
    }
  }

  function tokenButtons(doc: Document, record: SelectionRecord): HTMLButtonElement[] {
    const buttons = new Set<HTMLButtonElement>([record.button])
    try {
      const nodes = doc.querySelectorAll(`[${DOM.selectionIdAttr}]`)
      for (const node of Array.from(nodes)) {
        if (node.getAttribute(DOM.selectionIdAttr) === record.token) {
          buttons.add(node as HTMLButtonElement)
        }
      }
    }
    catch {
      // A detached document is fine; only the snapshot button remains.
    }
    return [...buttons]
  }

  /**
   * During context construction the button is disabled so rapid repeated clicks
   * cannot start duplicate work. While the controller reports an in-flight
   * request the button stays visually weak but remains clickable for the
   * completed/error case handled by FR-TRIG-09.
   */
  function setTokenBusy(
    record: SelectionRecord,
    busy: boolean,
    disabled: boolean,
  ): void {
    let buttons: HTMLButtonElement[]
    try {
      buttons = tokenButtons(record.doc, record)
    }
    catch {
      buttons = [record.button]
    }
    for (const button of buttons) {
      try {
        if (busy) {
          button.setAttribute('aria-busy', 'true')
          button.setAttribute(BUSY_ATTR, '')
        }
        else {
          button.removeAttribute('aria-busy')
          button.removeAttribute(BUSY_ATTR)
        }
        button.disabled = busy && disabled
      }
      catch {
        // The popup may already be detached.
      }
    }
  }

  /**
   * Drop snapshots whose popup DOM is gone. The reader replaces the custom
   * section contents on every render, so without this the token map would
   * retain selection text and ranges for the lifetime of the session. Records
   * that are still building a translation are kept so an in-progress click is
   * not cancelled by an unrelated re-render.
   */
  function pruneDocRecords(doc: Document): void {
    let nodes: Element[]
    try {
      nodes = Array.from(doc.querySelectorAll(`[${DOM.selectionIdAttr}]`))
    }
    catch {
      return
    }
    const present = new Set<string>()
    for (const node of nodes) {
      const token = node.getAttribute(DOM.selectionIdAttr)
      if (token) present.add(token)
    }
    for (const [token, record] of records) {
      if (record.doc === doc && !record.building && !present.has(token)) {
        records.delete(token)
      }
    }
  }

  function releaseDoc(doc: Document): void {
    const cleanup = docCleanups.get(doc)
    if (cleanup) {
      docCleanups.delete(doc)
      try {
        cleanup()
      }
      catch {
        // Best-effort DOM cleanup.
      }
    }
    docGenerations.delete(doc)
    docIdentities.delete(doc)
    for (const [token, record] of records) {
      if (record.doc === doc) records.delete(token)
    }
  }

  function handleClick(doc: Document, event: Event): void {
    const button = findTranslateButton(event.target)
    if (!button) return

    event.preventDefault()
    event.stopPropagation()

    let token: string | null = null
    try {
      token = button.getAttribute(DOM.selectionIdAttr)
    }
    catch {
      token = null
    }
    if (!token) {
      warn('reader.translate-skipped', { reason: 'missing-token' })
      return
    }
    const record = records.get(token)
    if (!record || record.doc !== doc) {
      // A new popup render replaced this button; its stale token is inert.
      warn('reader.translate-skipped', { reason: 'stale-token' })
      return
    }
    void beginTranslation(record)
  }

  function handlePointerDown(event: Event): void {
    if (!hasActiveCard()) return
    const target = event.target as Node | null
    if (target && cardContains(target)) return
    // The translate button is handled by the click listener; closing on its
    // pointerdown would race with the retranslate path.
    if (findTranslateButton(event.target)) return
    closeCard('outside-click')
  }

  function handleKeyDown(event: Event): void {
    const key = (event as KeyboardEvent).key
    if (key !== 'Escape' && key !== 'Esc') return
    if (!hasActiveCard()) return
    event.preventDefault()
    event.stopPropagation()
    closeCard('escape')
  }

  function handleScroll(event: Event): void {
    if (!hasActiveCard()) return
    const target = event.target as Node | null
    if (target && cardContains(target)) return
    closeCard('scroll')
  }

  function ensureDocListeners(doc: Document, options: { click?: boolean } = {}): void {
    if (docCleanups.has(doc)) return
    const clickDelegation = options.click !== false
    const view = doc.defaultView

    const onClick = (event: Event): void => handleClick(doc, event)
    const onPointerDown = (event: Event): void => handlePointerDown(event)
    const onKeyDown = (event: Event): void => handleKeyDown(event)
    const onScroll = (event: Event): void => handleScroll(event)
    const onResize = (): void => closeCard('resize')
    const onPageHide = (): void => {
      closeCard('pagehide')
      releaseDoc(doc)
    }
    // `docShellIsActive` changes when the reader tab is switched in Zotero,
    // which is surfaced as a document visibility change inside the iframe.
    const onVisibilityChange = (): void => closeCard('visibility-change')

    const cleanup = (): void => {
      if (clickDelegation) doc.removeEventListener('click', onClick, true)
      doc.removeEventListener('pointerdown', onPointerDown, true)
      doc.removeEventListener('keydown', onKeyDown, true)
      doc.removeEventListener('scroll', onScroll, true)
      doc.removeEventListener('pagehide', onPageHide)
      doc.removeEventListener('visibilitychange', onVisibilityChange)
      view?.removeEventListener('scroll', onScroll, true)
      view?.removeEventListener('resize', onResize)
      view?.removeEventListener('pagehide', onPageHide)
      view?.removeEventListener('visibilitychange', onVisibilityChange)
    }

    try {
      if (clickDelegation) doc.addEventListener('click', onClick, true)
      doc.addEventListener('pointerdown', onPointerDown, true)
      doc.addEventListener('keydown', onKeyDown, true)
      doc.addEventListener('scroll', onScroll, true)
      doc.addEventListener('pagehide', onPageHide)
      doc.addEventListener('visibilitychange', onVisibilityChange)
      view?.addEventListener('scroll', onScroll, true)
      view?.addEventListener('resize', onResize)
      view?.addEventListener('pagehide', onPageHide)
      view?.addEventListener('visibilitychange', onVisibilityChange)
    }
    catch {
      error('reader.doc-listeners-failed')
    }
    docCleanups.set(doc, cleanup)
  }

  async function readAiKey(): Promise<{ key: string | null; configured: boolean }> {
    try {
      const key = await credentials.get('ai')
      if (typeof key === 'string' && key.trim() !== '') {
        return { key, configured: true }
      }
      return { key: null, configured: false }
    }
    catch {
      // Treat an unavailable credential backend as "not configured"; the
      // controller turns that into the config-required card.
      warn('reader.credentials-read-failed', { name: 'ai' })
      return { key: null, configured: false }
    }
  }

  function isCurrent(record: SelectionRecord): boolean {
    if (stopped) return false
    if (records.get(record.token) !== record) return false
    return docGenerations.get(record.doc) === record.generation
  }

  /**
   * PDF 视图按最近交互顺序排列。分栏时另一个视图可能仍保留旧选区，
   * 且可能停在同一页，因此不能固定按 primary 优先。
   *
   * Reading Mode 的 SDT 覆盖层显示时，选区发生在覆盖层的 DOM 中，
   * 底层 PDFView 的 `_selectionRanges` 是切换模式前的旧数据，不能使用。
   */
  function pdfViews(reader: unknown): Array<Record<string, unknown>> {
    if (!isRecord(reader)) return []
    try {
      const internal = reader._internalReader
      if (!isRecord(internal)) return []
      const primary = isRecord(internal._primaryView) ? internal._primaryView : null
      const secondary = isRecord(internal._secondaryView) ? internal._secondaryView : null
      const lastPrimary = internal._lastViewPrimary !== false
      const activeOverlay = isRecord(lastPrimary
        ? internal._primarySDTView
        : internal._secondarySDTView)
      if (activeOverlay) return []
      const ordered = lastPrimary
        ? [primary, secondary]
        : [secondary, primary]
      return ordered.filter((view): view is Record<string, unknown> => view !== null)
    }
    catch {
      return []
    }
  }

  /** 选区文本只比较内容；空格、换行数量由渲染方式决定。 */
  function normalizeSelectionText(value: string): string {
    return value.replace(/\s+/g, ' ').trim()
  }

  function pdfPageChar(value: unknown): PdfPageChar | null {
    if (!isRecord(value)) return null
    try {
      return {
        c: typeof value.c === 'string' ? value.c : '',
        ignorable: value.ignorable === true,
        spaceAfter: value.spaceAfter === true,
        lineBreakAfter: value.lineBreakAfter === true,
        paragraphBreakAfter: value.paragraphBreakAfter === true,
      }
    }
    catch {
      return null
    }
  }

  /** 页与页拼接时分隔文本，避免上一页末尾与下一页开头粘成一个词。 */
  const PDF_PAGE_SEPARATOR: PdfPageChar = { c: ' ' }

  /** 复制一页的字符字段；页不存在或数据不完整时返回 null。 */
  function readPageChars(
    pages: Record<string, unknown>,
    pageIndex: number,
  ): PdfPageChar[] | null {
    const pageData = pages[pageIndex]
    if (!isRecord(pageData)) return null
    const rawChars = pageData.chars
    if (!Array.isArray(rawChars) || rawChars.length === 0) return null
    const chars: PdfPageChar[] = []
    for (const raw of rawChars) {
      const parsed = pdfPageChar(raw)
      if (!parsed) return null
      chars.push(parsed)
    }
    return chars
  }

  /**
   * Read the reader's own PDF selection ranges and page characters. These are
   * the source data Zotero uses for copying and annotations; the PDF text
   * layer DOM is only a rendering and its Range can clip words.
   *
   * `range.text` is the reader's own reconstruction of the selected
   * characters. A range whose text does not match the popup annotation is a
   * stale selection from the other split view (or from before a mode change)
   * and must not be used.
   *
   * The selected page is always included. Adjacent pages are appended only
   * when the selection is near that page edge, so sentences that continue on
   * the next page stay whole without reading or parsing the rest of the PDF.
   */
  function capturePdfSelection(
    reader: unknown,
    position: unknown,
    annotationText: string,
  ): PdfSelection | null {
    const pageIndex = isRecord(position)
      && typeof position.pageIndex === 'number'
      && Number.isInteger(position.pageIndex)
      ? position.pageIndex
      : null
    const expectedText = normalizeSelectionText(annotationText)
    if (!expectedText) return null

    try {
      for (const view of pdfViews(reader)) {
        const ranges = view._selectionRanges
        if (!Array.isArray(ranges)) continue
        for (const range of ranges) {
          if (!isRecord(range)) continue
          if (typeof range.text !== 'string') continue
          if (normalizeSelectionText(range.text) !== expectedText) continue
          const positionPage = isRecord(range.position)
            && typeof range.position.pageIndex === 'number'
            && Number.isInteger(range.position.pageIndex)
            ? range.position.pageIndex
            : null
          const directPage = typeof range.pageIndex === 'number'
            && Number.isInteger(range.pageIndex)
            ? range.pageIndex
            : null
          const rangePage = positionPage ?? directPage ?? pageIndex
          if (rangePage === null) continue
          if (pageIndex !== null && rangePage !== pageIndex) continue
          const anchor = range.anchorOffset
          const head = range.headOffset
          if (
            typeof anchor !== 'number'
            || typeof head !== 'number'
            || !Number.isInteger(anchor)
            || !Number.isInteger(head)
            || anchor === head
          ) {
            continue
          }
          const pages = view._pdfPages
          if (!isRecord(pages)) continue
          const current = readPageChars(pages, rangePage)
          if (!current) return null

          const start = Math.max(0, Math.min(anchor, head))
          const end = Math.min(current.length, Math.max(anchor, head))
          if (start >= end) continue

          // 只有靠近页边时，相邻页的文字才可能落入句子窗口；此时把相邻页
          // 一并拼入，句子就能跨页。边缘距离和切片都放宽到窗口的两倍，
          // 抵消字符表与重建文本之间的长度差（ignorable、插入的空格）。
          const edgeMargin = CONTEXT.windowRadius * 2
          let chars = current
          let base = 0
          if (start <= edgeMargin) {
            const previous = readPageChars(pages, rangePage - 1)
            if (previous) {
              const slice = previous.slice(
                Math.max(0, previous.length - edgeMargin),
              )
              chars = [...slice, PDF_PAGE_SEPARATOR, ...chars]
              base = slice.length + 1
            }
          }
          if (current.length - end <= edgeMargin) {
            const next = readPageChars(pages, rangePage + 1)
            if (next) {
              chars = [
                ...chars,
                PDF_PAGE_SEPARATOR,
                ...next.slice(0, edgeMargin),
              ]
            }
          }
          return { chars, start: start + base, end: end + base }
        }
      }
    }
    catch {
      return null
    }
    return null
  }

  function buildClassification(text: string): ClassificationResult {
    const result = selection.analyze(text)
    if (!isClassification(result)) throw new TypeError('invalid classification result')
    return result
  }

  function buildWordContext(
    record: SelectionRecord,
    classification: ClassificationResult,
  ): WordContext {
    if (classification.kind !== 'word') return { sentence: null }
    const word = classification.word ?? classification.text
    if (!word) return { sentence: null }
    if (record.pdfSelection) {
      try {
        const extracted = contextExtractor.extractPdf(record.pdfSelection, word)
        return isWordContext(extracted) ? extracted : { sentence: null }
      }
      catch {
        debug('reader.context-extraction-failed')
        return { sentence: null }
      }
    }
    if (!record.selectionDoc) {
      debug('reader.context-capture-missing:document')
      return { sentence: null }
    }
    if (!record.range) {
      debug('reader.context-capture-missing:range')
      return { sentence: null }
    }
    try {
      const extracted = contextExtractor.extract(record.selectionDoc, record.range, word)
      return isWordContext(extracted) ? extracted : { sentence: null }
    }
    catch {
      debug('reader.context-extraction-failed')
      return { sentence: null }
    }
  }

  async function beginTranslation(record: SelectionRecord): Promise<void> {
    const key = identityKey(record.identity)
    if (record.building || pendingIdentities.has(key)) {
      debug('reader.translate-deduped', { reason: 'pending' })
      return
    }
    if (isInFlight(record.identity)) {
      debug('reader.translate-deduped', { reason: 'in-flight' })
      setTokenBusy(record, true, false)
      return
    }

    record.building = true
    pendingIdentities.add(key)
    setTokenBusy(record, true, true)
    let translated = false
    try {
      // A different selection replaced the card; close it before opening the
      // new one. The same identity with an idle card is an FR-TRIG-09 retry.
      if (hasActiveCard()) {
        if (currentIdentity && sameIdentity(currentIdentity, record.identity)) {
          closeCard('retranslate')
        }
        else {
          closeCard('new-selection')
        }
      }

      const { key: aiKey, configured: aiConfigured } = await readAiKey()
      if (!isCurrent(record)) return

      let snapshot: SettingsSnapshot
      try {
        snapshot = settingsService.snapshot()
      }
      catch {
        error('reader.settings-read-failed')
        return
      }

      const classification = buildClassification(record.selection.text)
      if (classification.kind === 'empty') {
        debug('reader.translate-skipped', { reason: 'empty-classification' })
        return
      }

      const wordContext = buildWordContext(record, classification)

      // A Range from a child view document cannot be measured against the
      // popup document; its translated rect is used instead.
      const sameDocument = record.selectionDoc === record.doc
      const range = sameDocument ? record.range ?? undefined : undefined
      let anchor: Rect | null = null
      try {
        anchor = positioning.resolveAnchor({
          doc: record.doc,
          selection: record.selection,
          range,
        }) ?? null
      }
      catch {
        debug('reader.anchor-resolve-failed')
        anchor = null
      }

      const translationContext: TranslationContext = {
        selection: record.selection,
        identity: record.identity,
        classification,
        context: wordContext,
        settings: snapshot,
        aiConfigured,
        aiKey,
        doc: record.doc,
        range,
        reader: record.reader,
        anchor,
      }

      controller.translate(translationContext)
      currentIdentity = record.identity
      translated = true
    }
    catch {
      error('reader.translate-failed')
    }
    finally {
      record.building = false
      pendingIdentities.delete(key)
      // Keep the in-flight visual state when the controller reports an active
      // request; otherwise restore the normal button.
      const inFlight = translated && isCurrent(record) && isInFlight(record.identity)
      setTokenBusy(record, inFlight, false)
    }
  }

  function handleRenderTextSelectionPopup(event: ReaderPopupEvent): void {
    if (stopped || !event || !isRecord(event)) return
    const doc = event.doc
    const append = event.append
    if (!doc || typeof doc !== 'object' || typeof append !== 'function') return
    pruneDocRecords(doc)

    const rawParams = event.params as RawPopupParams | undefined
    const annotation = rawParams?.annotation
    const annotationText = typeof annotation?.text === 'string' ? annotation.text : ''
    if (!annotationText) {
      debug('reader.popup-skipped', { reason: 'untranslatable' })
      return
    }
    if (annotation?.readOnly === true || readerIsReadOnly(event.reader)) {
      debug('reader.popup-skipped', { reason: 'read-only' })
      return
    }

    // The annotation text is the authoritative selection text. Reading it does
    // not require the live DOM Selection, which lives in a nested view iframe
    // for PDF/EPUB.
    const captured = captureSelection(doc)
    const text = annotationText
    const trimmed = text.trim()
    if (!trimmed) return

    const pageLabel = typeof annotation?.pageLabel === 'string'
      ? annotation.pageLabel
      : undefined
    const position = annotation?.position
    const pdfSelection = capturePdfSelection(event.reader, position, annotationText)
    if (!pdfSelection && isRecord(position) && typeof position.pageIndex === 'number') {
      debug('reader.pdf-selection-missing')
    }
    const rect = captured?.rect
      ?? selectionPopupRect(doc)
      ?? normalizeRect(rawParams?.rect)
    const anchorPoint = normalizeAnchorPoint(rawParams?.anchorPoint)
    const identity = makeIdentity(text, position, pageLabel)

    // A new selection closes the previous card, even when it is not
    // translatable; a re-render of the same selection keeps it so React
    // updates don't dismiss the card.
    if (hasActiveCard() && !(currentIdentity && sameIdentity(currentIdentity, identity))) {
      closeCard('new-selection')
    }

    // A re-render of the same selection must not invalidate a click that is
    // already resolving credentials; only a new identity advances the epoch.
    const previousIdentity = docIdentities.get(doc)
    const sameAsPrevious = !!previousIdentity && sameIdentity(previousIdentity, identity)
    const generation = sameAsPrevious
      ? (docGenerations.get(doc) ?? 1)
      : (docGenerations.get(doc) ?? 0) + 1
    docGenerations.set(doc, generation)
    docIdentities.set(doc, identity)

    // Fade in only for non-empty, translatable selections. Updating the epoch
    // first still cancels pending work for a new, untranslatable selection.
    if (!isTranslatable(annotationText)) {
      debug('reader.popup-skipped', { reason: 'untranslatable' })
      return
    }

    const selectionInput: SelectionInput = {
      text,
      trimmed,
      readOnly: false,
      ...(rect ? { rect } : {}),
      ...(anchorPoint ? { anchorPoint } : {}),
      ...(pageLabel === undefined ? {} : { pageLabel }),
      ...(position === undefined ? {} : { position }),
    }

    ensureDocListeners(doc)
    // PDF/EPUB content lives in a child view document; listen there for close
    // gestures, but keep button click delegation on the popup document.
    if (captured && captured.doc !== doc) {
      ensureDocListeners(captured.doc, { click: false })
    }

    const label = translateButtonLabel()
    const token = createToken('ztr')
    const button = doc.createElement('button')
    button.type = 'button'
    button.className = 'toolbar-button wide-button'
    button.setAttribute(DOM.translateButtonAttr, '1')
    button.setAttribute(DOM.selectionIdAttr, token)
    button.setAttribute('data-tabstop', '1')
    button.setAttribute('aria-label', label)
    button.textContent = label

    const record: SelectionRecord = {
      token,
      doc,
      reader: event.reader,
      selection: selectionInput,
      range: captured?.range ?? null,
      selectionDoc: captured?.doc ?? null,
      pdfSelection,
      identity,
      button,
      generation,
      building: false,
    }
    records.set(token, record)

    try {
      // Must stay synchronous: the reader throws on deferred append calls.
      append(button)
    }
    catch {
      records.delete(token)
      warn('reader.append-failed')
      return
    }
    debug('reader.button-injected')
  }

  function start(): void {
    if (registered) return
    stopped = false
    try {
      facade.registerReaderListener(POPUP_EVENT, handleRenderTextSelectionPopup, pluginId)
      registered = true
      debug('reader.listener-registered')
    }
    catch {
      error('reader.listener-register-failed')
    }
  }

  function stop(): void {
    if (stopped) return
    stopped = true
    if (registered) {
      registered = false
      try {
        facade.unregisterReaderListener(POPUP_EVENT, handleRenderTextSelectionPopup)
      }
      catch {
        warn('reader.listener-unregister-failed')
      }
    }
    // Shutdown always asks the controller to close; it is harmless when no
    // card is open and guarantees in-flight work is cancelled.
    currentIdentity = null
    try {
      controller.close('shutdown')
    }
    catch {
      warn('reader.card-close-failed', { reason: 'shutdown' })
    }
    for (const doc of [...docCleanups.keys()]) releaseDoc(doc)
    docCleanups.clear()
    records.clear()
    docGenerations.clear()
    docIdentities.clear()
    pendingIdentities.clear()
    currentIdentity = null
  }

  return {
    start,
    stop,
    handleRenderTextSelectionPopup,
  }
}
