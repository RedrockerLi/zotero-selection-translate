import { afterEach, describe, expect, it, vi } from 'vitest'
import { ERROR_CODES } from '../../../src/foundation/constants'
import type { XhrLike, ZoteroHttpApi } from '../../../src/foundation/ports'
import { createHttpTransport } from '../../../src/units/transport'
import { FakeHttp, NetworkError } from '../../helpers/fake-http'
import { appOf } from './helpers'

afterEach(() => {
  vi.unstubAllGlobals()
})

function xhrStub(partial: Partial<XhrLike> & { status: number }): XhrLike {
  return {
    responseText: '',
    response: null,
    getResponseHeader: () => null,
    ...partial,
  } as XhrLike
}

describe('http transport request', () => {
  it('passes the required Zotero.HTTP options and returns status/headers/text', async () => {
    const http = new FakeHttp().route('https://api.example/chat', {
      status: 200,
      body: 'hello',
      headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'abc' },
    })
    const transport = createHttpTransport({ zoteroHttp: http })

    const result = await transport.request({
      method: 'POST',
      url: 'https://api.example/chat',
      headers: { Authorization: 'Bearer test-key' },
      body: '{"prompt":"selection"}',
      timeoutMs: 1234,
      maxResponseBytes: 1024,
    })

    expect(result).toEqual({
      status: 200,
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'abc',
      },
      text: 'hello',
    })

    const record = http.requests[0]
    expect(record?.method).toBe('POST')
    expect(record?.options).toMatchObject({
      body: '{"prompt":"selection"}',
      headers: { Authorization: 'Bearer test-key' },
      responseType: 'text',
      followRedirects: false,
      successCodes: false,
      errorDelayMax: 0,
      noRetryOnThrottle: true,
      logBodyLength: 0,
      timeout: 1234,
    })
    // Zotero 10's http.js throws on `responseCharset` before sending.
    expect(record?.options.responseCharset).toBeUndefined()
    expect(record?.options.cancellerReceiver).toBeTypeOf('function')
    expect(record?.options.requestObserver).toBeUndefined()
  })

  it('defaults timeout to 0 and responseType to text', async () => {
    const http = new FakeHttp().route('defaults', { status: 200, body: 'ok' })
    const transport = createHttpTransport({ zoteroHttp: http })

    const result = await transport.request({
      method: 'GET',
      url: 'https://api.example/defaults',
    })

    expect(result.text).toBe('ok')
    expect(http.requests[0]?.options).toMatchObject({
      responseType: 'text',
      timeout: 0,
      logBodyLength: 0,
    })
  })

  it('returns arraybuffer bytes without reading responseText', async () => {
    const bytes = new Uint8Array([1, 2, 3, 250])
    const xhr = xhrStub({
      status: 200,
      response: bytes.buffer,
      getResponseHeader: name =>
        name.toLowerCase() === 'content-type' ? 'audio/mpeg' : null,
    })
    Object.defineProperty(xhr, 'responseText', {
      get() {
        throw new Error('InvalidStateError')
      },
    })
    const zoteroHttp: ZoteroHttpApi = { request: async () => xhr }
    const transport = createHttpTransport({ zoteroHttp })

    const result = await transport.request({
      method: 'GET',
      url: 'https://api.example/bytes',
      responseType: 'arraybuffer',
    })

    expect(result.status).toBe(200)
    expect(result.bytes).toEqual(bytes)
    expect(result.text).toBeUndefined()
    expect(result.headers['content-type']).toBe('audio/mpeg')
  })

  it('accepts typed-array responses for arraybuffer requests', async () => {
    const bytes = new Uint8Array([9, 8, 7, 6])
    const zoteroHttp: ZoteroHttpApi = {
      request: async () => xhrStub({ status: 200, response: bytes }),
    }
    const transport = createHttpTransport({ zoteroHttp })

    const result = await transport.request({
      method: 'GET',
      url: 'https://api.example/typed-array',
      responseType: 'arraybuffer',
    })

    expect(result.bytes).toEqual(bytes)
  })

  it('accepts an empty 204 response', async () => {
    const http = new FakeHttp().route('no-content', { status: 204 })
    const transport = createHttpTransport({ zoteroHttp: http })

    const result = await transport.request({
      method: 'GET',
      url: 'https://api.example/no-content',
    })

    expect(result.status).toBe(204)
    expect(result.text).toBe('')
  })

  it.each([
    [301, ERROR_CODES.aiServer, false, 'redirect'],
    [302, ERROR_CODES.aiServer, false, 'redirect'],
    [400, ERROR_CODES.aiServer, false, 'HTTP 400'],
    [401, ERROR_CODES.aiAuth, false, 'HTTP 401'],
    [403, ERROR_CODES.aiAuth, false, 'HTTP 403'],
    [404, ERROR_CODES.aiServer, false, 'HTTP 404'],
    [429, ERROR_CODES.aiRateLimit, true, 'HTTP 429'],
    [500, ERROR_CODES.aiServer, true, 'HTTP 500'],
    [503, ERROR_CODES.aiServer, true, 'HTTP 503'],
  ])(
    'rejects HTTP %i with shared code %s',
    async (status, code, retryable, detail) => {
      const http = new FakeHttp().route(`status/${status}`, {
        status,
        body: `status-${status}`,
      })
      const transport = createHttpTransport({ zoteroHttp: http })

      const error = await transport.request({
        method: 'GET',
        url: `https://api.example/status/${status}`,
      }).catch(value => value)

      expect(appOf(error)).toMatchObject({
        stage: 'transport',
        code,
        retryable,
        retryScope: 'none',
        messageKey:
          code === ERROR_CODES.aiAuth
            ? 'error-ai-auth'
            : code === ERROR_CODES.aiRateLimit
              ? 'error-ai-rate-limit'
              : 'error-ai-server',
      })
      expect(error.app.detail).toContain(detail)
      // The error body must never be surfaced as a successful result.
      expect(error).not.toHaveProperty('text')
    },
  )

  it('rejects a redirect stub that only exposes getResponseHeader', async () => {
    const stub = {
      status: 302,
      getResponseHeader: (name: string) =>
        name.toLowerCase() === 'location' ? 'https://redirect.example/' : null,
    } as unknown as XhrLike
    const zoteroHttp: ZoteroHttpApi = { request: async () => stub }
    const transport = createHttpTransport({ zoteroHttp })

    const error = await transport.request({
      method: 'POST',
      url: 'https://api.example/redirect',
      body: '{}',
    }).catch(value => value)

    expect(appOf(error)).toMatchObject({
      stage: 'transport',
      code: ERROR_CODES.aiServer,
      retryable: false,
    })
    expect(error.app.detail).toContain('redirect')
  })

  it('reads headers from getResponseHeader when enumeration is unavailable', async () => {
    const stub = {
      status: 200,
      responseText: 'ok',
      getResponseHeader: (name: string) =>
        name.toLowerCase() === 'content-type' ? 'text/plain; charset=utf-8' : null,
    } as unknown as XhrLike
    const zoteroHttp: ZoteroHttpApi = { request: async () => stub }
    const transport = createHttpTransport({ zoteroHttp })

    const result = await transport.request({
      method: 'GET',
      url: 'https://api.example/stub',
    })

    expect(result.text).toBe('ok')
    expect(result.headers['content-type']).toBe('text/plain; charset=utf-8')
  })

  it('maps network failures to a transport ai-network PluginError', async () => {
    const http = new FakeHttp().route('network', {
      networkError: new NetworkError('socket reset'),
    })
    const transport = createHttpTransport({ zoteroHttp: http })

    const error = await transport.request({
      method: 'GET',
      url: 'https://api.example/network',
    }).catch(value => value)

    expect(appOf(error)).toMatchObject({
      stage: 'transport',
      code: ERROR_CODES.aiNetwork,
      messageKey: 'error-ai-network',
      retryable: true,
      retryScope: 'none',
    })
  })

  it('maps Zotero.HTTP timeouts to ai-network', async () => {
    const timeout = Object.assign(new Error('Request timed out after 1000 ms'), {
      name: 'TimeoutException',
    })
    const http = new FakeHttp().route('timeout', { networkError: timeout })
    const transport = createHttpTransport({ zoteroHttp: http })

    const error = await transport.request({
      method: 'POST',
      url: 'https://api.example/timeout',
      timeoutMs: 1000,
    }).catch(value => value)

    expect(appOf(error)).toMatchObject({
      stage: 'transport',
      code: ERROR_CODES.aiNetwork,
      messageKey: 'error-ai-network',
      retryable: true,
    })
    expect(error.app.detail).toContain('timeout')
  })

  it('maps a zero status to ai-network', async () => {
    const zoteroHttp: ZoteroHttpApi = {
      request: async () => xhrStub({ status: 0, responseText: 'partial' }),
    }
    const transport = createHttpTransport({ zoteroHttp })

    const error = await transport.request({
      method: 'GET',
      url: 'https://api.example/status-zero',
    }).catch(value => value)

    expect(appOf(error).code).toBe(ERROR_CODES.aiNetwork)
  })

  it('rejects text responses larger than maxResponseBytes', async () => {
    const http = new FakeHttp().route('large-text', { status: 200, body: 'hello' })
    const transport = createHttpTransport({ zoteroHttp: http })

    const error = await transport.request({
      method: 'GET',
      url: 'https://api.example/large-text',
      maxResponseBytes: 4,
    }).catch(value => value)

    expect(appOf(error)).toMatchObject({
      stage: 'transport',
      code: ERROR_CODES.aiResponseTooLarge,
      messageKey: 'error-ai-response-too-large',
      retryable: false,
      retryScope: 'none',
    })
    expect(error.app.detail).toContain('4 bytes')
  })

  it('counts UTF-8 bytes rather than UTF-16 code units for text limits', async () => {
    const http = new FakeHttp().route('utf8-text', { status: 200, body: '你好' })
    const transport = createHttpTransport({ zoteroHttp: http })

    const exact = await transport.request({
      method: 'GET',
      url: 'https://api.example/utf8-text',
      maxResponseBytes: 6,
    })
    expect(exact.text).toBe('你好')

    const error = await transport.request({
      method: 'GET',
      url: 'https://api.example/utf8-text',
      maxResponseBytes: 5,
    }).catch(value => value)
    expect(appOf(error).code).toBe(ERROR_CODES.aiResponseTooLarge)
  })

  it('rejects binary responses larger than maxResponseBytes', async () => {
    const http = new FakeHttp().route('large-bytes', {
      status: 200,
      bytes: new Uint8Array([1, 2, 3, 4, 5]),
    })
    const transport = createHttpTransport({ zoteroHttp: http })

    const error = await transport.request({
      method: 'GET',
      url: 'https://api.example/large-bytes',
      responseType: 'arraybuffer',
      maxResponseBytes: 4,
    }).catch(value => value)

    expect(appOf(error).code).toBe(ERROR_CODES.aiResponseTooLarge)
  })

  it('never allocates an encoded copy to measure text size', async () => {
    class ForbiddenTextEncoder {
      encode(): Uint8Array {
        throw new Error('TextEncoder must not be used for size checks')
      }
    }
    vi.stubGlobal('TextEncoder', ForbiddenTextEncoder)

    const http = new FakeHttp().route('measure', { status: 200, body: '你好 world' })
    const transport = createHttpTransport({ zoteroHttp: http })

    const exact = await transport.request({
      method: 'GET',
      url: 'https://api.example/measure',
      maxResponseBytes: 12,
    })
    expect(exact.text).toBe('你好 world')

    const error = await transport.request({
      method: 'GET',
      url: 'https://api.example/measure',
      maxResponseBytes: 11,
    }).catch(value => value)
    expect(appOf(error).code).toBe(ERROR_CODES.aiResponseTooLarge)

    // The code-unit lower bound rejects visibly oversized text before scanning.
    const fast = await transport.request({
      method: 'GET',
      url: 'https://api.example/measure',
      maxResponseBytes: 2,
    }).catch(value => value)
    expect(appOf(fast).code).toBe(ERROR_CODES.aiResponseTooLarge)
  })

  it('cancels an in-flight request through the abort signal', async () => {
    const http = new FakeHttp().route('hang', { hang: true })
    const transport = createHttpTransport({ zoteroHttp: http })
    const controller = new AbortController()

    const pending = transport.request({
      method: 'POST',
      url: 'https://api.example/hang',
      body: '{}',
      signal: controller.signal,
    })
    controller.abort()

    const error = await pending.catch(value => value)
    expect(appOf(error)).toMatchObject({
      stage: 'transport',
      code: ERROR_CODES.cancelled,
      messageKey: 'error-cancelled',
      cancelled: true,
    })
    expect(http.requests).toHaveLength(1)
  })

  it('rejects an already-aborted signal without starting a request', async () => {
    const http = new FakeHttp()
    const transport = createHttpTransport({ zoteroHttp: http })
    const controller = new AbortController()
    controller.abort()

    const error = await transport.request({
      method: 'GET',
      url: 'https://api.example/aborted',
      signal: controller.signal,
    }).catch(value => value)

    expect(appOf(error).code).toBe(ERROR_CODES.cancelled)
    expect(http.requests).toHaveLength(0)
  })

  it('does not retry failed requests', async () => {
    const http = new FakeHttp().route('no-retry', { status: 500, body: 'down' })
    const transport = createHttpTransport({ zoteroHttp: http })

    await transport.request({
      method: 'GET',
      url: 'https://api.example/no-retry',
    }).catch(() => undefined)

    expect(http.count('no-retry')).toBe(1)
  })
})
