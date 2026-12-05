import { CARD, ERROR_CODES, PANE_ID } from '../../foundation/constants'
import {
  StreamFailure,
  createError,
  isCancelled,
  isPluginError,
} from '../../foundation/errors'
import type {
  AudioService,
  CardStateReducer,
  CardView,
  CardViewCallbacks,
  CardViewFactory,
  CredentialsService,
  LanguageDetector,
  Positioning,
  SentencePipeline,
  SettingsService,
  TranslationController,
  WordPipeline,
} from '../../foundation/interfaces'
import type { Logger, ZoteroFacade } from '../../foundation/ports'
import type {
  AiConfig,
  Branch,
  CardEvent,
  CardState,
  DictionaryResult,
  ErrorShape,
  Rect,
  RetryScope,
  SelectionIdentity,
  SentenceInput,
  SettingsSnapshot,
  TranslationContext,
  WordInput,
} from '../../foundation/types'
import { createAbortController } from '../../foundation/util'

/**
 * 控制器依赖。翻译流程只通过 foundation 接口调用具体 unit，不导入任何
 * unit 的 concrete 实现；打开设置由组合根提供回调（或 Zotero facade）。
 */
export interface TranslationControllerDeps {
  settings: SettingsService
  credentials: CredentialsService
  language: LanguageDetector
  reducer: CardStateReducer
  views: CardViewFactory
  word: WordPipeline
  sentence: SentencePipeline
  positioning: Positioning
  audio: AudioService
  /** 打开插件设置面板；与 facade 二选一，优先使用本回调。 */
  openSettings?: () => void
  facade?: Pick<ZoteroFacade, 'openPreferences'>
  logger?: Logger
}

/** 一次失败的翻译尝试可重试的范围与复用数据。 */
interface RetryPlan {
  scope: Exclude<RetryScope, 'none'>
  dictionaryResult?: DictionaryResult
}

/**
 * 控制器同时只维护一个活动会话。generation 用于丢弃取消/重试后的陈旧
 * pipeline 回调；会话对象身份用于丢弃已关闭卡片的所有回调。
 */
interface Session {
  identity: SelectionIdentity
  context: TranslationContext
  doc: Document
  view: CardView
  state: CardState
  abort: AbortController
  generation: number
  branch: Branch
  inFlight: boolean
  settled: boolean
  dictionaryResult?: DictionaryResult
  retryPlan: RetryPlan | null
}

function sameIdentity(left: SelectionIdentity, right: SelectionIdentity): boolean {
  return left.text === right.text
    && left.positionKey === right.positionKey
    && (left.pageLabel ?? '') === (right.pageLabel ?? '')
}

/**
 * 终态事件不再有后续 pipeline 输出：成功、错误、同语种与 AI 配置门禁都
 * 会让卡片停止 busy。word-dict-ready 等中间事件返回 false。
 */
function isSettledEvent(event: CardEvent): boolean {
  switch (event.type) {
    case 'same-language':
    case 'word-gate-no-ai':
    case 'word-complete':
    case 'word-error':
    case 'sentence-complete':
    case 'sentence-error':
    case 'cancelled':
      return true
    default:
      return false
  }
}

function unknownError(): ErrorShape {
  return createError({
    stage: 'ai',
    code: ERROR_CODES.unknown,
    messageKey: 'error-unknown',
    retryable: false,
    retryScope: 'none',
  }).app
}

/** 未预期的异常一律视为不可重试；已知 PluginError 保留其结构化字段。 */
function pipelineFailure(error: unknown, branch: Branch): ErrorShape {
  if (isPluginError(error)) {
    const app = error.app
    if (branch === 'sentence') {
      // 句子分支的重试总是从头发起整条管线，不拼接旧译文。
      return { ...app, retryScope: app.retryable ? 'sentence' : 'none' }
    }
    return { ...app }
  }
  return unknownError()
}

function settingsFailure(): ErrorShape {
  return createError({
    stage: 'settings',
    code: ERROR_CODES.settingsInvalid,
    messageKey: 'error-settings-invalid',
    retryable: false,
    retryScope: 'none',
  }).app
}

function credentialsFailure(): ErrorShape {
  return createError({
    stage: 'credentials',
    code: ERROR_CODES.credentialUnavailable,
    messageKey: 'error-credential-unavailable',
    retryable: false,
    retryScope: 'none',
  }).app
}

function streamPartialText(error: unknown): string {
  return error instanceof StreamFailure ? error.partialText : ''
}

