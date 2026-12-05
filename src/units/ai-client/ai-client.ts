import { ERROR_CODES, LIMITS, TIME } from '../../foundation/constants'
import {
  type AppError,
  cancelledError,
  createError,
  isCancelled,
  isPluginError,
  PluginError,
  StreamFailure,
} from '../../foundation/errors'
import type {
  AiClient,
  AiProtocolAdapter,
  AiProtocolRegistry,
  HttpTransport,
  SseParser,
  StreamSignal,
} from '../../foundation/interfaces'
import type { Clock, Logger } from '../../foundation/ports'
import type {
  AiConfig,
  RequestSpec,
  SseEvent,
  StreamRequestSpec,
} from '../../foundation/types'
import {
  createAbortController,
  isAborted,
  isRecord,
  strictJsonParse,
  utf8Bytes,
} from '../../foundation/util'

/**
 * 1 MiB safety ceiling shared by prompt text and the serialized request body.
 * Selections are never truncated; an oversized request fails before transport.
 */
const MAX_REQUEST_BYTES = LIMITS.maxSelectionBytes

type CompletePurpose = 'word' | 'test'
type StreamPurpose = 'sentence' | 'test'
type StreamStage = 'ai' | 'stream'
type TimeoutKind = 'connect' | 'idle' | 'total'

export interface AiClientDeps {
  registry: AiProtocolRegistry
  transport: HttpTransport
  /** Creates a fresh SSE frame parser for every stream request. */
  sse: () => SseParser
  clock?: Clock
  logger?: Logger
}

/** Real clock used when the composition root does not inject one. */
const SYSTEM_CLOCK: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms) as unknown as number,
  clearTimeout: id => {
    globalThis.clearTimeout(id as unknown as ReturnType<typeof globalThis.setTimeout>)
  },
}

interface StreamOptions {
  purpose: StreamPurpose
  connectTimeoutMs: number
  idleTimeoutMs: number
  totalTimeoutMs: number
  signal?: AbortSignal
  /** testConnection only needs the first delta and aborts the rest. */
  stopAfterFirstDelta?: boolean
}

interface StreamOutcome {
  text: string
  truncated: boolean
  firstDeltaMs: number | null
}

/** Network/timeout failures map to the canonical `ai-network` error. */
function networkError(stage: StreamStage, detail?: string): PluginError {
  return createError({
    stage,
    code: ERROR_CODES.aiNetwork,
    messageKey: 'error-ai-network',
    retryable: true,
    retryScope: 'ai',
    detail,
  })
}

function timeoutError(kind: TimeoutKind): PluginError {
  return createError({
    stage: 'stream',
    code: ERROR_CODES.aiNetwork,
    messageKey: 'error-ai-network',
    retryable: true,
    retryScope: 'ai',
    detail: `stream ${kind} timeout`,
  })
}

function requestTooLargeError(): PluginError {
  return createError({
    stage: 'ai',
    code: ERROR_CODES.requestTooLarge,
    messageKey: 'error-request-too-large',
    retryable: false,
    retryScope: 'none',
    detail: 'request exceeds 1 MiB',
  })
}

function responseTooLargeError(stage: StreamStage): PluginError {
  return createError({
    stage,
    code: ERROR_CODES.aiResponseTooLarge,
    messageKey: 'error-ai-response-too-large',
    retryable: false,
    retryScope: 'none',
    detail: 'response exceeds 1 MiB',
  })
}

function invalidJsonError(stage: StreamStage, detail: string): PluginError {
  return createError({
    stage,
    code: ERROR_CODES.aiInvalidJson,
    messageKey: 'error-ai-invalid-json',
    retryable: true,
    retryScope: 'ai',
    detail,
  })
}

