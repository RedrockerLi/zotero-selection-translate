import { ERROR_CODES, LIMITS, TIME } from '../../foundation/constants'
import {
  cancelledError,
  createError,
  isCancelled,
  isPluginError,
  type PluginError,
} from '../../foundation/errors'
import type { HttpTransport } from '../../foundation/interfaces'
import type { Clock, Logger, XhrLike, ZoteroHttpApi } from '../../foundation/ports'
import type { RequestSpec, StreamRequestSpec } from '../../foundation/types'
import { createAbortController, deferred, messageOf } from '../../foundation/util'

export interface HttpTransportDeps {
  zoteroHttp: ZoteroHttpApi
  /** Chrome-side fetch used only when Zotero's streaming observer is unusable. */
  fetchImpl?: typeof fetch
  /** Alias accepted for composition roots that name the dependency `fetch`. */
  fetch?: typeof fetch
  clock?: Clock
  logger?: Logger
}

interface RequestResult {
  status: number
  headers: Record<string, string>
  text?: string
  bytes?: Uint8Array
}

interface StreamHandlers {
  onChunk(text: string): void
  onFirstByte?(): void
  onStatus?(status: number): void
}

interface StreamXhr extends XhrLike {
  readyState?: number
  onprogress?: ((event: unknown) => void) | null
  onloadend?: ((event: unknown) => void) | null
  addEventListener?: (type: string, listener: () => void) => void
  removeEventListener?: (type: string, listener: () => void) => void
}

type Backend = 'zotero' | 'fetch'

const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout(callback, ms) {
    return globalThis.setTimeout(callback, ms) as unknown as number
  },
  clearTimeout(id) {
    globalThis.clearTimeout(id as unknown as ReturnType<typeof globalThis.setTimeout>)
  },
}

/** Redacts credentials that may appear in transport error messages. */
function describeError(error: unknown): string {
  return messageOf(error)
    .replace(/([?&](?:key|api[_-]?key)=)[^&\s]+/gi, '$1***')
    .replace(/(Bearer\s+)\S+/gi, '$1***')
}

/**
 * Counts UTF-8 bytes without allocating an encoded copy. Returns as soon as the
 * count exceeds `stopAfter`; a UTF-16 code-unit lower bound avoids scanning
 * plainly oversized strings.
 */
function utf8ByteLength(value: string, stopAfter = Number.POSITIVE_INFINITY): number {
  if (value.length > stopAfter) return stopAfter + 1
  let bytes = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        index += 1
      }
      else {
        // Unpaired surrogates are encoded as U+FFFD by TextEncoder.
        bytes += 3
      }
    }
    else bytes += 3
    if (bytes > stopAfter) return bytes
  }
  return bytes
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback
  if (!Number.isFinite(value) || value < 0) return fallback
  return value
}

function parseHeaderLines(raw: string): Record<string, string> {
  const headers: Record<string, string> = {}
  if (!raw) return headers
  for (const line of raw.split(/\r?\n/)) {
    const separator = line.indexOf(':')
    if (separator <= 0) continue
    const name = line.slice(0, separator).trim().toLowerCase()
    const value = line.slice(separator + 1).trim()
    if (!name) continue
    headers[name] = headers[name] ? `${headers[name]}, ${value}` : value
  }
  return headers
}

/**
 * Zotero's followRedirects:false path resolves a stub XHR that only exposes
 * getResponseHeader(). Never assume getAllResponseHeaders() exists.
 */
function collectHeaders(xhr: XhrLike | null | undefined): Record<string, string> {
  const headers: Record<string, string> = {}
  if (!xhr) return headers
  try {
    if (typeof xhr.getAllResponseHeaders === 'function') {
      Object.assign(headers, parseHeaderLines(xhr.getAllResponseHeaders() ?? ''))
    }
  }
  catch {
    // Header enumeration is best-effort.
  }
  if (typeof xhr.getResponseHeader === 'function') {
    for (const name of ['content-type', 'content-length', 'location']) {
      if (headers[name] !== undefined) continue
      try {
        const value = xhr.getResponseHeader(name)
        if (value !== null && value !== undefined) headers[name] = value
      }
      catch {
        // Ignore unavailable headers.
      }
    }
  }
  return headers
}

