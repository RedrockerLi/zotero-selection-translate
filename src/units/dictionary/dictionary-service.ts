import { ERROR_CODES, LIMITS, TIME } from '../../foundation/constants'
import {
  cancelledError,
  createError,
  isCancelled,
  isPluginError,
  type PluginError,
} from '../../foundation/errors'
import type { L10nKey } from '../../foundation/l10n'
import type {
  CacheService,
  CredentialsService,
  DictionaryService,
  DictionaryTestConnectionInput,
  HttpTransport,
  MwTools,
} from '../../foundation/interfaces'
import type { Clock, Logger } from '../../foundation/ports'
import type { DictionaryLookup, DictionaryResult } from '../../foundation/types'
import { createAbortController, describeError, isAborted, utf8Bytes } from '../../foundation/util'
import { buildLookupUrl, normalizeDictionaryQuery } from './query'
import {
  classifyHttpStatus,
  errorStatus,
  isResponseTooLarge,
  isTimeoutFailure,
  parseDictionaryPayload,
  responseText,
  type DictionaryHttpResponse,
} from './response'

export interface DictionaryServiceDeps {
  http: HttpTransport
  cache: CacheService
  credentials: CredentialsService
  mw: MwTools
  clock?: Clock
  logger?: Logger
}

/** 成功但无词条的负结果缓存 24 小时；正结果以 ttl null 永久缓存。 */
const NEGATIVE_LOOKUP_TTL_MS = 24 * 60 * 60 * 1000

/** 连接测试固定查询词；只验证端点与 Key，不关心具体词义。 */
const TEST_CONNECTION_WORD = 'hello'

/** 命中无需注记；此键满足 DictionaryResult.messageKey 的必填约束并标记 MW 署名。 */
const HIT_MESSAGE_KEY: L10nKey = 'card-attribution'

type DictionaryFailure =
  | 'auth'
  | 'rate-limit'
  | 'network'
  | 'timeout'
  | 'invalid-response'

const FAILURE_MESSAGE_KEYS: Record<DictionaryFailure, L10nKey> = {
  auth: 'note-dictionary-auth',
  'rate-limit': 'note-dictionary-rate',
  network: 'note-dictionary-unavailable',
  timeout: 'note-dictionary-timeout',
  'invalid-response': 'note-dictionary-invalid',
}

/** 默认时钟：真实时间与宿主环境的定时器。 */
const SYSTEM_CLOCK: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms) as unknown as number,
  clearTimeout: id => {
    globalThis.clearTimeout(id as unknown as ReturnType<typeof globalThis.setTimeout>)
  },
}

interface TimeoutGate {
  /** 外部取消信号与内部 8 秒超时组合后的传输层信号。 */
  signal: AbortSignal
  timedOut(): boolean
  dispose(): void
}

/** 组合调用方取消信号与词典 8 秒超时；超时后中止传输层请求。 */
function createTimeoutGate(signal: AbortSignal, clock: Clock): TimeoutGate {
  const controller = createAbortController()
  let timedOut = false
  const timer = clock.setTimeout(() => {
    timedOut = true
    controller.abort()
  }, TIME.dictionaryTimeoutMs)
  const onAbort = (): void => controller.abort()
  if (signal.aborted) controller.abort()
  else signal.addEventListener('abort', onAbort, { once: true })
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => {
      clock.clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    },
  }
}

function ensureActive(signal: AbortSignal): void {
  if (isAborted(signal)) throw cancelledError('dictionary')
}

/** 保留缓存/规范化结果，同时补齐查询词与缺失的抓取时间。 */
function adoptLookup(lookup: DictionaryLookup, query: string, now: number): DictionaryLookup {
  return {
    query,
    candidates: lookup.candidates,
    fetchedAt: Number.isFinite(lookup.fetchedAt) ? lookup.fetchedAt : now,
  }
}

function notConfiguredResult(): DictionaryResult {
  return {
    status: 'not-configured',
    available: false,
    lookup: null,
    retryable: false,
    source: 'none',
    messageKey: 'note-dictionary-no-key',
  }
}