/** 把 DOMRect 快照成纯对象，避免定位期间持有活引用。 */
function snapshotRect(source: Rect): Rect {
  const left = Number.isFinite(source.left) ? source.left : 0
  const top = Number.isFinite(source.top) ? source.top : 0
  const right = Number.isFinite(source.right) ? source.right : left
  const bottom = Number.isFinite(source.bottom) ? source.bottom : top
  return {
    left,
    top,
    right,
    bottom,
    width: Number.isFinite(source.width) ? source.width : right - left,
    height: Number.isFinite(source.height) ? source.height : bottom - top,
  }
}

/**
 * 创建翻译控制器。
 *
 * 职责：
 * - 全局唯一卡片、同 identity 去重、新选区关闭旧卡片并取消旧请求；
 * - 同语种 → AI 配置 → 凭据门禁，再按 branch 调用 word/sentence pipeline；
 * - pipeline 事件一律经 reducer 更新状态、view 渲染；
 * - 终态错误保存重试范围；重试重新读取设置/凭据并重做门禁；
 * - 所有异步回调通过会话身份与 generation 校验，关闭/重试后不再写 DOM。
 */
export function createTranslationController(
  deps: TranslationControllerDeps,
): TranslationController {
  let active: Session | null = null
  let disposed = false

  function isCurrent(session: Session, generation: number): boolean {
    return !disposed
      && active === session
      && session.generation === generation
      && !session.abort.signal.aborted
  }

  function updateView(session: Session, state: CardState): void {
    try {
      session.view.update(state)
    }
    catch {
      deps.logger?.error('controller-view-update-failed')
    }
  }

  /** 记录词典结果与终态错误对应的重试计划。 */
  function noteEvent(session: Session, event: CardEvent): void {
    switch (event.type) {
      case 'word-dict-ready':
        session.dictionaryResult = event.dictionaryResult
        return
      case 'word-error': {
        if (event.dictionaryResult) session.dictionaryResult = event.dictionaryResult
        const error = event.error
        if (!error.cancelled && error.retryable && error.retryScope !== 'none') {
          const dictionaryResult = event.dictionaryResult ?? session.dictionaryResult
          session.retryPlan = {
            scope: error.retryScope,
            ...(dictionaryResult ? { dictionaryResult } : {}),
          }
        }
        else {
          session.retryPlan = null
        }
        return
      }
      case 'sentence-error': {
        const error = event.error
        // FR-SENT-10 / AC-SENT-06：句子重试从头发起，不拼接旧译文。
        if (!error.cancelled && error.retryable && error.retryScope !== 'none') {
          session.retryPlan = { scope: 'sentence' }
        }
        else {
          session.retryPlan = null
        }
        return
      }
      case 'word-complete':
      case 'sentence-complete':
      case 'same-language':
      case 'word-gate-no-ai':
      case 'cancelled':
        session.retryPlan = null
        return
      default:
        return
    }
  }

  /** 唯一的卡片写入口：身份/generation/signal 校验、reducer、view、终态收敛。 */
  function deliver(session: Session, generation: number, event: CardEvent): boolean {
    if (!isCurrent(session, generation)) return false
    noteEvent(session, event)
    try {
      session.state = deps.reducer.reduce(session.state, event)
    }
    catch {
      deps.logger?.error('controller-reducer-failed')
    }
    updateView(session, session.state)
    if (isSettledEvent(event)) {
      session.settled = true
      session.inFlight = false
    }
    return true
  }

  function renderError(
    session: Session,
    generation: number,
    error: ErrorShape,
  ): void {
    if (session.branch === 'word') {
      const dictionaryResult = session.dictionaryResult
      deliver(session, generation, {
        type: 'word-error',
        error,
        ...(dictionaryResult ? { dictionaryResult } : {}),
      })
      return
    }
    deliver(session, generation, {
      type: 'sentence-error',
      text: session.state.translation,
      error,
      partial: false,
    })
  }

  /** pipeline 正常结束或抛错但未给出终态事件时，收敛卡片状态。 */
  function settleAttempt(
    session: Session,
    generation: number,
    failure: { thrown: boolean; error?: unknown },
  ): void {
    if (!isCurrent(session, generation)) return
    if (session.settled) {
      session.inFlight = false
      return
    }

    if (failure.thrown) {
      const error = failure.error
      if (isCancelled(error)) {
        // 取消不显示错误；卡片仍活动时只清 busy（关闭路径通常已销毁卡片）。
        if (session.abort.signal.aborted) session.inFlight = false
        else deliver(session, generation, { type: 'cancelled' })
        return
      }
      if (session.abort.signal.aborted) {
        session.inFlight = false
        return
      }
      deps.logger?.warn('controller-pipeline-failed', { branch: session.branch })
      const shape = pipelineFailure(error, session.branch)
      if (session.branch === 'word') {
        const dictionaryResult = session.dictionaryResult
        deliver(session, generation, {
          type: 'word-error',
          error: shape,
          ...(dictionaryResult ? { dictionaryResult } : {}),
        })
        return
      }
      // FR-SENT-10：流式失败保留已显示文本与 StreamFailure.partialText。
      const fromError = streamPartialText(error)
      const text = fromError.length > session.state.translation.length
        ? fromError
        : session.state.translation
      deliver(session, generation, {
        type: 'sentence-error',
        text,
        error: shape,
        partial: text.length > 0,
      })
      return
    }

    // pipeline 正常返回却没有终态事件：用不可重试的未知错误收敛，避免永久 busy。
    deps.logger?.warn('controller-pipeline-incomplete', { branch: session.branch })
    if (session.branch === 'word') {
      const dictionaryResult = session.dictionaryResult
      deliver(session, generation, {
        type: 'word-error',
        error: unknownError(),
        ...(dictionaryResult ? { dictionaryResult } : {}),
      })
      return
    }
    const text = session.state.translation
    deliver(session, generation, {
      type: 'sentence-error',
      text,
      error: unknownError(),
      partial: text.length > 0,
    })
  }

  function startPipeline(
    session: Session,
    generation: number,
    settings: SettingsSnapshot,
    apiKey: string,
    dictionaryResult?: DictionaryResult,
  ): void {
    if (!isCurrent(session, generation)) return

    session.inFlight = true
    session.settled = false
    session.retryPlan = null
    session.dictionaryResult = dictionaryResult

    const signal = session.abort.signal
    const aiConfig: AiConfig = {
      protocol: settings.ai.protocol,
      baseUrl: settings.ai.baseUrl,
      model: settings.ai.model,
      apiKey,
    }
    const emit = (event: CardEvent): void => {
      deliver(session, generation, event)
    }

    let run: Promise<void>
    try {
      if (session.branch === 'word') {
        const input: WordInput = {
          selection: session.context.selection,
          classification: session.context.classification,
          context: session.context.context,
          settings,
          aiConfig,
          ...(dictionaryResult ? { dictionaryResult } : {}),
        }
        run = deps.word.run(input, { emit }, signal)
      }
      else {
        const input: SentenceInput = {
          selection: session.context.selection,
          settings,
          aiConfig,
        }
        run = deps.sentence.run(input, { emit }, signal)
      }
    }
    catch (error) {
      settleAttempt(session, generation, { thrown: true, error })
      return
    }

    void Promise.resolve(run).then(
      () => settleAttempt(session, generation, { thrown: false }),
      (error: unknown) => settleAttempt(session, generation, { thrown: true, error }),
    )
  }

  /** 每次请求开始（首次与重试）都重新读取设置快照。 */
  function readSettings(): SettingsSnapshot | null {
    try {
      const snapshot = deps.settings.snapshot()
      if (!snapshot || typeof snapshot !== 'object' || !snapshot.ai) {
        throw new Error('invalid settings snapshot')
      }
      return snapshot
    }
    catch {
      // 只记录事件名，不记录异常文本（可能含路径/值）。
      deps.logger?.warn('controller-settings-read-failed')
      return null
    }
  }

  function aiConfigured(snapshot: SettingsSnapshot): boolean {
    const baseUrl = snapshot.ai.baseUrl
    const model = snapshot.ai.model
    return typeof baseUrl === 'string'
      && baseUrl.trim().length > 0
      && typeof model === 'string'
      && model.trim().length > 0
  }

  function sameLanguage(session: Session, snapshot: SettingsSnapshot): boolean {
    try {
      return deps.language.isSameLanguage(
        session.context.selection.trimmed,
        session.branch,
        snapshot.targetLanguage,
      )
    }
    catch {
      // FR-LANG-03：检测失败/不确定按未知处理，继续正常请求。
      deps.logger?.warn('controller-language-check-failed')
      return false
    }
  }

  async function beginWithCredentials(
    session: Session,
    generation: number,
    snapshot: SettingsSnapshot,
    dictionaryResult?: DictionaryResult,
  ): Promise<void> {
    let apiKey: string | null = null
    let failed = false
    try {
      apiKey = await deps.credentials.get('ai')
    }
    catch {
      failed = true
    }
    if (!isCurrent(session, generation)) return

    if (failed) {
      deps.logger?.warn('controller-credential-read-failed')
      renderError(session, generation, credentialsFailure())
      return
    }
    if (typeof apiKey !== 'string' || apiKey.trim().length === 0) {
      // Key 为空/未配置：配置提示卡片，不查词典、不发 AI。
      deliver(session, generation, { type: 'word-gate-no-ai' })
      deps.logger?.debug('controller-ai-not-configured', { branch: session.branch })
      return
    }
    if (!aiConfigured(snapshot)) {
      deliver(session, generation, { type: 'word-gate-no-ai' })
      deps.logger?.debug('controller-ai-not-configured', { branch: session.branch })
      return
    }
    startPipeline(session, generation, snapshot, apiKey, dictionaryResult)
  }

  /** 同语种 → AI 配置字段 → 凭据的公共门禁；首次翻译与重试共用。 */
  function evaluateRequest(
    session: Session,
    generation: number,
    snapshot: SettingsSnapshot,
    dictionaryResult?: DictionaryResult,
  ): void {
    if (sameLanguage(session, snapshot)) {
      deliver(session, generation, { type: 'same-language' })
      deps.logger?.debug('controller-same-language', { branch: session.branch })
      return
    }
    if (!aiConfigured(snapshot)) {
      deliver(session, generation, { type: 'word-gate-no-ai' })
      deps.logger?.debug('controller-ai-not-configured', { branch: session.branch })
      return
    }
    void beginWithCredentials(session, generation, snapshot, dictionaryResult)
  }

  function openSettings(): void {
    try {
      if (deps.openSettings) {
        deps.openSettings()
        return
      }
      if (deps.facade) {
        deps.facade.openPreferences(PANE_ID)
        return
      }
      deps.logger?.debug('controller-open-settings-unavailable')
    }
    catch {
      deps.logger?.warn('controller-open-settings-failed')
    }
  }

  function positionCard(session: Session): void {
    const doc = session.doc
    const win = doc.defaultView
    const viewport = {
      width: win && Number.isFinite(win.innerWidth) && win.innerWidth > 0
        ? win.innerWidth
        : 1024,
      height: win && Number.isFinite(win.innerHeight) && win.innerHeight > 0
        ? win.innerHeight
        : 768,
    }

    // 锚点来自本次选区上下文；缺失时使用视口中心。
    let anchor = session.context.anchor
    if (!anchor) {
      const x = viewport.width / 2
      const y = viewport.height / 2
      anchor = { left: x, top: y, right: x, bottom: y, width: 0, height: 0 }
    }

    let popup: Rect | null = null
    try {
      const element = doc.querySelector?.('.selection-popup')
      if (element) popup = snapshotRect(element.getBoundingClientRect())
    }
    catch {
      // 选区弹窗不可用时按无弹窗处理。
      popup = null
    }

    let measured = { width: 0, height: 0 }
    try {
      measured = session.view.measure()
    }
    catch {
      deps.logger?.warn('controller-card-measure-failed')
    }
    const card = {
      width: measured.width > 0 ? measured.width : CARD.width,
      height: measured.height > 0 ? measured.height : CARD.minFallbackHeight,
    }

    try {
      session.view.setPosition(deps.positioning.compute({
        anchor,
        popup,
        viewport,
        card,
      }))
    }
    catch {
      deps.logger?.warn('controller-card-position-failed')
    }
  }

  function close(reason: string): void {
    const session = active
    if (!session) return

    // 先失效会话：所有在途回调与视图回调都会因 active 不匹配被丢弃。
    active = null
    session.generation += 1
    session.inFlight = false
    session.retryPlan = null

    try {
      session.abort.abort()
    }
    catch {
      deps.logger?.warn('controller-abort-failed')
    }
    try {
      deps.audio.stop()
    }
    catch {
      deps.logger?.warn('controller-audio-stop-failed')
    }
    try {
      session.view.destroy()
    }
    catch {
      deps.logger?.warn('controller-card-destroy-failed')
    }
    deps.logger?.debug('controller-close', { reason, branch: session.branch })
  }

  function translate(context: TranslationContext): void {
    if (disposed) return
    const classification = context?.classification
    if (!classification
      || (classification.kind !== 'word' && classification.kind !== 'sentence')) {
      return
    }

    const rangeDoc = context.range?.startContainer?.ownerDocument ?? null
    const doc = context.doc ?? rangeDoc
    if (!doc) return

    // FR-TRIG-08：同一选区请求在途时忽略重复点击。
    if (active && active.inFlight && sameIdentity(active.identity, context.identity)) {
      return
    }
    // FR-CARD-02 / FR-TRIG-09：其它情况先关闭旧卡片（含已完成/失败的卡片）。
    if (active) close('new-selection')

    const branch: Branch = classification.kind
    let initialState: CardState
    try {
      initialState = deps.reducer.initial(branch)
    }
    catch {
      deps.logger?.error('controller-reducer-initial-failed')
      return
    }

    let session: Session | null = null
    const callbacks: CardViewCallbacks = {
      onClose: () => {
        if (active === session) close('user')
      },
      onRetry: () => {
        if (active === session) retry()
      },
      onOpenSettings: () => {
        if (session && active === session) openSettings()
      },
      onPronounce: (url: string) => {
        const current = session
        if (!current || active !== current) return
        try {
          void deps.audio.play(url, doc).catch(() => {
            deps.logger?.warn('controller-audio-play-failed')
          })
        }
        catch {
          deps.logger?.warn('controller-audio-play-failed')
        }
      },
    }

    let view: CardView
    try {
      view = deps.views.create(doc, callbacks)
    }
    catch {
      deps.logger?.error('controller-card-create-failed')
      return
    }

    let abort: AbortController
    try {
      abort = createAbortController()
    }
    catch {
      deps.logger?.error('controller-abort-unavailable')
      try {
        view.destroy()
      }
      catch {
        deps.logger?.warn('controller-card-destroy-failed')
      }
      return
    }

    const current: Session = {
      identity: context.identity,
      context,
      doc,
      view,
      state: initialState,
      abort,
      generation: 0,
      branch,
      inFlight: true,
      settled: false,
      retryPlan: null,
    }
    session = current
    active = current

    try {
      view.mount()
    }
    catch {
      deps.logger?.warn('controller-card-mount-failed')
    }
    updateView(current, initialState)
    positionCard(current)

    const snapshot = readSettings()
    if (!snapshot) {
      // 设置读取失败显示 settings 错误卡片，不误报 AI 未配置。
      renderError(current, 0, settingsFailure())
      return
    }
    evaluateRequest(current, 0, snapshot)
  }

  function retry(): void {
    if (disposed) return
    const session = active
    if (!session || !session.retryPlan || session.inFlight) return

    const plan = session.retryPlan
    const generation = session.generation + 1
    session.generation = generation
    session.settled = false
    session.inFlight = true
    session.retryPlan = null
    session.dictionaryResult = undefined

    // 失效旧请求；旧 pipeline 的后续事件与拒绝都会被 generation 丢弃。
    try {
      session.abort.abort()
    }
    catch {
      deps.logger?.warn('controller-abort-failed')
    }
    let abort: AbortController
    try {
      abort = createAbortController()
    }
    catch {
      deps.logger?.error('controller-abort-unavailable')
      session.inFlight = false
      return
    }
    session.abort = abort

    let initialState: CardState
    try {
      initialState = deps.reducer.initial(session.branch)
    }
    catch {
      deps.logger?.error('controller-reducer-initial-failed')
      session.inFlight = false
      return
    }
    session.state = initialState
    updateView(session, initialState)

    // 词典成功、AI 失败 → 只重跑 AI；词典失败 → 重新查词典 + AI。
    const reuseDictionary = session.branch === 'word' && plan.scope === 'ai'
      ? plan.dictionaryResult
      : undefined

    const snapshot = readSettings()
    if (!snapshot) {
      renderError(session, generation, settingsFailure())
      return
    }

    deps.logger?.debug('controller-retry', {
      branch: session.branch,
      scope: plan.scope,
    })
    if (reuseDictionary) session.dictionaryResult = reuseDictionary
    evaluateRequest(session, generation, snapshot, reuseDictionary)
  }

  function isInFlight(identity: SelectionIdentity): boolean {
    return !disposed
      && !!active
      && active.inFlight
      && !!identity
      && sameIdentity(active.identity, identity)
  }

  function hasActiveCard(): boolean {
    return !disposed && active !== null
  }

  function cardContains(node: Node): boolean {
    if (!active || !node) return false
    try {
      return active.view.contains(node)
    }
    catch {
      return false
    }
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    close('dispose')
  }

  return {
    translate,
    retry,
    close,
    isInFlight,
    hasActiveCard,
    cardContains,
    dispose,
  }
}
