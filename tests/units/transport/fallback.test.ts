import { afterEach, describe, expect, it, vi } from 'vitest'
import { ERROR_CODES } from '../../../src/foundation/constants'
import type { XhrLike, ZoteroHttpApi } from '../../../src/foundation/ports'
import { createHttpTransport } from '../../../src/units/transport'
import { FakeClock } from '../../helpers/fake-clock'
import { FakeHttp, NetworkError, waitFor } from '../../helpers/fake-http'
import { appOf, fetchResponse, streamSpec } from './helpers'

const encoder = new TextEncoder()

afterEach(() => {
  vi.unstubAllGlobals()
})

function failingZotero(syncThrow = false): ZoteroHttpApi {
  return {
    request() {
      if (syncThrow) throw new Error('requestObserver unsupported')
      return Promise.reject(new Error('requestObserver unsupported')) as Promise<XhrLike>
    },
  }
}

function unusedXhr(): XhrLike {
  return {
    status: 200,
    responseText: '',
    response: null,
    getResponseHeader: () => null,
    getAllResponseHeaders: () => '',
  }
}

describe('http transport fetch fallback', () => {
  it('streams through fetch when Zotero.HTTP rejects before the observer', async () => {
    const full = encoder.encode('data: 你好\n\n')
    // Split inside the UTF-8 sequence for 你 so TextDecoder must buffer.
    const parts = [full.slice(0, 8), full.slice(8)]
    const fetchMock = vi.fn(async (
      _url: string | URL | Request,
      _init?: RequestInit,
    ) => fetchResponse(parts))
    const transport = createHttpTransport({
      zoteroHttp: failingZotero(),
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    const chunks: string[] = []
    const statuses: number[] = []
    let firstBytes = 0

    const { done } = transport.stream(streamSpec('https://api.example/stream'), {
      onChunk: text => chunks.push(text),
      onFirstByte: () => { firstBytes += 1 },
      onStatus: status => statuses.push(status),
    })
    await done

    expect(chunks.join('')).toBe('data: 你好\n\n')
    expect(statuses).toEqual([200])
    expect(firstBytes).toBe(1)

    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe('https://api.example/stream')
    expect(init).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"stream":true}',
      redirect: 'manual',
    })
    expect(init?.signal).toBeInstanceOf(AbortSignal)
  })

  it('falls back when Zotero.HTTP throws synchronously', async () => {
    const fetchMock = vi.fn(async () => fetchResponse([encoder.encode('data: ok\n\n')]))
    const transport = createHttpTransport({
      zoteroHttp: failingZotero(true),
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    const chunks: string[] = []

    const { done } = transport.stream(streamSpec('https://api.example/sync-throw'), {
      onChunk: text => chunks.push(text),
    })
    await done

    expect(chunks.join('')).toBe('data: ok\n\n')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('aborts a Zotero request whose observer is not invoked before fetching', async () => {
    let cancelled = 0
    let cancelZotero: (() => void) | undefined
    const zoteroHttp: ZoteroHttpApi = {
      request(_method, _url, options) {
        const receiver = options.cancellerReceiver as
          | ((cancel: () => void) => void)
          | undefined
        receiver?.(() => {
          cancelZotero = () => undefined
          cancelled += 1
        })
        return Promise.resolve(unusedXhr())
      },
    }
    const fetchMock = vi.fn(async () => fetchResponse([encoder.encode('data: fallback\n\n')]))
    const transport = createHttpTransport({
      zoteroHttp,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    const chunks: string[] = []

    const { done } = transport.stream(streamSpec('https://api.example/no-observer'), {
      onChunk: text => chunks.push(text),
    })
    await done

    expect(cancelled).toBe(1)
    expect(cancelZotero).toBeTypeOf('function')
    expect(chunks.join('')).toBe('data: fallback\n\n')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('falls back when requestObserver is only invoked asynchronously', async () => {
    let lateObserver: ((xhr: XhrLike) => void) | undefined
    const zoteroHttp: ZoteroHttpApi = {
      request(_method, _url, options) {
        lateObserver = options.requestObserver as (xhr: XhrLike) => void
        return Promise.resolve(unusedXhr())
      },
    }
    const fetchMock = vi.fn(async () => fetchResponse([encoder.encode('data: fetch\n\n')]))
    const transport = createHttpTransport({
      zoteroHttp,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    const chunks: string[] = []

    const { done } = transport.stream(streamSpec('https://api.example/late-observer'), {
      onChunk: text => chunks.push(text),
    })
    await done
    // A late observer must not mix Zotero data into the fetch stream.
    lateObserver?.(unusedXhr())

    expect(chunks.join('')).toBe('data: fetch\n\n')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not fall back when a synchronous throw follows the observer', async () => {
    const zoteroHttp: ZoteroHttpApi = {
      request(_method, _url, options) {
        const observer = options.requestObserver as (xhr: XhrLike) => void
        observer(unusedXhr())
        throw new Error('boom after observer')
      },
    }
    const fetchMock = vi.fn(async () => fetchResponse([encoder.encode('data: fetch\n\n')]))
    const transport = createHttpTransport({
      zoteroHttp,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const { done } = transport.stream(streamSpec('https://api.example/sync-after'), {
      onChunk: () => {},
    })
    const error = await done.catch(value => value)

    expect(appOf(error).code).toBe(ERROR_CODES.aiNetwork)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not fall back when a Zotero stream fails after it started', async () => {
    const http = new FakeHttp().route('mid-fail', {
      stream: { manual: true, status: 200 },
    })
    const fetchMock = vi.fn(async () => fetchResponse([encoder.encode('data: fetch\n\n')]))
    const transport = createHttpTransport({
      zoteroHttp: http,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const { done } = transport.stream(streamSpec('https://api.example/mid-fail'), {
      onChunk: () => {},
    })
    const controller = http.lastStream
    if (!controller) throw new Error('stream was not started')
    controller.push('data: partial\n\n')
    controller.fail(new NetworkError('connection reset'))

    const error = await done.catch(value => value)
    expect(appOf(error).code).toBe(ERROR_CODES.aiNetwork)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    [401, ERROR_CODES.aiAuth, false],
    [403, ERROR_CODES.aiAuth, false],
    [429, ERROR_CODES.aiRateLimit, true],
    [500, ERROR_CODES.aiServer, true],
  ])(
    'rejects fetch HTTP %i with shared code %s',
    async (status, code, retryable) => {
      const fetchMock = vi.fn(async () =>
        fetchResponse([encoder.encode('{"error":"body"}')], status))
      const transport = createHttpTransport({
        zoteroHttp: failingZotero(),
        fetchImpl: fetchMock as unknown as typeof fetch,
      })
      const statuses: number[] = []
      const chunks: string[] = []

      const { done } = transport.stream(
        streamSpec(`https://api.example/fetch/${status}`),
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
      expect(chunks).toEqual([])
    },
  )

  it('rejects an opaque redirect instead of following it', async () => {
    const response = {
      status: 0,
      type: 'opaqueredirect',
      body: null,
    } as unknown as Response
    const fetchMock = vi.fn(async () => response)
    const transport = createHttpTransport({
      zoteroHttp: failingZotero(),
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const { done } = transport.stream(streamSpec('https://api.example/redirect'), {
      onChunk: () => {},
    })
    const error = await done.catch(value => value)

    expect(appOf(error)).toMatchObject({
      stage: 'transport',
      code: ERROR_CODES.aiServer,
      retryable: false,
    })
    expect(error.app.detail).toContain('redirect')
  })

  it('maps a fetch network failure to ai-network', async () => {
    const fetchMock = vi.fn(async () => {
      throw new NetworkError('dns failure')
    })
    const transport = createHttpTransport({
      zoteroHttp: failingZotero(),
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const { done } = transport.stream(streamSpec('https://api.example/unreachable'), {
      onChunk: () => {},
    })
    const error = await done.catch(value => value)

    expect(appOf(error)).toMatchObject({
      stage: 'transport',
      code: ERROR_CODES.aiNetwork,
      messageKey: 'error-ai-network',
      retryable: true,
    })
  })

  it('maps a fetch response with no status to ai-network', async () => {
    const response = { status: 0, type: 'basic', body: null } as unknown as Response
    const fetchMock = vi.fn(async () => response)
    const transport = createHttpTransport({
      zoteroHttp: failingZotero(),
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const { done } = transport.stream(streamSpec('https://api.example/no-status'), {
      onChunk: () => {},
    })
    const error = await done.catch(value => value)

    expect(appOf(error).code).toBe(ERROR_CODES.aiNetwork)
  })

  it('rejects with ai-stream-unavailable when neither transport is available', async () => {
    vi.stubGlobal('fetch', undefined)
    vi.stubGlobal('Services', undefined)
    const transport = createHttpTransport({ zoteroHttp: failingZotero() })

    const { done } = transport.stream(streamSpec('https://api.example/unavailable'), {
      onChunk: () => {},
    })
    const error = await done.catch(value => value)

    expect(appOf(error)).toMatchObject({
      stage: 'transport',
      code: ERROR_CODES.aiStreamUnavailable,
      messageKey: 'error-ai-stream-unavailable',
      retryable: false,
    })
  })

  it('rejects with ai-stream-unavailable when fetch has no streamable body', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }))
    const transport = createHttpTransport({
      zoteroHttp: failingZotero(),
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const { done } = transport.stream(streamSpec('https://api.example/no-body'), {
      onChunk: () => {},
    })
    const error = await done.catch(value => value)

    expect(appOf(error).code).toBe(ERROR_CODES.aiStreamUnavailable)
  })

  it('maps a body reader failure to ai-network', async () => {
    const response = {
      status: 200,
      type: 'basic',
      body: {
        getReader() {
          throw new Error('stream is locked')
        },
      },
    } as unknown as Response
    const fetchMock = vi.fn(async () => response)
    const transport = createHttpTransport({
      zoteroHttp: failingZotero(),
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const { done } = transport.stream(streamSpec('https://api.example/locked-body'), {
      onChunk: () => {},
    })
    const error = await done.catch(value => value)

    expect(appOf(error).code).toBe(ERROR_CODES.aiNetwork)
  })

  it('uses hiddenDOMWindow fetch when no global fetch is available', async () => {
    vi.stubGlobal('fetch', undefined)
    const hiddenFetch = vi.fn(async () =>
      fetchResponse([encoder.encode('data: hidden\n\n')]))
    vi.stubGlobal('Services', {
      appShell: { hiddenDOMWindow: { fetch: hiddenFetch } },
    })
    const transport = createHttpTransport({ zoteroHttp: failingZotero() })
    const chunks: string[] = []

    const { done } = transport.stream(streamSpec('https://api.example/hidden'), {
      onChunk: text => chunks.push(text),
    })
    await done

    expect(chunks.join('')).toBe('data: hidden\n\n')
    expect(hiddenFetch).toHaveBeenCalledTimes(1)
  })

  it('enforces the byte limit on the fetch fallback', async () => {
    const fetchMock = vi.fn(async () =>
      fetchResponse([encoder.encode('12345'), encoder.encode('67890')]))
    const transport = createHttpTransport({
      zoteroHttp: failingZotero(),
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    const chunks: string[] = []

    const { done } = transport.stream(
      streamSpec('https://api.example/fetch-large', { maxResponseBytes: 8 }),
      { onChunk: text => chunks.push(text) },
    )
    const error = await done.catch(value => value)

    expect(appOf(error).code).toBe(ERROR_CODES.aiResponseTooLarge)
    expect(chunks).toEqual(['12345'])
  })

  it('cancels the fetch reader without further callbacks', async () => {
    const fetchMock = vi.fn(async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: 你'))
          init?.signal?.addEventListener('abort', () => {
            controller.error(new DOMException('Aborted', 'AbortError'))
          })
        },
      })
      return new Response(body)
    })
    const transport = createHttpTransport({
      zoteroHttp: failingZotero(),
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    const chunks: string[] = []

    const { cancel, done } = transport.stream(
      streamSpec('https://api.example/cancel-fetch'),
      { onChunk: text => chunks.push(text) },
    )
    await waitFor(() => chunks.length === 1)
    cancel()

    const error = await done.catch(value => value)
    expect(appOf(error)).toMatchObject({
      code: ERROR_CODES.cancelled,
      cancelled: true,
    })
    const delivered = chunks.length
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(chunks).toHaveLength(delivered)
  })

  it('applies the connect timeout to the fetch fallback', async () => {
    const clock = new FakeClock()
    const fetchMock = vi.fn(() => new Promise<Response>(() => undefined))
    const transport = createHttpTransport({
      zoteroHttp: failingZotero(),
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock,
    })

    const { done } = transport.stream(
      streamSpec('https://api.example/fetch-timeout', {
        connectTimeoutMs: 1000,
        idleTimeoutMs: 5000,
        totalTimeoutMs: 60_000,
      }),
      { onChunk: () => {} },
    )
    await waitFor(() => fetchMock.mock.calls.length === 1)
    clock.advance(1000)

    const error = await done.catch(value => value)
    expect(appOf(error).code).toBe(ERROR_CODES.aiNetwork)
    expect(error.app.detail).toContain('connect')
  })
})