function noEntryResult(source: 'cache' | 'network' | 'none'): DictionaryResult {
  return {
    status: 'no-entry',
    available: false,
    lookup: null,
    retryable: false,
    source,
    messageKey: 'note-dictionary-no-entry',
  }
}

function hitResult(
  lookup: DictionaryLookup,
  source: 'cache' | 'network',
): DictionaryResult {
  return {
    status: 'hit',
    available: true,
    lookup,
    retryable: false,
    source,
    messageKey: HIT_MESSAGE_KEY,
  }
}

function staleResult(lookup: DictionaryLookup): DictionaryResult {
  return {
    status: 'stale-cache',
    available: true,
    lookup,
    retryable: false,
    source: 'stale-cache',
    messageKey: 'note-dictionary-stale',
  }
}

/** SPEC 9.1：MW 鉴权、限流、网络、超时与响应异常均可重试（词典 + AI）。 */
function failureResult(status: DictionaryFailure): DictionaryResult {
  return {
    status,
    available: false,
    lookup: null,
    retryable: true,
    source: 'none',
    messageKey: FAILURE_MESSAGE_KEYS[status],
  }
}

function testFailure(status: DictionaryFailure, detail?: string): PluginError {
  return createError({
    stage: 'dictionary',
    code: `dictionary-${status}`,
    messageKey: FAILURE_MESSAGE_KEYS[status],
    retryable: true,
    detail,
  })
}

/** Preserve a transport PluginError's detail; otherwise describe the raw error. */
function failureDetail(error: unknown): string {
  if (isPluginError(error) && error.app.detail) return error.app.detail
  return describeError(error)
}

/**
 * MW Learner's 词典查询服务。
 *
 * 先确认 MW Key，再查正/负缓存；仅当请求成功且确认无词条时写入 24 小时负缓存。
 * 所有缓存异常静默降级；调用方取消时抛出取消错误，不写缓存、不返回 stale。
 */