function statusOf(xhr: XhrLike | null | undefined): number {
  return xhr && typeof xhr.status === 'number' ? xhr.status : 0
}

function textOf(xhr: XhrLike | null | undefined): string {
  if (!xhr) return ''
  try {
    if (typeof xhr.responseText === 'string') return xhr.responseText
  }
  catch {
    // Accessing responseText throws for arraybuffer responses.
  }
  try {
    if (typeof xhr.response === 'string') return xhr.response
  }
  catch {
    // Ignore inaccessible response values.
  }
  return ''
}

function bytesOf(value: unknown): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  if (Object.prototype.toString.call(value) === '[object ArrayBuffer]') {
    return new Uint8Array(value as ArrayBuffer)
  }
  if (typeof value === 'string') return new TextEncoder().encode(value)
  return new Uint8Array(0)
}

function networkError(detail?: string): PluginError {
  return createError({
    stage: 'transport',
    code: ERROR_CODES.aiNetwork,
    messageKey: 'error-ai-network',
    retryable: true,
    retryScope: 'none',
    detail,
  })
}

function responseTooLargeError(limit: number): PluginError {
  return createError({
    stage: 'transport',
    code: ERROR_CODES.aiResponseTooLarge,
    messageKey: 'error-ai-response-too-large',
    retryable: false,
    retryScope: 'none',
    detail: `response exceeded ${limit} bytes`,
  })
}

function streamUnavailableError(detail?: string): PluginError {
  return createError({
    stage: 'transport',
    code: ERROR_CODES.aiStreamUnavailable,
    messageKey: 'error-ai-stream-unavailable',
    retryable: false,
    retryScope: 'none',
    detail,
  })
}

function handlerError(error: unknown): PluginError {
  return createError({
    stage: 'transport',
    code: ERROR_CODES.unknown,
    messageKey: 'error-unknown',
    retryable: false,
    retryScope: 'none',
    detail: describeError(error),
  })
}

/** 401/403 auth, 429 rate limit, 5xx server, other non-2xx server failure. */
function httpStatusError(status: number): PluginError {
  if (status === 401 || status === 403) {
    return createError({
      stage: 'transport',
      code: ERROR_CODES.aiAuth,
      messageKey: 'error-ai-auth',
      retryable: false,
      retryScope: 'none',
      detail: `HTTP ${status}`,
    })
  }
  if (status === 429) {
    return createError({
      stage: 'transport',
      code: ERROR_CODES.aiRateLimit,
      messageKey: 'error-ai-rate-limit',
      retryable: true,
      retryScope: 'none',
      detail: `HTTP ${status}`,
    })
  }
  if (status >= 500 && status < 600) {
    return createError({
      stage: 'transport',
      code: ERROR_CODES.aiServer,
      messageKey: 'error-ai-server',
      retryable: true,
      retryScope: 'none',
      detail: `HTTP ${status}`,
    })
  }
  // Redirects are rejected instead of followed; other 4xx codes do not improve
  // on retry either. They still use the shared server-failure code.
  const redirect = status >= 300 && status < 400
  return createError({
    stage: 'transport',
    code: ERROR_CODES.aiServer,
    messageKey: 'error-ai-server',
    retryable: false,
    retryScope: 'none',
    detail: redirect ? `HTTP ${status} redirect rejected` : `HTTP ${status}`,
  })
}

interface ZoteroErrorLike {
  name?: unknown
  message?: unknown
  status?: unknown
}

function errorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const status = (error as ZoteroErrorLike).status
  return typeof status === 'number' && status > 0 ? status : undefined
}

function isTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const record = error as ZoteroErrorLike
  if (typeof record.name === 'string' && /timeout/i.test(record.name)) return true
  return typeof record.message === 'string' && /timed out|timeout/i.test(record.message)
}