/** TECHNICAL 7.3 status mapping; `null` means the response is 2xx. */
function statusError(status: number, stage: StreamStage): PluginError | null {
  if (!Number.isFinite(status) || status <= 0) {
    return networkError(stage, 'missing HTTP status')
  }
  if (status >= 200 && status < 300) return null
  if (status === 401 || status === 403) {
    return createError({
      stage,
      code: ERROR_CODES.aiAuth,
      messageKey: 'error-ai-auth',
      retryable: true,
      retryScope: 'ai',
      detail: `HTTP ${status}`,
    })
  }
  if (status === 429) {
    return createError({
      stage,
      code: ERROR_CODES.aiRateLimit,
      messageKey: 'error-ai-rate-limit',
      retryable: true,
      retryScope: 'ai',
      detail: `HTTP ${status}`,
    })
  }
  return createError({
    stage,
    code: ERROR_CODES.aiServer,
    messageKey: 'error-ai-server',
    retryable: true,
    retryScope: 'ai',
    detail: `HTTP ${status}`,
  })
}

/** Read an HTTP status carried by a thrown transport error. */
function errorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const record = error as Record<string, unknown>
  for (const key of ['status', 'statusCode'] as const) {
    const value = record[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  const response = record.response
  if (response && typeof response === 'object') {
    const value = (response as Record<string, unknown>).status
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return undefined
}

/** Preserve adapter/transport PluginErrors; otherwise use the canonical fallback. */
function errorShapeFor(error: unknown, stage: StreamStage): AppError {
  if (isPluginError(error)) return error.app
  const status = errorStatus(error)
  if (status !== undefined) {
    const mapped = statusError(status, stage)
    if (mapped) return mapped.app
  }
  return networkError(stage, 'transport failure').app
}

function decodeText(response: {
  text?: string
  bytes?: Uint8Array
}): string | null {
  if (typeof response.text === 'string') return response.text
  if (response.bytes instanceof Uint8Array) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(response.bytes)
    }
    catch {
      return null
    }
  }
  return null
}

function ensureRequestSize(prompt: string, request: RequestSpec | undefined): void {
  if (utf8Bytes(prompt) > MAX_REQUEST_BYTES) throw requestTooLargeError()
  if (request?.body !== undefined && utf8Bytes(request.body) > MAX_REQUEST_BYTES) {
    throw requestTooLargeError()
  }
}