export function createDictionaryService(deps: DictionaryServiceDeps): DictionaryService {
  const clock = deps.clock ?? SYSTEM_CLOCK
  const logger = deps.logger
  const warn = (event: string, fields?: Record<string, unknown>): void => {
    logger?.warn(event, fields)
  }

  /** 读取 MW Key；去除首尾空白，读取失败按未配置处理，不阻塞翻译。 */
  async function readMwKey(): Promise<string | null> {
    try {
      const value = await deps.credentials.get('mw')
      if (typeof value !== 'string') return null
      const trimmed = value.trim()
      return trimmed.length > 0 ? trimmed : null
    }
    catch {
      // 不记录错误细节或 Key，避免泄露凭据。
      warn('dictionary.credentials-unavailable')
      return null
    }
  }

  /** 缓存读取失败静默降级为未命中。 */
  async function readLookup(query: string): Promise<DictionaryLookup | null> {
    try {
      return await deps.cache.getLookup(query)
    }
    catch {
      warn('dictionary.cache-read-failed', { operation: 'getLookup' })
      return null
    }
  }

  /** stale 读取失败同样静默降级。 */
  async function readStaleLookup(query: string): Promise<DictionaryLookup | null> {
    try {
      return await deps.cache.getStaleLookup(query)
    }
    catch {
      warn('dictionary.cache-read-failed', { operation: 'getStaleLookup' })
      return null
    }
  }

  /** 缓存写入失败不影响本次查询结果；取消后不再写入。 */
  async function writeLookup(
    query: string,
    lookup: DictionaryLookup,
    ttlMs: number | null,
    signal: AbortSignal,
  ): Promise<void> {
    if (isAborted(signal)) return
    try {
      await deps.cache.putLookup(query, lookup, ttlMs)
    }
    catch {
      warn('dictionary.cache-write-failed')
    }
  }

  async function rememberNoEntry(query: string, signal: AbortSignal): Promise<void> {
    const negative: DictionaryLookup = {
      query,
      candidates: [],
      fetchedAt: clock.now(),
    }
    await writeLookup(query, negative, NEGATIVE_LOOKUP_TTL_MS, signal)
  }

  /** 网络/超时失败时优先返回 stale 正缓存；取消优先于 stale。 */
  async function recover(
    status: 'timeout' | 'network',
    query: string,
    signal: AbortSignal,
  ): Promise<DictionaryResult> {
    const stale = await readStaleLookup(query)
    ensureActive(signal)
    if (stale && Array.isArray(stale.candidates) && stale.candidates.length > 0) {
      return staleResult(adoptLookup(stale, query, clock.now()))
    }
    return failureResult(status)
  }

  async function handleResponse(
    response: DictionaryHttpResponse,
    query: string,
    signal: AbortSignal,
  ): Promise<DictionaryResult> {
    const statusFailure = classifyHttpStatus(response.status)
    if (statusFailure === 'auth' || statusFailure === 'rate-limit') {
      return failureResult(statusFailure)
    }
    // 3xx/4xx/5xx 均不解析响应体；3xx 永不跟随，避免把重定向内容当作词条。
    if (statusFailure === 'network') return recover('network', query, signal)

    const bytes = response.bytes
    if (bytes instanceof Uint8Array && bytes.byteLength > LIMITS.maxResponseBytes) {
      return failureResult('invalid-response')
    }
    const text = responseText(response)
    if (text === null) return failureResult('invalid-response')
    if (!(bytes instanceof Uint8Array) && utf8Bytes(text) > LIMITS.maxResponseBytes) {
      return failureResult('invalid-response')
    }

    const payload = parseDictionaryPayload(text)
    if (payload.kind === 'invalid') return failureResult('invalid-response')

    if (payload.kind === 'no-entry') {
      await rememberNoEntry(query, signal)
      ensureActive(signal)
      return noEntryResult('network')
    }

    let lookup: DictionaryLookup
    try {
      lookup = deps.mw.normalize(query, payload.raw)
    }
    catch {
      return failureResult('invalid-response')
    }
    if (!lookup || !Array.isArray(lookup.candidates)) {
      return failureResult('invalid-response')
    }

    if (lookup.candidates.length === 0) {
      await rememberNoEntry(query, signal)
      ensureActive(signal)
      return noEntryResult('network')
    }

    const normalized = adoptLookup(lookup, query, clock.now())
    // 正结果永久缓存。
    await writeLookup(query, normalized, null, signal)
    ensureActive(signal)
    return hitResult(normalized, 'network')
  }

  async function lookup(word: string, signal: AbortSignal): Promise<DictionaryResult> {
    const query = normalizeDictionaryQuery(word)
    ensureActive(signal)

    // 未配置 MW Key 时跳过词典（包括缓存），不发起任何网络请求。
    const key = await readMwKey()
    ensureActive(signal)
    if (!key) return notConfiguredResult()
    if (!query) return noEntryResult('none')

    const cached = await readLookup(query)
    ensureActive(signal)
    if (cached && Array.isArray(cached.candidates)) {
      if (cached.candidates.length > 0) {
        return hitResult(adoptLookup(cached, query, clock.now()), 'cache')
      }
      return noEntryResult('cache')
    }

    const gate = createTimeoutGate(signal, clock)
    const startedAt = clock.now()
    let response: DictionaryHttpResponse
    try {
      response = await deps.http.request({
        method: 'GET',
        url: buildLookupUrl(query, key),
        timeoutMs: TIME.dictionaryTimeoutMs,
        maxResponseBytes: LIMITS.maxResponseBytes,
        responseType: 'arraybuffer',
        signal: gate.signal,
      })
    }
    catch (error) {
      if (isAborted(signal)) throw cancelledError('dictionary')
      // 后台窗口可能节流服务侧定时器；用真实时间兜底识别传输层超时。
      if (
        gate.timedOut()
        || clock.now() - startedAt >= TIME.dictionaryTimeoutMs
      ) {
        return recover('timeout', query, signal)
      }
      if (isCancelled(error)) throw cancelledError('dictionary')
      const httpStatus = errorStatus(error)
      if (httpStatus !== undefined) {
        const failure = classifyHttpStatus(httpStatus)
        if (failure === 'auth' || failure === 'rate-limit') {
          return failureResult(failure)
        }
      }
      if (isTimeoutFailure(error)) return recover('timeout', query, signal)
      if (isResponseTooLarge(error)) return failureResult('invalid-response')
      return recover('network', query, signal)
    }
    finally {
      gate.dispose()
    }

    ensureActive(signal)
    if (gate.timedOut()) return recover('timeout', query, signal)
    return handleResponse(response, query, signal)
  }

  /**
   * 用固定测试词直接探测 MW 端点与 Key，绕过缓存，也不写入缓存。
   * 成功返回网络往返耗时；失败抛 PluginError，由组合层转换为测试结果。
   */
  async function testConnection(
    input: DictionaryTestConnectionInput,
  ): Promise<{ elapsedMs: number }> {
    const supplied = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
    const key = supplied !== '' ? supplied : await readMwKey()
    if (!key) {
      throw createError({
        stage: 'settings',
        code: ERROR_CODES.settingsIncomplete,
        messageKey: 'note-dictionary-no-key',
      })
    }

    let gate: TimeoutGate
    try {
      gate = createTimeoutGate(createAbortController().signal, clock)
    }
    catch (error) {
      throw testFailure('network', describeError(error))
    }
    const startedAt = clock.now()
    try {
      let response: DictionaryHttpResponse
      try {
        response = await deps.http.request({
          method: 'GET',
          url: buildLookupUrl(TEST_CONNECTION_WORD, key),
          timeoutMs: TIME.dictionaryTimeoutMs,
          maxResponseBytes: LIMITS.maxResponseBytes,
          responseType: 'arraybuffer',
          signal: gate.signal,
        })
      }
      catch (error) {
        if (gate.timedOut() || clock.now() - startedAt >= TIME.dictionaryTimeoutMs) {
          throw testFailure('timeout', 'request timed out')
        }
        if (isTimeoutFailure(error)) throw testFailure('timeout', failureDetail(error))
        if (isResponseTooLarge(error)) {
          throw testFailure('invalid-response', 'response exceeded the size limit')
        }
        if (isPluginError(error)) {
          if (error.app.code === ERROR_CODES.aiAuth) {
            throw testFailure('auth', failureDetail(error))
          }
          if (error.app.code === ERROR_CODES.aiRateLimit) {
            throw testFailure('rate-limit', failureDetail(error))
          }
          throw testFailure('network', failureDetail(error))
        }
        const httpStatus = errorStatus(error)
        if (httpStatus !== undefined) {
          const failure = classifyHttpStatus(httpStatus)
          if (failure) throw testFailure(failure, `HTTP ${httpStatus}`)
        }
        throw testFailure('network', failureDetail(error))
      }

      if (gate.timedOut() || clock.now() - startedAt >= TIME.dictionaryTimeoutMs) {
        throw testFailure('timeout', 'request timed out')
      }

      const statusFailure = classifyHttpStatus(response.status)
      if (statusFailure) throw testFailure(statusFailure, `HTTP ${response.status}`)

      const bytes = response.bytes
      if (bytes instanceof Uint8Array && bytes.byteLength > LIMITS.maxResponseBytes) {
        throw testFailure('invalid-response', 'response exceeded the size limit')
      }
      const text = responseText(response)
      if (text === null) throw testFailure('invalid-response', 'response is not valid UTF-8')
      if (!(bytes instanceof Uint8Array) && utf8Bytes(text) > LIMITS.maxResponseBytes) {
        throw testFailure('invalid-response', 'response exceeded the size limit')
      }
      if (parseDictionaryPayload(text).kind === 'invalid') {
        throw testFailure('invalid-response', 'unexpected response body')
      }

      return { elapsedMs: Math.max(0, clock.now() - startedAt) }
    }
    finally {
      gate.dispose()
    }
  }

  return { lookup, testConnection }
}