function mapRequestFailure(error: unknown): PluginError {
  if (isPluginError(error)) return error
  if (isCancelled(error)) return cancelledError('transport')
  const status = errorStatus(error)
  if (status !== undefined) return httpStatusError(status)
  if (isTimeoutError(error)) return networkError('request timeout')
  return networkError(describeError(error))
}

function mapStreamFailure(error: unknown, signalAborted: boolean): PluginError {
  if (signalAborted || isCancelled(error)) return cancelledError('transport')
  if (isPluginError(error)) return error
  if (isTimeoutError(error)) return networkError('stream timeout')
  return networkError(describeError(error))
}

function buildZoteroOptions(
  spec: RequestSpec,
  responseType: 'text' | 'arraybuffer',
  timeout: number,
): Record<string, unknown> {
  return {
    body: spec.body,
    headers: spec.headers ?? {},
    responseType,
    responseCharset: 'utf-8',
    followRedirects: false,
    successCodes: false,
    errorDelayMax: 0,
    noRetryOnThrottle: true,
    logBodyLength: 0,
    timeout,
  }
}

function safeCall(callback: () => void): void {
  try {
    callback()
  }
  catch {
    // Cancellation and cleanup are best-effort.
  }
}

function resolveFetch(deps: HttpTransportDeps): typeof fetch | undefined {
  const injected = deps.fetchImpl ?? deps.fetch
  if (typeof injected === 'function') return injected
  const globalFetch = (globalThis as unknown as { fetch?: typeof fetch }).fetch
  if (typeof globalFetch === 'function') return globalFetch
  try {
    const hidden = typeof Services !== 'undefined'
      ? Services?.appShell?.hiddenDOMWindow as { fetch?: typeof fetch } | undefined
      : undefined
    if (hidden && typeof hidden.fetch === 'function') return hidden.fetch.bind(hidden)
  }
  catch {
    // No hidden window in this environment.
  }
  return undefined
}

type TextDecoderCtor = new (label?: string) => TextDecoder

function createUtf8Decoder(): TextDecoder | null {
  const ctor = (globalThis as unknown as { TextDecoder?: TextDecoderCtor }).TextDecoder
  if (typeof ctor === 'function') {
    try {
      return new ctor('utf-8')
    }
    catch {
      return null
    }
  }
  try {
    const hidden = typeof Services !== 'undefined'
      ? Services?.appShell?.hiddenDOMWindow as { TextDecoder?: TextDecoderCtor } | undefined
      : undefined
    if (hidden && typeof hidden.TextDecoder === 'function') {
      return new hidden.TextDecoder('utf-8')
    }
  }
  catch {
    // No hidden window in this environment.
  }
  return null
}