export function createAiClient(deps: AiClientDeps): AiClient {
  const { registry, transport, sse, logger } = deps
  const clock = deps.clock ?? SYSTEM_CLOCK

  function adapterFor(config: AiConfig): AiProtocolAdapter {
    return registry.get(config.protocol)
  }

  async function complete(input: {
    config: AiConfig
    prompt: string
    purpose: CompletePurpose
    signal?: AbortSignal
  }): Promise<{ text: string; truncated: boolean }> {
    if (isAborted(input.signal)) throw cancelledError('ai')

    // The prompt is checked before building the body so an oversized input
    // never allocates a copy inside the adapter.
    if (utf8Bytes(input.prompt) > MAX_REQUEST_BYTES) throw requestTooLargeError()
    const adapter = adapterFor(input.config)
    const request = adapter.buildRequest(input.config, input.prompt, input.purpose, false)
    ensureRequestSize(input.prompt, request)

    const timeoutMs = input.purpose === 'word'
      ? TIME.wordAiTimeoutMs
      : TIME.testConnectionTimeoutMs
    logger?.debug('ai.complete.start', { purpose: input.purpose })

    const controller = createAbortController()
    let settled = false
    let timedOut = false
    let rejectAbort!: (reason: unknown) => void
    const abortOutcome = new Promise<never>((_resolve, reject) => {
      rejectAbort = reject
    })
    const abortWith = (error: PluginError): void => {
      if (settled) return
      try {
        controller.abort()
      }
      catch {
        // best-effort; race resolution below still reports the failure
      }
      rejectAbort(error)
    }
    const timer = clock.setTimeout(() => {
      if (settled) return
      timedOut = true
      abortWith(networkError('ai', 'request timeout'))
    }, timeoutMs)
    const onAbort = (): void => abortWith(cancelledError('ai'))
    if (input.signal) {
      if (input.signal.aborted) onAbort()
      else input.signal.addEventListener('abort', onAbort, { once: true })
    }

    let response: Awaited<ReturnType<HttpTransport['request']>>
    try {
      response = await Promise.race([
        transport.request({
          ...request,
          timeoutMs,
          maxResponseBytes: request.maxResponseBytes ?? LIMITS.maxResponseBytes,
          signal: controller.signal,
        }),
        abortOutcome,
      ])
    }
    catch (error) {
      if (isAborted(input.signal)) throw cancelledError('ai')
      if (timedOut) throw networkError('ai', 'request timeout')
      if (isCancelled(error)) throw cancelledError('ai')
      const status = errorStatus(error)
      if (status !== undefined) {
        const mapped = statusError(status, 'ai')
        if (mapped) throw mapped
      }
      if (isPluginError(error)) throw error
      throw networkError('ai', 'transport failure')
    }
    finally {
      settled = true
      clock.clearTimeout(timer)
      input.signal?.removeEventListener('abort', onAbort)
    }

    const mappedStatus = statusError(response.status, 'ai')
    if (mappedStatus) throw mappedStatus

    if (response.bytes instanceof Uint8Array
      && response.bytes.byteLength > LIMITS.maxResponseBytes) {
      throw responseTooLargeError('ai')
    }
    const text = decodeText(response)
    if (text === null) throw invalidJsonError('ai', 'response has no text')
    if (utf8Bytes(text) > LIMITS.maxResponseBytes) throw responseTooLargeError('ai')

    let outer: unknown
    try {
      outer = strictJsonParse(text)
    }
    catch {
      throw invalidJsonError('ai', 'response is not valid JSON')
    }

    let extracted: unknown
    try {
      extracted = adapter.extractText(outer)
    }
    catch (error) {
      if (isPluginError(error)) throw error
      if (isCancelled(error)) throw cancelledError('ai')
      throw invalidJsonError('ai', 'response structure is invalid')
    }
    if (!isRecord(extracted)
      || typeof extracted.text !== 'string'
      || typeof extracted.truncated !== 'boolean') {
      throw invalidJsonError('ai', 'response text is missing')
    }

    logger?.debug('ai.complete.done', { truncated: extracted.truncated })
    return { text: extracted.text, truncated: extracted.truncated }
  }

  /**
   * Shared streaming loop. Exactly one of the transport's `done` rejection or
   * resolution, an SSE/decoder terminal signal, a timeout, or cancellation may
   * settle the returned promise; every path detaches timers and aborts the
   * transport.
   */
  function runStream(
    input: { config: AiConfig; prompt: string },
    handlers: { onFirstDelta?(): void; onDelta(text: string): void },
    options: StreamOptions,
  ): Promise<StreamOutcome> {
    if (isAborted(options.signal)) return Promise.reject(cancelledError('stream'))

    if (utf8Bytes(input.prompt) > MAX_REQUEST_BYTES) {
      return Promise.reject(requestTooLargeError())
    }
    const adapter = adapterFor(input.config)
    const base = adapter.buildRequest(input.config, input.prompt, options.purpose, true)
    ensureRequestSize(input.prompt, base)
    const decoder = adapter.createStreamDecoder()

    const parser = sse()
    const controller = createAbortController()
    const startedAt = clock.now()
    const spec: StreamRequestSpec = {
      ...base,
      maxResponseBytes: base.maxResponseBytes ?? LIMITS.maxResponseBytes,
      connectTimeoutMs: options.connectTimeoutMs,
      idleTimeoutMs: options.idleTimeoutMs,
      totalTimeoutMs: options.totalTimeoutMs,
      signal: controller.signal,
    }

    logger?.debug('ai.stream.start', { purpose: options.purpose })

    let aggregated = ''
    let receivedBytes = 0
    let firstByteSeen = false
    let firstDeltaMs: number | null = null
    let settled = false
    let cleaned = false
    let timedOut: TimeoutKind | null = null
    let transportHandle: { cancel(): void; done: Promise<void> } | null = null
    let transportCancelled = false
    let cancelPending = false
    let connectTimer: number | null = null
    let idleTimer: number | null = null
    let totalTimer: number | null = null

    let resolveOutcome!: (value: StreamOutcome) => void
    let rejectOutcome!: (reason: unknown) => void
    const outcome = new Promise<StreamOutcome>((resolve, reject) => {
      resolveOutcome = resolve
      rejectOutcome = reject
    })

    const clearTimer = (id: number | null): null => {
      if (id !== null) clock.clearTimeout(id)
      return null
    }

    const cleanup = (): void => {
      if (cleaned) return
      cleaned = true
      connectTimer = clearTimer(connectTimer)
      idleTimer = clearTimer(idleTimer)
      totalTimer = clearTimer(totalTimer)
      options.signal?.removeEventListener('abort', onExternalAbort)
    }

    const cancelTransport = (): void => {
      if (!transportHandle) {
        cancelPending = true
        return
      }
      if (transportCancelled) return
      transportCancelled = true
      try {
        transportHandle.cancel()
      }
      catch {
        // cancellation is best-effort; the outcome is already settled
      }
    }

    const settle = (value: StreamOutcome | null, error?: unknown): void => {
      if (settled) return
      settled = true
      cleanup()
      try {
        controller.abort()
      }
      catch {
        // ignore controllers that cannot abort twice
      }
      cancelTransport()
      if (value) {
        logger?.debug('ai.stream.done', { truncated: value.truncated })
        resolveOutcome(value)
      }
      else {
        const app = isPluginError(error) ? error.app : errorShapeFor(error, 'stream')
        // Cancellation is not a user-visible failure and is never logged as one.
        if (!app.cancelled) {
          logger?.warn('ai.stream.failed', {
            code: app.code,
            partial: aggregated.length > 0,
          })
        }
        rejectOutcome(error)
      }
    }

    const fail = (error: unknown): void => {
      if (settled) return
      if (isAborted(options.signal)) {
        settle(null, cancelledError('stream'))
        return
      }
      if (timedOut) {
        settle(null, new StreamFailure(timeoutError(timedOut).app, aggregated))
        return
      }
      if (isCancelled(error)) {
        settle(null, cancelledError('stream'))
        return
      }
      const shape = errorShapeFor(error, 'stream')
      settle(null, new StreamFailure(shape, aggregated))
    }

    const streamTimeout = (kind: TimeoutKind): void => {
      if (settled) return
      timedOut = kind
      try {
        controller.abort()
      }
      catch {
        // best-effort
      }
      settle(null, new StreamFailure(timeoutError(kind).app, aggregated))
    }

    const resetIdle = (): void => {
      if (settled) return
      idleTimer = clearTimer(idleTimer)
      idleTimer = clock.setTimeout(() => streamTimeout('idle'), options.idleTimeoutMs)
    }

    const markFirstByte = (): void => {
      if (firstByteSeen) return
      firstByteSeen = true
      // testConnection is bounded by "first delta within 20s", so its connect
      // deadline stays armed until the first text delta arrives.
      if (options.stopAfterFirstDelta) return
      connectTimer = clearTimer(connectTimer)
      resetIdle()
    }

    const onExternalAbort = (): void => {
      if (settled) return
      try {
        controller.abort()
      }
      catch {
        // best-effort
      }
      settle(null, cancelledError('stream'))
    }

    const handleSignal = (signal: StreamSignal): void => {
      if (settled) return
      switch (signal.kind) {
        case 'delta': {
          const text = signal.text
          if (!text) return
          aggregated += text
          if (firstDeltaMs === null) {
            firstDeltaMs = clock.now() - startedAt
            handlers.onFirstDelta?.()
            if (settled || isAborted(options.signal)) return
            if (options.stopAfterFirstDelta) {
              settle({
                text: aggregated,
                truncated: false,
                firstDeltaMs,
              })
              return
            }
          }
          handlers.onDelta(text)
          return
        }
        case 'done':
          settle({ text: aggregated, truncated: false, firstDeltaMs })
          return
        case 'truncated':
          settle({ text: aggregated, truncated: true, firstDeltaMs })
          return
        case 'refused': {
          const refused = createError({
            stage: 'stream',
            code: ERROR_CODES.aiRefused,
            messageKey: 'error-ai-refused',
            retryable: true,
            retryScope: 'ai',
          })
          settle(null, new StreamFailure(refused.app, aggregated))
          return
        }
        case 'error': {
          if (signal.error.cancelled || signal.error.code === ERROR_CODES.cancelled) {
            settle(null, cancelledError('stream'))
            return
          }
          settle(null, new StreamFailure(signal.error, aggregated))
          return
        }
      }
    }

    const dispatchEvents = (events: SseEvent[]): boolean => {
      for (const event of events) {
        let signals: StreamSignal[]
        try {
          signals = decoder.push(event)
        }
        catch (error) {
          fail(error)
          return false
        }
        for (const signal of signals) {
          handleSignal(signal)
          if (settled) return false
        }
      }
      return !settled
    }

    const onChunk = (text: string): void => {
      if (settled) return
      try {
        receivedBytes += utf8Bytes(text)
        if (receivedBytes > LIMITS.maxStreamBytes) {
          fail(responseTooLargeError('stream'))
          return
        }
        markFirstByte()
        if (!options.stopAfterFirstDelta) resetIdle()
        dispatchEvents(parser.feed(text))
      }
      catch (error) {
        fail(error)
      }
    }

    const onDone = (): void => {
      if (settled) return
      try {
        if (!dispatchEvents(parser.end())) return
        const signals = decoder.end()
        for (const signal of signals) {
          handleSignal(signal)
          if (settled) return
        }
      }
      catch (error) {
        fail(error)
        return
      }
      if (settled) return
      // Protocol decoders normally emit `done`; a clean close carrying text is
      // still treated as completion (TECHNICAL 7.2, missing finish marker).
      if (aggregated.trim().length > 0) {
        settle({ text: aggregated, truncated: false, firstDeltaMs })
      }
      else {
        fail(invalidJsonError('stream', 'stream closed without text'))
      }
    }

    if (options.signal) {
      options.signal.addEventListener('abort', onExternalAbort, { once: true })
    }
    totalTimer = clock.setTimeout(() => streamTimeout('total'), options.totalTimeoutMs)
    connectTimer = clock.setTimeout(() => streamTimeout('connect'), options.connectTimeoutMs)

    try {
      transportHandle = transport.stream(spec, {
        onChunk,
        onFirstByte: markFirstByte,
        onStatus(status: number): void {
          if (settled) return
          const mapped = statusError(status, 'stream')
          if (mapped) settle(null, new StreamFailure(mapped.app, aggregated))
        },
      })
    }
    catch (error) {
      fail(error)
      return outcome
    }

    transportHandle.done.then(onDone, (error: unknown) => {
      if (!settled) fail(error)
    })
    if (settled || cancelPending) cancelTransport()

    return outcome
  }

  return {
    complete,

    async stream(input, handlers) {
      const result = await runStream(input, handlers, {
        purpose: 'sentence',
        connectTimeoutMs: TIME.sentenceConnectTimeoutMs,
        idleTimeoutMs: TIME.sentenceIdleTimeoutMs,
        totalTimeoutMs: TIME.sentenceTotalTimeoutMs,
        signal: input.signal,
      })
      return { text: result.text, truncated: result.truncated }
    },

    async testConnection(input) {
      const result = await runStream(
        { config: input.config, prompt: input.prompt },
        { onDelta: () => {} },
        {
          purpose: 'test',
          connectTimeoutMs: TIME.testConnectionTimeoutMs,
          idleTimeoutMs: TIME.testConnectionTimeoutMs,
          totalTimeoutMs: TIME.testConnectionTimeoutMs,
          stopAfterFirstDelta: true,
        },
      )
      if (result.firstDeltaMs === null) {
        throw invalidJsonError('stream', 'test stream produced no delta')
      }
      return { elapsedMs: result.firstDeltaMs }
    },
  }
}
