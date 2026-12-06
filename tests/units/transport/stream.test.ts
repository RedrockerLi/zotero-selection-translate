import { afterEach, describe, expect, it } from 'vitest'
import { ERROR_CODES } from '../../../src/foundation/constants'
import type { XhrLike, ZoteroHttpApi } from '../../../src/foundation/ports'
import { createHttpTransport } from '../../../src/units/transport'
import { FakeClock } from '../../helpers/fake-clock'
import { FakeHttp, FakeXhr, NetworkError } from '../../helpers/fake-http'
import { appOf, captureLogger, streamSpec } from './helpers'

function manualStream(http: FakeHttp): NonNullable<FakeHttp['lastStream']> {
  const controller = http.lastStream
  if (!controller) throw new Error('stream was not started')
  return controller
}

/** Minimal EventTarget behaviour so loadend dispatch order matches a real XHR. */
class EventfulXhr extends FakeXhr {
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>()

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  dispatch(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ type })
    // Event handler properties run after registered listeners, and are looked
    // up at dispatch time just like a browser does.
    this.onloadend?.({ type })
  }
}

describe('http transport stream', () => {
  it('delivers responseText deltas and reports status and first byte once', async () => {
    const http = new FakeHttp().route('stream', {
      stream: {
        chunks: ['data: 你\n\n', 'data: 好\n\n', 'data: [DONE]\n\n'],
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      },
    })
    const transport = createHttpTransport({ zoteroHttp: http })
    const chunks: string[] = []
    const statuses: number[] = []
    let firstBytes = 0

    const { done } = transport.stream(streamSpec('https://api.example/stream'), {
      onChunk: text => chunks.push(text),
      onFirstByte: () => { firstBytes += 1 },
      onStatus: status => statuses.push(status),
    })
    await done

    expect(chunks.join('')).toBe('data: 你\n\ndata: 好\n\ndata: [DONE]\n\n')
    expect(statuses).toEqual([200])
    expect(firstBytes).toBe(1)

    const options = http.requests[0]?.options
    expect(options).toMatchObject({
      body: '{"stream":true}',
      headers: { 'Content-Type': 'application/json' },
      responseType: 'text',
      followRedirects: false,
      successCodes: false,
      errorDelayMax: 0,
      noRetryOnThrottle: true,
      logBodyLength: 0,
      timeout: 0,
    })
    // Zotero 10's http.js throws on `responseCharset` before sending.
    expect(options?.responseCharset).toBeUndefined()
    expect(options?.requestObserver).toBeTypeOf('function')
    expect(options?.cancellerReceiver).toBeTypeOf('function')
    expect(http.requests).toHaveLength(1)
  })

  it('flushes the tail exactly once on loadend', async () => {
    const http = new FakeHttp().route('tail', { stream: { manual: true, status: 200 } })
    const transport = createHttpTransport({ zoteroHttp: http })
    const chunks: string[] = []
    let firstBytes = 0

    const { done } = transport.stream(streamSpec('https://api.example/tail'), {
      onChunk: text => chunks.push(text),
      onFirstByte: () => { firstBytes += 1 },
    })
    const controller = manualStream(http)
    controller.push('data: one\n\n')
    // A tail appended after the last onprogress event.
    controller.xhr.responseText += 'data: two\n\n'
    controller.finish(200)
    await done

    expect(chunks).toEqual(['data: one\n\n', 'data: two\n\n'])
    expect(firstBytes).toBe(1)
  })

  it('flushes a response that arrived without any progress event', async () => {
    const http = new FakeHttp().route('tail-only', {
      stream: { manual: true, status: 200 },
    })
    const transport = createHttpTransport({ zoteroHttp: http })
    const chunks: string[] = []
    let firstBytes = 0

    const { done } = transport.stream(streamSpec('https://api.example/tail-only'), {
      onChunk: text => chunks.push(text),
      onFirstByte: () => { firstBytes += 1 },
    })
    const controller = manualStream(http)
    controller.xhr.responseText = 'data: only\n\n'
    controller.finish(200)
    await done

    expect(chunks).toEqual(['data: only\n\n'])
    expect(firstBytes).toBe(1)
  })

  it('flushes the tail from the request promise when onloadend is overwritten', async () => {
    // Mirrors Zotero.HTTP._requestInternal: requestObserver gets the XHR while
    // status is 0, then Zotero replaces xhr.onloadend before resolving.
    const zoteroHttp: ZoteroHttpApi = {
      request: async (_method, _url, options) => {
        const observed = new FakeXhr()
        observed.status = 0
        const observer = options.requestObserver as (xhr: FakeXhr) => void
        observer(observed)
        observed.onloadend = null
        observed.status = 200
        observed.responseText = 'data: first\n\n'
        observed.onprogress?.({})
        observed.responseText += 'data: tail\n\n'
        return observed as unknown as XhrLike
      },
    }
    const transport = createHttpTransport({ zoteroHttp })
    const chunks: string[] = []
    const statuses: number[] = []

    const { done } = transport.stream(streamSpec('https://api.example/promise-tail'), {
      onChunk: text => chunks.push(text),
      onStatus: status => statuses.push(status),
    })
    await done

    expect(chunks).toEqual(['data: first\n\n', 'data: tail\n\n'])
    expect(statuses).toEqual([200])
  })

  it('does not clobber the onloadend Zotero installs after the observer', async () => {
    const observed = new EventfulXhr()
    observed.status = 0
    let resolveRequest!: (xhr: XhrLike) => void
    let zoteroLoadEndRan = false
    const pending = new Promise<XhrLike>(resolve => {
      resolveRequest = resolve
    })
    const zoteroHttp: ZoteroHttpApi = {
      request: (_method, _url, options) => {
        const observer = options.requestObserver as (xhr: unknown) => void
        observer(observed)
        // Zotero.HTTP assigns its own onloadend after requestObserver returns.
        observed.onloadend = () => {
          zoteroLoadEndRan = true
          observed.readyState = 4
          resolveRequest(observed)
        }
        observed.status = 200
        observed.responseText = 'data: first\n\n'
        observed.onprogress?.({})
        observed.responseText += 'data: tail\n\n'
        queueMicrotask(() => observed.dispatch('loadend'))
        return pending
      },
    }
    const transport = createHttpTransport({ zoteroHttp })
    const chunks: string[] = []

    const { done } = transport.stream(streamSpec('https://api.example/real-loadend'), {
      onChunk: text => chunks.push(text),
    })
    await done

    expect(chunks).toEqual(['data: first\n\n', 'data: tail\n\n'])
    expect(zoteroLoadEndRan).toBe(true)
    expect(observed.onloadend).toBeTypeOf('function')
  })

  it('rejects a redirect stub resolved by the request promise', async () => {
    const stub = {
      status: 301,
      getResponseHeader: (name: string) =>
        name.toLowerCase() === 'location' ? 'https://redirect.example/' : null,
    } as unknown as XhrLike
    const zoteroHttp: ZoteroHttpApi = {
      request: async (_method, _url, options) => {
        const observer = options.requestObserver as (xhr: XhrLike) => void
        observer(stub)
        return stub
      },
    }
    const transport = createHttpTransport({ zoteroHttp })
    const statuses: number[] = []
    const chunks: string[] = []

    const { done } = transport.stream(streamSpec('https://api.example/redirect'), {
      onChunk: text => chunks.push(text),
      onStatus: status => statuses.push(status),
    })

    const error = await done.catch(value => value)
    expect(appOf(error)).toMatchObject({
      stage: 'transport',
      code: ERROR_CODES.aiServer,
      retryable: false,
    })
    expect(error.app.detail).toContain('redirect')
    expect(statuses).toEqual([301])
    expect(chunks).toEqual([])
  })

  it.each([
    [302, ERROR_CODES.aiServer, false],
    [400, ERROR_CODES.aiServer, false],
    [401, ERROR_CODES.aiAuth, false],
    [403, ERROR_CODES.aiAuth, false],
    [404, ERROR_CODES.aiServer, false],
    [429, ERROR_CODES.aiRateLimit, true],
    [500, ERROR_CODES.aiServer, true],
    [503, ERROR_CODES.aiServer, true],
  ])(
    'rejects HTTP %i with shared code %s',
    async (status, code, retryable) => {
      const http = new FakeHttp().route(`stream/${status}`, {
        stream: { chunks: ['data: error-body\n\n'], status },
      })
      const transport = createHttpTransport({ zoteroHttp: http })
      const statuses: number[] = []
      const chunks: string[] = []

      const { done } = transport.stream(
        streamSpec(`https://api.example/stream/${status}`),
        {
          onChunk: text => chunks.push(text),
          onStatus: value => statuses.push(value),
        },
      )

      const error = await done.catch(value => value)
      expect(appOf(error)).toMatchObject({
        stage: 'transport',
        code,
        retryable,
        retryScope: 'none',
      })
      expect(statuses).toEqual([status])
      // A status known before any data must prevent error bodies from being
      // forwarded as successful chunks.
      expect(chunks).toEqual([])
      expect(manualStream(http).xhr.aborted).toBe(true)
    },
  )

  it('does not deliver a chunk when onStatus cancels the stream', async () => {
    const http = new FakeHttp().route('status-cancel', {
      stream: { manual: true, status: 401 },
    })
    const transport = createHttpTransport({ zoteroHttp: http })
    const chunks: string[] = []
    let cancelStream: () => void = () => {}

    const { cancel, done } = transport.stream(
      streamSpec('https://api.example/status-cancel'),
      {
        onChunk: text => chunks.push(text),
        onStatus: () => cancelStream(),
      },
    )
    cancelStream = cancel
    manualStream(http).push('data: error-body\n\n')

    const error = await done.catch(value => value)
    expect(appOf(error)).toMatchObject({
      code: ERROR_CODES.cancelled,
      cancelled: true,
    })
    expect(chunks).toEqual([])
  })

  it('does not deliver the first chunk when onFirstByte cancels the stream', async () => {
    const http = new FakeHttp().route('first-byte-cancel', {
      stream: { manual: true, status: 200 },
    })
    const transport = createHttpTransport({ zoteroHttp: http })
    const chunks: string[] = []
    let cancelStream: () => void = () => {}

    const { cancel, done } = transport.stream(
      streamSpec('https://api.example/first-byte-cancel'),
      {
        onChunk: text => chunks.push(text),
        onFirstByte: () => cancelStream(),
      },
    )
    cancelStream = cancel
    manualStream(http).push('data: first\n\n')

    const error = await done.catch(value => value)
    expect(appOf(error).code).toBe(ERROR_CODES.cancelled)
    expect(chunks).toEqual([])
  })

  it('stops delivering chunks after cancel and aborts the backend', async () => {
    const http = new FakeHttp().route('cancel', { stream: { manual: true, status: 200 } })
    const transport = createHttpTransport({ zoteroHttp: http })
    const chunks: string[] = []

    const { cancel, done } = transport.stream(streamSpec('https://api.example/cancel'), {
      onChunk: text => chunks.push(text),
    })
    const controller = manualStream(http)
    controller.push('data: before\n\n')
    cancel()

    controller.xhr.responseText += 'data: after\n\n'
    controller.xhr.onprogress?.({})
    controller.push('data: later\n\n')

    const error = await done.catch(value => value)
    expect(appOf(error)).toMatchObject({
      stage: 'transport',
      code: ERROR_CODES.cancelled,
      messageKey: 'error-cancelled',
      cancelled: true,
    })
    expect(chunks).toEqual(['data: before\n\n'])
    expect(controller.xhr.aborted).toBe(true)
  })

  it('cancels through the request signal', async () => {
    const http = new FakeHttp().route('signal', { stream: { manual: true, status: 200 } })
    const transport = createHttpTransport({ zoteroHttp: http })
    const controller = new AbortController()
    const chunks: string[] = []

    const { done } = transport.stream(
      streamSpec('https://api.example/signal', { signal: controller.signal }),
      { onChunk: text => chunks.push(text) },
    )
    manualStream(http).push('data: before\n\n')
    controller.abort()

    const error = await done.catch(value => value)
    expect(appOf(error)).toMatchObject({ code: ERROR_CODES.cancelled, cancelled: true })
    expect(chunks).toEqual(['data: before\n\n'])
  })

  it('rejects an already-aborted signal without starting a request', async () => {
    const http = new FakeHttp()
    const transport = createHttpTransport({ zoteroHttp: http })
    const controller = new AbortController()
    controller.abort()

    const { done } = transport.stream(
      streamSpec('https://api.example/pre-aborted', { signal: controller.signal }),
      { onChunk: () => {} },
    )

    const error = await done.catch(value => value)
    expect(appOf(error).code).toBe(ERROR_CODES.cancelled)
    expect(http.requests).toHaveLength(0)
  })

  it('applies the connect timeout before the first byte', async () => {
    const clock = new FakeClock()
    const http = new FakeHttp().route('connect-timeout', {
      stream: { manual: true, status: 200 },
    })
    const transport = createHttpTransport({ zoteroHttp: http, clock })
    const chunks: string[] = []

    const { done } = transport.stream(
      streamSpec('https://api.example/connect-timeout', {
        connectTimeoutMs: 1000,
        idleTimeoutMs: 5000,
        totalTimeoutMs: 60_000,
      }),
      { onChunk: text => chunks.push(text) },
    )
    clock.advance(1000)

    const error = await done.catch(value => value)
    expect(appOf(error)).toMatchObject({
      stage: 'transport',
      code: ERROR_CODES.aiNetwork,
      retryable: true,
    })
    expect(error.app.detail).toContain('connect')
    expect(chunks).toEqual([])
    expect(manualStream(http).xhr.aborted).toBe(true)
  })

  it('applies the idle timeout between chunks', async () => {
    const clock = new FakeClock()
    const http = new FakeHttp().route('idle-timeout', {
      stream: { manual: true, status: 200 },
    })
    const transport = createHttpTransport({ zoteroHttp: http, clock })
    const chunks: string[] = []

    const { done } = transport.stream(
      streamSpec('https://api.example/idle-timeout', {
        connectTimeoutMs: 1000,
        idleTimeoutMs: 5000,
        totalTimeoutMs: 60_000,
      }),
      { onChunk: text => chunks.push(text) },
    )
    manualStream(http).push('data: first\n\n')
    clock.advance(5000)

    const error = await done.catch(value => value)
    expect(appOf(error).code).toBe(ERROR_CODES.aiNetwork)
    expect(error.app.detail).toContain('idle')
    expect(chunks).toEqual(['data: first\n\n'])
  })

  it('keeps the idle timer reset while chunks keep arriving', async () => {
    const clock = new FakeClock()
    const http = new FakeHttp().route('idle-reset', {
      stream: { manual: true, status: 200 },
    })
    const transport = createHttpTransport({ zoteroHttp: http, clock })
    const chunks: string[] = []

    const { done } = transport.stream(
      streamSpec('https://api.example/idle-reset', {
        connectTimeoutMs: 1000,
        idleTimeoutMs: 5000,
        totalTimeoutMs: 60_000,
      }),
      { onChunk: text => chunks.push(text) },
    )
    const controller = manualStream(http)
    controller.push('data: one\n\n')
    clock.advance(4000)
    controller.push('data: two\n\n')
    clock.advance(4000)
    controller.finish(200)
    await done

    expect(chunks.join('')).toBe('data: one\n\ndata: two\n\n')
  })

  it('applies the total timeout even if chunks keep arriving', async () => {
    const clock = new FakeClock()
    const http = new FakeHttp().route('total-timeout', {
      stream: { manual: true, status: 200 },
    })
    const transport = createHttpTransport({ zoteroHttp: http, clock })
    const chunks: string[] = []

    const { done } = transport.stream(
      streamSpec('https://api.example/total-timeout', {
        connectTimeoutMs: 1000,
        idleTimeoutMs: 20_000,
        totalTimeoutMs: 10_000,
      }),
      { onChunk: text => chunks.push(text) },
    )
    const controller = manualStream(http)
    controller.push('data: one\n\n')
    clock.advance(9000)
    controller.push('data: two\n\n')
    clock.advance(1000)

    const error = await done.catch(value => value)
    expect(appOf(error).code).toBe(ERROR_CODES.aiNetwork)
    expect(error.app.detail).toContain('total')
    expect(chunks).toEqual(['data: one\n\n', 'data: two\n\n'])
  })

  it('uses timeoutMs as the total timeout when stream timeouts are omitted', async () => {
    const clock = new FakeClock()
    const http = new FakeHttp().route('timeout-ms', {
      stream: { manual: true, status: 200 },
    })
    const transport = createHttpTransport({ zoteroHttp: http, clock })

    const { done } = transport.stream(
      {
        method: 'POST',
        url: 'https://api.example/timeout-ms',
        body: '{}',
        timeoutMs: 1000,
      },
      { onChunk: () => {} },
    )
    clock.advance(1000)

    const error = await done.catch(value => value)
    expect(appOf(error).code).toBe(ERROR_CODES.aiNetwork)
    expect(error.app.detail).toContain('total')
  })

  it('rejects and aborts when the cumulative UTF-8 stream exceeds the limit', async () => {
    const http = new FakeHttp().route('too-large-stream', {
      stream: { manual: true, status: 200 },
    })
    const transport = createHttpTransport({ zoteroHttp: http })
    const chunks: string[] = []

    const { done } = transport.stream(
      streamSpec('https://api.example/too-large-stream', { maxResponseBytes: 8 }),
      { onChunk: text => chunks.push(text) },
    )
    const controller = manualStream(http)
    controller.push('你好')
    controller.push('世界')

    const error = await done.catch(value => value)
    expect(appOf(error)).toMatchObject({
      stage: 'transport',
      code: ERROR_CODES.aiResponseTooLarge,
      messageKey: 'error-ai-response-too-large',
      retryable: false,
    })
    expect(chunks).toEqual(['你好'])
    expect(controller.xhr.aborted).toBe(true)
  })

  it('maps a mid-stream network failure to ai-network and keeps prior chunks', async () => {
    const http = new FakeHttp().route('mid-fail', {
      stream: { manual: true, status: 200 },
    })
    const transport = createHttpTransport({ zoteroHttp: http })
    const chunks: string[] = []

    const { done } = transport.stream(streamSpec('https://api.example/mid-fail'), {
      onChunk: text => chunks.push(text),
    })
    const controller = manualStream(http)
    controller.push('data: partial\n\n')
    controller.fail(new NetworkError('connection reset'))

    const error = await done.catch(value => value)
    expect(appOf(error)).toMatchObject({
      stage: 'transport',
      code: ERROR_CODES.aiNetwork,
      messageKey: 'error-ai-network',
    })
    expect(chunks).toEqual(['data: partial\n\n'])
  })

  it('treats a completed response without an HTTP status as a network error', async () => {
    const http = new FakeHttp().route('status-zero', {
      stream: { manual: true, status: 0 },
    })
    const transport = createHttpTransport({ zoteroHttp: http })

    const { done } = transport.stream(streamSpec('https://api.example/status-zero'), {
      onChunk: () => {},
    })
    manualStream(http).finish(0)

    const error = await done.catch(value => value)
    expect(appOf(error).code).toBe(ERROR_CODES.aiNetwork)
  })

  it('resolves an empty successful stream without calling onChunk', async () => {
    const http = new FakeHttp().route('empty', { stream: { manual: true, status: 200 } })
    const transport = createHttpTransport({ zoteroHttp: http })
    const chunks: string[] = []
    const statuses: number[] = []

    const { done } = transport.stream(streamSpec('https://api.example/empty'), {
      onChunk: text => chunks.push(text),
      onStatus: status => statuses.push(status),
    })
    manualStream(http).finish(200)
    await done

    expect(chunks).toEqual([])
    expect(statuses).toEqual([200])
  })

  it('settles with an unknown error when a handler throws', async () => {
    const http = new FakeHttp().route('handler-throw', {
      stream: { manual: true, status: 200 },
    })
    const transport = createHttpTransport({ zoteroHttp: http })

    const { done } = transport.stream(streamSpec('https://api.example/handler-throw'), {
      onChunk: () => {},
      onStatus: () => {
        throw new Error('handler boom')
      },
    })
    manualStream(http).push('data: x\n\n')

    const error = await done.catch(value => value)
    expect(appOf(error)).toMatchObject({
      stage: 'transport',
      code: ERROR_CODES.unknown,
      messageKey: 'error-unknown',
    })
  })

  it('completes once and ignores callbacks after settling', async () => {
    const http = new FakeHttp().route('once', { stream: { manual: true, status: 200 } })
    const transport = createHttpTransport({ zoteroHttp: http })
    const chunks: string[] = []

    const { cancel, done } = transport.stream(streamSpec('https://api.example/once'), {
      onChunk: text => chunks.push(text),
    })
    const controller = manualStream(http)
    controller.push('data: one\n\n')
    controller.finish(200)
    await done

    const delivered = chunks.length
    cancel()
    controller.xhr.onprogress?.({})
    controller.xhr.responseText += 'data: late\n\n'
    controller.xhr.onloadend?.({})
    await Promise.resolve()

    expect(chunks).toHaveLength(delivered)
    expect(controller.xhr.aborted).toBe(false)
  })

  it('logs cancellation at debug level rather than as an error', async () => {
    const { logger, events } = captureLogger()
    const http = new FakeHttp().route('cancel-log', {
      stream: { manual: true, status: 200 },
    })
    const transport = createHttpTransport({ zoteroHttp: http, logger })

    const { cancel, done } = transport.stream(
      streamSpec('https://api.example/cancel-log'),
      { onChunk: () => {} },
    )
    manualStream(http).push('data: x\n\n')
    cancel()
    await done.catch(() => undefined)

    expect(events.some(event => event.event === 'transport.stream.cancelled')).toBe(true)
    expect(
      events.some(
        event => event.event === 'transport.stream.error' && event.level === 'warn',
      ),
    ).toBe(false)
  })
})