export function createHttpTransport(deps: HttpTransportDeps): HttpTransport {
  const clock = deps.clock ?? systemClock
  const logger = deps.logger

  async function request(spec: RequestSpec): Promise<RequestResult> {
    const signal = spec.signal
    if (signal?.aborted) throw cancelledError('transport')

    const responseType = spec.responseType ?? 'text'
    const maxBytes = normalizeLimit(spec.maxResponseBytes, LIMITS.maxResponseBytes)
    const timeoutMs = spec.timeoutMs ?? 0
    let cancel: (() => void) | null = null
    let abortedBySignal = false

    const onAbort = (): void => {
      abortedBySignal = true
      const cancelNow = cancel
      cancel = null
      if (cancelNow) safeCall(cancelNow)
    }

    signal?.addEventListener('abort', onAbort, { once: true })
    logger?.debug('transport.request.start', { method: spec.method, responseType })

    try {
      if (typeof deps.zoteroHttp?.request !== 'function') {
        throw networkError('Zotero HTTP is unavailable')
      }

      let xhr: XhrLike
      try {
        xhr = await deps.zoteroHttp.request(spec.method, spec.url, {
          ...buildZoteroOptions(spec, responseType, timeoutMs),
          cancellerReceiver(receiver: unknown) {
            if (typeof receiver !== 'function') return
            const cancelRequest = receiver as () => void
            if (abortedBySignal || signal?.aborted) {
              safeCall(cancelRequest)
              return
            }
            cancel = cancelRequest
          },
        })
      }
      catch (error) {
        if (abortedBySignal || signal?.aborted) throw cancelledError('transport')
        throw mapRequestFailure(error)
      }

      if (abortedBySignal || signal?.aborted) throw cancelledError('transport')

      const status = statusOf(xhr)
      if (status <= 0) throw networkError('connection closed without HTTP status')
      if (status < 200 || status >= 300) throw httpStatusError(status)

      const headers = collectHeaders(xhr)

      if (responseType === 'arraybuffer') {
        // Reading responseText on an arraybuffer XHR throws InvalidStateError.
        const bytes = bytesOf(xhr.response)
        if (bytes.byteLength > maxBytes) throw responseTooLargeError(maxBytes)
        logger?.debug('transport.request.done', { status, bytes: bytes.byteLength })
        return { status, headers, bytes }
      }

      const text = textOf(xhr)
      const size = utf8ByteLength(text, maxBytes)
      if (size > maxBytes) throw responseTooLargeError(maxBytes)
      logger?.debug('transport.request.done', { status, bytes: size })
      return { status, headers, text }
    }
    catch (error) {
      if (isPluginError(error)) {
        if (error.app.cancelled) logger?.debug('transport.request.cancelled', { method: spec.method })
        else if (error.app.code === ERROR_CODES.aiNetwork) {
          logger?.warn('transport.request.error', { code: error.app.code })
        }
        throw error
      }
      if (abortedBySignal || signal?.aborted || isCancelled(error)) {
        logger?.debug('transport.request.cancelled', { method: spec.method })
        throw cancelledError('transport')
      }
      logger?.warn('transport.request.error', { code: ERROR_CODES.aiNetwork })
      throw mapRequestFailure(error)
    }
    finally {
      signal?.removeEventListener('abort', onAbort)
      cancel = null
    }
  }

  function stream(
    spec: StreamRequestSpec,
    handlers: StreamHandlers,
  ): { cancel(): void; done: Promise<void> } {
    const maxBytes = normalizeLimit(spec.maxResponseBytes, LIMITS.maxStreamBytes)
    const connectTimeoutMs = spec.connectTimeoutMs ?? TIME.sentenceConnectTimeoutMs
    const idleTimeoutMs = spec.idleTimeoutMs ?? TIME.sentenceIdleTimeoutMs
    const totalTimeoutMs = spec.totalTimeoutMs
      ?? spec.timeoutMs
      ?? TIME.sentenceTotalTimeoutMs
    const startedAt = clock.now()
    const result = deferred<void>()
    const timers = new Map<string, number>()

    let settled = false
    let signalAborted = false
    let backend: Backend | null = null
    let xhr: StreamXhr | null = null
    let activeHandlers: StreamHandlers | null = handlers
    let cancelBackend: (() => void) | null = null
    let loadendRemover: (() => void) | null = null
    let progressHandler: ((event: unknown) => void) | null = null
    let offset = 0
    let byteCount = 0
    let firstByteSeen = false
    let statusReported = false
    let reportedStatus = 0

    // --- timers -----------------------------------------------------------
    const clearTimer = (name: string): void => {
      const id = timers.get(name)
      if (id === undefined) return
      clock.clearTimeout(id)
      timers.delete(name)
    }

    const clearTimers = (): void => {
      for (const id of timers.values()) clock.clearTimeout(id)
      timers.clear()
    }

    const armTimer = (name: string, ms: number | undefined, callback: () => void): void => {
      clearTimer(name)
      if (ms === undefined || ms <= 0) return
      timers.set(name, clock.setTimeout(callback, ms))
    }

    // --- lifecycle --------------------------------------------------------
    const removeSignalListener = (): void => {
      if (spec.signal) spec.signal.removeEventListener('abort', onSignalAbort)
    }

    const releaseReferences = (): void => {
      clearTimers()
      const observed = xhr
      if (observed) {
        // Real Zotero replaces onloadend after requestObserver returns; never
        // clobber a handler this module no longer owns.
        if (observed.onprogress === progressHandler) observed.onprogress = null
        if (observed.onloadend === handleLoadEnd) observed.onloadend = null
      }
      progressHandler = null
      if (loadendRemover) {
        const remove = loadendRemover
        loadendRemover = null
        safeCall(remove)
      }
      xhr = null
      activeHandlers = null
      cancelBackend = null
      removeSignalListener()
    }

    const settleResolve = (): void => {
      if (settled) return
      settled = true
      releaseReferences()
      logger?.debug('transport.stream.done', {
        status: reportedStatus,
        bytes: byteCount,
        backend,
      })
      result.resolve()
    }

    const settleReject = (error: PluginError, abortBackend: boolean): void => {
      if (settled) return
      settled = true
      const cancel = cancelBackend
      cancelBackend = null
      releaseReferences()
      if (abortBackend && cancel) safeCall(cancel)
      if (error.app.cancelled) {
        logger?.debug('transport.stream.cancelled', { backend })
      }
      else {
        logger?.warn('transport.stream.error', {
          code: error.app.code,
          stage: error.app.stage,
          backend,
        })
      }
      result.reject(error)
    }

    // --- handlers ---------------------------------------------------------
    const invokeHandler = (callback: (() => void) | undefined): boolean => {
      if (settled || !activeHandlers) return false
      if (!callback) return true
      try {
        callback()
        return !settled
      }
      catch (error) {
        if (!settled) settleReject(handlerError(error), true)
        return false
      }
    }

    const sendStatus = (status: number): void => {
      if (settled || !activeHandlers) return
      if (statusReported) {
        reportedStatus = status
        return
      }
      statusReported = true
      reportedStatus = status
      logger?.debug('transport.stream.status', { status })
      invokeHandler(() => activeHandlers?.onStatus?.(status))
    }

    /** Returns false when the stream must stop. */
    const noteStatus = (status: number): boolean => {
      if (settled) return false
      if (!(status > 0)) return true
      sendStatus(status)
      if (settled) return false
      if (status < 200 || status >= 300) {
        settleReject(httpStatusError(status), true)
        return false
      }
      return true
    }

    const resetIdle = (): void => {
      armTimer('idle', idleTimeoutMs, () => {
        settleReject(networkError('idle timeout'), true)
      })
    }

    const markFirstByte = (): void => {
      if (firstByteSeen) return
      firstByteSeen = true
      clearTimer('connect')
      resetIdle()
      invokeHandler(() => activeHandlers?.onFirstByte?.())
    }

    const deliverDelta = (delta: string): void => {
      if (settled || !delta) return
      const remaining = maxBytes - byteCount
      const size = utf8ByteLength(delta, remaining)
      if (size > remaining) {
        settleReject(responseTooLargeError(maxBytes), true)
        return
      }
      byteCount += size
      if (!firstByteSeen) markFirstByte()
      else resetIdle()
      if (settled) return
      invokeHandler(() => activeHandlers?.onChunk(delta))
    }

    const flushFrom = (source: StreamXhr | null | undefined): void => {
      if (settled) return
      let text = textOf(source)
      if (!text && source !== xhr) text = textOf(xhr)
      if (text.length <= offset) return
      const delta = text.slice(offset)
      offset = text.length
      deliverDelta(delta)
    }

    // --- zotero backend ---------------------------------------------------
    const handleProgress = (): void => {
      if (settled || !xhr) return
      const status = statusOf(xhr)
      if (status > 0 && !noteStatus(status)) return
      flushFrom(xhr)
    }

    const complete = (source?: StreamXhr | null): void => {
      if (settled) return
      const finalXhr = source ?? xhr
      const status = statusOf(finalXhr ?? xhr)
      if (status <= 0) {
        settleReject(networkError('connection closed without HTTP status'), true)
        return
      }
      if (!noteStatus(status)) return
      flushFrom(finalXhr ?? xhr)
      if (settled) return
      settleResolve()
    }

    const handleLoadEnd = (): void => {
      if (settled || backend !== 'zotero') return
      // Real Zotero overwrites onloadend after requestObserver; this path only
      // serves implementations whose promise keeps the callback. A zero status
      // is left to the request promise, which may still carry a redirect stub.
      if (statusOf(xhr) <= 0) return
      complete(xhr)
    }

    const attachObserver = (observed: StreamXhr): void => {
      xhr = observed
      const onProgress = (): void => {
        try {
          handleProgress()
        }
        catch (error) {
          if (!settled) settleReject(mapStreamFailure(error, signalAborted), true)
        }
      }
      progressHandler = onProgress
      observed.onprogress = onProgress
      observed.onloadend = handleLoadEnd
      if (typeof observed.addEventListener === 'function') {
        observed.addEventListener('loadend', handleLoadEnd)
        if (typeof observed.removeEventListener === 'function') {
          loadendRemover = () => {
            observed.removeEventListener?.('loadend', handleLoadEnd)
          }
        }
      }
      // Real Zotero exposes status 0 here; status is reported on the first
      // progress event or on completion. Delaying it until then also lets the
      // caller install a cancel handle before onStatus can run.
    }

    const armTimeoutTimers = (): void => {
      armTimer('connect', connectTimeoutMs, () => {
        settleReject(networkError('connect timeout'), true)
      })
      const total = totalTimeoutMs
      if (total !== undefined && total > 0) {
        const remaining = total - (clock.now() - startedAt)
        if (remaining <= 0) {
          settleReject(networkError('total timeout'), true)
          return
        }
        armTimer('total', remaining, () => {
          settleReject(networkError('total timeout'), true)
        })
      }
    }

    const startZotero = (): void => {
      backend = 'zotero'
      armTimeoutTimers()
      if (settled) return

      let observerCalled = false
      const options: Record<string, unknown> = {
        ...buildZoteroOptions(spec, 'text', 0),
        requestObserver(observed: StreamXhr) {
          if (settled || backend !== 'zotero') return
          observerCalled = true
          attachObserver(observed)
        },
        cancellerReceiver(receiver: unknown) {
          if (typeof receiver !== 'function') return
          const cancelRequest = receiver as () => void
          // A late receiver must still abort a request we already abandoned.
          if (settled || backend !== 'zotero') {
            safeCall(cancelRequest)
            return
          }
          cancelBackend = cancelRequest
          if (signalAborted) safeCall(cancelRequest)
        },
      }

      let pending: Promise<XhrLike> | XhrLike
      try {
        pending = deps.zoteroHttp.request(spec.method, spec.url, options)
      }
      catch (error) {
        const cancel = cancelBackend
        cancelBackend = null
        if (cancel) safeCall(cancel)
        if (observerCalled) {
          // The observer already claimed the Zotero request; falling back now
          // would stream the same payload twice.
          settleReject(mapStreamFailure(error, signalAborted), false)
          return
        }
        startFetchFallback(error)
        return
      }

      if (!observerCalled) {
        // The Zotero implementation never synchronously claimed the request, so
        // its streaming observer is unusable. Abort that attempt before using
        // fetch so the same payload is not streamed twice at once.
        const cancel = cancelBackend
        cancelBackend = null
        if (cancel) safeCall(cancel)
        Promise.resolve(pending).catch(() => undefined)
        startFetchFallback(new Error('Zotero requestObserver was not invoked'))
        return
      }

      logger?.debug('transport.stream.start', {
        method: spec.method,
        connectTimeoutMs,
        idleTimeoutMs,
        totalTimeoutMs,
      })

      Promise.resolve(pending).then(
        resolved => {
          if (settled || backend !== 'zotero') return
          complete(resolved)
        },
        error => {
          if (settled || backend !== 'zotero') return
          settleReject(mapStreamFailure(error, signalAborted), false)
        },
      )
    }

    // --- fetch fallback ---------------------------------------------------
    const readFetchBody = async (
      reader: ReadableStreamDefaultReader<Uint8Array>,
    ): Promise<void> => {
      const decoder = createUtf8Decoder()
      if (!decoder) {
        settleReject(streamUnavailableError('TextDecoder is unavailable'), true)
        return
      }
      try {
        for (;;) {
          const next = await reader.read()
          if (settled || backend !== 'fetch') return
          if (next.done) break
          const value = next.value
          if (!value || value.byteLength === 0) continue
          const remaining = maxBytes - byteCount
          if (value.byteLength > remaining) {
            settleReject(responseTooLargeError(maxBytes), true)
            return
          }
          byteCount += value.byteLength
          if (!firstByteSeen) markFirstByte()
          else resetIdle()
          if (settled) return
          const text = decoder.decode(value, { stream: true })
          if (text) invokeHandler(() => activeHandlers?.onChunk(text))
          if (settled) return
        }
        if (settled || backend !== 'fetch') return
        const tail = decoder.decode()
        if (tail) invokeHandler(() => activeHandlers?.onChunk(tail))
        if (settled) return
        settleResolve()
      }
      catch (error) {
        if (settled || backend !== 'fetch') return
        settleReject(mapStreamFailure(error, signalAborted), true)
      }
    }

    const handleFetchResponse = (response: Response): void => {
      if (settled || backend !== 'fetch') return
      try {
        if (response.type === 'opaqueredirect') {
          settleReject(
            createError({
              stage: 'transport',
              code: ERROR_CODES.aiServer,
              messageKey: 'error-ai-server',
              retryable: false,
              retryScope: 'none',
              detail: 'redirect response was not followed',
            }),
            true,
          )
          return
        }
        const status = response.status
        if (!noteStatus(status)) return
        if (status <= 0) {
          settleReject(networkError('connection closed without HTTP status'), true)
          return
        }
        const body = response.body
        if (!body || typeof body.getReader !== 'function') {
          settleReject(streamUnavailableError('fetch response body is not streamable'), true)
          return
        }
        let reader: ReadableStreamDefaultReader<Uint8Array>
        try {
          reader = body.getReader()
        }
        catch (error) {
          settleReject(mapStreamFailure(error, signalAborted), true)
          return
        }
        void readFetchBody(reader)
      }
      catch (error) {
        if (!settled) settleReject(mapStreamFailure(error, signalAborted), true)
      }
    }

    const startFetchFallback = (cause: unknown): void => {
      if (settled) return
      const fetchFn = resolveFetch(deps)
      if (!fetchFn) {
        settleReject(streamUnavailableError(describeError(cause)), false)
        return
      }
      backend = 'fetch'
      clearTimers()
      armTimeoutTimers()
      if (settled) return

      let controller: AbortController
      try {
        controller = createAbortController()
      }
      catch (error) {
        settleReject(streamUnavailableError(describeError(error)), false)
        return
      }
      cancelBackend = () => {
        safeCall(() => controller.abort())
      }
      if (signalAborted) {
        cancel()
        return
      }

      logger?.debug('transport.stream.fallback', { method: spec.method })
      let pending: Promise<Response>
      try {
        pending = fetchFn(spec.url, {
          method: spec.method,
          headers: spec.headers,
          body: spec.body,
          signal: controller.signal,
          redirect: 'manual',
        })
      }
      catch (error) {
        settleReject(streamUnavailableError(describeError(error)), false)
        return
      }
      Promise.resolve(pending).then(handleFetchResponse, error => {
        if (settled || backend !== 'fetch') return
        settleReject(mapStreamFailure(error, signalAborted), false)
      })
    }

    // --- cancellation -----------------------------------------------------
    const cancel = (): void => {
      if (settled) return
      settleReject(cancelledError('transport'), true)
    }

    const onSignalAbort = (): void => {
      signalAborted = true
      cancel()
    }

    if (spec.signal) {
      if (spec.signal.aborted) {
        onSignalAbort()
      }
      else {
        spec.signal.addEventListener('abort', onSignalAbort, { once: true })
      }
    }

    if (!settled) {
      if (typeof deps.zoteroHttp?.request !== 'function') {
        startFetchFallback(new Error('Zotero HTTP is unavailable'))
      }
      else {
        startZotero()
      }
    }

    return { cancel, done: result.promise }
  }

  return { request, stream }
}
